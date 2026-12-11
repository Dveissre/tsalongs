import "./style.css";
import type { StatsResponse } from "../shared/protocol.ts";
import {
  STARTER_CHARS,
  TONGYONG_TOTAL_COUNT,
  getCharLevel,
  getTongyongIndex,
} from "../shared/tongyong-charset.ts";
import { ApiClientError, TsalongsApiClient } from "./api/client.ts";
import { TurnstileTokenProvider } from "./api/turnstile.ts";
import { API_BASE_URL, TURNSTILE_SITE_KEY } from "./config.ts";
import { loadPinyinDict, matchesCharQuery, type PinyinDict } from "./data/pinyin.ts";
import {
  CHRONICLE_VOLUME_BY_ID,
  syncMilestones,
  type ChronicleMilestoneDef,
} from "./state/chronicle.ts";
import {
  CHAR_SORT_OPTIONS,
  isCharSortMode,
  sortDiscoveredChars,
  type CharSortMode,
} from "./state/sort.ts";
import {
  createInitialSaveState,
  exportSaveCode,
  getRecipesForChar,
  hasExploredPair,
  loadLocalSave,
  markAllMilestonesRead,
  markCharRead,
  mergeSyncedFlavors,
  parseSaveInput,
  persistLocalSave,
  recordDiscovery,
  recordFailedPair,
  toggleBookmark,
  type LocalSaveState,
} from "./state/storage.ts";
import { CanvasBackdropFx, type RippleKind } from "./ui/canvas-fx.ts";
import { renderChronicleModal } from "./ui/chronicle-modal.ts";
import { renderStatsModal } from "./ui/stats-modal.ts";
import {
  computeElementLeafCounts,
  computePlayerLineage,
  loadSavedTreeBoardHeight,
  mountSynthesisTreeWidget,
  type SynthesisEdgeInfo,
  type TreeOrientation,
} from "./ui/synthesis-tree.ts";
import {
  THEME_LABELS,
  applyTheme,
  cycleTheme,
  loadSavedTheme,
} from "./ui/theme.ts";

interface CanvasTile {
  id: number;
  char: string;
  x: number;
  y: number;
  z: number;
  merging: boolean;
  craftedUnread: boolean;
}

const TILE_SIZE = 58;
const MERGE_DISTANCE = 54;
const DEFAULT_SIDEBAR_WIDTH = 316;
const MIN_SIDEBAR_WIDTH = 220;
const MAX_SIDEBAR_WIDTH = 640;
const DEFAULT_SIDEBAR_HEIGHT = 260;
const MIN_SIDEBAR_HEIGHT = 136;
const SIDEBAR_WIDTH_STORAGE_KEY = "tsalongs:sidebar-width:v1";
const SIDEBAR_HEIGHT_STORAGE_KEY = "tsalongs:sidebar-height:v1";
const MOBILE_VIEWPORT_MQ = "(max-width: 768px)";
const LONG_PRESS_MS = 420;
const DOUBLE_TAP_MS = 320;
const SORT_MODE_STORAGE_KEY = "tsalongs:sort-mode:v1";
const STATS_VIEW_STORAGE_KEY = "tsalongs:stats-view:v1";

function isMobileViewport(): boolean {
  return typeof window !== "undefined" && window.matchMedia(MOBILE_VIEWPORT_MQ).matches;
}

const turnstileProvider = TURNSTILE_SITE_KEY
  ? new TurnstileTokenProvider(TURNSTILE_SITE_KEY)
  : null;

const api = new TsalongsApiClient({
  baseUrl: API_BASE_URL,
  getTurnstileToken: turnstileProvider
    ? () => turnstileProvider.getToken()
    : undefined,
});
let save: LocalSaveState = loadLocalSave();
let pinyinDict: PinyinDict = new Map();
let globalStats: StatsResponse | null = null;
let connectionState: "connecting" | "online" | "capped" | "offline" = "connecting";

let nextTileId = 1;
let topZ = 10;
let canvasTiles: CanvasTile[] = [];
let backdropFx: CanvasBackdropFx | null = null;
let filterMode: "all" | "first" | "bookmark" = "all";
let statsView: "world" | "personal" =
  localStorage.getItem(STATS_VIEW_STORAGE_KEY) === "personal" ? "personal" : "world";
const savedSortRaw = localStorage.getItem(SORT_MODE_STORAGE_KEY) ?? "latest";
let sortMode: CharSortMode = isCharSortMode(savedSortRaw) ? savedSortRaw : "latest";
let searchQuery = "";
let toastTimer: number | null = null;
let milestoneQueue: ChronicleMilestoneDef[] = [];
let milestoneBannerActive = false;
let milestoneBannerTimer: number | null = null;
let milestoneCurrentId: string | null = null;
let adminVisible =
  window.location.hostname === "127.0.0.1" ||
  window.location.hostname === "localhost" ||
  Boolean(sessionStorage.getItem("tsalongs:admin:key"));
let brandRightClickCount = 0;
let brandRightClickTimer: number | null = null;
let activeDetailChar: string | null = null;
let detailHistory: string[] = [];
let detailHistoryIndex = -1;
let detailTreeOpen = false;
let detailFullscreen = false;
let detailTreeOrientation: TreeOrientation = "h";
let detailTreeExpandDup = false;
let detailTreeLinkDup = false;
let detailTreeBoardHeight = loadSavedTreeBoardHeight(
  typeof window !== "undefined"
    ? Math.min(520, Math.max(400, Math.round(window.innerHeight * 0.54)))
    : 480
);

applyTheme(loadSavedTheme(), false);

function openAdminPage(params?: { char?: string; a?: string; b?: string }): void {
  const qs = new URLSearchParams();
  if (params?.a && params?.b) {
    qs.set("a", params.a);
    qs.set("b", params.b);
  } else if (params?.char) {
    qs.set("char", params.char);
  }
  const suffix = qs.toString() ? `?${qs.toString()}` : "";
  window.open(`./admin.html${suffix}`, "_blank", "noopener");
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function showToast(
  title: string,
  sub = "",
  badge?: { text: string; kind: "first" | "new" }
): void {
  const el = document.querySelector<HTMLDivElement>("#toast");
  if (!el) return;
  const badgeHtml = badge
    ? `<span class="toast-badge${badge.kind === "new" ? " is-new" : ""}">${escapeHtml(badge.text)}</span>`
    : "";
  el.innerHTML = `
    <div class="toast-head">${badgeHtml}<span>${escapeHtml(title)}</span></div>
    ${sub ? `<div class="toast-sub">${escapeHtml(sub)}</div>` : ""}
  `;
  el.classList.add("is-visible");
  if (toastTimer !== null) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    el.classList.remove("is-visible");
  }, 3600);
}

function updateChronicleButtonDot(): void {
  const btn = document.querySelector<HTMLButtonElement>("#chronicle-btn");
  btn?.classList.toggle("is-unread", save.unreadMilestones.length > 0);
}

function clearMilestoneBannerQueue(): void {
  milestoneQueue = [];
  milestoneBannerActive = false;
  milestoneCurrentId = null;
  if (milestoneBannerTimer !== null) {
    window.clearTimeout(milestoneBannerTimer);
    milestoneBannerTimer = null;
  }
  const el = document.querySelector<HTMLDivElement>("#milestone-banner");
  if (el) el.className = "milestone-banner";
}

function pumpMilestoneBannerQueue(): void {
  if (milestoneBannerActive) return;
  const next = milestoneQueue.shift();
  if (!next) return;
  const el = document.querySelector<HTMLDivElement>("#milestone-banner");
  if (!el) return;

  milestoneBannerActive = true;
  milestoneCurrentId = next.id;
  const volTitle = CHRONICLE_VOLUME_BY_ID.get(next.volume)?.title ?? "";
  el.className = `milestone-banner is-vol-${next.volume}`;
  el.innerHTML = `
    <div class="milestone-banner-seal">${escapeHtml(next.glyph)}</div>
    <div class="milestone-banner-text">
      <div class="milestone-banner-kicker">纪略达成 · ${escapeHtml(volTitle)}</div>
      <div class="milestone-banner-title">${escapeHtml(next.title)}</div>
      <div class="milestone-banner-desc">${escapeHtml(next.description)}</div>
    </div>
  `;
  void el.offsetWidth;
  el.classList.add("is-visible");

  milestoneBannerTimer = window.setTimeout(() => {
    el.classList.remove("is-visible");
    milestoneBannerTimer = window.setTimeout(() => {
      milestoneBannerActive = false;
      milestoneCurrentId = null;
      milestoneBannerTimer = null;
      pumpMilestoneBannerQueue();
    }, 340);
  }, 3200);
}

function enqueueMilestoneBanners(items: ChronicleMilestoneDef[]): void {
  if (items.length === 0) return;
  milestoneQueue.push(...items);
  pumpMilestoneBannerQueue();
}

function checkAndHandleMilestones(options: {
  silent: boolean;
  ripplePos?: { x: number; y: number };
}): boolean {
  const synced = syncMilestones(save);
  if (synced.changed) {
    save = synced.state;
    persistLocalSave(save);
  }
  updateChronicleButtonDot();

  if (!options.silent && synced.newlyUnlocked.length > 0) {
    enqueueMilestoneBanners(synced.newlyUnlocked);
    if (options.ripplePos) {
      spawnCraftRipple(options.ripplePos.x, options.ripplePos.y, "milestone");
    }
    return true;
  }
  return false;
}

function openChronicleModal(focusId?: string): void {
  const modal = document.querySelector<HTMLDivElement>("#chronicle-modal");
  const headerMeta = document.querySelector<HTMLDivElement>("#chronicle-header-meta");
  const body = document.querySelector<HTMLDivElement>("#chronicle-body");
  if (!modal || !headerMeta || !body) return;

  // Render first with current unread badges visible, then clear unread state
  const snapshotForRender = save;
  if (save.unreadMilestones.length > 0) {
    save = markAllMilestonesRead(save);
    persistLocalSave(save);
    updateChronicleButtonDot();
  }

  renderChronicleModal(headerMeta, body, {
    save: snapshotForRender,
    initialFocusId: focusId,
    onOpenChar: (ch) => {
      if (save.discovered.includes(ch)) {
        modal.classList.remove("is-open");
        openCharDetail(ch);
      }
    },
  });

  modal.classList.add("is-open");
}

function formatHeaderStatsText(): string {
  if (statsView === "personal") {
    return `个人 ${save.discovered.length} / ${TONGYONG_TOTAL_COUNT}`;
  }
  if (globalStats) {
    return globalStats.dailyCapReached
      ? `世界 ${globalStats.totalDiscovered}（今日炉歇）`
      : `世界 ${globalStats.totalDiscovered} / ${globalStats.totalPool}`;
  }
  return connectionState === "offline" ? "世界 未连线" : "世界 连线中…";
}

function updateHeaderStats(animateRoll = false): void {
  const rollerEl = document.querySelector<HTMLSpanElement>("#stats-roller");
  const dotEl = document.querySelector<HTMLSpanElement>("#status-dot");
  const nextText = formatHeaderStatsText();

  if (rollerEl) {
    const prevEl = rollerEl.querySelector<HTMLSpanElement>(".stats-item:not(.is-roll-out)");
    if (animateRoll && prevEl && prevEl.textContent !== nextText) {
      prevEl.classList.remove("is-roll-in");
      prevEl.classList.add("is-roll-out");
      const nextEl = document.createElement("span");
      nextEl.className = "stats-item is-roll-in";
      nextEl.textContent = nextText;
      rollerEl.appendChild(nextEl);
      window.setTimeout(() => prevEl.remove(), 240);
    } else if (prevEl) {
      prevEl.textContent = nextText;
    } else {
      rollerEl.innerHTML = `<span class="stats-item">${escapeHtml(nextText)}</span>`;
    }
  }
  if (dotEl) {
    dotEl.className = `status-dot${
      connectionState === "online"
        ? " is-online"
        : connectionState === "capped"
          ? " is-capped"
          : ""
    }`;
  }
}

function renderSidebar(): void {
  const grid = document.querySelector<HTMLDivElement>("#char-grid");
  const countEl = document.querySelector<HTMLSpanElement>("#sidebar-count");
  if (!grid) return;

  const firstSet = new Set(save.firstDiscoveries);
  const bookmarkSet = new Set(save.bookmarks);
  const unreadSet = new Set(save.unreadChars);
  const filtered = save.discovered.filter((ch) => {
    if (filterMode === "first" && !firstSet.has(ch)) return false;
    if (filterMode === "bookmark" && !bookmarkSet.has(ch)) return false;
    return matchesCharQuery(pinyinDict, ch, searchQuery);
  });
  const list = sortDiscoveredChars(filtered, sortMode, pinyinDict);

  grid.innerHTML = list
    .map((ch) => {
      const classes = [
        "char-tile",
        firstSet.has(ch) ? "is-first" : "",
        unreadSet.has(ch) ? "is-unread" : "",
      ]
        .filter(Boolean)
        .join(" ");
      return `
      <div class="${classes}" data-char="${ch}" role="button" tabindex="0">
        <span>${ch}</span>
      </div>`;
    })
    .join("");

  if (countEl) {
    countEl.textContent = `显示 ${list.length} 字 · 始制 ${save.firstDiscoveries.length} 字`;
  }
}

function clampToCanvas(x: number, y: number): { x: number; y: number } {
  const pane = document.querySelector<HTMLElement>("#canvas-pane");
  if (!pane) return { x, y };
  const rect = pane.getBoundingClientRect();
  return {
    x: Math.max(8, Math.min(rect.width - TILE_SIZE - 8, x)),
    y: Math.max(8, Math.min(rect.height - TILE_SIZE - 8, y)),
  };
}

function spawnCanvasTile(
  char: string,
  x?: number,
  y?: number,
  born = false,
  craftedUnread = false
): CanvasTile {
  const pane = document.querySelector<HTMLElement>("#canvas-pane");
  const rect = pane?.getBoundingClientRect();
  const baseX = x ?? ((rect?.width ?? 600) / 2 - TILE_SIZE / 2 + (Math.random() - 0.5) * 140);
  const baseY = y ?? ((rect?.height ?? 420) / 2 - TILE_SIZE / 2 + (Math.random() - 0.5) * 120);
  const pos = clampToCanvas(baseX, baseY);
  const tile: CanvasTile = {
    id: nextTileId++,
    char,
    x: pos.x,
    y: pos.y,
    z: ++topZ,
    merging: false,
    craftedUnread,
  };
  canvasTiles.push(tile);
  renderCanvas(born ? tile.id : undefined);
  return tile;
}

// Canonical Five-Elements generating cycle (五行相生) clockwise on a regular pentagon:
// 木 -> 火 -> 土 -> 金 -> 水 (internal pentagram is the overcoming cycle 五行相克)
const PENTAGON_STARTER_ORDER = ["木", "火", "土", "金", "水"] as const;

function isFreshSave(state: LocalSaveState): boolean {
  return (
    state.discovered.length === STARTER_CHARS.length &&
    Object.keys(state.recipes).length === 0 &&
    state.failedPairs.length === 0
  );
}

function spawnStarterPentagon(): void {
  const pane = document.querySelector<HTMLElement>("#canvas-pane");
  if (!pane) return;
  const rect = pane.getBoundingClientRect();
  const width = rect.width || 600;
  const height = rect.height || 420;
  const cx = width / 2;
  const cy = height / 2;
  const radius = Math.max(76, Math.min(112, Math.round(Math.min(width, height) * 0.28)));

  canvasTiles = [];
  topZ = 10;
  const bornIds: number[] = [];
  for (let i = 0; i < PENTAGON_STARTER_ORDER.length; i += 1) {
    const ch = PENTAGON_STARTER_ORDER[i];
    const rad = ((-90 + i * 72) * Math.PI) / 180;
    const rawX = cx + Math.cos(rad) * radius - TILE_SIZE / 2;
    const rawY = cy + Math.sin(rad) * radius - TILE_SIZE / 2;
    const pos = clampToCanvas(rawX, rawY);
    const tile: CanvasTile = {
      id: nextTileId++,
      char: ch,
      x: pos.x,
      y: pos.y,
      z: ++topZ,
      merging: false,
      craftedUnread: false,
    };
    canvasTiles.push(tile);
    bornIds.push(tile.id);
  }
  renderCanvas();
  for (const id of bornIds) {
    const el = pane.querySelector<HTMLDivElement>(`.canvas-tile[data-id="${id}"]`);
    if (el) {
      el.classList.remove("is-born");
      void el.offsetWidth;
      el.classList.add("is-born");
    }
  }
}

function removeCanvasTile(id: number): void {
  canvasTiles = canvasTiles.filter((t) => t.id !== id);
  if (canvasTiles.length === 0) topZ = 10;
  renderCanvas();
}

function findOverlappingTile(source: CanvasTile): CanvasTile | null {
  let best: CanvasTile | null = null;
  let bestDist = MERGE_DISTANCE;
  for (const other of canvasTiles) {
    if (other.id === source.id || other.merging) continue;
    const dx = other.x - source.x;
    const dy = other.y - source.y;
    const dist = Math.hypot(dx, dy);
    if (dist < bestDist) {
      bestDist = dist;
      best = other;
    }
  }
  return best;
}

function clearDropTargetHighlight(targetId: number | null): void {
  if (targetId === null) return;
  const el = document.querySelector(`.canvas-tile[data-id="${targetId}"]`);
  el?.classList.remove("is-drop-target", "is-drop-target-known");
}

function updateDropTargetHighlight(
  prevTargetId: number | null,
  nextTarget: CanvasTile | null,
  draggedChar: string
): number | null {
  const nextId = nextTarget?.id ?? null;
  if (prevTargetId !== nextId) {
    clearDropTargetHighlight(prevTargetId);
  }
  if (nextTarget && nextId !== null) {
    const el = document.querySelector(`.canvas-tile[data-id="${nextId}"]`);
    const known = hasExploredPair(save, draggedChar, nextTarget.char);
    el?.classList.toggle("is-drop-target", !known);
    el?.classList.toggle("is-drop-target-known", known);
  }
  return nextId;
}

function spawnCraftRipple(x: number, y: number, kind: RippleKind): void {
  backdropFx?.triggerRipple(x + TILE_SIZE / 2, y + TILE_SIZE / 2, kind);
}

function renderCanvas(bornId?: number, shakeIds?: number[]): void {
  const pane = document.querySelector<HTMLElement>("#canvas-pane");
  if (!pane) return;

  const unreadSet = new Set(save.unreadChars);

  const existingEls = new Map<number, HTMLDivElement>();
  pane.querySelectorAll<HTMLDivElement>(".canvas-tile").forEach((el) => {
    existingEls.set(Number(el.dataset.id), el);
  });

  const activeIds = new Set(canvasTiles.map((t) => t.id));
  for (const [id, el] of existingEls) {
    if (!activeIds.has(id)) el.remove();
  }

  for (const tile of canvasTiles) {
    let el = existingEls.get(tile.id);
    if (!el) {
      el = document.createElement("div");
      el.className = "canvas-tile";
      el.dataset.id = String(tile.id);
      el.innerHTML = `<span class="tile-char">${tile.char}</span>`;
      attachCanvasTileEvents(el, tile.id);
      pane.appendChild(el);
    }
    el.style.left = `${tile.x}px`;
    el.style.top = `${tile.y}px`;
    el.style.zIndex = String(tile.z);
    el.classList.toggle("is-merging", tile.merging);
    el.classList.toggle("is-unread", tile.craftedUnread && unreadSet.has(tile.char));
    if (bornId === tile.id) {
      el.classList.remove("is-born");
      void el.offsetWidth;
      el.classList.add("is-born");
    }
    if (shakeIds?.includes(tile.id)) {
      el.classList.remove("is-shake");
      void el.offsetWidth;
      el.classList.add("is-shake");
    }
  }
}

async function executeCraft(
  charA: string,
  charB: string,
  sourceTileIds?: [number, number],
  spawnPos?: { x: number; y: number }
): Promise<void> {
  if (sourceTileIds) {
    for (const id of sourceTileIds) {
      const t = canvasTiles.find((item) => item.id === id);
      if (t) t.merging = true;
    }
    renderCanvas();
  }

  try {
    const res = await api.craft(charA, charB);
    connectionState = "online";
    if (globalStats) {
      globalStats = { ...globalStats, totalDiscovered: res.totalDiscovered };
    }

    if (!res.result) {
      save = recordFailedPair(save, charA, charB);
      persistLocalSave(save);
      let failCenter: { x: number; y: number } | undefined = spawnPos;
      if (sourceTileIds) {
        const [idA, idB] = sourceTileIds;
        const tA = canvasTiles.find((item) => item.id === idA);
        const tB = canvasTiles.find((item) => item.id === idB);
        if (tA && tB && !failCenter) {
          failCenter = { x: (tA.x + tB.x) / 2, y: (tA.y + tB.y) / 2 };
        }
        if (tA) {
          tA.merging = false;
          const p = clampToCanvas(tA.x - 26, tA.y);
          tA.x = p.x;
          tA.y = p.y;
        }
        if (tB) {
          tB.merging = false;
          const p = clampToCanvas(tB.x + 26, tB.y);
          tB.x = p.x;
          tB.y = p.y;
        }
        renderCanvas(undefined, [idA, idB]);
      }
      checkAndHandleMilestones({ silent: false, ripplePos: failCenter });
      showToast(`${charA} + ${charB} → ✕`, "请尝试其他汉字组合");
      updateHeaderStats();
      return;
    }

    const wasNewLocal = !save.discovered.includes(res.result);
    save = recordDiscovery(save, {
      a: res.a,
      b: res.b,
      result: res.result,
      reason: res.reason,
      flavor: res.flavor,
      isFirstDiscovery: res.isFirstDiscovery,
    });
    persistLocalSave(save);

    if (sourceTileIds) {
      canvasTiles = canvasTiles.filter(
        (t) => t.id !== sourceTileIds[0] && t.id !== sourceTileIds[1]
      );
    }
    const spawned = spawnCanvasTile(res.result, spawnPos?.x, spawnPos?.y, true, wasNewLocal);
    const triggeredMilestone = checkAndHandleMilestones({
      silent: false,
      ripplePos: { x: spawned.x, y: spawned.y },
    });
    if (!triggeredMilestone) {
      if (res.isFirstDiscovery) {
        spawnCraftRipple(spawned.x, spawned.y, "origin");
      } else if (wasNewLocal) {
        spawnCraftRipple(spawned.x, spawned.y, "new");
      }
    }
    renderSidebar();
    updateHeaderStats();

    const badge = res.isFirstDiscovery
      ? { text: "始制", kind: "first" as const }
      : wasNewLocal
        ? { text: "新得", kind: "new" as const }
        : undefined;
    showToast(`${charA} + ${charB} → ${res.result}`, res.reason || res.flavor, badge);
  } catch (err) {
    if (sourceTileIds) {
      for (const id of sourceTileIds) {
        const t = canvasTiles.find((item) => item.id === id);
        if (t) t.merging = false;
      }
      renderCanvas(undefined, sourceTileIds);
    }

    if (err instanceof ApiClientError) {
      if (err.code === "DAILY_CAP_REACHED") {
        connectionState = "capped";
        if (globalStats) globalStats = { ...globalStats, dailyCapReached: true };
        updateHeaderStats();
      }
      const craftErrMsg = /insufficient\s*balance/i.test(err.message)
        ? "造字炉火将熄，请通知作者拨炭添薪。"
        : err.message;
      showToast("合成未成功", craftErrMsg);
    } else {
      connectionState = "offline";
      updateHeaderStats();
      showToast("无法连接造字服务", "请确认 Worker 代理已启动或检查网络");
    }
  }
}

function attachCanvasTileEvents(el: HTMLDivElement, tileId: number): void {
  let startX = 0;
  let startY = 0;
  let originX = 0;
  let originY = 0;
  let moved = false;
  let currentDropTargetId: number | null = null;

  el.addEventListener("pointerdown", (e) => {
    if (e.button === 2) return;
    const tile = canvasTiles.find((t) => t.id === tileId);
    if (!tile || tile.merging) return;
    e.preventDefault();
    el.setPointerCapture(e.pointerId);
    startX = e.clientX;
    startY = e.clientY;
    originX = tile.x;
    originY = tile.y;
    moved = false;
    tile.z = ++topZ;
    el.style.zIndex = String(tile.z);
    el.classList.add("is-dragging");
  });

  el.addEventListener("pointermove", (e) => {
    if (!el.classList.contains("is-dragging")) return;
    const tile = canvasTiles.find((t) => t.id === tileId);
    if (!tile) return;
    const dx = e.clientX - startX;
    const dy = e.clientY - startY;
    if (Math.hypot(dx, dy) > 4) moved = true;
    tile.x = originX + dx;
    tile.y = originY + dy;
    el.style.left = `${tile.x}px`;
    el.style.top = `${tile.y}px`;

    const target = findOverlappingTile(tile);
    currentDropTargetId = updateDropTargetHighlight(
      currentDropTargetId,
      target,
      tile.char
    );
  });

  const finishDrag = (e: PointerEvent) => {
    if (!el.classList.contains("is-dragging")) return;
    el.classList.remove("is-dragging");
    clearDropTargetHighlight(currentDropTargetId);
    currentDropTargetId = null;

    const tile = canvasTiles.find((t) => t.id === tileId);
    if (!tile) return;

    const sidebar = document.querySelector<HTMLElement>("#sidebar");
    if (moved && sidebar) {
      const sRect = sidebar.getBoundingClientRect();
      if (
        e.clientX >= sRect.left &&
        e.clientX <= sRect.right &&
        e.clientY >= sRect.top &&
        e.clientY <= sRect.bottom
      ) {
        removeCanvasTile(tileId);
        return;
      }
    }

    const clamped = clampToCanvas(tile.x, tile.y);
    tile.x = clamped.x;
    tile.y = clamped.y;
    el.style.left = `${tile.x}px`;
    el.style.top = `${tile.y}px`;

    if (moved) {
      const target = findOverlappingTile(tile);
      if (target) {
        const midX = (tile.x + target.x) / 2;
        const midY = (tile.y + target.y) / 2;
        void executeCraft(tile.char, target.char, [tile.id, target.id], {
          x: midX,
          y: midY,
        });
      }
    } else {
      spawnCraftRipple(tile.x, tile.y, "tap");
    }
  };

  el.addEventListener("pointerup", finishDrag);
  el.addEventListener("pointercancel", finishDrag);

  el.addEventListener("dblclick", (e) => {
    e.stopPropagation();
    const tile = canvasTiles.find((t) => t.id === tileId);
    if (!tile || tile.merging) return;
    const dup = spawnCanvasTile(tile.char, tile.x + 22, tile.y + 22, true);
    spawnCraftRipple(dup.x, dup.y, "tap");
  });

  el.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    removeCanvasTile(tileId);
  });
}

function syncDetailFullscreenUi(): void {
  const modal = document.querySelector<HTMLDivElement>("#detail-modal");
  const card = modal?.querySelector<HTMLDivElement>(".modal-card-detail");
  const btn = document.querySelector<HTMLButtonElement>("#detail-fullscreen-btn");
  modal?.classList.toggle("is-detail-fullscreen", detailFullscreen);
  card?.classList.toggle("is-fullscreen", detailFullscreen);
  if (btn) {
    btn.classList.toggle("is-active", detailFullscreen);
    btn.title = detailFullscreen ? "退出全屏" : "全屏展开字笺与合成树";
    btn.setAttribute("aria-label", btn.title);
    btn.setAttribute("aria-pressed", detailFullscreen ? "true" : "false");
    btn.innerHTML = detailFullscreen
      ? `<svg width="13" height="13" viewBox="0 0 16 16" aria-hidden="true"><path d="M6 2v4H2M10 2v4h4M6 14v-4H2M10 14v-4h4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="square"/></svg>`
      : `<svg width="13" height="13" viewBox="0 0 16 16" aria-hidden="true"><path d="M2 6V2h4M14 6V2h-4M2 10v4h4M14 10v4h-4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="square"/></svg>`;
  }
}

function resetDetailModalState(): void {
  detailTreeOpen = false;
  detailFullscreen = false;
  detailHistory = [];
  detailHistoryIndex = -1;
  document.querySelector(".modal-card-detail")?.classList.remove("is-tree-open");
  syncDetailFullscreenUi();
}

function renderDetailHeaderNav(): void {
  const nav = document.querySelector<HTMLDivElement>("#detail-nav");
  if (!nav) return;
  if (detailHistory.length <= 1) {
    nav.innerHTML = "";
    return;
  }
  const canBack = detailHistoryIndex > 0;
  const canForward = detailHistoryIndex < detailHistory.length - 1;
  const maxVisible = 8;
  const startIdx = Math.max(0, detailHistory.length - maxVisible);
  const crumbsHtml = detailHistory
    .slice(startIdx)
    .map((ch, offset) => {
      const idx = startIdx + offset;
      const isCurrent = idx === detailHistoryIndex;
      const sep = offset > 0 ? `<span class="detail-crumb-sep">›</span>` : "";
      return `${sep}<button class="detail-crumb-btn${isCurrent ? " is-current" : ""}" type="button" data-history-idx="${idx}" ${isCurrent ? "disabled" : ""}>${escapeHtml(ch)}</button>`;
    })
    .join("");

  nav.innerHTML = `
    <button id="detail-nav-back" class="detail-nav-btn" type="button" title="返回上一字（Alt+←）" ${canBack ? "" : "disabled"}>←</button>
    <button id="detail-nav-forward" class="detail-nav-btn" type="button" title="前进下一字（Alt+→）" ${canForward ? "" : "disabled"}>→</button>
    <div class="detail-crumbs" aria-label="浏览记录">${startIdx > 0 ? '<span class="detail-crumb-sep">…</span>' : ""}${crumbsHtml}</div>
  `;

  nav.querySelector<HTMLButtonElement>("#detail-nav-back")?.addEventListener("click", () => {
    navigateDetailHistory(detailHistoryIndex - 1);
  });
  nav.querySelector<HTMLButtonElement>("#detail-nav-forward")?.addEventListener("click", () => {
    navigateDetailHistory(detailHistoryIndex + 1);
  });
  nav.querySelectorAll<HTMLButtonElement>("[data-history-idx]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const idx = Number(btn.dataset.historyIdx);
      if (Number.isInteger(idx)) navigateDetailHistory(idx);
    });
  });
}

function navigateDetailHistory(targetIndex: number): void {
  if (targetIndex < 0 || targetIndex >= detailHistory.length || targetIndex === detailHistoryIndex) {
    return;
  }
  const ch = detailHistory[targetIndex];
  openCharDetail(ch, {
    preserveTreeOpen: detailTreeOpen,
    historyMode: "jump",
    jumpIndex: targetIndex,
  });
}

const ELEMENT_CLASS_MAP: Record<string, string> = {
  金: "metal",
  木: "wood",
  水: "water",
  火: "fire",
  土: "earth",
};

function formatBigIntCompact(n: bigint): string {
  if (n < 100_000n) return Number(n).toLocaleString("zh-CN");
  if (n < 100_000_000n) {
    const val = Number((n * 10n) / 10_000n) / 10;
    return `${val.toFixed(1).replace(/\.0$/, "")}万`;
  }
  if (n < 1_000_000_000_000n) {
    const val = Number((n * 100n) / 100_000_000n) / 100;
    return `${val.toFixed(2).replace(/\.?0+$/, "")}亿`;
  }
  const s = n.toString();
  const exp = s.length - 1;
  const lead = s.slice(0, 1);
  const frac = s.slice(1, 3);
  return `${lead}.${frac}e${exp}`;
}

function renderElementPieSection(
  char: string,
  edgeMap: Map<string, SynthesisEdgeInfo>
): string {
  const comp = computeElementLeafCounts(char, edgeMap);
  if (comp.total <= 0n) return "";

  const cx = 54;
  const cy = 54;
  const r = 46;
  const nonZero = comp.shares.filter((s) => s.count > 0n);

  let slicesSvg = "";
  if (nonZero.length === 1) {
    const only = nonZero[0];
    const key = ELEMENT_CLASS_MAP[only.char] ?? "metal";
    slicesSvg = `<circle class="detail-el-slice is-el-${key}" cx="${cx}" cy="${cy}" r="${r}"><title>${only.char}：${only.count.toString()}（100%）</title></circle>`;
  } else {
    let angle = -Math.PI / 2;
    slicesSvg = nonZero
      .map((s) => {
        const sweep = s.ratio * Math.PI * 2;
        const nextAngle = angle + sweep;
        const x1 = cx + r * Math.cos(angle);
        const y1 = cy + r * Math.sin(angle);
        const x2 = cx + r * Math.cos(nextAngle);
        const y2 = cy + r * Math.sin(nextAngle);
        const largeArc = sweep > Math.PI ? 1 : 0;
        const key = ELEMENT_CLASS_MAP[s.char] ?? "metal";
        const pct = (s.ratio * 100).toFixed(1);
        angle = nextAngle;
        return `<path class="detail-el-slice is-el-${key}" d="M${cx},${cy} L${x1.toFixed(2)},${y1.toFixed(2)} A${r},${r} 0 ${largeArc},1 ${x2.toFixed(2)},${y2.toFixed(2)} Z"><title>${s.char}：${s.count.toString()}（${pct}%）</title></path>`;
      })
      .join("");
  }

  const legendRows = comp.shares
    .map((s) => {
      const key = ELEMENT_CLASS_MAP[s.char] ?? "metal";
      const pct = (s.ratio * 100).toFixed(1);
      const compactCount = formatBigIntCompact(s.count);
      const exactStr = s.count.toString();
      const zeroClass = s.count === 0n ? " is-zero" : "";
      return `
        <div class="detail-el-row${zeroClass}" title="${s.char}：${exactStr} 叶（${pct}%）">
          <span class="detail-el-swatch is-el-${key}"></span>
          <span class="detail-el-name">${s.char}</span>
          <span class="detail-el-count">${compactCount}</span>
          <span class="detail-el-pct">${pct}%</span>
        </div>
      `;
    })
    .join("");

  const totalCompact = formatBigIntCompact(comp.total);
  return `
    <section class="detail-element-panel" aria-label="五行占比">
      <div class="detail-element-head">
        <span class="detail-section-title">五行占比</span>
        <span class="detail-section-sub" title="完全展开重复节点后的五行叶子总数：${comp.total.toString()}">共 ${totalCompact} 叶</span>
      </div>
      <div class="detail-element-body">
        <svg class="detail-el-pie" viewBox="0 0 108 108" width="104" height="104" role="img" aria-label="${escapeHtml(char)} 五行叶子占比饼图">
          ${slicesSvg}
        </svg>
        <div class="detail-el-legend">${legendRows}</div>
      </div>
    </section>
  `;
}

function openCharDetail(
  char: string,
  options?: {
    preserveTreeOpen?: boolean;
    historyMode?: "reset" | "push" | "jump" | "refresh";
    jumpIndex?: number;
  }
): void {
  const modal = document.querySelector<HTMLDivElement>("#detail-modal");
  const modalCard = modal?.querySelector<HTMLDivElement>(".modal-card-detail");
  const body = document.querySelector<HTMLDivElement>("#detail-body");
  if (!modal || !modalCard || !body) return;

  const historyMode = options?.historyMode ?? "reset";
  if (historyMode === "reset") {
    detailHistory = [char];
    detailHistoryIndex = 0;
  } else if (historyMode === "push") {
    if (detailHistory[detailHistoryIndex] !== char) {
      detailHistory = detailHistory.slice(0, detailHistoryIndex + 1);
      detailHistory.push(char);
      if (detailHistory.length > 24) {
        detailHistory = detailHistory.slice(detailHistory.length - 24);
      }
      detailHistoryIndex = detailHistory.length - 1;
    }
  } else if (historyMode === "jump" && typeof options?.jumpIndex === "number") {
    detailHistoryIndex = Math.max(0, Math.min(detailHistory.length - 1, options.jumpIndex));
  }

  if (save.unreadChars.includes(char)) {
    save = markCharRead(save, char);
    persistLocalSave(save);
    for (const tile of canvasTiles) {
      if (tile.char === char) tile.craftedUnread = false;
    }
    renderSidebar();
    renderCanvas();
  }

  activeDetailChar = char;
  const meta = pinyinDict.get(char);
  const level = meta?.level ?? getCharLevel(char);
  const levelClass = level === 1 ? "is-level-1" : level === 2 ? "is-level-2" : "is-level-3";
  const levelText = level === 1 ? "一级" : level === 2 ? "二级" : "三级";
  const tyIndex = getTongyongIndex(char);
  const tyNumber = tyIndex <= TONGYONG_TOTAL_COUNT ? String(tyIndex).padStart(4, "0") : "—";
  const codePointHex = (char.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0");
  const isStarter = (STARTER_CHARS as readonly string[]).includes(char);
  const isFirst = save.firstDiscoveries.includes(char);
  const flavor = save.flavors[char] || "";
  const recipes = getRecipesForChar(save, char);
  const lineage = computePlayerLineage(char, save.recipes);
  const personalOrder = save.discovered.indexOf(char);
  const canExpandTree = !isStarter && lineage.reachable;
  detailTreeOpen = Boolean(options?.preserveTreeOpen) && canExpandTree ? detailTreeOpen : false;

  renderDetailHeaderNav();

  const depthBadge = isStarter
    ? `<span class="detail-pill is-depth">第 0 层 · 五行本元</span>`
    : lineage.reachable
      ? `<span class="detail-pill is-depth">个人第 ${lineage.depth} 层</span>`
      : `<span class="detail-pill">待溯源</span>`;

  const recipesHtml =
    recipes.length > 0
      ? recipes
          .map(
            (r) => `
          <div class="recipe-row">
            <div class="recipe-row-head">
              <div class="recipe-expr">
                <button class="recipe-char-link" type="button" data-detail-jump="${escapeHtml(r.a)}">${escapeHtml(r.a)}</button>
                <span>+</span>
                <button class="recipe-char-link" type="button" data-detail-jump="${escapeHtml(r.b)}">${escapeHtml(r.b)}</button>
                <span>→</span>
                <span>${escapeHtml(r.result)}</span>
              </div>
              ${adminVisible ? `<button class="recipe-edit-btn" type="button" data-edit-a="${r.a}" data-edit-b="${r.b}">改</button>` : ""}
            </div>
            ${r.reason ? `<div class="recipe-reason">${escapeHtml(r.reason)}</div>` : ""}
          </div>`
          )
          .join("")
      : `<div class="detail-empty-note">${isStarter ? "初始五行本元，造化万物之始。" : "暂无本地合成配方记录。"}</div>`;

  const treeSectionSub = isStarter
    ? "五行本元"
    : lineage.reachable
      ? `最短 ${lineage.stepsCount} 步`
      : "本地配方链未连通至五行";

  modalCard.classList.toggle("is-tree-open", detailTreeOpen);
  syncDetailFullscreenUi();

  body.innerHTML = `
    <div id="detail-layout" class="detail-layout${detailTreeOpen ? " is-tree-open" : ""}">
      <div class="detail-main-col">
        <section class="detail-banner">
          <button
            id="detail-seal-copy"
            class="detail-seal${isFirst ? " is-first" : ""}"
            type="button"
            title="点击复制「${escapeHtml(char)}」"
            aria-label="点击复制汉字 ${escapeHtml(char)}"
          >
            <span class="detail-seal-glyph">${escapeHtml(char)}</span>
            ${isFirst ? '<span class="detail-seal-stamp">始制</span>' : ""}
            <span class="detail-seal-copied" aria-hidden="true">已复制</span>
          </button>
          <div class="detail-info">
            <div class="detail-head-row">
              <span class="detail-pinyin">${escapeHtml(meta?.marked || "—")}</span>
              <div class="detail-badges">
                <span class="detail-pill is-index">#${tyNumber}</span>
                <span class="detail-pill ${levelClass}">${levelText}</span>
                ${depthBadge}
                <button
                  id="detail-bookmark-btn"
                  class="detail-bookmark-btn${save.bookmarks.includes(char) ? " is-bookmarked" : ""}"
                  type="button"
                  title="${save.bookmarks.includes(char) ? "取消书签" : "收藏书签"}"
                  aria-label="${save.bookmarks.includes(char) ? "取消书签" : "收藏书签"}"
                  aria-pressed="${save.bookmarks.includes(char) ? "true" : "false"}"
                >
                  <svg width="13" height="13" viewBox="0 0 16 16" aria-hidden="true">
                    <path d="M3.5 2h9v12L8 10.8 3.5 14V2Z" />
                  </svg>
                </button>
                ${adminVisible ? `<button class="recipe-edit-btn" type="button" data-admin-char="${char}">后台查树</button>` : ""}
              </div>
            </div>
            <div class="detail-flavor-box">
              ${
                flavor
                  ? `<span class="detail-flavor-text">「${escapeHtml(flavor)}」</span>`
                  : `<span class="detail-flavor-empty">暂未题辞</span>`
              }
            </div>
          </div>
        </section>

        <button
          id="detail-tree-toggle"
          class="detail-tree-toggle${detailTreeOpen ? " is-active" : ""}"
          type="button"
          aria-expanded="${detailTreeOpen ? "true" : "false"}"
          ${canExpandTree ? "" : "disabled"}
        >
          <span class="detail-tree-toggle-main">
            <span class="detail-section-title">合成详情</span>
            <span class="detail-section-sub">${escapeHtml(treeSectionSub)}</span>
          </span>
          ${
            canExpandTree
              ? `<span id="detail-tree-toggle-action" class="detail-tree-toggle-action">${detailTreeOpen ? "收起 ◂" : "展开 ▸"}</span>`
              : ""
          }
        </button>

        ${canExpandTree ? renderElementPieSection(char, lineage.edgeMap) : ""}

        <section class="detail-section detail-recipes-section">
          <div class="detail-section-head">
            <span class="detail-section-title">本地合成记录</span>
            <span class="detail-section-sub">共 ${recipes.length} 条</span>
          </div>
          <div class="detail-recipes">${recipesHtml}</div>
        </section>

        <footer class="detail-footer">
          <span>Unicode U+${codePointHex}</span>
          <span>${personalOrder >= 0 ? `创制 #${personalOrder + 1}` : "尚未收录"}</span>
        </footer>
      </div>

      <aside class="detail-tree-pane" aria-label="个人合成树">
        <div class="detail-tree-pane-head">
          <span class="detail-section-title">个人合成树</span>
          <div class="detail-tree-pane-meta">
            <span class="detail-section-sub">${escapeHtml(treeSectionSub)}</span>
            <button id="detail-tree-collapse" class="recipe-edit-btn" type="button">收起</button>
          </div>
        </div>
        <div id="detail-tree-host"></div>
      </aside>
    </div>
  `;

  let treeMounted = false;
  const ensureTreeMounted = () => {
    if (!canExpandTree || treeMounted) return;
    const treeHost = body.querySelector<HTMLDivElement>("#detail-tree-host");
    if (!treeHost) return;
    treeMounted = true;
    mountSynthesisTreeWidget(treeHost, {
      targetChar: char,
      edgeMap: lineage.edgeMap,
      orientation: detailTreeOrientation,
      expandDuplicates: detailTreeExpandDup,
      linkDuplicates: detailTreeLinkDup,
      boardHeight: detailTreeBoardHeight,
      showSourceLegend: false,
      onOrientationChange: (o) => {
        detailTreeOrientation = o;
      },
      onExpandDuplicatesChange: (v) => {
        detailTreeExpandDup = v;
      },
      onLinkDuplicatesChange: (v) => {
        detailTreeLinkDup = v;
      },
      onBoardHeightChange: (h) => {
        detailTreeBoardHeight = h;
      },
      onDrillChar: (nextChar) => {
        if (save.discovered.includes(nextChar)) {
          openCharDetail(nextChar, { preserveTreeOpen: true, historyMode: "push" });
        }
      },
      onNotice: (msg) => showToast(msg),
    });
  };

  const setTreeOpen = (open: boolean) => {
    if (!canExpandTree) return;
    detailTreeOpen = open;
    modalCard.classList.toggle("is-tree-open", open);
    body.querySelector("#detail-layout")?.classList.toggle("is-tree-open", open);
    const toggleBtn = body.querySelector<HTMLButtonElement>("#detail-tree-toggle");
    toggleBtn?.classList.toggle("is-active", open);
    toggleBtn?.setAttribute("aria-expanded", open ? "true" : "false");
    const actionLabel = body.querySelector<HTMLSpanElement>("#detail-tree-toggle-action");
    if (actionLabel) actionLabel.textContent = open ? "收起 ◂" : "展开 ▸";
    if (open) ensureTreeMounted();
  };

  if (detailTreeOpen) {
    ensureTreeMounted();
  }

  const sealCopyBtn = body.querySelector<HTMLButtonElement>("#detail-seal-copy");
  let sealCopyTimer: number | null = null;
  sealCopyBtn?.addEventListener("click", async () => {
    let copied = false;
    try {
      await navigator.clipboard.writeText(char);
      copied = true;
    } catch {
      const ta = document.createElement("textarea");
      ta.value = char;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      try {
        copied = document.execCommand("copy");
      } catch {
        copied = false;
      }
      ta.remove();
    }
    if (copied) {
      sealCopyBtn.classList.add("is-copied");
      if (sealCopyTimer !== null) window.clearTimeout(sealCopyTimer);
      sealCopyTimer = window.setTimeout(() => {
        sealCopyBtn.classList.remove("is-copied");
        sealCopyTimer = null;
      }, 1100);
      showToast(`已复制「${char}」`);
    } else {
      showToast("复制失败", "请手动选中复制");
    }
  });

  body.querySelector<HTMLButtonElement>("#detail-bookmark-btn")?.addEventListener("click", (ev) => {
    const btn = ev.currentTarget as HTMLButtonElement;
    save = toggleBookmark(save, char);
    persistLocalSave(save);
    const active = save.bookmarks.includes(char);
    btn.classList.toggle("is-bookmarked", active);
    btn.setAttribute("aria-pressed", active ? "true" : "false");
    btn.title = active ? "取消书签" : "收藏书签";
    btn.setAttribute("aria-label", btn.title);
    renderSidebar();
  });

  body.querySelector<HTMLButtonElement>("#detail-tree-toggle")?.addEventListener("click", () => {
    setTreeOpen(!detailTreeOpen);
  });

  body.querySelector<HTMLButtonElement>("#detail-tree-collapse")?.addEventListener("click", () => {
    setTreeOpen(false);
  });

  body.querySelectorAll<HTMLButtonElement>("[data-detail-jump]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const next = btn.dataset.detailJump;
      if (next && save.discovered.includes(next)) {
        openCharDetail(next, { preserveTreeOpen: detailTreeOpen, historyMode: "push" });
      }
    });
  });

  body.querySelectorAll<HTMLButtonElement>("[data-edit-a]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const a = btn.dataset.editA;
      const b = btn.dataset.editB;
      resetDetailModalState();
      modal.classList.remove("is-open");
      if (a && b) openAdminPage({ a, b });
    });
  });

  body.querySelector<HTMLButtonElement>("[data-admin-char]")?.addEventListener("click", (ev) => {
    const targetChar = (ev.currentTarget as HTMLButtonElement).dataset.adminChar;
    resetDetailModalState();
    modal.classList.remove("is-open");
    if (targetChar) openAdminPage({ char: targetChar });
  });

  modal.classList.add("is-open");
}

function openSaveModal(): void {
  const modal = document.querySelector<HTMLDivElement>("#save-modal");
  const area = document.querySelector<HTMLTextAreaElement>("#save-json-area");
  if (!modal || !area) return;
  area.value = exportSaveCode(save);
  modal.classList.add("is-open");
}

function openStatsModal(): void {
  const modal = document.querySelector<HTMLDivElement>("#stats-modal");
  const body = document.querySelector<HTMLDivElement>("#stats-body");
  if (!modal || !body) return;
  renderStatsModal(body, {
    save,
    globalStats,
    onOpenChar: (ch) => {
      if (save.discovered.includes(ch)) {
        modal.classList.remove("is-open");
        openCharDetail(ch);
      }
    },
  });
  modal.classList.add("is-open");
}

function attachSidebarInteractions(): void {
  const grid = document.querySelector<HTMLDivElement>("#char-grid");
  const pane = document.querySelector<HTMLElement>("#canvas-pane");
  if (!grid || !pane) return;

  let suppressContextMenuUntil = 0;
  let lastMobileTap: { char: string; time: number; tileId: number } | null = null;

  grid.addEventListener("contextmenu", (e) => {
    const target = e.target as HTMLElement;
    const tileEl = target.closest<HTMLElement>(".char-tile");
    const ch = tileEl?.dataset.char;
    if (!ch) return;
    e.preventDefault();
    if (Date.now() < suppressContextMenuUntil) return;
    openCharDetail(ch);
  });

  grid.addEventListener("pointerdown", (e) => {
    if (e.button === 2) return;
    const target = e.target as HTMLElement;
    const tileEl = target.closest<HTMLElement>(".char-tile");
    const ch = tileEl?.dataset.char;
    if (!tileEl || !ch) return;

    const pointerId = e.pointerId;
    const isTouch = e.pointerType !== "mouse";
    const mobileDetailMode = isTouch || isMobileViewport();
    const startX = e.clientX;
    const startY = e.clientY;
    let moved = false;
    let longPressFired = false;
    let longPressTimer: number | null = null;
    let spawned: CanvasTile | null = null;
    let sidebarDropTargetId: number | null = null;

    const clearLongPress = () => {
      if (longPressTimer !== null) {
        window.clearTimeout(longPressTimer);
        longPressTimer = null;
      }
    };

    const cleanupListeners = () => {
      clearLongPress();
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
    };

    if (mobileDetailMode) {
      longPressTimer = window.setTimeout(() => {
        longPressTimer = null;
        if (moved || spawned) return;
        longPressFired = true;
        suppressContextMenuUntil = Date.now() + 700;
        lastMobileTap = null;
        cleanupListeners();
        openCharDetail(ch);
      }, LONG_PRESS_MS);
    }

    const onMove = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      if (Math.hypot(ev.clientX - startX, ev.clientY - startY) > 8) {
        moved = true;
        clearLongPress();
      }
      // On touch devices let vertical pan scroll the grid smoothly instead of dragging tiles out
      if (isTouch) return;

      if (!spawned && moved) {
        const rect = pane.getBoundingClientRect();
        spawned = spawnCanvasTile(
          ch,
          ev.clientX - rect.left - TILE_SIZE / 2,
          ev.clientY - rect.top - TILE_SIZE / 2
        );
      }
      if (spawned) {
        const rect = pane.getBoundingClientRect();
        spawned.x = ev.clientX - rect.left - TILE_SIZE / 2;
        spawned.y = ev.clientY - rect.top - TILE_SIZE / 2;
        const dom = pane.querySelector<HTMLDivElement>(`.canvas-tile[data-id="${spawned.id}"]`);
        if (dom) {
          dom.style.left = `${spawned.x}px`;
          dom.style.top = `${spawned.y}px`;
          dom.classList.add("is-dragging");
        }
        const overlap = findOverlappingTile(spawned);
        sidebarDropTargetId = updateDropTargetHighlight(
          sidebarDropTargetId,
          overlap,
          spawned.char
        );
      }
    };

    const onCancel = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      cleanupListeners();
      clearDropTargetHighlight(sidebarDropTargetId);
      sidebarDropTargetId = null;
      if (spawned) {
        removeCanvasTile(spawned.id);
        spawned = null;
      }
    };

    const onUp = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      cleanupListeners();
      clearDropTargetHighlight(sidebarDropTargetId);
      sidebarDropTargetId = null;

      if (longPressFired) return;
      if (isTouch && moved) return;

      if (!spawned) {
        const now = Date.now();
        if (
          mobileDetailMode &&
          lastMobileTap &&
          lastMobileTap.char === ch &&
          now - lastMobileTap.time <= DOUBLE_TAP_MS
        ) {
          removeCanvasTile(lastMobileTap.tileId);
          lastMobileTap = null;
          openCharDetail(ch);
          return;
        }
        const created = spawnCanvasTile(ch, undefined, undefined, true);
        spawnCraftRipple(created.x, created.y, "tap");
        lastMobileTap = mobileDetailMode
          ? { char: ch, time: now, tileId: created.id }
          : null;
        return;
      }

      lastMobileTap = null;
      const dom = pane.querySelector<HTMLDivElement>(`.canvas-tile[data-id="${spawned.id}"]`);
      dom?.classList.remove("is-dragging");

      const rect = pane.getBoundingClientRect();
      if (ev.clientX > rect.right || ev.clientY > rect.bottom) {
        removeCanvasTile(spawned.id);
        return;
      }

      const clamped = clampToCanvas(spawned.x, spawned.y);
      spawned.x = clamped.x;
      spawned.y = clamped.y;
      renderCanvas();

      const overlap = findOverlappingTile(spawned);
      if (overlap) {
        void executeCraft(spawned.char, overlap.char, [spawned.id, overlap.id], {
          x: (spawned.x + overlap.x) / 2,
          y: (spawned.y + overlap.y) / 2,
        });
      }
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
  });
}

async function syncLatestFlavorsFromServer(chars: string[]): Promise<void> {
  if (chars.length === 0) return;
  try {
    const serverFlavors = await api.syncFlavors(chars);
    const merged = mergeSyncedFlavors(save, serverFlavors);
    if (merged.changed) {
      save = merged.state;
      persistLocalSave(save);
      const detailOpen = document.querySelector("#detail-modal")?.classList.contains("is-open");
      if (detailOpen && activeDetailChar) {
        openCharDetail(activeDetailChar, {
          preserveTreeOpen: detailTreeOpen,
          historyMode: "refresh",
        });
      }
    }
  } catch {
    // Silent best-effort flavor refresh
  }
}

async function bootstrapBackend(): Promise<void> {
  try {
    const stats = await api.getStats();
    globalStats = stats;
    connectionState = stats.dailyCapReached ? "capped" : "online";
    if (stats.starterFlavors) {
      const mergedStarter = mergeSyncedFlavors(save, stats.starterFlavors);
      if (mergedStarter.changed) {
        save = mergedStarter.state;
        persistLocalSave(save);
      }
    }
    // Pre-warm session token & refresh latest flavors for all locally discovered chars
    void api.ensureSession().catch(() => {});
    void syncLatestFlavorsFromServer(save.discovered);
  } catch {
    connectionState = "offline";
  }
  updateHeaderStats();
}

function mountApp(): void {
  const root = document.querySelector<HTMLDivElement>("#app");
  if (!root) return;

  root.innerHTML = `
    <div class="shell">
      <header class="topbar">
        <div id="brand-trigger" class="brand" style="cursor:pointer" title="单击切换主题（浅色 / 深色 / 高对比度）">
          <span class="brand-zh">沮诵</span>
          <span class="brand-en">TSALONGS</span>
        </div>
        <div class="topbar-right">
          <button id="stats-toggle" class="status-pill" type="button" title="点击切换世界/个人统计">
            <span id="status-dot" class="status-dot"></span>
            <span id="stats-roller" class="stats-roller"><span class="stats-item">世界 连线中…</span></span>
          </button>
          <button id="admin-btn" class="top-btn" type="button" style="${adminVisible ? "" : "display:none"}">后台</button>
          <button id="chronicle-btn" class="top-btn top-btn-chronicle" type="button">纪略</button>
          <button id="clear-canvas-btn" class="top-btn" type="button">清空</button>
          <button id="save-btn" class="top-btn" type="button">存档</button>
        </div>
      </header>

      <main id="workspace" class="workspace">
        <section id="canvas-pane" class="canvas-pane" aria-label="造字画布">
          <canvas id="canvas-fx" class="canvas-fx" aria-hidden="true"></canvas>
          <div id="toast" class="toast" role="status" aria-live="polite"></div>
        </section>

        <div id="sidebar-splitter" class="splitter" role="separator" aria-orientation="vertical" title="拖动调节字库大小，双击复位"></div>

        <aside id="sidebar" class="sidebar" aria-label="字库">
          <div class="sidebar-head">
            <input
              id="char-search"
              class="search-input"
              type="search"
              placeholder="检索汉字或拼音…"
              autocomplete="off"
            />
            <div class="filter-row">
              <div class="filter-tabs">
                <button id="filter-all" class="filter-btn is-active" type="button">全部</button>
                <button id="filter-first" class="filter-btn" type="button">始制</button>
                <button id="filter-bookmark" class="filter-btn" type="button">书签</button>
              </div>
              <select id="sort-select" class="sort-select" aria-label="排序方式">
                ${CHAR_SORT_OPTIONS.map(
                  (opt) =>
                    `<option value="${opt.value}"${opt.value === sortMode ? " selected" : ""}>${opt.label}</option>`
                ).join("")}
              </select>
            </div>
          </div>
          <div id="char-grid" class="char-grid"></div>
          <div class="sidebar-foot">
            <span id="sidebar-count"></span>
            <button id="stats-panel-btn" class="sidebar-foot-btn" type="button" title="查看个人造字统计">统计</button>
          </div>
        </aside>
      </main>
    </div>

    <div id="turnstile-host" class="turnstile-host" aria-label="人机验证"></div>

    <div id="milestone-banner" class="milestone-banner" role="status" aria-live="polite"></div>

    <div id="chronicle-modal" class="modal-backdrop" role="dialog" aria-modal="true">
      <div class="modal-card modal-card-chronicle">
        <div class="modal-header">
          <div class="modal-header-left">
            <span class="modal-title">纪略</span>
            <div id="chronicle-header-meta" class="chronicle-header-meta"></div>
          </div>
          <button class="modal-close" data-close-modal="chronicle-modal" type="button">×</button>
        </div>
        <div id="chronicle-body"></div>
      </div>
    </div>

    <div id="detail-modal" class="modal-backdrop" role="dialog" aria-modal="true">
      <div class="modal-card modal-card-detail">
        <div class="modal-header">
          <div class="modal-header-left">
            <span class="modal-title">字笺详情</span>
            <div id="detail-nav" class="detail-nav"></div>
          </div>
          <div class="modal-header-actions">
            <button id="detail-fullscreen-btn" class="modal-action-btn" type="button" title="全屏展开字笺与合成树" aria-label="全屏展开字笺与合成树" aria-pressed="false">
              <svg width="13" height="13" viewBox="0 0 16 16" aria-hidden="true"><path d="M2 6V2h4M14 6V2h-4M2 10v4h4M14 10v4h-4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="square"/></svg>
            </button>
            <button class="modal-close" data-close-modal="detail-modal" type="button">×</button>
          </div>
        </div>
        <div id="detail-body"></div>
      </div>
    </div>

    <div id="stats-modal" class="modal-backdrop" role="dialog" aria-modal="true">
      <div class="modal-card modal-card-stats">
        <div class="modal-header">
          <span class="modal-title">字海统计</span>
          <button class="modal-close" data-close-modal="stats-modal" type="button">×</button>
        </div>
        <div id="stats-body"></div>
      </div>
    </div>

    <div id="save-modal" class="modal-backdrop" role="dialog" aria-modal="true">
      <div class="modal-card">
        <div class="modal-header">
          <span class="modal-title">本地存档码</span>
          <button class="modal-close" data-close-modal="save-modal" type="button">×</button>
        </div>
        <div class="save-actions">
          <div class="save-hint">已启用防篡改存档码，同时兼容导入旧版 JSON 存档。</div>
          <textarea id="save-json-area" class="save-textarea" spellcheck="false"></textarea>
          <div class="btn-row">
            <button id="copy-save-btn" class="action-btn is-primary" type="button">复制存档</button>
            <button id="import-save-btn" class="action-btn" type="button">从文本框导入</button>
            <button id="reset-save-btn" class="action-btn is-danger" type="button">重置进度</button>
          </div>
        </div>
      </div>
    </div>
  `;

  const canvasPaneEl = document.querySelector<HTMLElement>("#canvas-pane");
  const canvasFxEl = document.querySelector<HTMLCanvasElement>("#canvas-fx");
  if (canvasPaneEl && canvasFxEl) {
    backdropFx = new CanvasBackdropFx(canvasPaneEl, canvasFxEl);
    backdropFx.start();
  }
  // Retroactively sync milestones silently on startup so existing demo players get
  // only the header unread red dot without a burst of achievement popups.
  checkAndHandleMilestones({ silent: true });

  updateHeaderStats();
  renderSidebar();
  renderCanvas();
  attachSidebarInteractions();
  if (isFreshSave(save)) {
    window.requestAnimationFrame(() => {
      if (isFreshSave(save) && canvasTiles.length === 0) {
        spawnStarterPentagon();
      }
    });
  }

  const revealAndOpenAdmin = () => {
    adminVisible = true;
    const btn = document.querySelector<HTMLButtonElement>("#admin-btn");
    if (btn) btn.style.display = "";
    openAdminPage();
  };

  document.querySelector<HTMLButtonElement>("#stats-toggle")?.addEventListener("click", () => {
    statsView = statsView === "world" ? "personal" : "world";
    localStorage.setItem(STATS_VIEW_STORAGE_KEY, statsView);
    updateHeaderStats(true);
  });

  document.querySelector<HTMLButtonElement>("#admin-btn")?.addEventListener("click", () => {
    openAdminPage();
  });

  document.querySelector<HTMLButtonElement>("#chronicle-btn")?.addEventListener("click", () => {
    openChronicleModal();
  });

  document.querySelector<HTMLDivElement>("#milestone-banner")?.addEventListener("click", () => {
    const focus = milestoneCurrentId ?? undefined;
    openChronicleModal(focus);
  });

  const brandEl = document.querySelector<HTMLDivElement>("#brand-trigger");
  brandEl?.addEventListener("click", () => {
    const next = cycleTheme();
    showToast(`已切换主题：${THEME_LABELS[next]}`);
    const detailOpen = document.querySelector("#detail-modal")?.classList.contains("is-open");
    if (detailOpen && activeDetailChar) {
      openCharDetail(activeDetailChar, {
        preserveTreeOpen: detailTreeOpen,
        historyMode: "refresh",
      });
    }
  });

  brandEl?.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    brandRightClickCount += 1;
    if (brandRightClickTimer !== null) window.clearTimeout(brandRightClickTimer);
    if (brandRightClickCount >= 3) {
      brandRightClickCount = 0;
      revealAndOpenAdmin();
      return;
    }
    brandRightClickTimer = window.setTimeout(() => {
      brandRightClickCount = 0;
    }, 800);
  });

  window.addEventListener("keydown", (e) => {
    if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === "a") {
      e.preventDefault();
      revealAndOpenAdmin();
      return;
    }
    const detailModal = document.querySelector("#detail-modal");
    if (detailModal?.classList.contains("is-open")) {
      if (e.altKey && e.key === "ArrowLeft") {
        e.preventDefault();
        navigateDetailHistory(detailHistoryIndex - 1);
      } else if (e.altKey && e.key === "ArrowRight") {
        e.preventDefault();
        navigateDetailHistory(detailHistoryIndex + 1);
      } else if (e.key === "Escape") {
        if (detailFullscreen) {
          detailFullscreen = false;
          syncDetailFullscreenUi();
        } else {
          resetDetailModalState();
          detailModal.classList.remove("is-open");
        }
      }
      return;
    }
    if (e.key === "Escape") {
      document.querySelector("#chronicle-modal")?.classList.remove("is-open");
      document.querySelector("#stats-modal")?.classList.remove("is-open");
      document.querySelector("#save-modal")?.classList.remove("is-open");
    }
  });

  document.querySelector<HTMLInputElement>("#char-search")?.addEventListener("input", (e) => {
    searchQuery = (e.target as HTMLInputElement).value;
    renderSidebar();
  });

  const applyFilterTab = (mode: "all" | "first" | "bookmark") => {
    filterMode = mode;
    document.querySelector("#filter-all")?.classList.toggle("is-active", mode === "all");
    document.querySelector("#filter-first")?.classList.toggle("is-active", mode === "first");
    document.querySelector("#filter-bookmark")?.classList.toggle("is-active", mode === "bookmark");
    renderSidebar();
  };

  document.querySelector<HTMLButtonElement>("#filter-all")?.addEventListener("click", () => {
    applyFilterTab("all");
  });

  document.querySelector<HTMLButtonElement>("#filter-first")?.addEventListener("click", () => {
    applyFilterTab("first");
  });

  document.querySelector<HTMLButtonElement>("#filter-bookmark")?.addEventListener("click", () => {
    applyFilterTab("bookmark");
  });

  document.querySelector<HTMLButtonElement>("#stats-panel-btn")?.addEventListener("click", () => {
    openStatsModal();
  });

  const workspaceEl = document.querySelector<HTMLElement>("#workspace");
  const splitterEl = document.querySelector<HTMLDivElement>("#sidebar-splitter");

  const applySidebarWidth = (width: number, persist = true) => {
    if (!workspaceEl) return;
    const maxAllowed = Math.max(
      MIN_SIDEBAR_WIDTH,
      Math.min(MAX_SIDEBAR_WIDTH, workspaceEl.getBoundingClientRect().width - 280)
    );
    const clamped = Math.round(Math.max(MIN_SIDEBAR_WIDTH, Math.min(maxAllowed, width)));
    workspaceEl.style.setProperty("--sidebar-width", `${clamped}px`);
    if (persist) {
      localStorage.setItem(SIDEBAR_WIDTH_STORAGE_KEY, String(clamped));
    }
  };

  const applySidebarHeight = (height: number, persist = true) => {
    if (!workspaceEl) return;
    const wsH = workspaceEl.getBoundingClientRect().height || window.innerHeight - 48;
    const maxAllowed = Math.max(MIN_SIDEBAR_HEIGHT, Math.round(wsH - 160));
    const clamped = Math.round(Math.max(MIN_SIDEBAR_HEIGHT, Math.min(maxAllowed, height)));
    workspaceEl.style.setProperty("--sidebar-height", `${clamped}px`);
    if (persist) {
      localStorage.setItem(SIDEBAR_HEIGHT_STORAGE_KEY, String(clamped));
    }
  };

  const savedWidth = Number.parseInt(localStorage.getItem(SIDEBAR_WIDTH_STORAGE_KEY) ?? "", 10);
  if (Number.isFinite(savedWidth) && savedWidth >= MIN_SIDEBAR_WIDTH) {
    applySidebarWidth(savedWidth, false);
  }
  const savedHeight = Number.parseInt(localStorage.getItem(SIDEBAR_HEIGHT_STORAGE_KEY) ?? "", 10);
  if (Number.isFinite(savedHeight) && savedHeight >= MIN_SIDEBAR_HEIGHT) {
    applySidebarHeight(savedHeight, false);
  }

  const syncSplitterOrientation = () => {
    if (!splitterEl || !workspaceEl) return;
    const mobile = isMobileViewport();
    splitterEl.setAttribute("aria-orientation", mobile ? "horizontal" : "vertical");
    if (mobile) {
      const curH = Number.parseInt(workspaceEl.style.getPropertyValue("--sidebar-height"), 10);
      if (Number.isFinite(curH)) applySidebarHeight(curH, false);
    }
  };
  syncSplitterOrientation();
  window.addEventListener("resize", syncSplitterOrientation);

  if (splitterEl && workspaceEl) {
    let draggingSplitter = false;
    splitterEl.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      draggingSplitter = true;
      splitterEl.setPointerCapture(e.pointerId);
      splitterEl.classList.add("is-dragging");
    });
    splitterEl.addEventListener("pointermove", (e) => {
      if (!draggingSplitter) return;
      const rect = workspaceEl.getBoundingClientRect();
      if (isMobileViewport()) {
        applySidebarHeight(rect.bottom - e.clientY, false);
      } else {
        applySidebarWidth(rect.right - e.clientX, false);
      }
    });
    const finishSplitDrag = () => {
      if (!draggingSplitter) return;
      draggingSplitter = false;
      splitterEl.classList.remove("is-dragging");
      if (isMobileViewport()) {
        const currentH = Number.parseInt(
          workspaceEl.style.getPropertyValue("--sidebar-height"),
          10
        );
        if (Number.isFinite(currentH)) {
          localStorage.setItem(SIDEBAR_HEIGHT_STORAGE_KEY, String(currentH));
        }
      } else {
        const currentW = Number.parseInt(
          workspaceEl.style.getPropertyValue("--sidebar-width"),
          10
        );
        if (Number.isFinite(currentW)) {
          localStorage.setItem(SIDEBAR_WIDTH_STORAGE_KEY, String(currentW));
        }
      }
    };
    splitterEl.addEventListener("pointerup", finishSplitDrag);
    splitterEl.addEventListener("pointercancel", finishSplitDrag);
    splitterEl.addEventListener("dblclick", () => {
      if (isMobileViewport()) {
        workspaceEl.style.setProperty("--sidebar-height", `${DEFAULT_SIDEBAR_HEIGHT}px`);
        localStorage.removeItem(SIDEBAR_HEIGHT_STORAGE_KEY);
      } else {
        workspaceEl.style.setProperty("--sidebar-width", `${DEFAULT_SIDEBAR_WIDTH}px`);
        localStorage.removeItem(SIDEBAR_WIDTH_STORAGE_KEY);
      }
    });
  }

  document.querySelector<HTMLSelectElement>("#sort-select")?.addEventListener("change", (e) => {
    const val = (e.target as HTMLSelectElement).value;
    if (isCharSortMode(val)) {
      sortMode = val;
      localStorage.setItem(SORT_MODE_STORAGE_KEY, val);
      renderSidebar();
    }
  });

  document.querySelector<HTMLButtonElement>("#clear-canvas-btn")?.addEventListener("click", () => {
    canvasTiles = [];
    topZ = 10;
    renderCanvas();
  });

  document.querySelector<HTMLButtonElement>("#save-btn")?.addEventListener("click", openSaveModal);

  document.querySelector<HTMLButtonElement>("#detail-fullscreen-btn")?.addEventListener("click", () => {
    detailFullscreen = !detailFullscreen;
    syncDetailFullscreenUi();
    if (detailFullscreen && !detailTreeOpen) {
      const toggleBtn = document.querySelector<HTMLButtonElement>("#detail-tree-toggle");
      if (toggleBtn && !toggleBtn.disabled) {
        toggleBtn.click();
      }
    }
  });

  document.querySelectorAll<HTMLElement>("[data-close-modal]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.dataset.closeModal;
      if (id === "detail-modal") {
        resetDetailModalState();
      } else if (id === "chronicle-modal") {
        document.querySelector(".modal-card-chronicle")?.classList.remove("is-bowu-open", "is-periodic-open");
      }
      if (id) document.querySelector(`#${id}`)?.classList.remove("is-open");
    });
  });

  document.querySelectorAll<HTMLElement>(".modal-backdrop").forEach((backdrop) => {
    backdrop.addEventListener("click", (e) => {
      if (e.target === backdrop) {
        if (backdrop.id === "detail-modal") {
          resetDetailModalState();
        } else if (backdrop.id === "chronicle-modal") {
          backdrop.querySelector(".modal-card-chronicle")?.classList.remove("is-bowu-open", "is-periodic-open");
        }
        backdrop.classList.remove("is-open");
      }
    });
  });

  document.querySelector<HTMLButtonElement>("#copy-save-btn")?.addEventListener("click", async () => {
    const area = document.querySelector<HTMLTextAreaElement>("#save-json-area");
    if (!area) return;
    try {
      await navigator.clipboard.writeText(area.value);
      showToast("存档已复制");
    } catch {
      area.select();
      showToast("请手动复制文本框内容");
    }
  });

  document.querySelector<HTMLButtonElement>("#import-save-btn")?.addEventListener("click", () => {
    const area = document.querySelector<HTMLTextAreaElement>("#save-json-area");
    if (!area) return;
    const parsed = parseSaveInput(area.value);
    if (!parsed) {
      showToast("导入失败", "存档码校验未通过或格式无效");
      return;
    }
    save = parsed;
    checkAndHandleMilestones({ silent: true });
    persistLocalSave(save);
    renderSidebar();
    renderCanvas();
    updateHeaderStats();
    void syncLatestFlavorsFromServer(save.discovered);
    document.querySelector("#save-modal")?.classList.remove("is-open");
    showToast("存档已导入", `共恢复 ${save.discovered.length} 字`);
  });

  document.querySelector<HTMLButtonElement>("#reset-save-btn")?.addEventListener("click", () => {
    if (!window.confirm("确认清空本地进度并回到五行初始状态？")) return;
    save = createInitialSaveState();
    persistLocalSave(save);
    clearMilestoneBannerQueue();
    updateChronicleButtonDot();
    canvasTiles = [];
    topZ = 10;
    renderSidebar();
    if (isFreshSave(save)) {
      spawnStarterPentagon();
    } else {
      renderCanvas();
    }
    updateHeaderStats();
    document.querySelector("#save-modal")?.classList.remove("is-open");
    showToast("进度已重置");
  });

  void loadPinyinDict().then((dict) => {
    pinyinDict = dict;
    if (searchQuery.trim() || sortMode === "pinyin") renderSidebar();
  });

  void bootstrapBackend();
}

mountApp();
