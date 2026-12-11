import "./stats-modal.css";
import type { StatsResponse } from "../../shared/protocol.ts";
import {
  STARTER_CHARS,
  TONGYONG_TOTAL_COUNT,
  getCharLevel,
  getTongyongIndex,
} from "../../shared/tongyong-charset.ts";
import { CHRONICLE_MILESTONES, evaluateChronicle } from "../state/chronicle.ts";
import type { LocalSaveState } from "../state/storage.ts";

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function formatShortDate(ts: number): string {
  try {
    const d = new Date(ts);
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${m}-${day}`;
  } catch {
    return "";
  }
}

export interface DepthBin {
  minDepth: number;
  maxDepth: number;
  label: string;
  count: number;
  chars: string[];
}

export interface HeatmapBin {
  start: number;
  end: number;
  count: number;
  capacity: number;
  chars: string[];
}

export interface PlayerStatsSummary {
  totalDiscovered: number;
  totalPool: number;
  pct: number;
  firstCount: number;
  bookmarkCount: number;
  successRecipes: number;
  failedPairs: number;
  chronicleDone: number;
  chronicleTotal: number;
  levelCounts: { l1: number; l2: number; l3: number };
  depthHistogram: Array<{ depth: number; count: number }>;
  depthBins: DepthBin[];
  maxDepth: number;
  meanDepth: number;
  heatmapBins: HeatmapBin[];
  timelinePoints: Array<{ ts: number; count: number }>;
  topHubs: Array<{ char: string; count: number }>;
}

export function buildAdaptiveDepthBins(
  depthCharsMap: Map<number, string[]>,
  maxDepth: number
): DepthBin[] {
  const bins: DepthBin[] = [];
  const d0Chars = [...(depthCharsMap.get(0) ?? [])];
  bins.push({
    minDepth: 0,
    maxDepth: 0,
    label: "D0",
    count: d0Chars.length,
    chars: d0Chars,
  });

  if (maxDepth <= 0) return bins;

  let step = 1;
  if (maxDepth <= 15) step = 1;
  else if (maxDepth <= 30) step = 2;
  else if (maxDepth <= 45) step = 3;
  else if (maxDepth <= 80) step = 5;
  else if (maxDepth <= 160) step = 10;
  else step = Math.ceil(maxDepth / 15 / 10) * 10;

  for (let start = 1; start <= maxDepth; start += step) {
    const end = Math.min(maxDepth, start + step - 1);
    const chars: string[] = [];
    for (let d = start; d <= end; d += 1) {
      const list = depthCharsMap.get(d);
      if (list && list.length > 0) {
        chars.push(...list);
      }
    }
    bins.push({
      minDepth: start,
      maxDepth: end,
      label: start === end ? `D${start}` : `${start}–${end}`,
      count: chars.length,
      chars,
    });
  }

  return bins;
}

export function computePlayerStats(state: LocalSaveState): PlayerStatsSummary {
  const levelCounts = { l1: 0, l2: 0, l3: 0 };
  const binCount = 81;
  const heatmapBins: HeatmapBin[] = Array.from({ length: binCount }, (_, idx) => {
    const start = idx * 100 + 1;
    const end = idx === binCount - 1 ? TONGYONG_TOTAL_COUNT : (idx + 1) * 100;
    return { start, end, count: 0, capacity: end - start + 1, chars: [] };
  });

  for (const ch of state.discovered) {
    const lv = getCharLevel(ch);
    if (lv === 1) levelCounts.l1 += 1;
    else if (lv === 2) levelCounts.l2 += 1;
    else if (lv === 3) levelCounts.l3 += 1;

    const tyIdx = getTongyongIndex(ch);
    if (tyIdx >= 1 && tyIdx <= TONGYONG_TOTAL_COUNT) {
      const binIdx = Math.min(binCount - 1, Math.floor((tyIdx - 1) / 100));
      heatmapBins[binIdx].count += 1;
      heatmapBins[binIdx].chars.push(ch);
    }
  }
  for (const bin of heatmapBins) {
    if (bin.chars.length > 1) {
      bin.chars.sort((a, b) => getTongyongIndex(a) - getTongyongIndex(b));
    }
  }

  // Personal BFS depth from Five Elements across local recipes
  const depth = new Map<string, number>();
  const queue: string[] = [];
  for (const ch of STARTER_CHARS) {
    depth.set(ch, 0);
    queue.push(ch);
  }
  const allRecipes = Object.values(state.recipes);
  const adj = new Map<string, number[]>();
  const hubCounts = new Map<string, number>();
  for (let i = 0; i < allRecipes.length; i += 1) {
    const r = allRecipes[i];
    hubCounts.set(r.a, (hubCounts.get(r.a) ?? 0) + 1);
    if (r.b !== r.a) {
      hubCounts.set(r.b, (hubCounts.get(r.b) ?? 0) + 1);
    }
    const la = adj.get(r.a);
    if (la) la.push(i);
    else adj.set(r.a, [i]);
    if (r.b !== r.a) {
      const lb = adj.get(r.b);
      if (lb) lb.push(i);
      else adj.set(r.b, [i]);
    }
  }
  let head = 0;
  while (head < queue.length) {
    const u = queue[head++];
    const list = adj.get(u);
    if (!list) continue;
    for (let k = 0; k < list.length; k += 1) {
      const r = allRecipes[list[k]];
      const da = depth.get(r.a);
      const db = depth.get(r.b);
      if (da === undefined || db === undefined) continue;
      const cand = Math.max(da, db) + 1;
      const prev = depth.get(r.result);
      if (prev === undefined || cand < prev) {
        depth.set(r.result, cand);
        queue.push(r.result);
      }
    }
  }

  let maxDepth = 0;
  let depthSum = 0;
  let depthChars = 0;
  const depthBuckets = new Map<number, number>();
  const depthCharsMap = new Map<number, string[]>();
  for (const ch of state.discovered) {
    const d = depth.get(ch);
    if (d === undefined) continue;
    depthBuckets.set(d, (depthBuckets.get(d) ?? 0) + 1);
    const list = depthCharsMap.get(d);
    if (list) list.push(ch);
    else depthCharsMap.set(d, [ch]);
    if (d > maxDepth) maxDepth = d;
    depthSum += d;
    depthChars += 1;
  }
  for (const list of depthCharsMap.values()) {
    if (list.length > 1) {
      list.sort((a, b) => getTongyongIndex(a) - getTongyongIndex(b));
    }
  }
  const depthHistogram: Array<{ depth: number; count: number }> = [];
  for (let d = 0; d <= maxDepth; d += 1) {
    depthHistogram.push({ depth: d, count: depthBuckets.get(d) ?? 0 });
  }
  const depthBins = buildAdaptiveDepthBins(depthCharsMap, maxDepth);

  // Cumulative discovery timeline by first time each result char appeared in local recipes
  const firstSeenTs = new Map<string, number>();
  for (const r of allRecipes) {
    if ((STARTER_CHARS as readonly string[]).includes(r.result)) continue;
    const prev = firstSeenTs.get(r.result);
    if (prev === undefined || r.discoveredAt < prev) {
      firstSeenTs.set(r.result, r.discoveredAt);
    }
  }
  const sortedTimes = Array.from(firstSeenTs.values())
    .filter((t) => Number.isFinite(t) && t > 0)
    .sort((a, b) => a - b);
  const timelinePoints: Array<{ ts: number; count: number }> = [];
  if (sortedTimes.length > 0) {
    timelinePoints.push({ ts: sortedTimes[0], count: STARTER_CHARS.length });
    const stride = Math.max(1, Math.floor(sortedTimes.length / 48));
    for (let i = 0; i < sortedTimes.length; i += stride) {
      timelinePoints.push({ ts: sortedTimes[i], count: STARTER_CHARS.length + i + 1 });
    }
    const lastTs = sortedTimes[sortedTimes.length - 1];
    const lastCount = STARTER_CHARS.length + sortedTimes.length;
    if (timelinePoints[timelinePoints.length - 1].count !== lastCount) {
      timelinePoints.push({ ts: lastTs, count: lastCount });
    }
  }

  const topHubs = Array.from(hubCounts.entries())
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 8)
    .map(([char, count]) => ({ char, count }));

  const chronicleStatuses = evaluateChronicle(state);
  const chronicleDone = chronicleStatuses.filter((s) => s.unlocked).length;

  return {
    totalDiscovered: state.discovered.length,
    totalPool: TONGYONG_TOTAL_COUNT,
    pct: (state.discovered.length / TONGYONG_TOTAL_COUNT) * 100,
    firstCount: state.firstDiscoveries.length,
    bookmarkCount: state.bookmarks.length,
    successRecipes: allRecipes.length,
    failedPairs: state.failedPairs.length,
    chronicleDone,
    chronicleTotal: CHRONICLE_MILESTONES.length,
    levelCounts,
    depthHistogram,
    depthBins,
    maxDepth,
    meanDepth: depthChars > 0 ? depthSum / depthChars : 0,
    heatmapBins,
    timelinePoints,
    topHubs,
  };
}

function buildRingGaugeSvg(
  personalPct: number,
  discovered: number,
  worldPct: number | null
): string {
  const size = 138;
  const cx = size / 2;
  const cy = size / 2;
  const rOuter = 58;
  const cOuter = 2 * Math.PI * rOuter;
  const pRatio = Math.max(0, Math.min(1, personalPct / 100));
  const dashOuter = cOuter * pRatio;

  const rInner = 47;
  const cInner = 2 * Math.PI * rInner;
  const wRatio = worldPct !== null ? Math.max(0, Math.min(1, worldPct / 100)) : 0;
  const dashInner = cInner * wRatio;

  return `
    <svg class="stats-ring-svg" viewBox="0 0 ${size} ${size}" aria-hidden="true">
      <circle cx="${cx}" cy="${cy}" r="${rOuter}" fill="none" stroke="var(--bg-panel)" stroke-width="8" />
      <circle
        cx="${cx}" cy="${cy}" r="${rOuter}" fill="none"
        stroke="var(--accent-jade)" stroke-width="8"
        stroke-dasharray="${dashOuter.toFixed(2)} ${cOuter.toFixed(2)}"
        transform="rotate(-90 ${cx} ${cy})"
      />
      ${
        worldPct !== null
          ? `
            <circle cx="${cx}" cy="${cy}" r="${rInner}" fill="none" stroke="var(--line-subtle)" stroke-opacity="0.35" stroke-width="4" />
            <circle
              cx="${cx}" cy="${cy}" r="${rInner}" fill="none"
              stroke="var(--accent-gold)" stroke-width="4"
              stroke-dasharray="${dashInner.toFixed(2)} ${cInner.toFixed(2)}"
              transform="rotate(-90 ${cx} ${cy})"
            />
          `
          : ""
      }
      <text x="${cx}" y="${cy - 2}" text-anchor="middle" fill="var(--ink-primary)" font-family="var(--font-serif)" font-size="24" font-weight="700">${discovered}</text>
      <text x="${cx}" y="${cy + 15}" text-anchor="middle" fill="var(--ink-muted)" font-size="11">${personalPct.toFixed(2)}%</text>
      <text x="${cx}" y="${cy + 29}" text-anchor="middle" fill="var(--ink-muted)" font-size="9">/ ${TONGYONG_TOTAL_COUNT}</text>
    </svg>`;
}

function buildDepthChartSvg(bins: DepthBin[]): string {
  const w = 620;
  const h = 160;
  const padL = 22;
  const padR = 14;
  const padT = 22;
  const padB = 28;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;
  const maxVal = Math.max(1, ...bins.map((b) => b.count));
  const n = Math.max(1, bins.length);
  const slotW = plotW / n;
  const barW = Math.min(34, Math.max(12, slotW * 0.64));

  const gridLines = [0.25, 0.5, 0.75, 1]
    .map((ratio) => {
      const y = padT + plotH * (1 - ratio);
      return `<line x1="${padL}" y1="${y.toFixed(1)}" x2="${w - padR}" y2="${y.toFixed(1)}" stroke="var(--line-subtle)" stroke-dasharray="2 3" stroke-width="1" />`;
    })
    .join("");

  const bars = bins
    .map((item, idx) => {
      const bh = item.count > 0 ? Math.max(3, (item.count / maxVal) * plotH) : 0;
      const slotX = padL + slotW * idx;
      const cx = slotX + slotW / 2;
      const x = cx - barW / 2;
      const y = padT + plotH - bh;
      const fill = item.minDepth === 0 && item.maxDepth === 0 ? "var(--accent-gold)" : "var(--accent-jade)";
      const labelFontSize = n > 14 ? 9.5 : 10.5;
      return `
        <g class="stats-depth-bin" data-depth-idx="${idx}" tabindex="0" role="button" aria-label="${escapeHtml(item.label)}：${item.count} 字">
          <rect class="stats-depth-hit" x="${(slotX + 1).toFixed(1)}" y="${padT - 6}" width="${Math.max(4, slotW - 2).toFixed(1)}" height="${(plotH + padB + 4).toFixed(1)}" />
          <rect class="stats-depth-bar" x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${bh.toFixed(1)}" fill="${fill}" />
          ${item.count > 0 ? `<text class="stats-depth-val" x="${cx.toFixed(1)}" y="${(y - 5).toFixed(1)}" text-anchor="middle" fill="var(--ink-secondary)" font-size="10">${item.count}</text>` : ""}
          <text class="stats-depth-lbl" x="${cx.toFixed(1)}" y="${h - 9}" text-anchor="middle" fill="var(--ink-muted)" font-size="${labelFontSize}">${escapeHtml(item.label)}</text>
          <rect class="stats-depth-underline" x="${(cx - Math.min(barW * 0.6, 12)).toFixed(1)}" y="${h - 4}" width="${(Math.min(barW * 0.6, 12) * 2).toFixed(1)}" height="2" />
        </g>`;
    })
    .join("");

  return `
    <svg class="stats-svg" viewBox="0 0 ${w} ${h}" role="img" aria-label="个人合成深度分布图">
      ${gridLines}
      <line x1="${padL}" y1="${padT + plotH}" x2="${w - padR}" y2="${padT + plotH}" stroke="var(--ink-muted)" stroke-width="1" />
      ${bars}
    </svg>`;
}

function buildHeatmapSvg(bins: HeatmapBin[]): string {
  const w = 780;
  const h = 84;
  const padL = 8;
  const padR = 8;
  const padT = 18;
  const padB = 22;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;
  const step = plotW / bins.length;
  const barW = Math.max(4, step - 1.6);

  const l1SplitX = padL + 35 * step;
  const l2SplitX = padL + 65 * step;

  const rects = bins
    .map((b, idx) => {
      const ratio = b.count / Math.max(1, b.capacity);
      const x = padL + idx * step;
      const fillH = ratio > 0 ? Math.max(4, ratio * plotH) : 0;
      const y = padT + plotH - fillH;
      const color = idx < 35 ? "var(--accent-jade)" : idx < 65 ? "var(--accent-gold)" : "var(--accent-cinnabar)";
      const opacity = ratio > 0 ? (0.35 + ratio * 0.65).toFixed(2) : "0";
      return `
        <g class="stats-heat-bin" data-heat-idx="${idx}" tabindex="0" role="button" aria-label="#${String(b.start).padStart(4, "0")}–#${String(b.end).padStart(4, "0")}：已解锁 ${b.count} / ${b.capacity} 字">
          <rect class="stats-heat-track" x="${x.toFixed(1)}" y="${padT}" width="${barW.toFixed(1)}" height="${plotH}" fill="var(--bg-panel)" />
          ${fillH > 0 ? `<rect class="stats-heat-fill" x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${fillH.toFixed(1)}" fill="${color}" fill-opacity="${opacity}" />` : ""}
        </g>`;
    })
    .join("");

  return `
    <svg class="stats-svg" viewBox="0 0 ${w} ${h}" role="img" aria-label="通规 8105 字表解锁密度分布图">
      ${rects}
      <line x1="${l1SplitX.toFixed(1)}" y1="${padT - 4}" x2="${l1SplitX.toFixed(1)}" y2="${padT + plotH + 4}" stroke="var(--ink-muted)" stroke-dasharray="2 2" stroke-width="1" />
      <line x1="${l2SplitX.toFixed(1)}" y1="${padT - 4}" x2="${l2SplitX.toFixed(1)}" y2="${padT + plotH + 4}" stroke="var(--ink-muted)" stroke-dasharray="2 2" stroke-width="1" />
      <text x="${(padL + 17.5 * step).toFixed(1)}" y="11" text-anchor="middle" fill="var(--ink-muted)" font-size="10">一级字（#0001–#3500）</text>
      <text x="${(padL + 50 * step).toFixed(1)}" y="11" text-anchor="middle" fill="var(--ink-muted)" font-size="10">二级字（#3501–#6500）</text>
      <text x="${(padL + 73 * step).toFixed(1)}" y="11" text-anchor="middle" fill="var(--ink-muted)" font-size="10">三级（#6501–#8105）</text>
      <text x="${padL}" y="${h - 5}" fill="var(--ink-muted)" font-size="9">#0001</text>
      <text x="${l1SplitX.toFixed(1)}" y="${h - 5}" text-anchor="middle" fill="var(--ink-muted)" font-size="9">#3500</text>
      <text x="${l2SplitX.toFixed(1)}" y="${h - 5}" text-anchor="middle" fill="var(--ink-muted)" font-size="9">#6500</text>
      <text x="${w - padR}" y="${h - 5}" text-anchor="end" fill="var(--ink-muted)" font-size="9">#8105</text>
    </svg>`;
}

function buildTimelineSvg(points: Array<{ ts: number; count: number }>): string {
  if (points.length < 2) {
    return `<div class="stats-empty">完成更多合成后，此处将绘制你的累计解锁成长曲线。</div>`;
  }
  const w = 380;
  const h = 148;
  const padL = 32;
  const padR = 14;
  const padT = 16;
  const padB = 24;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;

  const minTs = points[0].ts;
  const maxTs = Math.max(minTs + 1, points[points.length - 1].ts);
  const maxY = Math.max(10, points[points.length - 1].count);

  const coords = points.map((p, idx) => {
    const xRatio =
      maxTs > minTs + 1 ? (p.ts - minTs) / (maxTs - minTs) : idx / Math.max(1, points.length - 1);
    const x = padL + xRatio * plotW;
    const y = padT + plotH * (1 - p.count / maxY);
    return { x, y, p };
  });

  const linePts = coords.map((c) => `${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(" ");
  const areaPath = `M${padL},${padT + plotH} L${coords
    .map((c) => `${c.x.toFixed(1)},${c.y.toFixed(1)}`)
    .join(" L")} L${coords[coords.length - 1].x.toFixed(1)},${padT + plotH} Z`;
  const last = coords[coords.length - 1];

  return `
    <svg class="stats-svg" viewBox="0 0 ${w} ${h}" role="img" aria-label="探索累计成长曲线">
      <line x1="${padL}" y1="${padT}" x2="${w - padR}" y2="${padT}" stroke="var(--line-subtle)" stroke-dasharray="2 3" />
      <line x1="${padL}" y1="${(padT + plotH / 2).toFixed(1)}" x2="${w - padR}" y2="${(padT + plotH / 2).toFixed(1)}" stroke="var(--line-subtle)" stroke-dasharray="2 3" />
      <line x1="${padL}" y1="${padT + plotH}" x2="${w - padR}" y2="${padT + plotH}" stroke="var(--ink-muted)" />
      <path d="${areaPath}" fill="var(--accent-jade)" fill-opacity="0.16" />
      <polyline fill="none" stroke="var(--accent-jade)" stroke-width="2" points="${linePts}" />
      <circle cx="${last.x.toFixed(1)}" cy="${last.y.toFixed(1)}" r="3.5" fill="var(--accent-cinnabar)" />
      <text x="${padL - 4}" y="${padT + 4}" text-anchor="end" fill="var(--ink-muted)" font-size="9">${maxY}</text>
      <text x="${padL - 4}" y="${(padT + plotH / 2 + 3).toFixed(1)}" text-anchor="end" fill="var(--ink-muted)" font-size="9">${Math.round(maxY / 2)}</text>
      <text x="${padL - 4}" y="${padT + plotH + 3}" text-anchor="end" fill="var(--ink-muted)" font-size="9">0</text>
      <text x="${padL}" y="${h - 6}" fill="var(--ink-muted)" font-size="9">${escapeHtml(formatShortDate(minTs))}</text>
      <text x="${w - padR}" y="${h - 6}" text-anchor="end" fill="var(--ink-muted)" font-size="9">${escapeHtml(formatShortDate(maxTs))}</text>
    </svg>`;
}

export interface StatsModalOptions {
  save: LocalSaveState;
  globalStats: StatsResponse | null;
  onOpenChar?: (char: string) => void;
}

export function renderStatsModal(bodyEl: HTMLElement, options: StatsModalOptions): void {
  const { save, globalStats, onOpenChar } = options;
  const s = computePlayerStats(save);
  const worldPct = globalStats
    ? (globalStats.totalDiscovered / Math.max(1, globalStats.totalPool)) * 100
    : null;

  const firstRate = s.totalDiscovered > 0 ? ((s.firstCount / s.totalDiscovered) * 100).toFixed(1) : "0.0";
  const totalAttempts = s.successRecipes + s.failedPairs;
  const successRate = totalAttempts > 0 ? ((s.successRecipes / totalAttempts) * 100).toFixed(1) : "—";

  const l1Pct = (s.levelCounts.l1 / 3500) * 100;
  const l2Pct = (s.levelCounts.l2 / 3000) * 100;
  const l3Pct = (s.levelCounts.l3 / 1605) * 100;
  const totalDiscNonZero = Math.max(1, s.totalDiscovered);
  const shareL1 = (s.levelCounts.l1 / totalDiscNonZero) * 100;
  const shareL2 = (s.levelCounts.l2 / totalDiscNonZero) * 100;
  const shareL3 = (s.levelCounts.l3 / totalDiscNonZero) * 100;

  const maxHubCount = Math.max(1, s.topHubs[0]?.count ?? 1);
  const hubsHtml =
    s.topHubs.length === 0
      ? `<div class="stats-empty">尚未记录合成配方，快去造字吧。</div>`
      : `<div class="stats-hub-list">${s.topHubs
          .map((h) => {
            const pct = (h.count / maxHubCount) * 100;
            return `
              <div class="stats-hub-row">
                <button class="stats-hub-char" type="button" data-stats-char="${escapeHtml(h.char)}" title="点击查看「${escapeHtml(h.char)}」字笺">${escapeHtml(h.char)}</button>
                <div class="stats-hub-bar-track"><div class="stats-hub-bar-fill" style="width:${pct.toFixed(1)}%"></div></div>
                <span class="stats-hub-count">${h.count} 次</span>
              </div>`;
          })
          .join("")}</div>`;

  bodyEl.innerHTML = `
    <div class="stats-body">
      <section class="stats-card">
        <div class="stats-hero">
          <div class="stats-ring-wrap">
            ${buildRingGaugeSvg(s.pct, s.totalDiscovered, worldPct)}
            <div class="stats-ring-legend">
              <span><i class="stats-ring-dot" style="background:var(--accent-jade)"></i>个人 ${s.pct.toFixed(2)}%</span>
              ${
                globalStats && worldPct !== null
                  ? `<span><i class="stats-ring-dot" style="background:var(--accent-gold)"></i>世界 ${worldPct.toFixed(2)}%</span>`
                  : ""
              }
            </div>
          </div>

          <div class="stats-kpi-grid">
            <div class="stats-kpi">
              <span class="stats-kpi-label">个人收录</span>
              <span class="stats-kpi-val">${s.totalDiscovered}</span>
              <span class="stats-kpi-note">距大成尚余 ${s.totalPool - s.totalDiscovered} 字</span>
            </div>
            <div class="stats-kpi">
              <span class="stats-kpi-label">全服收录</span>
              <span class="stats-kpi-val">${globalStats ? globalStats.totalDiscovered : "—"}</span>
              <span class="stats-kpi-note">${globalStats && worldPct !== null ? `占通规 ${worldPct.toFixed(2)}%` : "离线暂不可用"}</span>
            </div>
            <div class="stats-kpi">
              <span class="stats-kpi-label">已知配方</span>
              <span class="stats-kpi-val">${totalAttempts}</span>
              <span class="stats-kpi-note">${s.successRecipes} 成功 · ${s.failedPairs} 失败（${successRate}${successRate === "—" ? "" : "%"}）</span>
            </div>
            <div class="stats-kpi">
              <span class="stats-kpi-label">始制文字</span>
              <span class="stats-kpi-val">${s.firstCount}</span>
              <span class="stats-kpi-note">占个人字库 ${firstRate}%</span>
            </div>
            <div class="stats-kpi">
              <span class="stats-kpi-label">最大深度</span>
              <span class="stats-kpi-val">D${s.maxDepth}</span>
              <span class="stats-kpi-note">平均层深 ${s.meanDepth.toFixed(2)}</span>
            </div>
            <div class="stats-kpi">
              <span class="stats-kpi-label">纪略录成</span>
              <span class="stats-kpi-val">${s.chronicleDone} / ${s.chronicleTotal}</span>
              <span class="stats-kpi-note">已完成 ${Math.round((s.chronicleDone / s.chronicleTotal) * 100)}%</span>
            </div>
          </div>
        </div>
      </section>

      <section class="stats-card">
        <div class="stats-card-head">
          <span class="stats-card-title">通规分级统计</span>
        </div>
        <div class="stats-stack-wrap">
          <div class="stats-stack-bar" title="个人字库按通规等级构成比例">
            <div class="stats-stack-seg is-l1" style="width:${shareL1.toFixed(2)}%"></div>
            <div class="stats-stack-seg is-l2" style="width:${shareL2.toFixed(2)}%"></div>
            <div class="stats-stack-seg is-l3" style="width:${shareL3.toFixed(2)}%"></div>
          </div>
          <div class="stats-stack-pcts" aria-label="各分级占比">
            <span class="stats-stack-pct is-l1" style="flex:${Math.max(shareL1, 1).toFixed(2)} 1 auto"><i class="stats-stack-dot"></i>${shareL1.toFixed(1)}%</span>
            <span class="stats-stack-pct is-l2" style="flex:${Math.max(shareL2, 1).toFixed(2)} 1 auto"><i class="stats-stack-dot"></i>${shareL2.toFixed(1)}%</span>
            <span class="stats-stack-pct is-l3" style="flex:${Math.max(shareL3, 0.5).toFixed(2)} 0 auto"><i class="stats-stack-dot"></i>${shareL3.toFixed(1)}%</span>
          </div>
        </div>
        <div class="stats-level-rows">
          <div class="stats-level-item">
            <div class="stats-level-top">
              <span class="stats-level-name"><i class="stats-level-swatch" style="background:var(--accent-jade)"></i>一级字</span>
              <strong>${s.levelCounts.l1} / 3500（${l1Pct.toFixed(1)}%）</strong>
            </div>
            <div class="stats-level-track"><div class="stats-level-fill" style="width:${Math.min(100, l1Pct).toFixed(1)}%;background:var(--accent-jade)"></div></div>
          </div>
          <div class="stats-level-item">
            <div class="stats-level-top">
              <span class="stats-level-name"><i class="stats-level-swatch" style="background:var(--accent-gold)"></i>二级字</span>
              <strong>${s.levelCounts.l2} / 3000（${l2Pct.toFixed(1)}%）</strong>
            </div>
            <div class="stats-level-track"><div class="stats-level-fill" style="width:${Math.min(100, l2Pct).toFixed(1)}%;background:var(--accent-gold)"></div></div>
          </div>
          <div class="stats-level-item">
            <div class="stats-level-top">
              <span class="stats-level-name"><i class="stats-level-swatch" style="background:var(--accent-cinnabar)"></i>三级字</span>
              <strong>${s.levelCounts.l3} / 1605（${l3Pct.toFixed(1)}%）</strong>
            </div>
            <div class="stats-level-track"><div class="stats-level-fill" style="width:${Math.min(100, l3Pct).toFixed(1)}%;background:var(--accent-cinnabar)"></div></div>
          </div>
        </div>
      </section>

      <section class="stats-card">
        <div class="stats-card-head">
          <span class="stats-card-title">通规密度星图</span>
        </div>
        <div class="stats-svg-wrap">${buildHeatmapSvg(s.heatmapBins)}</div>
        <div id="stats-heat-detail" class="stats-bin-detail" hidden></div>
      </section>

      <section class="stats-card">
        <div class="stats-card-head">
          <span class="stats-card-title">合成深度分布</span>
          <span class="stats-card-sub">均深 ${s.meanDepth.toFixed(2)}</span>
        </div>
        <div class="stats-svg-wrap">${buildDepthChartSvg(s.depthBins)}</div>
        <div id="stats-depth-detail" class="stats-bin-detail" hidden></div>
      </section>

      <div class="stats-two-col">
        <section class="stats-card">
          <div class="stats-card-head">
            <span class="stats-card-title">探索成长曲线</span>
          </div>
          <div class="stats-svg-wrap">${buildTimelineSvg(s.timelinePoints)}</div>
        </section>

        <section class="stats-card">
          <div class="stats-card-head">
            <span class="stats-card-title">参与合成次数</span>
          </div>
          ${hubsHtml}
        </section>
      </div>
    </div>
  `;

  const bindCharButtons = (scope: ParentNode) => {
    scope.querySelectorAll<HTMLButtonElement>("[data-stats-char]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const ch = btn.dataset.statsChar ?? "";
        if (ch && onOpenChar) onOpenChar(ch);
      });
    });
  };
  bindCharButtons(bodyEl);

  const DEFAULT_EXAMPLE_LIMIT = 24;
  const renderBinDetail = (
    host: HTMLElement,
    title: string,
    summary: string,
    chars: string[],
    onClose: () => void,
    showAll = false
  ) => {
    host.hidden = false;
    const shown = showAll ? chars : chars.slice(0, DEFAULT_EXAMPLE_LIMIT);
    const remaining = chars.length - shown.length;
    const chipsHtml =
      chars.length === 0
        ? `<span class="stats-bin-empty">此区间暂未收录汉字。</span>`
        : `${shown
            .map(
              (ch) =>
                `<button class="stats-example-chip" type="button" data-stats-char="${escapeHtml(ch)}" title="查看「${escapeHtml(ch)}」字笺">${escapeHtml(ch)}</button>`
            )
            .join("")}${
            remaining > 0
              ? `<button class="stats-example-more" type="button" data-stats-more="1">展开其余 ${remaining} 字</button>`
              : ""
          }`;

    host.innerHTML = `
      <div class="stats-bin-detail-head">
        <span class="stats-bin-detail-title"><strong>${escapeHtml(title)}</strong><span>${escapeHtml(summary)}</span></span>
        <button class="stats-bin-close" type="button" aria-label="收起例字">×</button>
      </div>
      <div class="stats-example-list">${chipsHtml}</div>
    `;

    bindCharButtons(host);
    host.querySelector<HTMLButtonElement>(".stats-bin-close")?.addEventListener("click", onClose);
    host.querySelector<HTMLButtonElement>("[data-stats-more]")?.addEventListener("click", () => {
      renderBinDetail(host, title, summary, chars, onClose, true);
    });
  };

  // Heatmap click-to-inspect examples
  const heatDetail = bodyEl.querySelector<HTMLDivElement>("#stats-heat-detail");
  const heatGroups = Array.from(bodyEl.querySelectorAll<SVGGElement>("[data-heat-idx]"));
  let selectedHeatIdx: number | null = null;
  const closeHeatDetail = () => {
    selectedHeatIdx = null;
    heatGroups.forEach((el) => el.classList.remove("is-selected"));
    if (heatDetail) {
      heatDetail.hidden = true;
      heatDetail.innerHTML = "";
    }
  };
  heatGroups.forEach((g) => {
    const activate = () => {
      const idx = Number(g.dataset.heatIdx);
      const bin = s.heatmapBins[idx];
      if (!bin || !heatDetail) return;
      if (selectedHeatIdx === idx) {
        closeHeatDetail();
        return;
      }
      selectedHeatIdx = idx;
      heatGroups.forEach((el) => el.classList.toggle("is-selected", Number(el.dataset.heatIdx) === idx));
      const a = String(bin.start).padStart(4, "0");
      const b = String(bin.end).padStart(4, "0");
      const pct = Math.round((bin.count / Math.max(1, bin.capacity)) * 100);
      renderBinDetail(
        heatDetail,
        `#${a}–#${b}`,
        `已解锁 ${bin.count} / ${bin.capacity} 字（${pct}%）`,
        bin.chars,
        closeHeatDetail
      );
    };
    g.addEventListener("click", activate);
    g.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter" || ev.key === " ") {
        ev.preventDefault();
        activate();
      }
    });
  });

  // Depth histogram click-to-inspect examples
  const depthDetail = bodyEl.querySelector<HTMLDivElement>("#stats-depth-detail");
  const depthGroups = Array.from(bodyEl.querySelectorAll<SVGGElement>("[data-depth-idx]"));
  let selectedDepthIdx: number | null = null;
  const closeDepthDetail = () => {
    selectedDepthIdx = null;
    depthGroups.forEach((el) => el.classList.remove("is-selected"));
    if (depthDetail) {
      depthDetail.hidden = true;
      depthDetail.innerHTML = "";
    }
  };
  depthGroups.forEach((g) => {
    const activate = () => {
      const idx = Number(g.dataset.depthIdx);
      const bin = s.depthBins[idx];
      if (!bin || !depthDetail) return;
      if (selectedDepthIdx === idx) {
        closeDepthDetail();
        return;
      }
      selectedDepthIdx = idx;
      depthGroups.forEach((el) => el.classList.toggle("is-selected", Number(el.dataset.depthIdx) === idx));
      const title =
        bin.minDepth === bin.maxDepth
          ? bin.minDepth === 0
            ? "D0（五行本元）"
            : `第 ${bin.minDepth} 层（D${bin.minDepth}）`
          : `第 ${bin.minDepth}–${bin.maxDepth} 层（D${bin.minDepth}–D${bin.maxDepth}）`;
      renderBinDetail(
        depthDetail,
        title,
        `共 ${bin.count} 字`,
        bin.chars,
        closeDepthDetail
      );
    };
    g.addEventListener("click", activate);
    g.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter" || ev.key === " ") {
        ev.preventDefault();
        activate();
      }
    });
  });
}
