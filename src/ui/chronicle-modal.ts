import "./chronicle-modal.css";
import {
  CHRONICLE_MILESTONES,
  CHRONICLE_VOLUMES,
  CHRONICLE_VOLUME_BY_ID,
  PERIODIC_ELEMENTS,
  evaluateChronicle,
  type ChronicleMilestoneStatus,
} from "../state/chronicle.ts";
import type { LocalSaveState } from "../state/storage.ts";

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function formatUnlockTime(ts: number | null): string {
  if (!ts) return "";
  try {
    return new Date(ts).toLocaleString("zh-CN", {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
  } catch {
    return "";
  }
}

export interface ChronicleModalOptions {
  save: LocalSaveState;
  initialFocusId?: string;
  onOpenChar?: (char: string) => void;
}

export function renderChronicleModal(
  headerMetaEl: HTMLElement,
  bodyEl: HTMLElement,
  options: ChronicleModalOptions
): void {
  const { save, onOpenChar } = options;
  const statuses = evaluateChronicle(save);
  const statusById = new Map<string, ChronicleMilestoneStatus>(
    statuses.map((st) => [st.def.id, st])
  );
  const discoveredSet = new Set(save.discovered);

  const unlockedTotal = statuses.filter((s) => s.unlocked).length;
  const totalCount = CHRONICLE_MILESTONES.length;
  const pct = Math.round((unlockedTotal / Math.max(1, totalCount)) * 100);

  headerMetaEl.innerHTML = `
    <span>已录 ${unlockedTotal} / ${totalCount}</span>
    <span class="chronicle-header-bar"><span class="chronicle-header-fill" style="width:${pct}%"></span></span>
  `;

  const initialSelected =
    (options.initialFocusId && statusById.has(options.initialFocusId)
      ? options.initialFocusId
      : null) ??
    statuses.find((s) => s.unread)?.def.id ??
    statuses.find((s) => s.unlocked)?.def.id ??
    statuses[0]?.def.id ??
    "";

  let selectedId = initialSelected;
  let hoveredId: string | null = null;
  let expandedBowuId: string | null =
    statusById.get(initialSelected)?.def.volume === "bowu" && options.initialFocusId
      ? initialSelected
      : null;

  const renderRowsHtml = (): string =>
    CHRONICLE_VOLUMES.map((vol) => {
      const items = statuses.filter((s) => s.def.volume === vol.id);
      const volUnlocked = items.filter((s) => s.unlocked).length;
      const badgesHtml = items
        .map((st) => {
          const isSecretLocked = Boolean(st.def.isSecret && !st.unlocked);
          const isSelected = st.def.id === selectedId;
          const isExpanded = st.def.id === expandedBowuId;
          const classes = [
            "chronicle-badge",
            `is-vol-${vol.id}`,
            st.unlocked ? "is-unlocked" : isSecretLocked ? "is-secret-locked" : "is-locked",
            isSelected ? "is-active" : "",
            isExpanded ? "is-expanded" : "",
          ]
            .filter(Boolean)
            .join(" ");

          const glyphHtml = isSecretLocked
            ? ""
            : `<span class="chronicle-badge-glyph">${escapeHtml(st.def.glyph)}</span>`;
          const dotHtml = st.unread ? `<span class="chronicle-badge-dot" aria-hidden="true"></span>` : "";
          const progPct =
            !st.unlocked && st.showProgress && st.current > 0
              ? Math.max(6, Math.min(100, Math.round((st.current / Math.max(1, st.total)) * 100)))
              : 0;
          const barHtml =
            progPct > 0
              ? `<span class="chronicle-badge-bar"><span class="chronicle-badge-bar-fill" style="width:${progPct}%"></span></span>`
              : "";

          return `
            <button
              class="${classes}"
              type="button"
              data-chronicle-id="${escapeHtml(st.def.id)}"
              aria-label="${escapeHtml(st.def.title)}"
              aria-pressed="${isSelected ? "true" : "false"}"
            >
              ${glyphHtml}
              ${dotHtml}
              ${barHtml}
            </button>`;
        })
        .join("");

      return `
        <div class="chronicle-row">
          <div class="chronicle-vol">
            <span class="chronicle-vol-title">${escapeHtml(vol.title)}</span>
            <span class="chronicle-vol-count">${volUnlocked} / ${items.length}</span>
          </div>
          <div class="chronicle-track-wrap">
            <div class="chronicle-track">${badgesHtml}</div>
          </div>
        </div>`;
    }).join("");

  const renderInspectorHtml = (st: ChronicleMilestoneStatus): string => {
    const vol = CHRONICLE_VOLUME_BY_ID.get(st.def.volume);
    const isSecretLocked = Boolean(st.def.isSecret && !st.unlocked);
    const sealCls = [
      "chronicle-preview-seal",
      `is-vol-${st.def.volume}`,
      st.unlocked ? "is-unlocked" : isSecretLocked ? "is-secret-locked" : "is-locked",
    ].join(" ");
    const statusText = st.unlocked
      ? st.showProgress
        ? `已达成 · ${st.total} / ${st.total}`
        : "已达成"
      : st.showProgress
        ? `${st.current} / ${st.total}`
        : "未达成";
    const timeText = st.unlocked && st.unlockedAt ? formatUnlockTime(st.unlockedAt) : "";
    const isBowu = st.def.volume === "bowu";
    const isThisExpanded = isBowu && expandedBowuId === st.def.id;

    return `
      <div class="chronicle-inspector-left">
        <div class="${sealCls}">
          ${isSecretLocked ? "" : `<span>${escapeHtml(st.def.glyph)}</span>`}
        </div>
        <div class="chronicle-inspector-text">
          <div class="chronicle-inspector-head">
            <span class="chronicle-inspector-vol">${escapeHtml(vol?.title ?? "")}</span>
            <span class="chronicle-inspector-title">${escapeHtml(st.def.title)}</span>
            <span class="chronicle-inspector-status${st.unlocked ? " is-done" : ""}">${escapeHtml(statusText)}</span>
            ${timeText ? `<span class="chronicle-inspector-time">录于 ${escapeHtml(timeText)}</span>` : ""}
          </div>
          <div class="chronicle-inspector-desc${st.def.isSecret ? " is-secret-quote" : ""}">${escapeHtml(st.def.description)}</div>
          ${
            st.unlocked && st.def.unlockHint
              ? `<div class="chronicle-inspector-hint">达成方式：${escapeHtml(st.def.unlockHint)}</div>`
              : ""
          }
        </div>
      </div>
      ${
        isBowu
          ? `<div class="chronicle-inspector-action">
              <button id="chronicle-toggle-drawer" class="top-btn" type="button" data-bowu-target="${escapeHtml(st.def.id)}">
                ${isThisExpanded ? "收起 ◂" : "展开 ▸"}
              </button>
            </div>`
          : ""
      }
    `;
  };

  const renderBowuCell = (
    ch: string,
    opts?: {
      extraClass?: string;
      style?: string;
      accent?: string;
    }
  ): string => {
    const unlocked = discoveredSet.has(ch);
    const cls = ["bowu-cell", opts?.extraClass ?? "", unlocked ? "is-unlocked" : ""]
      .filter(Boolean)
      .join(" ");
    const styleAttr = opts?.style ? ` style="${opts.style}"` : "";
    if (unlocked) {
      return `
        <button class="${cls}" type="button"${styleAttr} data-bowu-char="${escapeHtml(ch)}" title="「${escapeHtml(ch)}」已解锁 · 点击查看字笺">
          <span>${escapeHtml(ch)}</span>
          ${opts?.accent ? `<span class="bowu-cell-ribbon" style="background:${opts.accent}"></span>` : ""}
        </button>`;
    }
    return `<div class="${cls}"${styleAttr} title="未解锁"></div>`;
  };

  const renderBowuDrawerHtml = (st: ChronicleMilestoneStatus | undefined): string => {
    if (!st || st.def.volume !== "bowu") return "";

    let contentHtml = "";
    if (st.def.bowuKind === "periodic") {
      const cellsHtml = PERIODIC_ELEMENTS.map((el) => {
        const posStyle = `grid-row:${el.row};grid-column:${el.col};`;
        if (el.missing) {
          return `
            <div class="periodic-cell is-missing" style="${posStyle}" title="${el.atomicNumber} ${escapeHtml(el.char)} (${el.symbol}) · 非通规字（阙如）">
              <span class="periodic-num">${el.atomicNumber}</span>
            </div>`;
        }
        const unlocked = discoveredSet.has(el.char);
        if (unlocked) {
          return `
            <button class="periodic-cell is-unlocked" type="button" style="${posStyle}" data-bowu-char="${escapeHtml(el.char)}" title="${el.atomicNumber} ${escapeHtml(el.char)} (${el.symbol}) · 点击查看字笺">
              <span class="periodic-num">${el.atomicNumber}</span>
              <span class="periodic-glyph">${escapeHtml(el.char)}</span>
            </button>`;
        }
        return `
          <div class="periodic-cell" style="${posStyle}" title="第 ${el.atomicNumber} 号元素 · 未解锁">
            <span class="periodic-num">${el.atomicNumber}</span>
          </div>`;
      }).join("");

      contentHtml = `
        <div class="periodic-scroll">
          <div class="periodic-grid">
            <div class="periodic-series-marker" style="grid-row:6;grid-column:3;" title="镧系元素（57–71）">57–71</div>
            <div class="periodic-series-marker" style="grid-row:7;grid-column:3;" title="锕系元素（89–103）">89–103</div>
            <div class="periodic-spacer" aria-hidden="true"></div>
            <div class="periodic-series-label" style="grid-row:9;grid-column:1 / span 3;">镧系</div>
            <div class="periodic-series-label" style="grid-row:10;grid-column:1 / span 3;">锕系</div>
            ${cellsHtml}
          </div>
        </div>
        ${st.def.bowuNote ? `<div class="bowu-note">注：${escapeHtml(st.def.bowuNote)}</div>` : ""}
      `;
    } else if (st.def.bowuKind === "seasons" && st.def.bowuGroups?.[0]) {
      const chars = st.def.bowuGroups[0].chars;
      const coords = [
        { x: 130, y: 40 }, // 春（上）
        { x: 220, y: 130 }, // 夏（右）
        { x: 130, y: 220 }, // 秋（下）
        { x: 40, y: 130 }, // 冬（左）
      ];
      const cells = chars
        .map((ch, idx) => {
          const p = coords[idx];
          return renderBowuCell(ch, {
            extraClass: "bowu-abs-cell is-season-cell",
            style: `left:${p.x}px;top:${p.y}px;`,
          });
        })
        .join("");

      contentHtml = `
        <div class="bowu-visual-wrap">
          <div class="bowu-stage bowu-stage-seasons">
            <svg class="bowu-svg" viewBox="0 0 260 260" aria-hidden="true">
              <circle cx="130" cy="130" r="90" class="bowu-line" />
              <circle cx="130" cy="130" r="50" class="bowu-line is-dashed" />
              <line x1="130" y1="40" x2="130" y2="220" class="bowu-line is-faint" />
              <line x1="40" y1="130" x2="220" y2="130" class="bowu-line is-faint" />
              <line x1="190" y1="70" x2="198" y2="62" class="bowu-line" />
              <line x1="190" y1="190" x2="198" y2="198" class="bowu-line" />
              <line x1="70" y1="190" x2="62" y2="198" class="bowu-line" />
              <line x1="70" y1="70" x2="62" y2="62" class="bowu-line" />
              <polygon points="130,124 136,130 130,136 124,130" class="bowu-accent-mark" />
            </svg>
            ${cells}
          </div>
        </div>
      `;
    } else if (st.def.bowuKind === "colors" && st.def.bowuGroups?.[0]) {
      const group = st.def.bowuGroups[0];
      const cx = 180;
      const cy = 222;
      const rMain = 154;
      const horizonY = 188;
      const dy = cy - horizonY;
      const arcPath = (r: number): string => {
        const dx = Math.sqrt(r * r - dy * dy);
        const x1 = (cx - dx).toFixed(1);
        const x2 = (cx + dx).toFixed(1);
        return `M ${x1},${horizonY} A ${r},${r} 0 0 1 ${x2},${horizonY}`;
      };

      const cells = group.chars
        .map((ch, idx) => {
          const deg = -148.5 + idx * 19.5;
          const rad = (deg * Math.PI) / 180;
          const x = (cx + Math.cos(rad) * rMain).toFixed(1);
          const y = (cy + Math.sin(rad) * rMain).toFixed(1);
          return renderBowuCell(ch, {
            extraClass: "bowu-abs-cell is-color-cell",
            style: `left:${x}px;top:${y}px;`,
            accent: group.accentColors?.[idx],
          });
        })
        .join("");

      contentHtml = `
        <div class="bowu-visual-wrap">
          <div class="bowu-stage bowu-stage-colors">
            <svg class="bowu-svg" viewBox="0 0 360 218" aria-hidden="true">
              <path d="${arcPath(176)}" class="bowu-line is-dashed is-faint" />
              <path d="${arcPath(rMain)}" class="bowu-line" />
              <path d="${arcPath(128)}" class="bowu-line is-faint" />
              <line x1="7" y1="${horizonY}" x2="353" y2="${horizonY}" class="bowu-line" />
              <line x1="7" y1="${horizonY - 4}" x2="7" y2="${horizonY + 4}" class="bowu-line" />
              <line x1="353" y1="${horizonY - 4}" x2="353" y2="${horizonY + 4}" class="bowu-line" />
            </svg>
            ${cells}
          </div>
        </div>
      `;
    } else if (st.def.bowuKind === "numbers" && st.def.bowuGroups && st.def.bowuGroups.length >= 2) {
      const units = st.def.bowuGroups[0].chars; // 零..九 (10)
      const scales = st.def.bowuGroups[1].chars; // 十百千万亿 (5)
      const xs = [58, 113, 168, 223, 278];
      const unitCells = units
        .map((ch, idx) => {
          const x = xs[idx % 5];
          const y = idx < 5 ? 34 : 88;
          return renderBowuCell(ch, {
            extraClass: "bowu-abs-cell is-num-cell",
            style: `left:${x}px;top:${y}px;`,
          });
        })
        .join("");

      const scaleYs = [234, 219, 204, 189, 174];
      const scaleCells = scales
        .map((ch, idx) =>
          renderBowuCell(ch, {
            extraClass: "bowu-abs-cell is-num-cell",
            style: `left:${xs[idx]}px;top:${scaleYs[idx]}px;`,
          })
        )
        .join("");

      const stepDropLines = xs
        .map(
          (x, idx) =>
            `<line x1="${x}" y1="${scaleYs[idx] + 21}" x2="${x}" y2="264" class="bowu-line is-faint" />`
        )
        .join("");

      contentHtml = `
        <div class="bowu-visual-wrap">
          <div class="bowu-stage bowu-stage-numbers">
            <svg class="bowu-svg" viewBox="0 0 336 280" aria-hidden="true">
              <line x1="22" y1="128" x2="314" y2="128" class="bowu-line" />
              <line x1="22" y1="133" x2="314" y2="133" class="bowu-line is-faint" />
              <line x1="22" y1="124" x2="22" y2="137" class="bowu-line" />
              <line x1="314" y1="124" x2="314" y2="137" class="bowu-line" />
              <polyline points="58,234 113,219 168,204 223,189 278,174" class="bowu-line is-dashed" />
              ${stepDropLines}
              <line x1="22" y1="264" x2="314" y2="264" class="bowu-line" />
            </svg>
            ${unitCells}
            ${scaleCells}
          </div>
        </div>
      `;
    } else if (st.def.bowuKind === "ganzhi" && st.def.bowuGroups && st.def.bowuGroups.length >= 2) {
      const stems = st.def.bowuGroups[0].chars; // 10 天干 (内环)
      const branches = st.def.bowuGroups[1].chars; // 12 地支 (外环)
      const cx = 178;
      const cy = 178;
      const rInner = 84;
      const rOuter = 148;

      const innerCells = stems
        .map((ch, idx) => {
          const rad = ((-90 + idx * 36) * Math.PI) / 180;
          const x = (cx + Math.cos(rad) * rInner).toFixed(1);
          const y = (cy + Math.sin(rad) * rInner).toFixed(1);
          return renderBowuCell(ch, {
            extraClass: "bowu-abs-cell is-ganzhi-inner",
            style: `left:${x}px;top:${y}px;`,
          });
        })
        .join("");

      const outerCells = branches
        .map((ch, idx) => {
          const rad = ((-90 + idx * 30) * Math.PI) / 180;
          const x = (cx + Math.cos(rad) * rOuter).toFixed(1);
          const y = (cy + Math.sin(rad) * rOuter).toFixed(1);
          return renderBowuCell(ch, {
            extraClass: "bowu-abs-cell is-ganzhi-outer",
            style: `left:${x}px;top:${y}px;`,
          });
        })
        .join("");

      const ticks = Array.from({ length: 12 }, (_, idx) => {
        const rad = ((-90 + idx * 30) * Math.PI) / 180;
        const x1 = (cx + Math.cos(rad) * 112).toFixed(1);
        const y1 = (cy + Math.sin(rad) * 112).toFixed(1);
        const x2 = (cx + Math.cos(rad) * 120).toFixed(1);
        const y2 = (cy + Math.sin(rad) * 120).toFixed(1);
        return `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" class="bowu-line is-faint" />`;
      }).join("");

      contentHtml = `
        <div class="bowu-visual-wrap">
          <div class="bowu-stage bowu-stage-ganzhi">
            <svg class="bowu-svg" viewBox="0 0 356 356" aria-hidden="true">
              <circle cx="${cx}" cy="${cy}" r="${rOuter}" class="bowu-line" />
              <circle cx="${cx}" cy="${cy}" r="116" class="bowu-line is-dashed is-faint" />
              <circle cx="${cx}" cy="${cy}" r="${rInner}" class="bowu-line" />
              <circle cx="${cx}" cy="${cy}" r="22" class="bowu-line is-faint" />
              <line x1="${cx}" y1="${cy - 44}" x2="${cx}" y2="${cy + 44}" class="bowu-line is-faint" />
              <line x1="${cx - 44}" y1="${cy}" x2="${cx + 44}" y2="${cy}" class="bowu-line is-faint" />
              ${ticks}
              <circle cx="${cx}" cy="${cy}" r="3" class="bowu-accent-mark" />
            </svg>
            ${outerCells}
            ${innerCells}
          </div>
        </div>
      `;
    } else if (st.def.bowuKind === "mansions" && st.def.bowuGroups && st.def.bowuGroups.length >= 4) {
      const [east, north, west, south] = st.def.bowuGroups;
      const placedCells: string[] = [];

      // Top edge (row 1, cols 2..8): 东方青龙七宿
      east.chars.forEach((ch, i) => {
        placedCells.push(
          renderBowuCell(ch, {
            extraClass: "bowu-mansion-cell",
            style: `grid-row:1;grid-column:${i + 2};`,
          })
        );
      });
      // Right edge (col 9, rows 2..8): 北方玄武七宿
      north.chars.forEach((ch, i) => {
        placedCells.push(
          renderBowuCell(ch, {
            extraClass: "bowu-mansion-cell",
            style: `grid-row:${i + 2};grid-column:9;`,
          })
        );
      });
      // Bottom edge (row 9, cols 8..2 clockwise): 西方白虎七宿
      west.chars.forEach((ch, i) => {
        placedCells.push(
          renderBowuCell(ch, {
            extraClass: "bowu-mansion-cell",
            style: `grid-row:9;grid-column:${8 - i};`,
          })
        );
      });
      // Left edge (col 1, rows 8..2 clockwise): 南方朱雀七宿
      south.chars.forEach((ch, i) => {
        placedCells.push(
          renderBowuCell(ch, {
            extraClass: "bowu-mansion-cell",
            style: `grid-row:${8 - i};grid-column:1;`,
          })
        );
      });

      // 7 evenly spaced perimeter ticks per side inside the 280x280 central celestial diagram
      const tickOffsets = [20, 60, 100, 140, 180, 220, 260];
      const mansionTicks = tickOffsets
        .map(
          (pos) => `
            <line x1="${pos}" y1="0" x2="${pos}" y2="10" class="bowu-line is-faint" />
            <line x1="270" y1="${pos}" x2="280" y2="${pos}" class="bowu-line is-faint" />
            <line x1="${pos}" y1="270" x2="${pos}" y2="280" class="bowu-line is-faint" />
            <line x1="0" y1="${pos}" x2="10" y2="${pos}" class="bowu-line is-faint" />`
        )
        .join("");

      contentHtml = `
        <div class="bowu-visual-wrap">
          <div class="bowu-mansions-grid">
            ${placedCells.join("")}
            <div class="bowu-mansions-center" aria-hidden="true">
              <svg class="bowu-svg" viewBox="0 0 280 280">
                <rect x="10" y="10" width="260" height="260" class="bowu-line is-faint" />
                <line x1="16" y1="10" x2="264" y2="10" class="bowu-quad-line is-east" />
                <line x1="270" y1="16" x2="270" y2="264" class="bowu-quad-line is-north" />
                <line x1="16" y1="270" x2="264" y2="270" class="bowu-quad-line is-west" />
                <line x1="10" y1="16" x2="10" y2="264" class="bowu-quad-line is-south" />
                ${mansionTicks}
                <line x1="10" y1="10" x2="270" y2="270" class="bowu-line is-faint" />
                <line x1="270" y1="10" x2="10" y2="270" class="bowu-line is-faint" />
                <line x1="140" y1="10" x2="140" y2="270" class="bowu-line is-faint" />
                <line x1="10" y1="140" x2="270" y2="140" class="bowu-line is-faint" />
                <circle cx="140" cy="140" r="102" class="bowu-line" />
                <circle cx="140" cy="140" r="70" class="bowu-line is-dashed is-faint" />
                <circle cx="140" cy="140" r="34" class="bowu-line is-faint" />
                <polygon points="140,126 144,136 154,140 144,144 140,154 136,144 126,140 136,136" class="bowu-accent-mark" />
              </svg>
            </div>
          </div>
        </div>
      `;
    }

    return `
      <div class="chronicle-drawer">
        ${contentHtml}
      </div>
    `;
  };

  const modalCard = bodyEl.closest<HTMLElement>(".modal-card-chronicle");

  const renderAll = () => {
    const activeId = hoveredId ?? selectedId;
    const activeStatus = statusById.get(activeId) ?? statuses[0];
    const expandedStatus = expandedBowuId ? statusById.get(expandedBowuId) : undefined;
    const isBowuOpen = Boolean(expandedStatus);
    const isPeriodicOpen = expandedStatus?.def.bowuKind === "periodic";

    modalCard?.classList.toggle("is-bowu-open", isBowuOpen);
    modalCard?.classList.toggle("is-periodic-open", isPeriodicOpen);

    bodyEl.innerHTML = `
      <div class="chronicle-layout${isBowuOpen ? " is-bowu-open" : ""}${isPeriodicOpen ? " is-periodic-open" : ""}">
        <div class="chronicle-main-col">
          <div class="chronicle-rows" id="chronicle-rows">${renderRowsHtml()}</div>
          <div class="chronicle-inspector" id="chronicle-inspector">
            ${activeStatus ? renderInspectorHtml(activeStatus) : ""}
          </div>
        </div>
        <aside class="chronicle-side-pane" id="chronicle-drawer-host" aria-label="博物收录">
          ${renderBowuDrawerHtml(expandedStatus)}
        </aside>
      </div>
    `;

    bindInteractiveEvents();
  };

  const toggleBowuDrawer = (targetId: string) => {
    const willOpen = expandedBowuId !== targetId;
    selectedId = targetId;
    hoveredId = null;
    expandedBowuId = willOpen ? targetId : null;
    renderAll();
    if (willOpen && window.matchMedia("(max-width: 980px)").matches) {
      window.requestAnimationFrame(() => {
        bodyEl
          .querySelector<HTMLElement>("#chronicle-drawer-host")
          ?.scrollIntoView({ behavior: "smooth", block: "nearest" });
      });
    }
  };

  const updateInspectorOnly = () => {
    const inspector = bodyEl.querySelector<HTMLDivElement>("#chronicle-inspector");
    const activeId = hoveredId ?? selectedId;
    const activeStatus = statusById.get(activeId) ?? statuses[0];
    if (!inspector || !activeStatus) return;
    inspector.innerHTML = renderInspectorHtml(activeStatus);
    inspector.querySelector<HTMLButtonElement>("#chronicle-toggle-drawer")?.addEventListener("click", (ev) => {
      const targetId = (ev.currentTarget as HTMLButtonElement).dataset.bowuTarget ?? "";
      if (targetId) toggleBowuDrawer(targetId);
    });
  };

  const bindInteractiveEvents = () => {
    bodyEl.querySelectorAll<HTMLButtonElement>("[data-chronicle-id]").forEach((btn) => {
      const id = btn.dataset.chronicleId ?? "";
      btn.addEventListener("mouseenter", () => {
        hoveredId = id;
        updateInspectorOnly();
      });
      btn.addEventListener("focus", () => {
        hoveredId = id;
        updateInspectorOnly();
      });
      btn.addEventListener("click", () => {
        const st = statusById.get(id);
        if (!st) return;
        if (st.def.volume === "bowu") {
          toggleBowuDrawer(id);
        } else {
          selectedId = id;
          hoveredId = null;
          expandedBowuId = null;
          renderAll();
        }
      });
    });

    bodyEl.querySelector<HTMLDivElement>("#chronicle-rows")?.addEventListener("mouseleave", () => {
      if (hoveredId !== null) {
        hoveredId = null;
        updateInspectorOnly();
      }
    });

    bodyEl.querySelector<HTMLButtonElement>("#chronicle-toggle-drawer")?.addEventListener("click", (ev) => {
      const targetId = (ev.currentTarget as HTMLButtonElement).dataset.bowuTarget ?? "";
      if (targetId) toggleBowuDrawer(targetId);
    });

    bodyEl.querySelectorAll<HTMLButtonElement>("[data-bowu-char]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const ch = btn.dataset.bowuChar ?? "";
        if (ch && onOpenChar) onOpenChar(ch);
      });
    });
  };

  renderAll();
}
