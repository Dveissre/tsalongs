import type {
  AdminReportCharTuple,
  AdminReportHubItem,
  AdminReportLayerItem,
  AdminReportResponse,
} from "../../shared/protocol.ts";

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export interface ReportPaneCallbacks {
  onInspectChar: (char: string) => void;
  onEditRecipe: (a: string, b: string) => void;
}

interface ReportUiState {
  selectedDepth: number | null;
  layerStatus: "undisc" | "disc" | "all";
  layerLevel: 0 | 1 | 2 | 3;
  layerSort: "hub" | "ty" | "in";
  layerQuery: string;
  layerShowAll: boolean;
  selectedHeatBin: number | null;
  selectedLevelInspect: 0 | 1 | 2 | 3;
  levelInspectShowAll: boolean;
}

const uiStateMap = new WeakMap<HTMLElement, ReportUiState>();

function getUiState(container: HTMLElement, data: AdminReportResponse): ReportUiState {
  let state = uiStateMap.get(container);
  if (!state) {
    // Default to the first shallow layer that still has undiscovered chars (e.g. D3 or D4), else maxDepth
    const defaultLayer =
      data.layers.find((l) => l.undiscovered > 0)?.depth ??
      data.layers[data.layers.length - 1]?.depth ??
      0;
    state = {
      selectedDepth: defaultLayer,
      layerStatus: "undisc",
      layerLevel: 0,
      layerSort: "hub",
      layerQuery: "",
      layerShowAll: false,
      selectedHeatBin: null,
      selectedLevelInspect: 0,
      levelInspectShowAll: false,
    };
    uiStateMap.set(container, state);
  } else if (
    state.selectedDepth !== null &&
    !data.layers.some((l) => l.depth === state!.selectedDepth)
  ) {
    state.selectedDepth = data.layers.find((l) => l.undiscovered > 0)?.depth ?? data.layers[0]?.depth ?? null;
  }
  return state;
}

function buildLayerStackedSvg(layers: AdminReportLayerItem[], selectedDepth: number | null): string {
  if (layers.length === 0) {
    return `<div class="empty-note">暂无层数数据。</div>`;
  }
  const n = layers.length;
  const minSlot = 48;
  const w = Math.max(820, n * minSlot + 60);
  const h = 238;
  const padL = 42;
  const padR = 16;
  const padT = 28;
  const padB = 42;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;
  const maxTotal = Math.max(1, ...layers.map((l) => l.total));
  const slotW = plotW / n;
  const barW = Math.min(44, Math.max(20, slotW * 0.62));

  const grid = [0.25, 0.5, 0.75, 1]
    .map((ratio) => {
      const y = padT + plotH * (1 - ratio);
      const val = Math.round(maxTotal * ratio);
      return `
        <line x1="${padL}" y1="${y.toFixed(1)}" x2="${w - padR}" y2="${y.toFixed(1)}" stroke="var(--line-subtle)" stroke-dasharray="2 3" />
        <text x="${padL - 6}" y="${(y + 3).toFixed(1)}" text-anchor="end" fill="var(--ink-muted)" font-size="10">${val}</text>
      `;
    })
    .join("");

  const bars = layers
    .map((l, idx) => {
      const slotX = padL + idx * slotW;
      const cx = slotX + slotW / 2;
      const x = cx - barW / 2;
      const totalH = l.total > 0 ? Math.max(4, (l.total / maxTotal) * plotH) : 0;
      const discH = l.discovered > 0 ? Math.max(2, (l.discovered / maxTotal) * plotH) : 0;
      const clampedDiscH = Math.min(totalH, discH);
      const undiscH = Math.max(0, totalH - clampedDiscH);
      const yTop = padT + plotH - totalH;
      const yDisc = padT + plotH - clampedDiscH;
      const pct = l.total > 0 ? Math.round((l.discovered / l.total) * 100) : 0;
      const sel = l.depth === selectedDepth ? " is-selected" : "";
      return `
        <g class="rep-bar-group${sel}" data-rep-depth="${l.depth}" tabindex="0" role="button" aria-label="第 ${l.depth} 层：已解锁 ${l.discovered}，未解锁 ${l.undiscovered}">
          <rect class="rep-bar-hit" x="${(slotX + 1).toFixed(1)}" y="${padT - 8}" width="${Math.max(4, slotW - 2).toFixed(1)}" height="${plotH + padB + 4}" />
          ${undiscH > 0 ? `<rect class="rep-bar-undisc" x="${x.toFixed(1)}" y="${yTop.toFixed(1)}" width="${barW.toFixed(1)}" height="${undiscH.toFixed(1)}" />` : ""}
          ${clampedDiscH > 0 ? `<rect class="rep-bar-disc" x="${x.toFixed(1)}" y="${yDisc.toFixed(1)}" width="${barW.toFixed(1)}" height="${clampedDiscH.toFixed(1)}" />` : ""}
          <text class="rep-bar-pct" x="${cx.toFixed(1)}" y="${(yTop - 6).toFixed(1)}" text-anchor="middle" font-size="10">${pct}%</text>
          <text class="rep-bar-lbl" x="${cx.toFixed(1)}" y="${h - 22}" text-anchor="middle" font-size="11">D${l.depth}</text>
          <text class="rep-bar-sub" x="${cx.toFixed(1)}" y="${h - 7}" text-anchor="middle" font-size="9.5">${l.discovered}/${l.total}</text>
        </g>
      `;
    })
    .join("");

  return `
    <svg class="rep-svg" style="min-width:${w}px" viewBox="0 0 ${w} ${h}" role="img" aria-label="全图谱层数分布（已解锁与未解锁对比）">
      ${grid}
      <line x1="${padL}" y1="${padT + plotH}" x2="${w - padR}" y2="${padT + plotH}" stroke="var(--ink-muted)" stroke-width="1" />
      ${bars}
    </svg>
  `;
}

function buildLevelByDepthSvg(layers: AdminReportLayerItem[], selectedDepth: number | null): string {
  if (layers.length === 0) return "";
  const n = layers.length;
  const w = Math.max(820, n * 44 + 60);
  const h = 176;
  const padL = 42;
  const padR = 16;
  const padT = 18;
  const padB = 26;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;
  const maxTotal = Math.max(1, ...layers.map((l) => l.total));
  const slotW = plotW / n;
  const barW = Math.min(36, Math.max(16, slotW * 0.56));

  const grid = [0.5, 1]
    .map((ratio) => {
      const y = padT + plotH * (1 - ratio);
      const val = Math.round(maxTotal * ratio);
      return `
        <line x1="${padL}" y1="${y.toFixed(1)}" x2="${w - padR}" y2="${y.toFixed(1)}" stroke="var(--line-subtle)" stroke-dasharray="2 3" />
        <text x="${padL - 6}" y="${(y + 3).toFixed(1)}" text-anchor="end" fill="var(--ink-muted)" font-size="9.5">${val}</text>
      `;
    })
    .join("");

  const bars = layers
    .map((l, i) => {
      const slotX = padL + i * slotW;
      const cx = slotX + slotW / 2;
      const x = cx - barW / 2;
      const h1 = (l.l1 / maxTotal) * plotH;
      const h2 = (l.l2 / maxTotal) * plotH;
      const h3 = (l.l3 / maxTotal) * plotH;
      const y1 = padT + plotH - h1;
      const y2 = y1 - h2;
      const y3 = y2 - h3;
      const sel = l.depth === selectedDepth ? " is-selected" : "";
      return `
        <g class="rep-bar-group${sel}" data-rep-depth="${l.depth}">
          <rect class="rep-bar-hit" x="${(slotX + 1).toFixed(1)}" y="${padT - 4}" width="${Math.max(4, slotW - 2).toFixed(1)}" height="${plotH + padB + 2}" />
          ${h1 > 0 ? `<rect x="${x.toFixed(1)}" y="${y1.toFixed(1)}" width="${barW.toFixed(1)}" height="${h1.toFixed(1)}" fill="var(--accent-jade)" />` : ""}
          ${h2 > 0 ? `<rect x="${x.toFixed(1)}" y="${y2.toFixed(1)}" width="${barW.toFixed(1)}" height="${h2.toFixed(1)}" fill="var(--accent-gold)" />` : ""}
          ${h3 > 0 ? `<rect x="${x.toFixed(1)}" y="${y3.toFixed(1)}" width="${barW.toFixed(1)}" height="${h3.toFixed(1)}" fill="var(--accent-cinnabar)" />` : ""}
          <text class="rep-bar-lbl" x="${cx.toFixed(1)}" y="${h - 8}" text-anchor="middle" font-size="10.5">D${l.depth}</text>
        </g>
      `;
    })
    .join("");

  return `
    <svg class="rep-svg" style="min-width:${w}px" viewBox="0 0 ${w} ${h}" role="img" aria-label="各层一二三级字构成">
      ${grid}
      <line x1="${padL}" y1="${padT + plotH}" x2="${w - padR}" y2="${padT + plotH}" stroke="var(--ink-muted)" />
      ${bars}
    </svg>
  `;
}

function buildHeatmapData(tuples: AdminReportCharTuple[]) {
  const bins = Array.from({ length: 81 }, (_, idx) => {
    const start = idx * 100 + 1;
    const end = idx === 80 ? 8105 : (idx + 1) * 100;
    return {
      start,
      end,
      capacity: end - start + 1,
      disc: [] as AdminReportCharTuple[],
      undisc: [] as AdminReportCharTuple[],
    };
  });
  for (const t of tuples) {
    const tyIdx = t[1];
    if (tyIdx < 1 || tyIdx > 8105) continue;
    const bin = bins[Math.min(80, Math.floor((tyIdx - 1) / 100))];
    if (t[4] === 1) bin.disc.push(t);
    else bin.undisc.push(t);
  }
  return bins;
}

function buildHeatmapSvg(
  bins: ReturnType<typeof buildHeatmapData>,
  selectedIdx: number | null
): string {
  const w = 880;
  const h = 88;
  const padL = 8;
  const padR = 8;
  const padT = 18;
  const padB = 22;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;
  const step = plotW / bins.length;
  const barW = Math.max(5, step - 1.6);
  const x35 = padL + 35 * step;
  const x65 = padL + 65 * step;

  const rects = bins
    .map((b, i) => {
      const ratio = b.disc.length / Math.max(1, b.capacity);
      const fillH = ratio > 0 ? Math.max(3, ratio * plotH) : 0;
      const x = padL + i * step;
      const y = padT + plotH - fillH;
      const col =
        i < 35
          ? "var(--accent-jade)"
          : i < 65
            ? "var(--accent-gold)"
            : "var(--accent-cinnabar)";
      const sel = i === selectedIdx ? " is-selected" : "";
      return `
        <g class="rep-heat-bin${sel}" data-rep-heat="${i}" tabindex="0" role="button">
          <rect class="rep-heat-track" x="${x.toFixed(1)}" y="${padT}" width="${barW.toFixed(1)}" height="${plotH}" />
          ${fillH > 0 ? `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${fillH.toFixed(1)}" fill="${col}" fill-opacity="${(0.38 + ratio * 0.62).toFixed(2)}" />` : ""}
        </g>
      `;
    })
    .join("");

  return `
    <svg class="rep-svg" viewBox="0 0 ${w} ${h}" role="img" aria-label="通规 8105 字表全服解锁密度星图">
      ${rects}
      <line x1="${x35.toFixed(1)}" y1="${padT - 4}" x2="${x35.toFixed(1)}" y2="${padT + plotH + 4}" stroke="var(--ink-muted)" stroke-dasharray="2 2" />
      <line x1="${x65.toFixed(1)}" y1="${padT - 4}" x2="${x65.toFixed(1)}" y2="${padT + plotH + 4}" stroke="var(--ink-muted)" stroke-dasharray="2 2" />
      <text x="${(padL + 17.5 * step).toFixed(1)}" y="11" text-anchor="middle" fill="var(--ink-muted)" font-size="10">一级字（#0001–#3500）</text>
      <text x="${(padL + 50 * step).toFixed(1)}" y="11" text-anchor="middle" fill="var(--ink-muted)" font-size="10">二级字（#3501–#6500）</text>
      <text x="${(padL + 73 * step).toFixed(1)}" y="11" text-anchor="middle" fill="var(--ink-muted)" font-size="10">三级（#6501–#8105）</text>
      <text x="${padL}" y="${h - 5}" fill="var(--ink-muted)" font-size="9">#0001</text>
      <text x="${x35.toFixed(1)}" y="${h - 5}" text-anchor="middle" fill="var(--ink-muted)" font-size="9">#3500</text>
      <text x="${x65.toFixed(1)}" y="${h - 5}" text-anchor="middle" fill="var(--ink-muted)" font-size="9">#6500</text>
      <text x="${w - padR}" y="${h - 5}" text-anchor="end" fill="var(--ink-muted)" font-size="9">#8105</text>
    </svg>
  `;
}

function renderPairAction(pair: string): string {
  if (!pair) return `<span style="color:var(--ink-muted)">—</span>`;
  const parts = pair.split("+");
  if (parts.length !== 2) return escapeHtml(pair);
  return `<button class="rep-pair-btn" type="button" data-rep-pair-a="${escapeHtml(parts[0])}" data-rep-pair-b="${escapeHtml(parts[1])}" title="点击跳转配方覆写">${escapeHtml(parts[0])} + ${escapeHtml(parts[1])}</button>`;
}

function renderHubTable(
  rows: AdminReportHubItem[],
  mode: "undiscHub" | "globalHub" | "liveHub" | "convergent" | "deepL1" | "shallowL3"
): string {
  if (rows.length === 0) {
    return `<div class="empty-note">当前无匹配记录。</div>`;
  }
  const head =
    mode === "undiscHub"
      ? `<tr><th>#</th><th>字</th><th>层</th><th>等级</th><th>全图出度</th><th>最短解锁配方</th></tr>`
      : mode === "globalHub"
        ? `<tr><th>#</th><th>字</th><th>状态</th><th>层</th><th>全图出度</th><th>实盘出度</th></tr>`
        : mode === "liveHub"
          ? `<tr><th>#</th><th>字</th><th>层</th><th>等级</th><th>实盘参合</th><th>全图出度</th></tr>`
          : mode === "convergent"
            ? `<tr><th>#</th><th>字</th><th>状态</th><th>层</th><th>总入边</th><th>实盘入边</th></tr>`
            : mode === "deepL1"
              ? `<tr><th>字</th><th>通规号</th><th>层</th><th>出度</th><th>最短解锁配方</th></tr>`
              : `<tr><th>字</th><th>通规号</th><th>层</th><th>状态</th><th>最短配方</th></tr>`;

  const body = rows
    .map((item, i) => {
      const charBtn = `<button class="rep-char-btn${item.discovered ? " is-disc" : ""}" type="button" data-rep-char="${escapeHtml(item.char)}" title="查看「${escapeHtml(item.char)}」单字档案与合成树">${escapeHtml(item.char)}</button>`;
      const statusBadge = item.discovered
        ? `<span class="badge badge-live">已解锁</span>`
        : `<span class="badge">未解锁</span>`;
      const depthStr = item.depth !== null ? `D${item.depth}` : "不可达";
      const lvStr = item.level ? `${item.level}级` : "—";
      const idxStr = item.tongyongIndex ? `#${String(item.tongyongIndex).padStart(4, "0")}` : "—";
      if (mode === "undiscHub") {
        return `<tr><td>${i + 1}</td><td>${charBtn}</td><td>${depthStr}</td><td>${lvStr}</td><td><strong>${item.outDegree}</strong></td><td>${renderPairAction(item.shortestPair)}</td></tr>`;
      }
      if (mode === "globalHub") {
        return `<tr><td>${i + 1}</td><td>${charBtn}</td><td>${statusBadge}</td><td>${depthStr}</td><td><strong>${item.outDegree}</strong></td><td>${item.liveOutDegree}</td></tr>`;
      }
      if (mode === "liveHub") {
        return `<tr><td>${i + 1}</td><td>${charBtn}</td><td>${depthStr}</td><td>${lvStr}</td><td><strong>${item.liveOutDegree}</strong></td><td>${item.outDegree}</td></tr>`;
      }
      if (mode === "convergent") {
        return `<tr><td>${i + 1}</td><td>${charBtn}</td><td>${statusBadge}</td><td>${depthStr}</td><td><strong>${item.inDegree}</strong></td><td>${item.liveInDegree}</td></tr>`;
      }
      if (mode === "deepL1") {
        return `<tr><td>${charBtn}</td><td>${idxStr}</td><td>${depthStr}</td><td>${item.outDegree}</td><td>${renderPairAction(item.shortestPair)}</td></tr>`;
      }
      return `<tr><td>${charBtn}</td><td>${idxStr}</td><td>${depthStr}</td><td>${statusBadge}</td><td>${renderPairAction(item.shortestPair)}</td></tr>`;
    })
    .join("");

  return `<div class="rep-table-wrap"><table class="rep-table"><thead>${head}</thead><tbody>${body}</tbody></table></div>`;
}

export function renderAdminReportPane(
  container: HTMLElement,
  data: AdminReportResponse,
  callbacks: ReportPaneCallbacks
): void {
  const state = getUiState(container, data);
  const heatBins = buildHeatmapData(data.charTuples);

  const discPct = ((data.discoveredCount / Math.max(1, data.totalPool)) * 100).toFixed(2);
  const reachPct = ((data.reachableCount / Math.max(1, data.totalPool)) * 100).toFixed(2);
  const validRate =
    data.liveRecipesTotal > 0
      ? ((data.liveValidRecipes / data.liveRecipesTotal) * 100).toFixed(2)
      : "—";

  const unreachableBanner =
    data.unreachableChars.length > 0
      ? `
        <div class="panel-card rep-alert-card">
          <div class="panel-card-title" style="color:var(--accent-cinnabar)">
            <span>⚠ 检测到 ${data.unreachableChars.length} 个不可达孤岛字</span>
            <span style="font-size:12px;font-weight:400;">点击单字跳转档案，使用反向拆解补边</span>
          </div>
          <div class="rep-chip-grid">
            ${data.unreachableChars
              .slice(0, 120)
              .map(
                (ch) =>
                  `<button class="rep-char-chip is-alert" type="button" data-rep-char="${escapeHtml(ch)}"><span class="rep-chip-glyph">${escapeHtml(ch)}</span></button>`
              )
              .join("")}
          </div>
        </div>
      `
      : "";

  const lvCards = (
    [
      { lv: 1 as const, label: "一级常用字", stat: data.levelSummary.l1, color: "var(--accent-jade)" },
      { lv: 2 as const, label: "二级次常用字", stat: data.levelSummary.l2, color: "var(--accent-gold)" },
      { lv: 3 as const, label: "三级生僻字", stat: data.levelSummary.l3, color: "var(--accent-cinnabar)" },
    ] as const
  )
    .map(({ lv, label, stat, color }) => {
      const pct = ((stat.discovered / Math.max(1, stat.total)) * 100).toFixed(1);
      const undisc = Math.max(0, stat.total - stat.discovered);
      const active = state.selectedLevelInspect === lv;
      return `
        <div class="rep-level-card${active ? " is-active" : ""}">
          <div class="rep-level-top">
            <strong>${label}</strong>
            <span>${stat.discovered} / ${stat.total}（${pct}%）</span>
          </div>
          <div class="rep-progress-track">
            <div class="rep-progress-fill" style="width:${pct}%;background:${color}"></div>
          </div>
          <div class="rep-level-meta">
            <span>全量均深 D${stat.meanDepthAll.toFixed(2)} · 已解锁 D${stat.meanDepthDiscovered.toFixed(2)}</span>
            <button class="btn btn-sm" type="button" data-rep-lv-inspect="${lv}">
              ${active ? "收起明细" : `查未解锁 (${undisc})`}
            </button>
          </div>
        </div>
      `;
    })
    .join("");

  container.innerHTML = `
    ${unreachableBanner}

    <div class="rep-kpi-grid">
      <div class="rep-kpi">
        <span class="rep-kpi-label">全服已解锁</span>
        <strong class="rep-kpi-val">${data.discoveredCount.toLocaleString()} / ${data.totalPool.toLocaleString()}</strong>
        <span class="rep-kpi-sub">占比 ${discPct}% · 未解锁 ${data.undiscoveredCount.toLocaleString()} 字</span>
      </div>
      <div class="rep-kpi">
        <span class="rep-kpi-label">合并活跃配方边</span>
        <strong class="rep-kpi-val">${data.mergedActiveEdges.toLocaleString()}</strong>
        <span class="rep-kpi-sub">实盘有效 ${data.liveValidRecipes.toLocaleString()} + 隐藏预设 ${data.presetsRemainingHidden.toLocaleString()}</span>
      </div>
      <div class="rep-kpi">
        <span class="rep-kpi-label">实时 AI 新造</span>
        <strong class="rep-kpi-val">${data.liveAiRecipes.toLocaleString()}</strong>
        <span class="rep-kpi-sub">预设晋升 ${data.livePresetPromoted.toLocaleString()} · 实盘有效率 ${validRate}%</span>
      </div>
      <div class="rep-kpi">
        <span class="rep-kpi-label">平均 / 最大深度</span>
        <strong class="rep-kpi-val">D${data.meanDepthAll.toFixed(2)} / D${data.maxDepth}</strong>
        <span class="rep-kpi-sub">已解锁均深 D${data.meanDepthDiscovered.toFixed(2)}</span>
      </div>
      <div class="rep-kpi">
        <span class="rep-kpi-label">玩家拓宽近路</span>
        <strong class="rep-kpi-val">${data.shortcutCharsCount.toLocaleString()} 字</strong>
        <span class="rep-kpi-sub">较纯预设图谱步数更短</span>
      </div>
      <div class="rep-kpi">
        <span class="rep-kpi-label">全表连通健康</span>
        <strong class="rep-kpi-val" style="color:${data.unreachableChars.length === 0 ? "var(--accent-jade)" : "var(--accent-cinnabar)"}">${reachPct}%</strong>
        <span class="rep-kpi-sub">不可达 ${data.unreachableChars.length} 字 · 无果 ${data.liveNullRecipes} 条</span>
      </div>
    </div>

    <!-- 1. Core Layer Distribution Chart + Drill-down Drawer -->
    <div class="panel-card">
      <div class="panel-card-title">
        <span>全图谱层数分布（已解锁 vs 未解锁比例）</span>
        <div class="rep-legend">
          <span><i class="rep-swatch is-disc"></i>已解锁</span>
          <span><i class="rep-swatch is-undisc"></i>未解锁</span>
          <span style="color:var(--ink-muted)">点击任意层柱在下方查看具体字（如 D4 未解锁）</span>
        </div>
      </div>
      <div class="rep-svg-wrap" id="rep-layer-svg-host">${buildLayerStackedSvg(data.layers, state.selectedDepth)}</div>
      <div id="rep-layer-drawer" class="rep-drawer"></div>
    </div>

    <!-- 2. Level Breakdown + Level x Depth Stacked Bar -->
    <div class="panel-card">
      <div class="panel-card-title">
        <span>通规一 / 二 / 三级解锁进度与各层等级构成</span>
        <div class="rep-legend">
          <span><i class="rep-swatch" style="background:var(--accent-jade)"></i>一级</span>
          <span><i class="rep-swatch" style="background:var(--accent-gold)"></i>二级</span>
          <span><i class="rep-swatch" style="background:var(--accent-cinnabar)"></i>三级</span>
        </div>
      </div>
      <div class="rep-level-grid">${lvCards}</div>
      <div id="rep-level-drawer" class="rep-drawer" style="display:none"></div>
      <div class="rep-svg-wrap" id="rep-lv-depth-host">${buildLevelByDepthSvg(data.layers, state.selectedDepth)}</div>
    </div>

    <!-- 3. 8105 Density Heatmap -->
    <div class="panel-card">
      <div class="panel-card-title">
        <span>通规 8,105 字表全服解锁密度星图</span>
        <span style="font-size:12px;font-weight:400;color:var(--ink-muted)">每柱 100 字 · 点击查看该区间已解锁与未解锁例字</span>
      </div>
      <div class="rep-svg-wrap" id="rep-heat-host">${buildHeatmapSvg(heatBins, state.selectedHeatBin)}</div>
      <div id="rep-heat-drawer" class="rep-drawer" style="display:none"></div>
    </div>

    <!-- 4. Bottleneck & Super Hub Tables -->
    <div class="rep-two-col">
      <div class="panel-card">
        <div class="panel-card-title">
          <span>高阻断未解锁咽喉字 Top 30</span>
          <span style="font-size:12px;font-weight:400;color:var(--ink-muted)">未解锁但支撑最多下游配方</span>
        </div>
        ${renderHubTable(data.undiscoveredHubs, "undiscHub")}
      </div>
      <div class="panel-card">
        <div class="panel-card-title">
          <span>全图谱超级枢纽 Top 30</span>
          <span style="font-size:12px;font-weight:400;color:var(--ink-muted)">全图总出度 vs 实盘已触发出度</span>
        </div>
        ${renderHubTable(data.globalHubs, "globalHub")}
      </div>
    </div>

    <div class="rep-two-col">
      <div class="panel-card">
        <div class="panel-card-title">
          <span>玩家实盘高频原料 Top 25</span>
          <span style="font-size:12px;font-weight:400;color:var(--ink-muted)">实盘配方中被拿来组合次数最多</span>
        </div>
        ${renderHubTable(data.liveHubs, "liveHub")}
      </div>
      <div class="panel-card">
        <div class="panel-card-title">
          <span>最多入边汇聚字 Top 25</span>
          <span style="font-size:12px;font-weight:400;color:var(--ink-muted)">不同合成路径最多的目标字</span>
        </div>
        ${renderHubTable(data.topConvergent, "convergent")}
      </div>
    </div>

    <!-- 5. Balance Audit Tables -->
    <div class="rep-two-col">
      <div class="panel-card">
        <div class="panel-card-title">
          <span>深层未解锁一级常用字（D8+）</span>
          <span style="font-size:12px;font-weight:400;color:var(--ink-muted)">便于排查藏得过深的常用字</span>
        </div>
        ${renderHubTable(data.deepUndiscoveredL1, "deepL1")}
      </div>
      <div class="panel-card">
        <div class="panel-card-title">
          <span>浅层三级生僻字（D1–D4）</span>
          <span style="font-size:12px;font-weight:400;color:var(--ink-muted)">检查是否存在异常早跳生僻字</span>
        </div>
        ${renderHubTable(data.shallowL3, "shallowL3")}
      </div>
    </div>
  `;

  const bindJumpButtons = (scope: ParentNode) => {
    scope.querySelectorAll<HTMLButtonElement>("[data-rep-char]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const ch = btn.dataset.repChar ?? "";
        if (ch) callbacks.onInspectChar(ch);
      });
    });
    scope.querySelectorAll<HTMLButtonElement>("[data-rep-pair-a]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const a = btn.dataset.repPairA ?? "";
        const b = btn.dataset.repPairB ?? "";
        if (a && b) callbacks.onEditRecipe(a, b);
      });
    });
  };
  bindJumpButtons(container);

  const syncSelectedLayerHighlights = () => {
    container.querySelectorAll<SVGGElement>("[data-rep-depth]").forEach((g) => {
      g.classList.toggle("is-selected", Number(g.dataset.repDepth) === state.selectedDepth);
    });
  };

  const renderLayerDrawer = () => {
    const drawer = container.querySelector<HTMLDivElement>("#rep-layer-drawer");
    if (!drawer) return;
    if (state.selectedDepth === null) {
      drawer.style.display = "none";
      return;
    }
    const layer = data.layers.find((l) => l.depth === state.selectedDepth);
    if (!layer) {
      drawer.style.display = "none";
      return;
    }
    drawer.style.display = "flex";
    const pct = layer.total > 0 ? ((layer.discovered / layer.total) * 100).toFixed(1) : "0.0";

    let list = data.charTuples.filter((t) => t[3] === layer.depth);
    if (state.layerStatus === "undisc") list = list.filter((t) => t[4] === 0);
    else if (state.layerStatus === "disc") list = list.filter((t) => t[4] === 1);
    if (state.layerLevel > 0) list = list.filter((t) => t[2] === state.layerLevel);
    const q = state.layerQuery.trim();
    if (q) {
      list = list.filter((t) => t[0].includes(q) || t[7].includes(q));
    }

    if (state.layerSort === "hub") {
      list.sort((a, b) => b[5] - a[5] || a[1] - b[1]);
    } else if (state.layerSort === "in") {
      list.sort((a, b) => b[6] - a[6] || a[1] - b[1]);
    } else {
      list.sort((a, b) => a[1] - b[1]);
    }

    const DEFAULT_LIMIT = 180;
    const shown = state.layerShowAll ? list : list.slice(0, DEFAULT_LIMIT);
    const remaining = list.length - shown.length;

    const chipsHtml =
      shown.length === 0
        ? `<div class="empty-note">当前筛选条件下无汉字。</div>`
        : shown
            .map((t) => {
              const cls = t[4] === 1 ? "is-disc" : "is-undisc";
              const lvLabel = t[2] === 1 ? "一" : t[2] === 2 ? "二" : "三";
              const pairText = t[7] || "本元";
              return `
                <button
                  class="rep-char-chip ${cls}"
                  type="button"
                  data-rep-char="${escapeHtml(t[0])}"
                  title="#${String(t[1]).padStart(4, "0")} · ${lvLabel}级 · 出度 ${t[5]} · 入边 ${t[6]} · 最短 ${escapeHtml(pairText)}（点击查树）"
                >
                  <span class="rep-chip-glyph">${escapeHtml(t[0])}</span>
                  <span class="rep-chip-meta">${escapeHtml(pairText)}${t[5] > 0 ? ` · 出${t[5]}` : ""}</span>
                </button>
              `;
            })
            .join("") +
          (remaining > 0
            ? `<button id="rep-layer-show-all" class="btn btn-sm" type="button">展开其余 ${remaining} 字</button>`
            : "");

    drawer.innerHTML = `
      <div class="rep-drawer-head">
        <div class="rep-drawer-title">
          <strong>第 ${layer.depth} 层（D${layer.depth}）</strong>
          <span>共 ${layer.total} 字 · 已解锁 ${layer.discovered}（${pct}%）· 未解锁 ${layer.undiscovered} · 实盘最短路径 ${layer.liveShortestCount}</span>
        </div>
        <div class="rep-pill-row">
          <button class="rep-pill${state.layerStatus === "undisc" ? " is-active" : ""}" data-rep-status="undisc" type="button">未解锁 (${layer.undiscovered})</button>
          <button class="rep-pill${state.layerStatus === "disc" ? " is-active" : ""}" data-rep-status="disc" type="button">已解锁 (${layer.discovered})</button>
          <button class="rep-pill${state.layerStatus === "all" ? " is-active" : ""}" data-rep-status="all" type="button">全部 (${layer.total})</button>
        </div>
      </div>
      <div class="rep-drawer-controls">
        <div class="rep-pill-row">
          <button class="rep-pill${state.layerLevel === 0 ? " is-active" : ""}" data-rep-lv="0" type="button">全等级</button>
          <button class="rep-pill${state.layerLevel === 1 ? " is-active" : ""}" data-rep-lv="1" type="button">一级 (${layer.l1})</button>
          <button class="rep-pill${state.layerLevel === 2 ? " is-active" : ""}" data-rep-lv="2" type="button">二级 (${layer.l2})</button>
          <button class="rep-pill${state.layerLevel === 3 ? " is-active" : ""}" data-rep-lv="3" type="button">三级 (${layer.l3})</button>
        </div>
        <div class="rep-pill-row">
          <button class="rep-pill${state.layerSort === "hub" ? " is-active" : ""}" data-rep-sort="hub" type="button">按枢纽出度</button>
          <button class="rep-pill${state.layerSort === "ty" ? " is-active" : ""}" data-rep-sort="ty" type="button">按通规序</button>
          <button class="rep-pill${state.layerSort === "in" ? " is-active" : ""}" data-rep-sort="in" type="button">按入边数</button>
          <input id="rep-layer-search" class="input rep-mini-input" value="${escapeHtml(state.layerQuery)}" placeholder="筛字或原料…" />
        </div>
      </div>
      <div class="rep-chip-grid">${chipsHtml}</div>
    `;

    bindJumpButtons(drawer);
    drawer.querySelectorAll<HTMLButtonElement>("[data-rep-status]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.layerStatus = (btn.dataset.repStatus as ReportUiState["layerStatus"]) ?? "undisc";
        state.layerShowAll = false;
        renderLayerDrawer();
      });
    });
    drawer.querySelectorAll<HTMLButtonElement>("[data-rep-lv]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.layerLevel = Number(btn.dataset.repLv) as 0 | 1 | 2 | 3;
        state.layerShowAll = false;
        renderLayerDrawer();
      });
    });
    drawer.querySelectorAll<HTMLButtonElement>("[data-rep-sort]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.layerSort = (btn.dataset.repSort as ReportUiState["layerSort"]) ?? "hub";
        renderLayerDrawer();
      });
    });
    drawer.querySelector<HTMLInputElement>("#rep-layer-search")?.addEventListener("input", (ev) => {
      state.layerQuery = (ev.target as HTMLInputElement).value;
      state.layerShowAll = false;
      renderLayerDrawer();
      const el = container.querySelector<HTMLInputElement>("#rep-layer-search");
      if (el) {
        el.focus();
        el.setSelectionRange(el.value.length, el.value.length);
      }
    });
    drawer.querySelector<HTMLButtonElement>("#rep-layer-show-all")?.addEventListener("click", () => {
      state.layerShowAll = true;
      renderLayerDrawer();
    });
  };

  const renderLevelInspectDrawer = () => {
    const drawer = container.querySelector<HTMLDivElement>("#rep-level-drawer");
    if (!drawer) return;
    if (state.selectedLevelInspect === 0) {
      drawer.style.display = "none";
      return;
    }
    drawer.style.display = "flex";
    const lv = state.selectedLevelInspect;
    const list = data.charTuples
      .filter((t) => t[2] === lv && t[4] === 0)
      .sort((a, b) => (a[3] < 0 ? 999 : a[3]) - (b[3] < 0 ? 999 : b[3]) || b[5] - a[5] || a[1] - b[1]);
    const limit = 160;
    const shown = state.levelInspectShowAll ? list : list.slice(0, limit);
    const rem = list.length - shown.length;
    drawer.innerHTML = `
      <div class="rep-drawer-head">
        <div class="rep-drawer-title">
          <strong>通规${lv === 1 ? "一级" : lv === 2 ? "二级" : "三级"}未解锁字（共 ${list.length} 字，由浅入深）</strong>
        </div>
        <button id="rep-lv-close" class="btn btn-sm" type="button">收起</button>
      </div>
      <div class="rep-chip-grid">
        ${shown
          .map(
            (t) =>
              `<button class="rep-char-chip is-undisc" type="button" data-rep-char="${escapeHtml(t[0])}" title="D${t[3]} · 出度 ${t[5]} · 最短 ${escapeHtml(t[7])}"><span class="rep-chip-glyph">${escapeHtml(t[0])}</span><span class="rep-chip-meta">D${t[3]} · ${escapeHtml(t[7] || "—")}</span></button>`
          )
          .join("")}
        ${rem > 0 ? `<button id="rep-lv-more" class="btn btn-sm" type="button">展开其余 ${rem} 字</button>` : ""}
      </div>
    `;
    bindJumpButtons(drawer);
    drawer.querySelector<HTMLButtonElement>("#rep-lv-close")?.addEventListener("click", () => {
      state.selectedLevelInspect = 0;
      renderAdminReportPane(container, data, callbacks);
    });
    drawer.querySelector<HTMLButtonElement>("#rep-lv-more")?.addEventListener("click", () => {
      state.levelInspectShowAll = true;
      renderLevelInspectDrawer();
    });
  };

  const renderHeatDrawer = () => {
    const drawer = container.querySelector<HTMLDivElement>("#rep-heat-drawer");
    if (!drawer) return;
    if (state.selectedHeatBin === null) {
      drawer.style.display = "none";
      return;
    }
    const bin = heatBins[state.selectedHeatBin];
    if (!bin) {
      drawer.style.display = "none";
      return;
    }
    drawer.style.display = "flex";
    const pct = Math.round((bin.disc.length / Math.max(1, bin.capacity)) * 100);
    const a = String(bin.start).padStart(4, "0");
    const b = String(bin.end).padStart(4, "0");
    drawer.innerHTML = `
      <div class="rep-drawer-head">
        <div class="rep-drawer-title">
          <strong>#${a}–#${b}</strong>
          <span>已解锁 ${bin.disc.length} / ${bin.capacity} 字（${pct}%）· 未解锁 ${bin.undisc.length} 字</span>
        </div>
        <button id="rep-heat-close" class="btn btn-sm" type="button">收起</button>
      </div>
      <div class="rep-heat-section">
        <span class="rep-heat-label">已解锁（${bin.disc.length}）</span>
        <div class="rep-chip-grid is-compact">
          ${
            bin.disc.length === 0
              ? `<span style="color:var(--ink-muted);font-size:12px;">（无）</span>`
              : bin.disc
                  .slice(0, 60)
                  .map(
                    (t) =>
                      `<button class="rep-char-btn is-disc" type="button" data-rep-char="${escapeHtml(t[0])}" title="D${t[3]} · ${escapeHtml(t[7])}">${escapeHtml(t[0])}</button>`
                  )
                  .join("")
          }
        </div>
      </div>
      <div class="rep-heat-section">
        <span class="rep-heat-label">未解锁（${bin.undisc.length}）</span>
        <div class="rep-chip-grid is-compact">
          ${
            bin.undisc.length === 0
              ? `<span style="color:var(--accent-jade);font-size:12px;">（此区间已全部解锁）</span>`
              : bin.undisc
                  .slice(0, 60)
                  .map(
                    (t) =>
                      `<button class="rep-char-btn" type="button" data-rep-char="${escapeHtml(t[0])}" title="D${t[3]} · ${escapeHtml(t[7])}">${escapeHtml(t[0])}</button>`
                  )
                  .join("")
          }
        </div>
      </div>
    `;
    bindJumpButtons(drawer);
    drawer.querySelector<HTMLButtonElement>("#rep-heat-close")?.addEventListener("click", () => {
      state.selectedHeatBin = null;
      container.querySelectorAll<SVGGElement>("[data-rep-heat]").forEach((el) => el.classList.remove("is-selected"));
      renderHeatDrawer();
    });
  };

  // Bind layer bars (both main stacked chart and level x depth chart)
  container.querySelectorAll<SVGGElement>("[data-rep-depth]").forEach((g) => {
    const activate = () => {
      const d = Number(g.dataset.repDepth);
      state.selectedDepth = d;
      state.layerShowAll = false;
      const st = data.layers.find((l) => l.depth === d);
      if (st && st.undiscovered === 0 && state.layerStatus === "undisc") {
        state.layerStatus = "disc";
      }
      syncSelectedLayerHighlights();
      renderLayerDrawer();
    };
    g.addEventListener("click", activate);
    g.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter" || ev.key === " ") {
        ev.preventDefault();
        activate();
      }
    });
  });

  // Bind level inspect buttons
  container.querySelectorAll<HTMLButtonElement>("[data-rep-lv-inspect]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const lv = Number(btn.dataset.repLvInspect) as 1 | 2 | 3;
      state.selectedLevelInspect = state.selectedLevelInspect === lv ? 0 : lv;
      state.levelInspectShowAll = false;
      renderAdminReportPane(container, data, callbacks);
    });
  });

  // Bind heatmap bars
  container.querySelectorAll<SVGGElement>("[data-rep-heat]").forEach((g) => {
    const activate = () => {
      const idx = Number(g.dataset.repHeat);
      state.selectedHeatBin = state.selectedHeatBin === idx ? null : idx;
      container.querySelectorAll<SVGGElement>("[data-rep-heat]").forEach((el) => {
        el.classList.toggle("is-selected", Number(el.dataset.repHeat) === state.selectedHeatBin);
      });
      renderHeatDrawer();
    };
    g.addEventListener("click", activate);
    g.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter" || ev.key === " ") {
        ev.preventDefault();
        activate();
      }
    });
  });

  renderLayerDrawer();
  renderLevelInspectDrawer();
  renderHeatDrawer();
}
