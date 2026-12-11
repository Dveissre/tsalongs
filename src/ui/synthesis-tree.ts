import "./synthesis-tree.css";
import { STARTER_CHARS } from "../../shared/tongyong-charset.ts";
import type { LocalRecipeRecord } from "../state/storage.ts";
import { getActiveTheme, type AppTheme } from "./theme.ts";

export interface SynthesisEdgeInfo {
  pairKey: string;
  a: string;
  b: string;
  result: string;
  reason: string;
  depth: number;
  source?: string;
  fromLive?: boolean;
}

export interface SynthesisTreeNode {
  char: string;
  depth: number;
  isStarter: boolean;
  refOnly?: boolean;
  pairKey?: string;
  reason?: string;
  source?: string;
  fromLive?: boolean;
  children?: [SynthesisTreeNode, SynthesisTreeNode];
}

export interface PlayerLineageResult {
  reachable: boolean;
  depth: number | null;
  edgeMap: Map<string, SynthesisEdgeInfo>;
  stepsCount: number;
}

export type TreeOrientation = "h" | "v";

export interface SynthesisTreeWidgetOptions {
  targetChar: string;
  edgeMap: Map<string, SynthesisEdgeInfo>;
  orientation: TreeOrientation;
  expandDuplicates: boolean;
  linkDuplicates?: boolean;
  zoom?: number;
  boardHeight: number;
  showSourceLegend?: boolean;
  onOrientationChange?: (next: TreeOrientation) => void;
  onExpandDuplicatesChange?: (next: boolean) => void;
  onLinkDuplicatesChange?: (next: boolean) => void;
  onZoomChange?: (next: number) => void;
  onBoardHeightChange?: (next: number) => void;
  onDrillChar?: (char: string) => void;
  onEditRecipe?: (a: string, b: string) => void;
  onNotice?: (message: string, isError?: boolean) => void;
}

export interface ElementLeafShare {
  char: (typeof STARTER_CHARS)[number];
  count: bigint;
  ratio: number;
}

export interface ElementLeafComposition {
  counts: Record<(typeof STARTER_CHARS)[number], bigint>;
  total: bigint;
  shares: ElementLeafShare[];
}

/**
 * Compute exact Five-Element leaf counts in the fully expanded synthesis tree
 * using memoized BigInt DAG DP (O(V) time, safe even for depth 60+ trees).
 */
export function computeElementLeafCounts(
  targetChar: string,
  edgeMap: Map<string, SynthesisEdgeInfo>
): ElementLeafComposition {
  type Starter = (typeof STARTER_CHARS)[number];
  const starterSet = new Set<string>(STARTER_CHARS);
  const memo = new Map<string, Record<Starter, bigint>>();

  const zeroCounts = (): Record<Starter, bigint> => ({
    金: 0n,
    木: 0n,
    水: 0n,
    火: 0n,
    土: 0n,
  });

  const dfs = (ch: string, stack: Set<string>): Record<Starter, bigint> => {
    const cached = memo.get(ch);
    if (cached) return cached;

    if (starterSet.has(ch)) {
      const base = zeroCounts();
      base[ch as Starter] = 1n;
      memo.set(ch, base);
      return base;
    }

    const edge = edgeMap.get(ch);
    if (!edge || stack.has(ch)) {
      return zeroCounts();
    }

    stack.add(ch);
    const left = dfs(edge.a, stack);
    const right = dfs(edge.b, stack);
    stack.delete(ch);

    const sum = zeroCounts();
    for (const el of STARTER_CHARS) {
      sum[el] = left[el] + right[el];
    }
    memo.set(ch, sum);
    return sum;
  };

  const counts = dfs(targetChar, new Set());
  let total = 0n;
  for (const el of STARTER_CHARS) {
    total += counts[el];
  }

  const shares: ElementLeafShare[] = STARTER_CHARS.map((el) => {
    const count = counts[el];
    const ratio =
      total > 0n ? Number((count * 100000n) / total) / 100000 : 0;
    return { char: el, count, ratio };
  });

  return { counts, total, shares };
}

const MAX_RENDER_NODES = 650;
const MIN_BOARD_HEIGHT = 200;
const MAX_BOARD_HEIGHT = 820;
const DEFAULT_AUTO_MIN_ZOOM = 0.6;
const BOARD_HEIGHT_STORAGE_KEY = "tsalongs:tree-board-height:v1";
const widgetCleanups = new WeakMap<HTMLElement, () => void>();

export function computeDefaultTreeZoom(svgW: number, availW: number): number {
  if (svgW <= 0 || availW <= 0) return 1;
  const fit = availW / svgW;
  const clamped = Math.max(DEFAULT_AUTO_MIN_ZOOM, Math.min(1, fit));
  return Math.round(clamped * 100) / 100;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function escapeXml(text: string): string {
  return escapeHtml(text).replace(/'/g, "&apos;");
}

export function loadSavedTreeBoardHeight(defaultHeight = 360): number {
  try {
    const raw = Number.parseInt(localStorage.getItem(BOARD_HEIGHT_STORAGE_KEY) ?? "", 10);
    if (Number.isFinite(raw) && raw >= MIN_BOARD_HEIGHT && raw <= MAX_BOARD_HEIGHT) {
      return raw;
    }
  } catch {
    // ignore
  }
  return defaultHeight;
}

export function saveTreeBoardHeight(height: number): void {
  try {
    localStorage.setItem(BOARD_HEIGHT_STORAGE_KEY, String(Math.round(height)));
  } catch {
    // ignore
  }
}

/**
 * Compute shortest hypergraph synthesis lineage for `targetChar` from Five Elements
 * using the player's local discovered recipes.
 */
export function computePlayerLineage(
  targetChar: string,
  recipes: Record<string, LocalRecipeRecord>
): PlayerLineageResult {
  const starterSet = new Set<string>(STARTER_CHARS);
  const depth = new Map<string, number>();
  const parentEdge = new Map<string, LocalRecipeRecord>();
  const queue: string[] = [];

  for (const ch of STARTER_CHARS) {
    depth.set(ch, 0);
    queue.push(ch);
  }

  const allEdges = Object.values(recipes);
  const adj = new Map<string, number[]>();
  for (let i = 0; i < allEdges.length; i += 1) {
    const e = allEdges[i];
    const la = adj.get(e.a);
    if (la) la.push(i);
    else adj.set(e.a, [i]);
    if (e.b !== e.a) {
      const lb = adj.get(e.b);
      if (lb) lb.push(i);
      else adj.set(e.b, [i]);
    }
  }

  let head = 0;
  while (head < queue.length) {
    const u = queue[head++];
    const list = adj.get(u);
    if (!list) continue;
    for (let k = 0; k < list.length; k += 1) {
      const e = allEdges[list[k]];
      const da = depth.get(e.a);
      const db = depth.get(e.b);
      if (da === undefined || db === undefined) continue;
      const cand = Math.max(da, db) + 1;
      const prev = depth.get(e.result);
      if (prev === undefined || cand < prev) {
        depth.set(e.result, cand);
        parentEdge.set(e.result, e);
        queue.push(e.result);
      }
    }
  }

  const targetDepth = depth.get(targetChar) ?? null;
  if (targetDepth === null) {
    return { reachable: false, depth: null, edgeMap: new Map(), stepsCount: 0 };
  }

  const edgeMap = new Map<string, SynthesisEdgeInfo>();
  const collect = (ch: string) => {
    if (starterSet.has(ch) || edgeMap.has(ch)) return;
    const e = parentEdge.get(ch);
    if (!e) return;
    collect(e.a);
    collect(e.b);
    edgeMap.set(ch, {
      pairKey: e.pairKey,
      a: e.a,
      b: e.b,
      result: e.result,
      reason: e.reason,
      depth: depth.get(ch) ?? 0,
      fromLive: true,
    });
  };
  collect(targetChar);

  return {
    reachable: true,
    depth: targetDepth,
    edgeMap,
    stepsCount: edgeMap.size,
  };
}

/**
 * Build a renderable tree from an acyclic edgeMap.
 * When `expandDuplicates` is true, shared subtrees are fully expanded up to MAX_RENDER_NODES.
 */
export function buildSynthesisTree(
  targetChar: string,
  edgeMap: Map<string, SynthesisEdgeInfo>,
  expandDuplicates: boolean
): { root: SynthesisTreeNode; truncated: boolean; nodeCount: number; hasDuplicates: boolean } {
  const starterSet = new Set<string>(STARTER_CHARS);
  const expanded = new Set<string>();
  const seenAny = new Set<string>();
  let nodeCount = 0;
  let truncated = false;
  let hasDuplicates = false;

  const visit = (ch: string, stack: Set<string>): SynthesisTreeNode => {
    nodeCount += 1;
    const isStarter = starterSet.has(ch);
    const edge = edgeMap.get(ch);
    const d = isStarter ? 0 : (edge?.depth ?? 0);

    if (seenAny.has(ch) && !isStarter) {
      hasDuplicates = true;
    }
    seenAny.add(ch);

    if (isStarter || !edge) {
      return { char: ch, depth: d, isStarter };
    }
    // Guard against pathological cycles or exponential explosion
    if (stack.has(ch) || nodeCount >= MAX_RENDER_NODES) {
      if (nodeCount >= MAX_RENDER_NODES) truncated = true;
      return {
        char: ch,
        depth: d,
        isStarter: false,
        refOnly: true,
        pairKey: edge.pairKey,
        reason: edge.reason,
        source: edge.source,
        fromLive: edge.fromLive,
      };
    }

    if (!expandDuplicates && expanded.has(ch)) {
      return {
        char: ch,
        depth: d,
        isStarter: false,
        refOnly: true,
        pairKey: edge.pairKey,
        reason: edge.reason,
        source: edge.source,
        fromLive: edge.fromLive,
      };
    }

    expanded.add(ch);
    const nextStack = new Set(stack);
    nextStack.add(ch);
    return {
      char: ch,
      depth: d,
      isStarter: false,
      pairKey: edge.pairKey,
      reason: edge.reason,
      source: edge.source,
      fromLive: edge.fromLive,
      children: [visit(edge.a, nextStack), visit(edge.b, nextStack)],
    };
  };

  const root = visit(targetChar, new Set());
  return { root, truncated, nodeCount, hasDuplicates };
}

interface TreePalette {
  bg: string;
  dot: string;
  link: string;
  dupLink: string;
  text: string;
  muted: string;
  rootFill: string;
  rootStroke: string;
  starterFill: string;
  starterStroke: string;
  liveFill: string;
  liveStroke: string;
  presetFill: string;
  presetStroke: string;
  refFill: string;
  refStroke: string;
}

function getTreePalette(theme: AppTheme): TreePalette {
  if (theme === "dark") {
    return {
      bg: "#1b1916",
      dot: "#38332c",
      link: "#726a5e",
      dupLink: "#d87d63",
      text: "#ede8df",
      muted: "#a59b8d",
      rootFill: "#2c2414",
      rootStroke: "#d9ac4b",
      starterFill: "#1a2e26",
      starterStroke: "#4ea382",
      liveFill: "#26231f",
      liveStroke: "#4ea382",
      presetFill: "#201e1a",
      presetStroke: "#5c554b",
      refFill: "#2a2621",
      refStroke: "#8e8578",
    };
  }
  if (theme === "high-contrast") {
    return {
      bg: "#ffffff",
      dot: "#cccccc",
      link: "#000000",
      dupLink: "#c21807",
      text: "#000000",
      muted: "#222222",
      rootFill: "#ffffff",
      rootStroke: "#c28200",
      starterFill: "#e0f5ea",
      starterStroke: "#006633",
      liveFill: "#ffffff",
      liveStroke: "#000000",
      presetFill: "#f4f4f4",
      presetStroke: "#000000",
      refFill: "#eeeeee",
      refStroke: "#000000",
    };
  }
  return {
    bg: "#fbf9f5",
    dot: "#d6cec0",
    link: "#b5ac9d",
    dupLink: "#b5523b",
    text: "#1c1a18",
    muted: "#766e63",
    rootFill: "#fbf4df",
    rootStroke: "#c9a24b",
    starterFill: "#ebf4f0",
    starterStroke: "#2b6750",
    liveFill: "#fbf9f5",
    liveStroke: "#2b6750",
    presetFill: "#f6f4ef",
    presetStroke: "#b8afa0",
    refFill: "#efeae0",
    refStroke: "#766e63",
  };
}

let svgMarkerSeed = 0;

interface BuiltSvgResult {
  svgMarkup: string;
  exportSvgMarkup: string;
  nodesById: Map<number, SynthesisTreeNode>;
  svgW: number;
  svgH: number;
}

function buildTreeSvg(
  root: SynthesisTreeNode,
  orientation: TreeOrientation,
  palette: TreePalette,
  targetChar: string,
  linkDuplicates = false
): BuiltSvgResult {
  interface LayoutNode {
    id: number;
    node: SynthesisTreeNode;
    level: number;
    slot: number;
    x: number;
    y: number;
    children: LayoutNode[];
  }

  let nextId = 1;
  let leafCursor = 0;
  let maxLevel = 0;
  const allNodes: LayoutNode[] = [];
  const nodesById = new Map<number, SynthesisTreeNode>();

  const buildLayout = (n: SynthesisTreeNode, level: number): LayoutNode => {
    if (level > maxLevel) maxLevel = level;
    const id = nextId++;
    nodesById.set(id, n);
    const kids = n.children ? n.children.map((c) => buildLayout(c, level + 1)) : [];
    const slot =
      kids.length === 0
        ? leafCursor++
        : kids.reduce((acc, k) => acc + k.slot, 0) / kids.length;
    const item: LayoutNode = { id, node: n, level, slot, x: 0, y: 0, children: kids };
    allNodes.push(item);
    return item;
  };

  buildLayout(root, 0);
  const leafCount = Math.max(1, leafCursor);

  const isH = orientation === "h";
  const nodeW = isH ? 88 : 58;
  const nodeH = isH ? 42 : 58;
  const gapX = isH ? 132 : 76;
  const gapY = isH ? 56 : 94;
  const padX = 16;
  const padY = 14;

  for (const item of allNodes) {
    if (isH) {
      item.x = padX + item.level * gapX;
      item.y = padY + item.slot * gapY;
    } else {
      item.x = padX + item.slot * gapX;
      item.y = padY + item.level * gapY;
    }
  }

  const primaryByChar = new Map<string, LayoutNode>();
  for (const item of allNodes) {
    if (!item.node.refOnly && !item.node.isStarter && !primaryByChar.has(item.node.char)) {
      primaryByChar.set(item.node.char, item);
    }
  }

  const dupLinks: Array<{ src: LayoutNode; dst: LayoutNode }> = [];
  if (linkDuplicates) {
    for (const item of allNodes) {
      if (!item.node.refOnly) continue;
      const dst = primaryByChar.get(item.node.char);
      if (dst && dst.id !== item.id) {
        dupLinks.push({ src: item, dst });
      }
    }
  }

  const hasBlockingBetween = (src: LayoutNode, dst: LayoutNode): boolean => {
    if (isH) {
      const minY = Math.min(src.y, dst.y);
      const maxY = Math.max(src.y, dst.y);
      return allNodes.some(
        (n) =>
          n.id !== src.id &&
          n.id !== dst.id &&
          Math.abs(n.x - src.x) < nodeW * 0.8 &&
          n.y > minY + 1 &&
          n.y < maxY - 1
      );
    }
    const minX = Math.min(src.x, dst.x);
    const maxX = Math.max(src.x, dst.x);
    return allNodes.some(
      (n) =>
        n.id !== src.id &&
        n.id !== dst.id &&
        Math.abs(n.y - src.y) < nodeH * 0.8 &&
        n.x > minX + 1 &&
        n.x < maxX - 1
    );
  };

  const hasSameAxisBow = dupLinks.some(({ src, dst }) => {
    const sameAxis = isH
      ? Math.abs(dst.x - src.x) <= nodeW + 6
      : Math.abs(dst.y - src.y) <= nodeH + 6;
    if (!sameAxis) return false;
    const aligned = isH ? Math.abs(dst.x - src.x) < 1 : Math.abs(dst.y - src.y) < 1;
    return !(aligned && !hasBlockingBetween(src, dst));
  });
  const extraMarginX = hasSameAxisBow && isH ? 30 : 0;
  const extraMarginY = hasSameAxisBow && !isH ? 30 : 0;

  const svgW = (isH
    ? padX * 2 + maxLevel * gapX + nodeW
    : padX * 2 + (leafCount - 1) * gapX + nodeW) + extraMarginX;
  const svgH = (isH
    ? padY * 2 + (leafCount - 1) * gapY + nodeH
    : padY * 2 + maxLevel * gapY + nodeH) + extraMarginY;

  const linkPaths: string[] = [];
  for (const parent of allNodes) {
    for (const child of parent.children) {
      if (isH) {
        const x1 = parent.x + nodeW;
        const y1 = parent.y + nodeH / 2;
        const x2 = child.x;
        const y2 = child.y + nodeH / 2;
        const mx = (x1 + x2) / 2;
        linkPaths.push(
          `<path class="stree-link" fill="none" stroke="${palette.link}" stroke-width="1.5" d="M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2},${y2}" />`
        );
      } else {
        const x1 = parent.x + nodeW / 2;
        const y1 = parent.y + nodeH;
        const x2 = child.x + nodeW / 2;
        const y2 = child.y;
        const my = (y1 + y2) / 2;
        linkPaths.push(
          `<path class="stree-link" fill="none" stroke="${palette.link}" stroke-width="1.5" d="M${x1},${y1} C${x1},${my} ${x2},${my} ${x2},${y2}" />`
        );
      }
    }
  }

  const markerId = `stree-dup-arrow-${++svgMarkerSeed}`;
  const dupLinkPaths: string[] = [];
  let defsMarkup = "";
  if (dupLinks.length > 0) {
    const fmt = (v: number) => Math.round(v * 10) / 10;
    // Sort incoming links per destination by source spatial order so parallel lines never cross
    const orderedDupLinks = [...dupLinks].sort((p, q) => {
      if (p.dst.id !== q.dst.id) return p.dst.id - q.dst.id;
      return isH
        ? p.src.x - q.src.x || q.src.y - p.src.y
        : p.src.y - q.src.y || q.src.x - p.src.x;
    });
    const dstTotals = new Map<number, number>();
    const dstSeen = new Map<number, number>();
    for (const { dst } of orderedDupLinks) {
      dstTotals.set(dst.id, (dstTotals.get(dst.id) ?? 0) + 1);
    }

    defsMarkup = `<defs><marker id="${markerId}" viewBox="0 0 8 8" refX="6.8" refY="4" markerWidth="5.5" markerHeight="5.5" orient="auto"><path d="M1.2,1.4 L7,4 L1.2,6.6 L2.7,4 z" fill="${palette.dupLink}" /></marker></defs>`;
    orderedDupLinks.forEach(({ src, dst }, idx) => {
      const totalForDst = dstTotals.get(dst.id) ?? 1;
      const slotForDst = dstSeen.get(dst.id) ?? 0;
      dstSeen.set(dst.id, slotForDst + 1);
      const fanStep = totalForDst > 1 ? Math.min(12, 24 / (totalForDst - 1)) : 0;
      const dstOffset = (slotForDst - (totalForDst - 1) / 2) * fanStep;

      const chXml = escapeXml(src.node.char);
      const k = 0.6;
      let d = "";

      if (isH) {
        const srcBelow = src.y >= dst.y;
        const x2 = dst.x + nodeW * 0.5 + dstOffset;
        const y2 = srcBelow ? dst.y + nodeH : dst.y;
        const alignedSameCol = Math.abs(dst.x - src.x) < 1;

        if (alignedSameCol && !hasBlockingBetween(src, dst)) {
          // Same-column unobstructed (e.g. A+A=B siblings): crisp direct vertical arrow
          const x1 = src.x + nodeW * 0.5 + dstOffset;
          const y1 = srcBelow ? src.y : src.y + nodeH;
          d = `M${fmt(x1)},${fmt(y1)} L${fmt(x2)},${fmt(y2)}`;
        } else if (x2 > src.x + nodeW + 6) {
          // Target is strictly to the right: clean orthogonal quarter-arc (right -> up/down)
          const x1 = src.x + nodeW;
          const y1 = src.y + nodeH * 0.5;
          const cx1 = x1 + (x2 - x1) * k;
          const cy2 = y2 + (y1 - y2) * k;
          d = `M${fmt(x1)},${fmt(y1)} C${fmt(cx1)},${fmt(y1)} ${fmt(x2)},${fmt(cy2)} ${fmt(x2)},${fmt(y2)}`;
        } else if (x2 < src.x - 6) {
          // Target is strictly to the left: exit left side (offset from parent link) -> quarter-arc
          const x1 = src.x;
          const y1 = srcBelow ? src.y + nodeH * 0.28 : src.y + nodeH * 0.72;
          const cx1 = x1 + (x2 - x1) * k;
          const cy2 = y2 + (y1 - y2) * k;
          d = `M${fmt(x1)},${fmt(y1)} C${fmt(cx1)},${fmt(y1)} ${fmt(x2)},${fmt(cy2)} ${fmt(x2)},${fmt(y2)}`;
        } else {
          // Same column with intermediate blocker: compact C1 bow inside the inter-column corridor
          const x1 = src.x + nodeW;
          const y1 = src.y + nodeH * 0.5;
          const peakX = Math.max(src.x, dst.x) + nodeW + 16 + (idx % 3) * 5;
          const midY = y1 + (y2 - y1) * 0.45;
          d =
            `M${fmt(x1)},${fmt(y1)} ` +
            `C${fmt(x1 + (peakX - x1) * 0.62)},${fmt(y1)} ${fmt(peakX)},${fmt(y1 + (midY - y1) * 0.38)} ${fmt(peakX)},${fmt(midY)} ` +
            `C${fmt(peakX)},${fmt(midY + (y2 - midY) * 0.55)} ${fmt(x2)},${fmt(y2 + (midY - y2) * 0.45)} ${fmt(x2)},${fmt(y2)}`;
        }
      } else {
        const srcRight = src.x >= dst.x;
        const x2 = srcRight ? dst.x + nodeW : dst.x;
        const y2 = dst.y + nodeH * 0.5 + dstOffset;
        const alignedSameRow = Math.abs(dst.y - src.y) < 1;

        if (alignedSameRow && !hasBlockingBetween(src, dst)) {
          // Same-row unobstructed (e.g. A+A=B siblings): crisp direct horizontal arrow
          const x1 = srcRight ? src.x : src.x + nodeW;
          const y1 = src.y + nodeH * 0.5 + dstOffset;
          d = `M${fmt(x1)},${fmt(y1)} L${fmt(x2)},${fmt(y2)}`;
        } else if (y2 > src.y + nodeH + 6) {
          // Target is strictly below: orthogonal quarter-arc (down -> left/right)
          const x1 = src.x + nodeW * 0.5;
          const y1 = src.y + nodeH;
          const cy1 = y1 + (y2 - y1) * k;
          const cx2 = x2 + (x1 - x2) * k;
          d = `M${fmt(x1)},${fmt(y1)} C${fmt(x1)},${fmt(cy1)} ${fmt(cx2)},${fmt(y2)} ${fmt(x2)},${fmt(y2)}`;
        } else if (y2 < src.y - 6) {
          // Target is strictly above: exit top edge (offset from parent link) -> quarter-arc
          const x1 = srcRight ? src.x + nodeW * 0.28 : src.x + nodeW * 0.72;
          const y1 = src.y;
          const cy1 = y1 + (y2 - y1) * k;
          const cx2 = x2 + (x1 - x2) * k;
          d = `M${fmt(x1)},${fmt(y1)} C${fmt(x1)},${fmt(cy1)} ${fmt(cx2)},${fmt(y2)} ${fmt(x2)},${fmt(y2)}`;
        } else {
          // Same row with intermediate blocker: compact C1 bow downward, landing horizontally
          const x1 = src.x + nodeW * 0.5;
          const y1 = src.y + nodeH;
          const peakY = Math.max(src.y, dst.y) + nodeH + 16 + (idx % 3) * 5;
          const midX = x1 + (x2 - x1) * 0.45;
          d =
            `M${fmt(x1)},${fmt(y1)} ` +
            `C${fmt(x1)},${fmt(y1 + (peakY - y1) * 0.62)} ${fmt(x1 + (midX - x1) * 0.38)},${fmt(peakY)} ${fmt(midX)},${fmt(peakY)} ` +
            `C${fmt(midX + (x2 - midX) * 0.55)},${fmt(peakY)} ${fmt(x2 + (midX - x2) * 0.45)},${fmt(y2)} ${fmt(x2)},${fmt(y2)}`;
        }
      }

      dupLinkPaths.push(
        `<path class="stree-dup-link" data-dup-char="${chXml}" data-dup-src="${src.id}" data-dup-dst="${dst.id}" fill="none" stroke="${palette.dupLink}" stroke-width="1.35" stroke-dasharray="4 3" stroke-linecap="round" opacity="0.62" marker-end="url(#${markerId})" d="${d}" />`
      );
    });
  }

  const serifFamily = '"Noto Serif SC", "Source Han Serif SC", "Songti SC", "STSong", serif';
  const sansFamily = '"Noto Sans SC", "PingFang SC", "Microsoft YaHei", sans-serif';

  const nodeGroups = allNodes.map((item) => {
    const n = item.node;
    const isRootNode = item.level === 0;
    let fill = palette.presetFill;
    let stroke = palette.presetStroke;
    let dash = "";
    if (isRootNode) {
      fill = palette.rootFill;
      stroke = palette.rootStroke;
    } else if (n.isStarter) {
      fill = palette.starterFill;
      stroke = palette.starterStroke;
    } else if (n.refOnly) {
      fill = palette.refFill;
      stroke = palette.refStroke;
      dash = ' stroke-dasharray="4 3"';
    } else if (n.fromLive) {
      fill = palette.liveFill;
      stroke = palette.liveStroke;
    }

    const refMark = n.refOnly ? "↗" : "";
    const chXml = escapeXml(n.char);
    if (isH) {
      return `
        <g class="stree-node" data-node-id="${item.id}" data-drill-char="${chXml}">
          <rect x="${item.x}" y="${item.y}" width="${nodeW}" height="${nodeH}" fill="${fill}" stroke="${stroke}" stroke-width="${isRootNode ? 2 : 1.4}"${dash} />
          <text x="${item.x + 8}" y="${item.y + 15}" fill="${palette.muted}" font-family='${sansFamily}' font-size="11" font-weight="600">D${n.depth}</text>
          ${refMark ? `<text x="${item.x + nodeW - 7}" y="${item.y + 15}" text-anchor="end" fill="${palette.muted}" font-family='${sansFamily}' font-size="11">${refMark}</text>` : ""}
          <text x="${item.x + nodeW / 2 + 8}" y="${item.y + 29}" text-anchor="middle" fill="${palette.text}" font-family='${serifFamily}' font-size="20" font-weight="700">${chXml}</text>
        </g>`;
    }

    return `
      <g class="stree-node" data-node-id="${item.id}" data-drill-char="${chXml}">
        <rect x="${item.x}" y="${item.y}" width="${nodeW}" height="${nodeH}" fill="${fill}" stroke="${stroke}" stroke-width="${isRootNode ? 2 : 1.4}"${dash} />
        <text x="${item.x + 6}" y="${item.y + 14}" fill="${palette.muted}" font-family='${sansFamily}' font-size="10" font-weight="600">D${n.depth}</text>
        ${refMark ? `<text x="${item.x + nodeW - 5}" y="${item.y + 14}" text-anchor="end" fill="${palette.muted}" font-family='${sansFamily}' font-size="10">${refMark}</text>` : ""}
        <text x="${item.x + nodeW / 2}" y="${item.y + 42}" text-anchor="middle" fill="${palette.text}" font-family='${serifFamily}' font-size="24" font-weight="700">${chXml}</text>
      </g>`;
  });

  const innerContent = `${defsMarkup}${linkPaths.join("")}${dupLinkPaths.join("")}${nodeGroups.join("")}`;
  const svgMarkup = `<svg class="stree-svg" xmlns="http://www.w3.org/2000/svg" width="${svgW}" height="${svgH}" viewBox="0 0 ${svgW} ${svgH}">${innerContent}</svg>`;

  // Exportable self-contained SVG with solid paper background + footer title
  const footerH = 34;
  const exportH = svgH + footerH;
  const exportTitle = `沮诵 TSALONGS · 「${escapeXml(targetChar)}」合成树 · Depth ${root.depth}`;
  const exportSvgMarkup = `<svg xmlns="http://www.w3.org/2000/svg" width="${svgW}" height="${exportH}" viewBox="0 0 ${svgW} ${exportH}">
    <rect x="0" y="0" width="${svgW}" height="${exportH}" fill="${palette.bg}" />
    <g>${innerContent}</g>
    <line x1="20" y1="${svgH + 4}" x2="${svgW - 20}" y2="${svgH + 4}" stroke="${palette.dot}" stroke-width="1" />
    <text x="${svgW - 20}" y="${svgH + 22}" text-anchor="end" fill="${palette.muted}" font-family='${serifFamily}' font-size="12">${exportTitle}</text>
  </svg>`;

  return { svgMarkup, exportSvgMarkup, nodesById, svgW, svgH };
}

async function exportSvgToPng(
  svgString: string,
  width: number,
  height: number,
  filename: string
): Promise<void> {
  // Choose crisp scale while keeping canvas safely under browser max dimension limits
  const maxDim = Math.max(width, height);
  const scale = maxDim > 3600 ? 1 : maxDim > 1800 ? 1.5 : 2;
  const canvasW = Math.max(1, Math.round(width * scale));
  const canvasH = Math.max(1, Math.round(height * scale));

  const blob = new Blob([svgString], { type: "image/svg+xml;charset=utf-8" });
  const url = URL.createObjectURL(blob);

  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error("图片渲染失败"));
      image.src = url;
    });

    const canvas = document.createElement("canvas");
    canvas.width = canvasW;
    canvas.height = canvasH;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("无法创建画布上下文");
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    ctx.drawImage(img, 0, 0, width, height);

    const pngBlob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("PNG 导出失败"))), "image/png");
    });

    const dlUrl = URL.createObjectURL(pngBlob);
    const a = document.createElement("a");
    a.href = dlUrl;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(dlUrl), 1500);
  } finally {
    URL.revokeObjectURL(url);
  }
}

/**
 * Mounts an interactive synthesis tree widget into `container` with:
 * - Horizontal / Vertical true tree views
 * - Expand all duplicate nodes toggle
 * - Zoom (- / 100% / + / fit width / Ctrl+Wheel)
 * - Adjustable board height (presets + smooth bottom drag handle)
 * - Save high-DPI PNG image
 * - Hover detail strip + node drill-down & optional recipe edit jump
 */
export function mountSynthesisTreeWidget(
  container: HTMLElement,
  opts: SynthesisTreeWidgetOptions
): void {
  widgetCleanups.get(container)?.();
  widgetCleanups.delete(container);

  let orientation: TreeOrientation = opts.orientation;
  let expandDuplicates = opts.expandDuplicates;
  let linkDuplicates = Boolean(opts.linkDuplicates) && !expandDuplicates;
  let userAdjustedZoom = typeof opts.zoom === "number";
  let zoom = typeof opts.zoom === "number" ? opts.zoom : 1;
  let boardHeight = Math.max(MIN_BOARD_HEIGHT, Math.min(MAX_BOARD_HEIGHT, opts.boardHeight));
  let activeObserver: ResizeObserver | null = null;
  let activeRaf: number | null = null;

  const cleanup = () => {
    if (activeObserver) {
      activeObserver.disconnect();
      activeObserver = null;
    }
    if (activeRaf !== null) {
      window.cancelAnimationFrame(activeRaf);
      activeRaf = null;
    }
  };
  widgetCleanups.set(container, cleanup);

  const render = () => {
    cleanup();
    const theme = getActiveTheme();
    const palette = getTreePalette(theme);
    const { root, truncated, hasDuplicates } = buildSynthesisTree(
      opts.targetChar,
      opts.edgeMap,
      expandDuplicates
    );
    const built = buildTreeSvg(root, orientation, palette, opts.targetChar, linkDuplicates);
    if (!userAdjustedZoom) {
      const approxAvail = Math.max(240, (container.clientWidth || 600) - 24);
      zoom = computeDefaultTreeZoom(built.svgW, approxAvail);
    }
    const zoomPct = Math.round(zoom * 100);

    const legendItems = opts.showSourceLegend
      ? `
        <span><i class="stree-dot is-root"></i>目标</span>
        <span><i class="stree-dot is-live"></i>实盘</span>
        <span><i class="stree-dot is-preset"></i>预设</span>
        <span><i class="stree-dot is-starter"></i>五行</span>
        <span><i class="stree-dot is-ref"></i>↗ 重复</span>
      `
      : `
        <span><i class="stree-dot is-root"></i>当前字</span>
        <span><i class="stree-dot is-live"></i>合成字</span>
        <span><i class="stree-dot is-starter"></i>五行</span>
        <span><i class="stree-dot is-ref"></i>↗ 重复</span>
      `;

    const defaultHoverBarHtml = `
      <div class="stree-legend">${legendItems}${truncated ? ` <span class="stree-warn">（节点过多已截断至 ${MAX_RENDER_NODES} 个）</span>` : ""}</div>
      <span class="stree-hint">悬停查看配方 · 点击节点跳转</span>
    `;

    container.innerHTML = `
      <div class="stree-shell">
        <div class="stree-toolbar">
          <div class="stree-tool-group">
            <div class="stree-seg">
              <button class="stree-seg-btn${orientation === "h" ? " is-active" : ""}" data-stree-orient="h" type="button">横向</button>
              <button class="stree-seg-btn${orientation === "v" ? " is-active" : ""}" data-stree-orient="v" type="button">竖向</button>
            </div>
            <label class="stree-check" title="${hasDuplicates ? "切换是否完整展开重复出现的共享子树" : "当前树无重复子树"}">
              <input id="stree-expand-dup" type="checkbox" ${expandDuplicates ? "checked" : ""} />
              <span>展开重复节点</span>
            </label>
            <label class="stree-check" title="${hasDuplicates ? "用虚线曲线将重复节点连向对应的已展开节点" : "当前树无重复子树"}">
              <input id="stree-link-dup" type="checkbox" ${linkDuplicates ? "checked" : ""} />
              <span>连接重复节点</span>
            </label>
          </div>
          <div class="stree-tool-group">
            <button class="stree-btn" data-stree-zoom="out" type="button" title="缩小">−</button>
            <button class="stree-btn" data-stree-zoom="reset" type="button" title="重置 100%">${zoomPct}%</button>
            <button class="stree-btn" data-stree-zoom="in" type="button" title="放大">+</button>
            <button class="stree-btn" data-stree-zoom="fit" type="button" title="缩放至适应宽度">适宽</button>
            <button class="stree-btn is-accent" data-stree-save="png" type="button" title="导出高清 PNG 图片">保存图片</button>
          </div>
        </div>

        <div class="stree-hoverbar" id="stree-hoverbar">${defaultHoverBarHtml}</div>

        <div class="stree-viewport" id="stree-viewport" style="height:${Math.round(boardHeight)}px;">
          ${built.svgMarkup}
        </div>

        <div class="stree-resizer" id="stree-resizer" title="上下拖动调节合成树画板高度，双击复位">
          <span class="stree-resizer-grip"></span>
        </div>
      </div>
    `;

    const syncSvgSize = () => {
      const svgEl = container.querySelector<SVGSVGElement>(".stree-svg");
      if (svgEl) {
        svgEl.style.width = `${Math.ceil(built.svgW * zoom)}px`;
        svgEl.style.height = `${Math.ceil(built.svgH * zoom)}px`;
      }
    };
    syncSvgSize();

    const applyZoom = (nextZoom: number, manual = true) => {
      if (manual) userAdjustedZoom = true;
      zoom = Math.max(0.35, Math.min(1.8, Math.round(nextZoom * 100) / 100));
      opts.onZoomChange?.(zoom);
      syncSvgSize();
      const resetBtn = container.querySelector<HTMLButtonElement>('[data-stree-zoom="reset"]');
      if (resetBtn) resetBtn.textContent = `${Math.round(zoom * 100)}%`;
    };

    const syncAutoZoom = () => {
      if (userAdjustedZoom) return;
      const vp = container.querySelector<HTMLDivElement>("#stree-viewport");
      if (!vp || vp.clientWidth <= 0) return;
      const avail = Math.max(240, vp.clientWidth - 24);
      const next = computeDefaultTreeZoom(built.svgW, avail);
      if (Math.abs(next - zoom) >= 0.01) {
        applyZoom(next, false);
      }
    };

    const vpEl = container.querySelector<HTMLDivElement>("#stree-viewport");
    if (!userAdjustedZoom && vpEl) {
      activeRaf = window.requestAnimationFrame(() => {
        activeRaf = null;
        syncAutoZoom();
      });
      if (typeof ResizeObserver !== "undefined") {
        activeObserver = new ResizeObserver(() => {
          syncAutoZoom();
        });
        activeObserver.observe(vpEl);
      }
    }

    const applyBoardHeight = (nextHeight: number, persist = true) => {
      boardHeight = Math.max(MIN_BOARD_HEIGHT, Math.min(MAX_BOARD_HEIGHT, Math.round(nextHeight)));
      const vp = container.querySelector<HTMLDivElement>("#stree-viewport");
      if (vp) vp.style.height = `${boardHeight}px`;
      if (persist) {
        saveTreeBoardHeight(boardHeight);
        opts.onBoardHeightChange?.(boardHeight);
      }
    };

    // Orientation switch
    container.querySelectorAll<HTMLButtonElement>("[data-stree-orient]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const next = btn.dataset.streeOrient === "v" ? "v" : "h";
        if (next === orientation) return;
        orientation = next;
        userAdjustedZoom = false;
        opts.onOrientationChange?.(orientation);
        render();
      });
    });

    // Expand duplicates toggle
    container.querySelector<HTMLInputElement>("#stree-expand-dup")?.addEventListener("change", (ev) => {
      expandDuplicates = (ev.target as HTMLInputElement).checked;
      if (expandDuplicates && linkDuplicates) {
        linkDuplicates = false;
        opts.onLinkDuplicatesChange?.(false);
      }
      userAdjustedZoom = false;
      opts.onExpandDuplicatesChange?.(expandDuplicates);
      render();
    });

    // Link duplicates toggle
    container.querySelector<HTMLInputElement>("#stree-link-dup")?.addEventListener("change", (ev) => {
      linkDuplicates = (ev.target as HTMLInputElement).checked;
      if (linkDuplicates && expandDuplicates) {
        expandDuplicates = false;
        opts.onExpandDuplicatesChange?.(false);
      }
      userAdjustedZoom = false;
      opts.onLinkDuplicatesChange?.(linkDuplicates);
      render();
    });

    // Zoom controls
    container.querySelector<HTMLButtonElement>('[data-stree-zoom="out"]')?.addEventListener("click", () => {
      applyZoom(zoom - 0.15);
    });
    container.querySelector<HTMLButtonElement>('[data-stree-zoom="in"]')?.addEventListener("click", () => {
      applyZoom(zoom + 0.15);
    });
    container.querySelector<HTMLButtonElement>('[data-stree-zoom="reset"]')?.addEventListener("click", () => {
      applyZoom(1);
    });
    container.querySelector<HTMLButtonElement>('[data-stree-zoom="fit"]')?.addEventListener("click", () => {
      const vp = container.querySelector<HTMLDivElement>("#stree-viewport");
      const avail = Math.max(240, (vp?.clientWidth ?? 600) - 24);
      applyZoom(Math.min(1, avail / built.svgW));
    });

    // Ctrl + Wheel zoom inside viewport
    container.querySelector<HTMLDivElement>("#stree-viewport")?.addEventListener(
      "wheel",
      (ev) => {
        if (!ev.ctrlKey) return;
        ev.preventDefault();
        applyZoom(zoom + (ev.deltaY < 0 ? 0.1 : -0.1));
      },
      { passive: false }
    );

    // Drag bottom resizer to adjust board height smoothly
    const resizer = container.querySelector<HTMLDivElement>("#stree-resizer");
    if (resizer) {
      let dragging = false;
      let startY = 0;
      let startH = boardHeight;
      resizer.addEventListener("pointerdown", (ev) => {
        if (ev.button !== 0) return;
        ev.preventDefault();
        dragging = true;
        startY = ev.clientY;
        startH = boardHeight;
        resizer.setPointerCapture(ev.pointerId);
        resizer.classList.add("is-dragging");
      });
      resizer.addEventListener("pointermove", (ev) => {
        if (!dragging) return;
        applyBoardHeight(startH + (ev.clientY - startY), false);
      });
      const finishResize = () => {
        if (!dragging) return;
        dragging = false;
        resizer.classList.remove("is-dragging");
        applyBoardHeight(boardHeight, true);
      };
      resizer.addEventListener("pointerup", finishResize);
      resizer.addEventListener("pointercancel", finishResize);
      resizer.addEventListener("dblclick", () => applyBoardHeight(480, true));
    }

    // Export high-DPI PNG
    const saveBtn = container.querySelector<HTMLButtonElement>('[data-stree-save="png"]');
    saveBtn?.addEventListener("click", async () => {
      if (!saveBtn) return;
      saveBtn.disabled = true;
      const oldText = saveBtn.textContent ?? "保存图片";
      saveBtn.textContent = "导出中…";
      try {
        await exportSvgToPng(
          built.exportSvgMarkup,
          built.svgW,
          built.svgH + 34,
          `沮诵-${opts.targetChar}-合成树.png`
        );
        opts.onNotice?.(`已保存「${opts.targetChar}」合成树图片`);
      } catch (err) {
        opts.onNotice?.(err instanceof Error ? err.message : "图片导出失败", true);
      } finally {
        saveBtn.disabled = false;
        saveBtn.textContent = oldText;
      }
    });

    // Hover detail & click drill-down on nodes
    const hoverBar = container.querySelector<HTMLDivElement>("#stree-hoverbar");
    let showingNodeInfo = false;
    const resetHoverBar = () => {
      if (!hoverBar || !showingNodeInfo) return;
      hoverBar.innerHTML = defaultHoverBarHtml;
      showingNodeInfo = false;
    };

    container.querySelector<HTMLDivElement>(".stree-shell")?.addEventListener("click", (ev) => {
      const target = ev.target instanceof Element ? ev.target : null;
      if (!target) return;
      if (target.closest(".stree-node, button, a, input, label, select, textarea, .stree-resizer")) {
        return;
      }
      resetHoverBar();
    });

    const dupLinkEls = Array.from(container.querySelectorAll<SVGPathElement>(".stree-dup-link"));
    const highlightDupLinks = (nodeId: number | null, char: string | null) => {
      if (dupLinkEls.length === 0) return;
      if (nodeId === null || !char) {
        dupLinkEls.forEach((p) => {
          p.classList.remove("is-highlight", "is-dim");
        });
        return;
      }
      let anyMatch = false;
      for (const p of dupLinkEls) {
        const match =
          p.dataset.dupChar === char ||
          Number(p.dataset.dupSrc) === nodeId ||
          Number(p.dataset.dupDst) === nodeId;
        if (match) anyMatch = true;
      }
      dupLinkEls.forEach((p) => {
        const match =
          p.dataset.dupChar === char ||
          Number(p.dataset.dupSrc) === nodeId ||
          Number(p.dataset.dupDst) === nodeId;
        p.classList.toggle("is-highlight", anyMatch && match);
        p.classList.toggle("is-dim", anyMatch && !match);
      });
    };

    container.querySelectorAll<SVGGElement>(".stree-node").forEach((g) => {
      g.addEventListener("mouseenter", () => {
        const id = Number(g.dataset.nodeId);
        const n = built.nodesById.get(id);
        if (!n || !hoverBar) return;
        highlightDupLinks(id, n.char);
        const pairParts = n.pairKey ? n.pairKey.split("|") : [];
        const formula =
          pairParts.length === 2
            ? `<strong>${escapeHtml(n.char)}</strong> ← ${escapeHtml(pairParts[0])} + ${escapeHtml(pairParts[1])}${n.reason ? `（${escapeHtml(n.reason)}）` : ""}`
            : `<strong>${escapeHtml(n.char)}</strong>（五行本元）`;
        const srcTag = opts.showSourceLegend && !n.isStarter
          ? n.fromLive
            ? `<span class="stree-badge is-live">实盘 · ${escapeHtml(n.source || "live")}</span>`
            : `<span class="stree-badge is-preset">预设 · ${escapeHtml((n.source || "").replace(/^preset:/, "") || "preset")}</span>`
          : "";
        const refTag = n.refOnly ? `<span class="stree-ref-tag">↗ 重复子树</span>` : "";
        const editBtn =
          opts.onEditRecipe && pairParts.length === 2
            ? `<button class="stree-btn" type="button" data-stree-edit-a="${escapeHtml(pairParts[0])}" data-stree-edit-b="${escapeHtml(pairParts[1])}">改此配方</button>`
            : "";

        hoverBar.innerHTML = `
          <span class="stree-hover-info">
            <strong>D${n.depth}</strong> ${formula} ${srcTag} ${refTag}
          </span>
          ${editBtn}
        `;
        showingNodeInfo = true;
        hoverBar.querySelector<HTMLButtonElement>("[data-stree-edit-a]")?.addEventListener("click", (ev) => {
          const btn = ev.currentTarget as HTMLButtonElement;
          const a = btn.dataset.streeEditA ?? "";
          const b = btn.dataset.streeEditB ?? "";
          if (a && b) opts.onEditRecipe?.(a, b);
        });
      });

      g.addEventListener("mouseleave", () => {
        highlightDupLinks(null, null);
      });

      g.addEventListener("click", () => {
        const ch = g.dataset.drillChar ?? "";
        if (ch && ch !== opts.targetChar) {
          opts.onDrillChar?.(ch);
        }
      });
    });
  };

  render();
}
