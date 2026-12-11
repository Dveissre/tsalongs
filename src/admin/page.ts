import "./admin.css";
import type {
  AdminCharInfoResponse,
  AdminDraftResponse,
  AdminFlavorUpdateResponse,
  AdminLookupResponse,
  AdminMonitorResponse,
  AdminOverrideRequest,
  AdminOverrideResponse,
  AdminRankedCandidate,
  AdminReportResponse,
  AdminRerollResponse,
  AdminReverseCandidate,
  AdminReverseRerollResponse,
  AdminRuntimeConfigResponse,
  AdminRuntimeConfigUpdateRequest,
  AdminSynthesisTreeNode,
  AdminVerifyResponse,
  ApiErrorResponse,
} from "../../shared/protocol.ts";
import { TONGYONG_TOTAL_COUNT, getTongyongIndex } from "../../shared/tongyong-charset.ts";
import { API_BASE_URL } from "../config.ts";
import {
  loadSavedTreeBoardHeight,
  mountSynthesisTreeWidget,
  type SynthesisEdgeInfo,
  type TreeOrientation,
} from "../ui/synthesis-tree.ts";
import { applyTheme, cycleTheme, loadSavedTheme } from "../ui/theme.ts";
import { renderAdminReportPane } from "./report-pane.ts";

applyTheme(loadSavedTheme(), false);

const ADMIN_KEY_STORAGE = "tsalongs:admin:key";
const ADMIN_PRIMARY_URL_STORAGE = "tsalongs:admin:primary-url";
const ADMIN_REMOTE_URL_STORAGE = "tsalongs:admin:remote-url";
const ADMIN_REMOTE_KEY_STORAGE = "tsalongs:admin:remote-key";
const ADMIN_SYNC_REMOTE_STORAGE = "tsalongs:admin:sync-remote";

const DEFAULT_REMOTE_URL = "https://tsalongs-api.fukurei.dev";
const QUICK_CHARS = ["人", "家", "心", "手", "女", "口", "言", "的", "谏", "淼"];

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function formatTime(ts: number | null): string {
  if (!ts) return "—";
  try {
    return new Date(ts).toLocaleString("zh-CN", { hour12: false });
  } catch {
    return String(ts);
  }
}

function formatRelativeTime(ts: number | null, now = Date.now()): string {
  if (!ts) return "—";
  const diffSec = Math.max(0, Math.floor((now - ts) / 1000));
  if (diffSec < 10) return "刚刚";
  if (diffSec < 60) return `${diffSec} 秒前`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin} 分钟前`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return `${diffHour} 小时前`;
  const diffDay = Math.floor(diffHour / 24);
  return `${diffDay} 天前`;
}

function formatRecipeSourceBadge(model: string): { cls: string; text: string } {
  if (!model) return { cls: "badge", text: "未知" };
  if (model === "admin") return { cls: "badge badge-danger", text: "后台" };
  if (model.startsWith("preset:") || model === "preset") {
    return { cls: "badge badge-preset", text: "预设晋升" };
  }
  if (model === "seed") return { cls: "badge badge-preset", text: "种子" };
  return { cls: "badge badge-live", text: "实时 AI" };
}

async function adminPost<T>(
  baseUrl: string,
  path: string,
  adminKey: string,
  body: unknown
): Promise<T> {
  const cleanBase = baseUrl.trim().replace(/\/+$/, "");
  const res = await fetch(`${cleanBase}${path}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Admin-Key": adminKey.trim(),
    },
    body: JSON.stringify(body),
  });
  const data = (await res.json().catch(() => null)) as T | ApiErrorResponse | null;
  if (!res.ok || !data) {
    const err = data as ApiErrorResponse | null;
    const targetTag = cleanBase || "本地代理 (/api)";
    const baseMsg = err?.error ?? `请求失败（HTTP ${res.status}）`;
    const deployHint =
      res.status === 404 && cleanBase
        ? "（该远端 Worker 尚未部署此新接口，请先执行 wrangler deploy，或勾选本地后端）"
        : "";
    throw new Error(`[${targetTag}] ${baseMsg}${deployHint}`);
  }
  return data as T;
}

class AdminStandaloneApp {
  private root: HTMLElement;
  private adminKey = sessionStorage.getItem(ADMIN_KEY_STORAGE) ?? "";
  private primaryBaseUrl = localStorage.getItem(ADMIN_PRIMARY_URL_STORAGE) ?? API_BASE_URL;
  private verifyInfo: AdminVerifyResponse | null = null;
  private activeTab: "monitor" | "report" | "char" | "recipe" = "monitor";
  private monitorData: AdminMonitorResponse | null = null;
  private reportData: AdminReportResponse | null = null;
  private reportLoading = false;
  private reportLastElapsedMs = 0;
  private monitorIntervalSec = 0;
  private monitorLimit = 50;
  private monitorTimer: number | null = null;
  private monitorLoading = false;
  private monitorSeenChars = new Set<string>();
  private monitorNewChars = new Set<string>();
  private monitorLastRefreshedAt = 0;
  private visibilityBound = false;
  private routeView: "visual" | "outline" | "steps" = "visual";
  private treeOrientation: TreeOrientation = "h";
  private treeExpandDup = false;
  private treeLinkDup = false;
  private treeZoom: number | undefined = undefined;
  private treeBoardHeight = loadSavedTreeBoardHeight(480);
  private charHistory: string[] = [];
  private charHistoryIndex = -1;
  private currentCharInfo: AdminCharInfoResponse | null = null;
  private reverseCandidates: AdminReverseCandidate[] = [];
  private reverseFilteredCount = 0;
  private selectedReverseRank: number | null = null;
  private candidates: AdminRankedCandidate[] = [];
  private recipeReverseCandidates: AdminReverseCandidate[] = [];
  private recipeReverseTarget = "";
  private busy = false;

  private pendingChar = "";
  private pendingPairA = "";
  private pendingPairB = "";

  constructor(root: HTMLElement) {
    this.root = root;
    const params = new URLSearchParams(window.location.search);
    const qChar = (params.get("char") ?? "").trim();
    const qA = (params.get("a") ?? "").trim();
    const qB = (params.get("b") ?? "").trim();
    if (qA && qB) {
      this.activeTab = "recipe";
      this.pendingPairA = qA;
      this.pendingPairB = qB;
    } else if (qChar) {
      this.activeTab = "char";
      this.pendingChar = qChar;
    }
  }

  async init(): Promise<void> {
    if (this.adminKey) {
      this.renderGate("正在校验已保存的管理员口令…", false, true);
      try {
        this.verifyInfo = await adminPost<AdminVerifyResponse>(
          this.primaryBaseUrl,
          "/api/admin/verify",
          this.adminKey,
          {}
        );
        this.renderDashboard();
        this.runPendingQuery();
        return;
      } catch (err) {
        this.adminKey = "";
        sessionStorage.removeItem(ADMIN_KEY_STORAGE);
        const msg = err instanceof Error ? err.message : "已保存口令失效，请重新输入。";
        this.renderGate(msg, true, false);
        return;
      }
    }
    this.renderGate("", false, false);
  }

  private el<T extends HTMLElement>(selector: string): T | null {
    return this.root.querySelector<T>(selector);
  }

  private renderGate(message = "", isError = false, checking = false): void {
    const defaultLabel = API_BASE_URL || "当前本地后端 (/api)";
    this.root.innerHTML = `
      <header class="admin-topbar">
        <div id="admin-brand-trigger" class="admin-brand" style="cursor:pointer" title="单击切换主题（浅色 / 深色 / 高对比度）">
          <span class="admin-brand-zh">沮诵</span>
          <span class="admin-brand-tag">后台门禁</span>
        </div>
        <div class="admin-topbar-right">
          <a class="btn btn-sm" href="./">返回主站</a>
        </div>
      </header>
      <main class="gate-wrap">
        <form id="gate-form" class="gate-card">
          <div>
            <h1 class="gate-title">管理台口令验证</h1>
            <p class="gate-desc">请输入后端配置的管理员口令（ADMIN_SECRET），验证通过后方可进入单字查询与配方覆写面板。</p>
          </div>
          <label class="field">
            <span>管理员口令</span>
            <input id="gate-key" class="input" type="password" placeholder="输入口令后回车" autocomplete="current-password" ${checking ? "disabled" : ""} />
          </label>
          <div class="gate-advanced">
            <label class="field">
              <span>主管理后端地址（留空默认：${escapeHtml(defaultLabel)}）</span>
              <input id="gate-url" class="input" type="url" value="${escapeHtml(this.primaryBaseUrl)}" placeholder="${escapeHtml(DEFAULT_REMOTE_URL)}" ${checking ? "disabled" : ""} />
            </label>
          </div>
          <div id="gate-msg" class="gate-error" style="${isError ? "" : "color:var(--ink-muted)"}">${escapeHtml(message)}</div>
          <button id="gate-submit" class="btn btn-primary" type="submit" ${checking ? "disabled" : ""}>
            ${checking ? "校验中…" : "验证并进入后台"}
          </button>
        </form>
      </main>
    `;

    const form = this.el<HTMLFormElement>("#gate-form");
    const keyInput = this.el<HTMLInputElement>("#gate-key");
    const urlInput = this.el<HTMLInputElement>("#gate-url");
    if (!checking) keyInput?.focus();
    this.el<HTMLDivElement>("#admin-brand-trigger")?.addEventListener("click", () => {
      cycleTheme();
    });

    form?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const key = (keyInput?.value ?? "").trim();
      const baseUrl = (urlInput?.value ?? "").trim().replace(/\/+$/, "");
      const msgEl = this.el<HTMLDivElement>("#gate-msg");
      const btn = this.el<HTMLButtonElement>("#gate-submit");
      if (!key) {
        if (msgEl) {
          msgEl.style.color = "var(--accent-cinnabar)";
          msgEl.textContent = "请输入管理员口令。";
        }
        return;
      }
      if (btn) {
        btn.disabled = true;
        btn.textContent = "校验中…";
      }
      if (msgEl) {
        msgEl.style.color = "var(--ink-muted)";
        msgEl.textContent = "正在连接后端校验口令…";
      }
      try {
        const info = await adminPost<AdminVerifyResponse>(baseUrl, "/api/admin/verify", key, {});
        this.adminKey = key;
        this.primaryBaseUrl = baseUrl;
        this.verifyInfo = info;
        sessionStorage.setItem(ADMIN_KEY_STORAGE, key);
        localStorage.setItem(ADMIN_PRIMARY_URL_STORAGE, baseUrl);
        this.renderDashboard();
        this.runPendingQuery();
      } catch (err) {
        if (btn) {
          btn.disabled = false;
          btn.textContent = "验证并进入后台";
        }
        if (msgEl) {
          msgEl.style.color = "var(--accent-cinnabar)";
          msgEl.textContent = err instanceof Error ? err.message : "口令验证失败。";
        }
        keyInput?.focus();
        keyInput?.select();
      }
    });
  }

  private renderDashboard(): void {
    const info = this.verifyInfo;
    const primaryLabel = this.primaryBaseUrl || "本地代理 (/api)";
    const savedRemoteUrl = localStorage.getItem(ADMIN_REMOTE_URL_STORAGE) ?? DEFAULT_REMOTE_URL;
    const savedRemoteKey = sessionStorage.getItem(ADMIN_REMOTE_KEY_STORAGE) ?? "";
    const savedSyncRemote = localStorage.getItem(ADMIN_SYNC_REMOTE_STORAGE) === "1";

    this.root.innerHTML = `
      <header class="admin-topbar">
        <div id="admin-brand-trigger" class="admin-brand" style="cursor:pointer" title="单击切换主题（浅色 / 深色 / 高对比度）">
          <span class="admin-brand-zh">沮诵</span>
          <span class="admin-brand-tag">管理后台</span>
        </div>
        <div class="admin-topbar-right">
          <span id="top-stats-chip" class="admin-stat-chip">
            已发现 ${info?.totalDiscovered ?? 0} · 实盘 ${info?.totalRecipes ?? 0} · 预设 ${info?.totalPresets ?? 0}
          </span>
          <span class="admin-stat-chip" title="当前主管理后端">${escapeHtml(primaryLabel)}</span>
          <a class="btn btn-sm" href="./">返回主站</a>
          <button id="logout-btn" class="btn btn-sm btn-danger" type="button">锁定退出</button>
        </div>
      </header>

      <main class="admin-main">
        <div class="panel-card">
          <h2 class="panel-card-title">
            <span>目标后端配置</span>
            <span style="font-size:12px;font-weight:400;color:var(--ink-muted);">动态限流、单字风味、反向写入、配方覆写均按此处勾选同步写入</span>
          </h2>
          <div class="row">
            <label class="check-label">
              <input id="admin-target-local" type="checkbox" checked />
              <span>覆写主后端（${escapeHtml(primaryLabel)}）</span>
            </label>
            <label class="check-label">
              <input id="admin-target-remote" type="checkbox" ${savedSyncRemote ? "checked" : ""} />
              <span>同时覆写第二后端（如线上 Worker）</span>
            </label>
          </div>
          <div id="admin-remote-box" class="remote-box" style="${savedSyncRemote ? "" : "display:none"}">
            <label class="field grow">
              <span>第二后端 Worker 地址</span>
              <input id="admin-remote-url" class="input" type="url" value="${escapeHtml(savedRemoteUrl)}" placeholder="${escapeHtml(DEFAULT_REMOTE_URL)}" />
            </label>
            <label class="field grow">
              <span>第二后端口令（留空复用当前口令）</span>
              <input id="admin-remote-key" class="input" type="password" value="${escapeHtml(savedRemoteKey)}" placeholder="可留空" autocomplete="off" />
            </label>
          </div>
        </div>

        <div class="tab-bar">
          <div class="tab-group" role="tablist">
            <button id="tab-monitor-btn" class="tab-btn${this.activeTab === "monitor" ? " is-active" : ""}" type="button" role="tab">全服监控</button>
            <button id="tab-report-btn" class="tab-btn${this.activeTab === "report" ? " is-active" : ""}" type="button" role="tab">图谱报告</button>
            <button id="tab-char-btn" class="tab-btn${this.activeTab === "char" ? " is-active" : ""}" type="button" role="tab">单字档案与合成树</button>
            <button id="tab-recipe-btn" class="tab-btn${this.activeTab === "recipe" ? " is-active" : ""}" type="button" role="tab">配方管理与覆写</button>
          </div>
          <button id="refresh-stats-btn" class="btn btn-sm" type="button">刷新库统计</button>
        </div>

        <!-- ==================== TAB 0: GLOBAL LIVE MONITOR ==================== -->
        <section id="pane-monitor" style="${this.activeTab === "monitor" ? "" : "display:none"}" class="pane-wrap">
          <div class="panel-card">
            <div class="monitor-bar">
              <div class="monitor-live-indicator">
                <span id="monitor-live-dot" class="monitor-dot${this.monitorIntervalSec > 0 ? " is-live" : ""}"></span>
                <strong id="monitor-status-text">${this.monitorIntervalSec > 0 ? `自动刷新（每 ${this.monitorIntervalSec} 秒）` : "自动刷新已暂停"}</strong>
                <span id="monitor-updated-at" style="color:var(--ink-muted);font-size:12px;">等待加载…</span>
              </div>
              <div class="row">
                <select id="monitor-interval-select" class="input" style="width:auto;height:28px;font-size:12px;">
                  <option value="0"${this.monitorIntervalSec === 0 ? " selected" : ""}>仅手动</option>
                  <option value="60"${this.monitorIntervalSec === 60 ? " selected" : ""}>每 60 秒</option>
                  <option value="120"${this.monitorIntervalSec === 120 ? " selected" : ""}>每 120 秒</option>
                  <option value="300"${this.monitorIntervalSec === 300 ? " selected" : ""}>每 300 秒</option>
                </select>
                <select id="monitor-limit-select" class="input" style="width:auto;height:28px;font-size:12px;">
                  <option value="50"${this.monitorLimit === 50 ? " selected" : ""}>最新 50 字</option>
                  <option value="100"${this.monitorLimit === 100 ? " selected" : ""}>最新 100 字</option>
                  <option value="200"${this.monitorLimit === 200 ? " selected" : ""}>最新 200 字</option>
                </select>
                <button id="monitor-refresh-btn" class="btn btn-sm btn-primary" type="button">立即刷新</button>
              </div>
            </div>
            <div id="monitor-feedback" class="feedback"></div>
          </div>

          <div id="monitor-body" style="margin-top:16px;display:flex;flex-direction:column;gap:16px;"></div>
        </section>

        <!-- ==================== TAB 0.5: FULL GRAPH REPORT ==================== -->
        <section id="pane-report" style="${this.activeTab === "report" ? "" : "display:none"}" class="pane-wrap">
          <div class="panel-card">
            <div class="monitor-bar">
              <div class="monitor-live-indicator">
                <strong>全图谱实时分析报告</strong>
                <span id="report-meta-text" style="color:var(--ink-muted);font-size:12px;">按需手动拉取实盘 + 预设全量图谱（不自动轮询）</span>
              </div>
              <div class="row">
                <button id="report-refresh-btn" class="btn btn-sm btn-primary" type="button">生成 / 刷新报告</button>
              </div>
            </div>
            <div id="report-feedback" class="feedback"></div>
          </div>

          <div id="report-body" style="margin-top:16px;display:flex;flex-direction:column;gap:16px;"></div>
        </section>

        <!-- ==================== TAB 1: CHAR INSPECTOR ==================== -->
        <section id="pane-char" style="${this.activeTab === "char" ? "" : "display:none"}" class="pane-wrap">
          <div class="panel-card">
            <h2 class="panel-card-title">单字信息查询</h2>
            <form id="char-search-form" class="row">
              <input id="char-query-input" class="input input-char" maxlength="2" placeholder="字" value="${escapeHtml(this.pendingChar || this.currentCharInfo?.char || "")}" />
              <button id="char-query-btn" class="btn btn-primary" type="submit">查询单字</button>
              <div class="quick-chips">
                <span>快捷：</span>
                ${QUICK_CHARS.map((c) => `<button class="char-chip" type="button" data-quick-char="${c}">${c}</button>`).join("")}
              </div>
            </form>
            <div id="char-feedback" class="feedback"></div>
            <div id="char-history-bar" class="char-history-bar" style="display:none"></div>
          </div>

          <div id="char-result-container" style="margin-top:16px;display:flex;flex-direction:column;gap:16px;"></div>
        </section>

        <!-- ==================== TAB 2: RECIPE MANAGER ==================== -->
        <section id="pane-recipe" style="${this.activeTab === "recipe" ? "" : "display:none"}" class="pane-wrap">
          <div class="panel-card">
            <h2 class="panel-card-title">配方查询与 AI 重跑</h2>
            <div class="row">
              <input id="admin-char-a" class="input input-char" maxlength="2" placeholder="甲" value="${escapeHtml(this.pendingPairA)}" />
              <span style="font-size:18px;font-weight:700;color:var(--ink-muted)">+</span>
              <input id="admin-char-b" class="input input-char" maxlength="2" placeholder="乙" value="${escapeHtml(this.pendingPairB)}" />
              <button id="admin-lookup-btn" class="btn" type="button">查当前</button>
              <button id="admin-reroll-btn" class="btn btn-primary" type="button">正向重跑 AI</button>
            </div>
            <div id="admin-current-info" class="status-box">输入两个通规汉字后，可查询当前实盘/预设缓存或正向重跑 AI 候选。</div>
            <div id="admin-candidates" class="cand-grid"></div>

            <div style="border-top:1px dashed var(--line-subtle);padding-top:12px;margin-top:4px;display:flex;flex-direction:column;gap:10px;">
              <div class="row">
                <span style="font-size:12px;color:var(--ink-muted);font-weight:600;">反向配方重跑：</span>
                <input id="admin-rev-target" class="input input-char" style="width:48px;height:36px;font-size:18px;" maxlength="2" placeholder="字" />
                <button id="admin-rev-lookup-btn" class="btn" type="button">查当前</button>
                <button id="admin-rev-reroll-btn" class="btn btn-jade" type="button">反向重跑 AI 拆解</button>
              </div>
              <div id="admin-rev-info" class="status-box">输入目标单字后，可点「查当前」查看全部现有入边配方，或点「反向重跑 AI 拆解」获取未占用的新拆解顺位。</div>
              <div id="admin-rev-candidates" class="cand-grid"></div>
            </div>
          </div>

          <div class="panel-card" style="margin-top:16px;">
            <h2 class="panel-card-title">覆写编辑</h2>
            <div class="status-box" style="font-size:12px;">
              说明：覆写有结果配方将写入<strong>隐藏预设表（preset_recipes）</strong>并清除旧实盘缓存，<strong>不会提前标记全服已解锁</strong>；若填写了四字风味且该字尚未解锁，风味会存入<strong>隐藏预置风味表（preset_flavors）</strong>，待首位玩家触发「始制」时直接启用且零额外 AI 消耗。
            </div>
            <div class="row">
              <label class="field" style="width:100px">
                <span>新结果单字</span>
                <input id="admin-result" class="input input-char" style="width:76px;height:38px;font-size:18px;" maxlength="2" placeholder="单字" />
              </label>
              <label class="check-label" style="margin-top:16px;">
                <input id="admin-set-null" type="checkbox" />
                <span>设为无果</span>
              </label>
              <button id="admin-draft-btn" class="btn" style="margin-top:16px;" type="button">AI 代写备注与风味</button>
            </div>
            <div class="row">
              <label class="field grow">
                <span>思路备注（白话 6–16 字）</span>
                <input id="admin-reason" class="input" maxlength="24" placeholder="说明由两字推出该字的联想逻辑" />
              </label>
            </div>
            <div class="row">
              <label class="field" style="width:170px">
                <span>单字风味（4 字）</span>
                <input id="admin-flavor" class="input" maxlength="8" placeholder="恰好四字" />
              </label>
              <label class="check-label" style="margin-top:16px;">
                <input id="admin-overwrite-flavor" type="checkbox" />
                <span>强制覆盖该字已有风味</span>
              </label>
            </div>
            <div id="admin-feedback" class="feedback"></div>
            <div class="row">
              <button id="admin-apply-btn" class="btn btn-primary" type="button">覆写所选后端</button>
              <button id="admin-delete-btn" class="btn btn-danger" type="button">删除此缓存</button>
            </div>
          </div>
        </section>
      </main>
    `;

    this.bindDashboardEvents();
    this.renderCharHistoryBar();
    if (this.currentCharInfo) {
      this.renderCharInfo(this.currentCharInfo);
    }
    if (this.reportData) {
      this.renderReportBody();
    }
    if (this.activeTab === "monitor") {
      void this.refreshMonitor(true);
      this.startMonitorPolling();
    } else if (this.activeTab === "report" && !this.reportData) {
      void this.refreshReport();
    }
  }

  private bindDashboardEvents(): void {
    this.el<HTMLDivElement>("#admin-brand-trigger")?.addEventListener("click", () => {
      cycleTheme();
      if (this.currentCharInfo && this.routeView === "visual") {
        this.renderCharInfo(this.currentCharInfo);
      }
    });

    this.el<HTMLButtonElement>("#logout-btn")?.addEventListener("click", () => {
      this.stopMonitorPolling();
      this.adminKey = "";
      this.verifyInfo = null;
      this.currentCharInfo = null;
      this.monitorData = null;
      this.reportData = null;
      this.monitorSeenChars.clear();
      this.monitorNewChars.clear();
      sessionStorage.removeItem(ADMIN_KEY_STORAGE);
      this.renderGate("已锁定退出，请重新输入口令。", false, false);
    });

    this.el<HTMLButtonElement>("#refresh-stats-btn")?.addEventListener("click", () => {
      void this.refreshVerifyStats();
      if (this.activeTab === "monitor") {
        void this.refreshMonitor(true);
      }
    });

    this.el<HTMLButtonElement>("#tab-monitor-btn")?.addEventListener("click", () => this.switchTab("monitor"));
    this.el<HTMLButtonElement>("#tab-report-btn")?.addEventListener("click", () => this.switchTab("report"));
    this.el<HTMLButtonElement>("#tab-char-btn")?.addEventListener("click", () => this.switchTab("char"));
    this.el<HTMLButtonElement>("#tab-recipe-btn")?.addEventListener("click", () => this.switchTab("recipe"));

    // Report tab events
    this.el<HTMLButtonElement>("#report-refresh-btn")?.addEventListener("click", () => {
      void this.refreshReport();
    });

    // Tab 0 (Monitor) events
    this.el<HTMLSelectElement>("#monitor-interval-select")?.addEventListener("change", (ev) => {
      const val = Number((ev.target as HTMLSelectElement).value);
      this.monitorIntervalSec = Number.isFinite(val) && val >= 0 ? val : 0;
      this.updateMonitorStatusBar();
      if (this.monitorIntervalSec > 0 && this.activeTab === "monitor") {
        this.startMonitorPolling();
      } else {
        this.stopMonitorPolling();
      }
    });
    this.el<HTMLSelectElement>("#monitor-limit-select")?.addEventListener("change", (ev) => {
      const val = Number((ev.target as HTMLSelectElement).value);
      this.monitorLimit = Number.isFinite(val) && val >= 5 ? val : 50;
      void this.refreshMonitor(true);
    });
    this.el<HTMLButtonElement>("#monitor-refresh-btn")?.addEventListener("click", () => {
      void this.refreshMonitor(true);
    });

    if (!this.visibilityBound) {
      this.visibilityBound = true;
      document.addEventListener("visibilitychange", () => {
        if (document.hidden) {
          this.stopMonitorPolling();
        } else if (this.adminKey && this.activeTab === "monitor" && this.monitorIntervalSec > 0) {
          void this.refreshMonitor(false);
          this.startMonitorPolling();
        }
      });
    }

    // Tab 1 events
    this.el<HTMLFormElement>("#char-search-form")?.addEventListener("submit", (e) => {
      e.preventDefault();
      const ch = (this.el<HTMLInputElement>("#char-query-input")?.value ?? "").trim();
      void this.lookupChar(ch);
    });
    this.root.querySelectorAll<HTMLButtonElement>("[data-quick-char]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const ch = btn.dataset.quickChar ?? "";
        const input = this.el<HTMLInputElement>("#char-query-input");
        if (input) input.value = ch;
        void this.lookupChar(ch);
      });
    });

    // Tab 2 events
    const remoteCheck = this.el<HTMLInputElement>("#admin-target-remote");
    const remoteBox = this.el<HTMLDivElement>("#admin-remote-box");
    const remoteUrlInput = this.el<HTMLInputElement>("#admin-remote-url");
    const remoteKeyInput = this.el<HTMLInputElement>("#admin-remote-key");
    const setNullCheck = this.el<HTMLInputElement>("#admin-set-null");
    const resultInput = this.el<HTMLInputElement>("#admin-result");

    remoteCheck?.addEventListener("change", () => {
      if (remoteBox) remoteBox.style.display = remoteCheck.checked ? "flex" : "none";
      localStorage.setItem(ADMIN_SYNC_REMOTE_STORAGE, remoteCheck.checked ? "1" : "0");
    });
    remoteUrlInput?.addEventListener("input", () => {
      localStorage.setItem(ADMIN_REMOTE_URL_STORAGE, remoteUrlInput.value.trim());
    });
    remoteKeyInput?.addEventListener("input", () => {
      sessionStorage.setItem(ADMIN_REMOTE_KEY_STORAGE, remoteKeyInput.value.trim());
    });
    setNullCheck?.addEventListener("change", () => {
      if (resultInput) {
        resultInput.disabled = setNullCheck.checked;
        if (setNullCheck.checked) resultInput.value = "";
      }
    });

    this.el<HTMLButtonElement>("#admin-lookup-btn")?.addEventListener("click", () => void this.handleLookup());
    this.el<HTMLButtonElement>("#admin-reroll-btn")?.addEventListener("click", () => void this.handleReroll());
    this.el<HTMLButtonElement>("#admin-rev-lookup-btn")?.addEventListener("click", () => void this.handleRecipeReverseLookup());
    this.el<HTMLButtonElement>("#admin-rev-reroll-btn")?.addEventListener("click", () => void this.handleRecipeReverseReroll());
    this.el<HTMLButtonElement>("#admin-draft-btn")?.addEventListener("click", () => void this.handleDraft());

    this.el<HTMLInputElement>("#admin-rev-target")?.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        void this.handleRecipeReverseLookup();
      }
    });
    this.el<HTMLButtonElement>("#admin-apply-btn")?.addEventListener("click", () => void this.handleOverride(false));
    this.el<HTMLButtonElement>("#admin-delete-btn")?.addEventListener("click", () => void this.handleOverride(true));
  }

  private runPendingQuery(): void {
    if (this.pendingPairA && this.pendingPairB) {
      this.switchTab("recipe");
      const aEl = this.el<HTMLInputElement>("#admin-char-a");
      const bEl = this.el<HTMLInputElement>("#admin-char-b");
      if (aEl) aEl.value = this.pendingPairA;
      if (bEl) bEl.value = this.pendingPairB;
      this.pendingPairA = "";
      this.pendingPairB = "";
      void this.handleLookup();
      return;
    }
    if (this.pendingChar) {
      const ch = this.pendingChar;
      this.pendingChar = "";
      void this.lookupChar(ch);
    }
  }

  private switchTab(tab: "monitor" | "report" | "char" | "recipe"): void {
    this.activeTab = tab;
    this.el("#tab-monitor-btn")?.classList.toggle("is-active", tab === "monitor");
    this.el("#tab-report-btn")?.classList.toggle("is-active", tab === "report");
    this.el("#tab-char-btn")?.classList.toggle("is-active", tab === "char");
    this.el("#tab-recipe-btn")?.classList.toggle("is-active", tab === "recipe");
    const paneMonitor = this.el<HTMLElement>("#pane-monitor");
    const paneReport = this.el<HTMLElement>("#pane-report");
    const paneChar = this.el<HTMLElement>("#pane-char");
    const paneRecipe = this.el<HTMLElement>("#pane-recipe");
    if (paneMonitor) paneMonitor.style.display = tab === "monitor" ? "" : "none";
    if (paneReport) paneReport.style.display = tab === "report" ? "" : "none";
    if (paneChar) paneChar.style.display = tab === "char" ? "" : "none";
    if (paneRecipe) paneRecipe.style.display = tab === "recipe" ? "" : "none";

    if (tab === "monitor") {
      void this.refreshMonitor(!this.monitorData);
      this.startMonitorPolling();
    } else {
      this.stopMonitorPolling();
    }
    if (tab === "report" && !this.reportData && !this.reportLoading) {
      void this.refreshReport();
    }
  }

  // ==================== TAB 0.5: FULL GRAPH REPORT ====================
  private async refreshReport(): Promise<void> {
    if (this.reportLoading) return;
    this.reportLoading = true;
    const btn = this.el<HTMLButtonElement>("#report-refresh-btn");
    const fb = this.el<HTMLDivElement>("#report-feedback");
    if (btn) {
      btn.disabled = true;
      btn.textContent = "计算图谱中…";
    }
    if (fb) {
      fb.className = "feedback";
      fb.textContent = "正在拉取实盘与预设配方并运行全图 BFS…";
    }
    const t0 = performance.now();
    try {
      const data = await adminPost<AdminReportResponse>(
        this.primaryBaseUrl,
        "/api/admin/report",
        this.adminKey,
        {}
      );
      this.reportData = data;
      this.reportLastElapsedMs = Math.round(performance.now() - t0);
      if (fb) {
        fb.className = "feedback is-ok";
        fb.textContent = `报告已生成（耗时 ${this.reportLastElapsedMs} ms，合并 ${data.mergedActiveEdges.toLocaleString()} 条活跃边）。`;
      }
      this.renderReportBody();
    } catch (err) {
      if (fb) {
        fb.className = "feedback is-error";
        fb.textContent = err instanceof Error ? err.message : "拉取图谱报告失败。";
      }
    } finally {
      this.reportLoading = false;
      if (btn) {
        btn.disabled = false;
        btn.textContent = "生成 / 刷新报告";
      }
    }
  }

  private renderReportBody(): void {
    const body = this.el<HTMLDivElement>("#report-body");
    const meta = this.el<HTMLSpanElement>("#report-meta-text");
    if (!body || !this.reportData) return;
    if (meta) {
      meta.textContent = `生成于 ${formatTime(this.reportData.generatedAt)}${this.reportLastElapsedMs ? `（${this.reportLastElapsedMs} ms）` : ""} · 已解锁 ${this.reportData.discoveredCount} / ${this.reportData.totalPool}`;
    }
    renderAdminReportPane(body, this.reportData, {
      onInspectChar: (ch) => {
        const input = this.el<HTMLInputElement>("#char-query-input");
        if (input) input.value = ch;
        this.switchTab("char");
        void this.lookupChar(ch);
      },
      onEditRecipe: (a, b) => {
        this.jumpToRecipeEditor(a, b);
      },
    });
  }

  // ==================== TAB 0: GLOBAL MONITOR ====================
  private startMonitorPolling(): void {
    this.stopMonitorPolling();
    if (this.monitorIntervalSec <= 0 || this.activeTab !== "monitor" || document.hidden) return;
    this.monitorTimer = window.setInterval(() => {
      if (this.activeTab === "monitor" && !document.hidden) {
        void this.refreshMonitor(false);
      }
    }, this.monitorIntervalSec * 1000);
    this.updateMonitorStatusBar();
  }

  private stopMonitorPolling(): void {
    if (this.monitorTimer !== null) {
      window.clearInterval(this.monitorTimer);
      this.monitorTimer = null;
    }
    this.updateMonitorStatusBar();
  }

  private updateMonitorStatusBar(): void {
    const dot = this.el<HTMLSpanElement>("#monitor-live-dot");
    const statusText = this.el<HTMLElement>("#monitor-status-text");
    const updatedAt = this.el<HTMLSpanElement>("#monitor-updated-at");
    const live = this.monitorIntervalSec > 0 && this.activeTab === "monitor" && this.monitorTimer !== null;
    dot?.classList.toggle("is-live", live);
    if (statusText) {
      statusText.textContent =
        this.monitorIntervalSec > 0 ? `实时监控中（每 ${this.monitorIntervalSec} 秒）` : "自动刷新已暂停";
    }
    if (updatedAt) {
      updatedAt.textContent = this.monitorLastRefreshedAt
        ? `最后刷新：${formatTime(this.monitorLastRefreshedAt)}`
        : "等待加载…";
    }
  }

  private setMonitorFeedback(text: string, isError = false): void {
    const el = this.el<HTMLDivElement>("#monitor-feedback");
    if (!el) return;
    el.textContent = text;
    el.classList.toggle("is-error", isError);
  }

  private async refreshMonitor(manual: boolean): Promise<void> {
    if (this.monitorLoading || !this.adminKey) return;
    this.monitorLoading = true;
    const btn = this.el<HTMLButtonElement>("#monitor-refresh-btn");
    if (manual && btn) {
      btn.disabled = true;
      btn.textContent = "刷新中…";
    }
    try {
      const data = await adminPost<AdminMonitorResponse>(
        this.primaryBaseUrl,
        "/api/admin/monitor",
        this.adminKey,
        { limit: this.monitorLimit }
      );
      const isInitial = this.monitorSeenChars.size === 0;
      const freshNew = new Set<string>();
      for (const item of data.recentDiscoveries) {
        if (!isInitial && !this.monitorSeenChars.has(item.char)) {
          freshNew.add(item.char);
        }
        this.monitorSeenChars.add(item.char);
      }
      if (freshNew.size > 0) {
        for (const ch of freshNew) this.monitorNewChars.add(ch);
      } else if (manual) {
        this.monitorNewChars.clear();
      }

      this.monitorData = data;
      this.monitorLastRefreshedAt = Date.now();
      const chip = this.el<HTMLSpanElement>("#top-stats-chip");
      if (chip) {
        chip.textContent = `已发现 ${data.totalDiscovered} · 实盘 ${data.totalRecipes} · 预设 ${data.totalPresets}`;
      }
      this.renderMonitor(data);
      this.updateMonitorStatusBar();
      this.setMonitorFeedback(
        freshNew.size > 0
          ? `发现 ${freshNew.size} 个新解锁汉字：${Array.from(freshNew).join("、")}`
          : ""
      );
    } catch (err) {
      this.setMonitorFeedback(err instanceof Error ? err.message : "拉取监控数据失败。", true);
    } finally {
      this.monitorLoading = false;
      if (btn) {
        btn.disabled = false;
        btn.textContent = "立即刷新";
      }
    }
  }

  private renderMonitor(data: AdminMonitorResponse): void {
    const body = this.el<HTMLDivElement>("#monitor-body");
    if (!body) return;

    const totalPct = ((data.totalDiscovered / Math.max(1, data.totalPool)) * 100).toFixed(2);
    const l1Pct = Math.min(100, (data.levelCounts.l1 / 3500) * 100).toFixed(1);
    const l2Pct = Math.min(100, (data.levelCounts.l2 / 3000) * 100).toFixed(1);
    const l3Pct = Math.min(100, (data.levelCounts.l3 / 1605) * 100).toFixed(1);
    const llmPct = Math.min(100, (data.todayLlmCalls / Math.max(1, data.dailyLlmCap)) * 100);

    const discoveryRows =
      data.recentDiscoveries.length === 0
        ? `<tr><td colspan="6" style="color:var(--ink-muted);text-align:center;padding:18px;">尚无非初始汉字解锁记录。</td></tr>`
        : data.recentDiscoveries
            .map((item) => {
              const isFresh = this.monitorNewChars.has(item.char);
              const pairParts = item.firstPairKey ? item.firstPairKey.split("|") : [];
              const pairHtml =
                pairParts.length === 2
                  ? `<button class="tree-char-btn" style="font-size:15px;" type="button" data-mon-char="${escapeHtml(pairParts[0])}">${escapeHtml(pairParts[0])}</button> + <button class="tree-char-btn" style="font-size:15px;" type="button" data-mon-char="${escapeHtml(pairParts[1])}">${escapeHtml(pairParts[1])}</button>`
                  : "—";
              const src = formatRecipeSourceBadge(item.model);
              const lvLabel = item.level ? `${["", "一级", "二级", "三级"][item.level]}` : "—";
              const tyTag = item.tongyongIndex ? `#${String(item.tongyongIndex).padStart(4, "0")}` : "";
              return `
                <tr class="${isFresh ? "monitor-row-new" : ""}">
                  <td style="white-space:nowrap;">
                    <button class="monitor-char-btn" type="button" data-mon-char="${escapeHtml(item.char)}" title="查看单字档案与合成树">${escapeHtml(item.char)}</button>
                    ${isFresh ? `<span class="badge badge-new" style="margin-left:5px;">NEW</span>` : ""}
                  </td>
                  <td style="white-space:nowrap;font-size:12px;color:var(--ink-secondary);">
                    <div style="font-family:ui-monospace,Consolas,monospace;font-weight:600;">${tyTag}</div>
                    <div>${lvLabel}</div>
                  </td>
                  <td>
                    <div class="recipe-pair-expr">${pairHtml}</div>
                    ${item.reason ? `<div style="font-size:12px;color:var(--ink-secondary);">${escapeHtml(item.reason)}</div>` : ""}
                  </td>
                  <td style="font-family:var(--font-serif);font-size:15px;letter-spacing:0.12em;white-space:nowrap;">
                    ${item.flavor ? `「${escapeHtml(item.flavor)}」` : `<span style="color:var(--ink-muted);font-size:12px;">—</span>`}
                  </td>
                  <td><span class="${src.cls}">${src.text}</span></td>
                  <td style="white-space:nowrap;font-size:12px;color:var(--ink-muted);" title="${escapeHtml(formatTime(item.discoveredAt))}">
                    <div>${escapeHtml(formatRelativeTime(item.discoveredAt, data.serverTime))}</div>
                    ${
                      pairParts.length === 2
                        ? `<button class="tree-edit-link" type="button" data-mon-edit-a="${escapeHtml(pairParts[0])}" data-mon-edit-b="${escapeHtml(pairParts[1])}">改配方</button>`
                        : ""
                    }
                  </td>
                </tr>`;
            })
            .join("");

    const recentRecipeRows =
      data.recentRecipes.length === 0
        ? `<tr><td colspan="4" style="color:var(--ink-muted);text-align:center;padding:14px;">暂无实盘记录。</td></tr>`
        : data.recentRecipes
            .map((r) => {
              const src = formatRecipeSourceBadge(r.model);
              const resHtml = r.result
                ? `<button class="tree-char-btn" style="font-size:15px;" type="button" data-mon-char="${escapeHtml(r.result)}">${escapeHtml(r.result)}</button>`
                : `<span class="badge badge-danger">无果</span>`;
              return `
                <tr>
                  <td class="recipe-pair-expr">
                    <button class="tree-char-btn" style="font-size:15px;" type="button" data-mon-char="${escapeHtml(r.a)}">${escapeHtml(r.a)}</button>
                    +
                    <button class="tree-char-btn" style="font-size:15px;" type="button" data-mon-char="${escapeHtml(r.b)}">${escapeHtml(r.b)}</button>
                    → ${resHtml}
                  </td>
                  <td style="font-size:12px;color:var(--ink-secondary);">${escapeHtml(r.reason || "—")}</td>
                  <td style="white-space:nowrap;"><span class="${src.cls}">${src.text}</span></td>
                  <td style="white-space:nowrap;font-size:11px;color:var(--ink-muted);" title="${escapeHtml(formatTime(r.createdAt))}">
                    ${escapeHtml(formatRelativeTime(r.createdAt, data.serverTime))}
                    <button class="tree-edit-link" type="button" data-mon-edit-a="${escapeHtml(r.a)}" data-mon-edit-b="${escapeHtml(r.b)}">改</button>
                  </td>
                </tr>`;
            })
            .join("");

    const usageRows =
      data.dailyUsageHistory.length === 0
        ? `<div class="status-box">尚无 AI 每日调用记录。</div>`
        : `<div class="usage-list">${data.dailyUsageHistory
            .map((u) => {
              const pct = Math.min(100, (u.llmCalls / Math.max(1, data.dailyLlmCap)) * 100);
              return `
                <div class="usage-row">
                  <span>${escapeHtml(u.day)}</span>
                  <div class="progress-track is-thin">
                    <div class="progress-fill${pct >= 90 ? " is-danger" : pct >= 60 ? " is-gold" : ""}" style="width:${pct.toFixed(1)}%"></div>
                  </div>
                  <span style="text-align:right;">${u.llmCalls} / ${data.dailyLlmCap}</span>
                </div>`;
            })
            .join("")}</div>`;

    const cfg = data.runtimeConfig;
    const ipCapCur = cfg?.ipRateLimitMax ?? 6;
    const ipCapDef = cfg?.ipRateLimitMaxDefault ?? 6;
    const ipCapWin = cfg?.ipRateLimitWindowSec ?? 60;
    const ipCapOverridden = cfg?.ipRateLimitMaxOverride !== null && cfg?.ipRateLimitMaxOverride !== undefined;
    const dailyCapCur = cfg?.dailyLlmCap ?? data.dailyLlmCap;
    const dailyCapDef = cfg?.dailyLlmCapDefault ?? data.dailyLlmCap;
    const dailyCapOverridden = cfg?.dailyLlmCapOverride !== null && cfg?.dailyLlmCapOverride !== undefined;

    const runtimeConfigCardHtml = `
      <div class="panel-card">
        <h3 class="panel-card-title">
          <span>动态限流与日额度配置</span>
          <span style="font-size:12px;font-weight:400;color:var(--ink-muted);">写入 D1 即刻生效（跨节点最多 15 秒同步，无需重新 deploy；按顶部所选后端写入）</span>
        </h3>
        <div class="row" style="align-items:flex-end;">
          <label class="field" style="width:210px;">
            <span>单 IP 限流（次 / ${ipCapWin} 秒）
              <span class="badge ${ipCapOverridden ? "badge-live" : ""}" style="margin-left:4px;">${ipCapOverridden ? "后台覆盖" : `默认 ${ipCapDef}`}</span>
            </span>
            <input id="mon-cfg-ip-max" class="input" type="number" min="1" max="1000" step="1" value="${ipCapCur}" />
          </label>
          <label class="field" style="width:220px;">
            <span>全服每日 AI 上限
              <span class="badge ${dailyCapOverridden ? "badge-live" : ""}" style="margin-left:4px;">${dailyCapOverridden ? "后台覆盖" : `默认 ${dailyCapDef}`}</span>
            </span>
            <input id="mon-cfg-daily-cap" class="input" type="number" min="1" max="1000000" step="100" value="${dailyCapCur}" />
          </label>
          <button id="mon-cfg-save-btn" class="btn btn-primary" type="button">保存至所选后端</button>
          <button id="mon-cfg-reset-btn" class="btn" type="button" title="清除 D1 覆盖，回退至 wrangler.toml 默认值">恢复默认</button>
        </div>
        <div id="mon-cfg-feedback" class="feedback" style="margin-top:8px;"></div>
      </div>
    `;

    body.innerHTML = `
      <div class="panel-card">
        <div class="monitor-progress-hero">
          <div class="monitor-hero-top">
            <div>
              <span class="monitor-big-num">${data.totalDiscovered.toLocaleString("en-US")}</span>
              <span class="monitor-big-sub">/ ${data.totalPool.toLocaleString("en-US")} 通规汉字已全服解锁</span>
            </div>
            <span class="monitor-pct">${totalPct}%</span>
          </div>
          <div class="progress-track">
            <div class="progress-fill" style="width:${totalPct}%"></div>
          </div>
          <div class="monitor-level-grid">
            <div class="monitor-level-box">
              <div class="monitor-level-head"><span>一级字（常用）</span><strong>${data.levelCounts.l1} / 3500（${l1Pct}%）</strong></div>
              <div class="progress-track is-thin"><div class="progress-fill" style="width:${l1Pct}%"></div></div>
            </div>
            <div class="monitor-level-box">
              <div class="monitor-level-head"><span>二级字（次常用）</span><strong>${data.levelCounts.l2} / 3000（${l2Pct}%）</strong></div>
              <div class="progress-track is-thin"><div class="progress-fill is-gold" style="width:${l2Pct}%"></div></div>
            </div>
            <div class="monitor-level-box">
              <div class="monitor-level-head"><span>三级字（生僻）</span><strong>${data.levelCounts.l3} / 1605（${l3Pct}%）</strong></div>
              <div class="progress-track is-thin"><div class="progress-fill is-gold" style="width:${l3Pct}%"></div></div>
            </div>
          </div>
          <div class="monitor-kpi-grid">
            <div class="meta-box">
              <div class="meta-label">今日新增（${escapeHtml(data.todayKey)}）</div>
              <div class="meta-value">+${data.todayDiscovered} 字 · +${data.todayRecipes} 配方</div>
            </div>
            <div class="meta-box">
              <div class="meta-label">今日 AI 实时合成额度</div>
              <div class="meta-value">${data.todayLlmCalls} / ${data.dailyLlmCap}（${llmPct.toFixed(1)}%）</div>
            </div>
            <div class="meta-box">
              <div class="meta-label">实盘配方缓存</div>
              <div class="meta-value">${data.totalRecipes} 条（含无果 ${data.totalNullRecipes}）</div>
            </div>
            <div class="meta-box">
              <div class="meta-label">隐藏储备（未解锁）</div>
              <div class="meta-value">配方 ${data.totalPresets} · 风味 ${data.totalPresetFlavors}</div>
            </div>
          </div>
        </div>
      </div>

      ${runtimeConfigCardHtml}

      <div class="panel-card">
        <h3 class="panel-card-title">
          <span>最新全服解锁汉字（始制动态 · 近 ${data.recentDiscoveries.length} 字）</span>
          <span style="font-size:12px;font-weight:400;color:var(--ink-muted);">点击任意汉字直接查合成树与改风味</span>
        </h3>
        <div style="overflow-x:auto;">
          <table class="steps-table">
            <thead>
              <tr>
                <th style="width:86px;">汉字</th>
                <th style="width:76px;">编号</th>
                <th>始制配方与思路</th>
                <th style="width:110px;">四字风味</th>
                <th style="width:86px;">来源</th>
                <th style="width:94px;">解锁时间</th>
              </tr>
            </thead>
            <tbody>${discoveryRows}</tbody>
          </table>
        </div>
      </div>

      <div class="two-col">
        <div class="panel-card">
          <h3 class="panel-card-title">最新实盘合成流水（近 ${data.recentRecipes.length} 条）</h3>
          <div style="overflow-x:auto;">
            <table class="steps-table">
              <thead>
                <tr>
                  <th>组合</th>
                  <th>备注</th>
                  <th style="width:78px;">来源</th>
                  <th style="width:86px;">时间</th>
                </tr>
              </thead>
              <tbody>${recentRecipeRows}</tbody>
            </table>
          </div>
        </div>

        <div class="panel-card">
          <h3 class="panel-card-title">近 7 日 AI 实时合成调用</h3>
          ${usageRows}
        </div>
      </div>
    `;

    body.querySelectorAll<HTMLElement>("[data-mon-char]").forEach((el) => {
      el.addEventListener("click", () => {
        const ch = el.dataset.monChar ?? "";
        if (!ch) return;
        this.switchTab("char");
        const input = this.el<HTMLInputElement>("#char-query-input");
        if (input) input.value = ch;
        void this.lookupChar(ch);
      });
    });

    body.querySelectorAll<HTMLElement>("[data-mon-edit-a]").forEach((el) => {
      el.addEventListener("click", () => {
        const a = el.dataset.monEditA ?? "";
        const b = el.dataset.monEditB ?? "";
        if (a && b) this.jumpToRecipeEditor(a, b);
      });
    });

    body.querySelector<HTMLButtonElement>("#mon-cfg-save-btn")?.addEventListener("click", () => {
      void this.handleSaveRuntimeConfig(false);
    });
    body.querySelector<HTMLButtonElement>("#mon-cfg-reset-btn")?.addEventListener("click", () => {
      void this.handleSaveRuntimeConfig(true);
    });
  }

  private async handleSaveRuntimeConfig(resetToDefault: boolean): Promise<void> {
    const fb = this.el<HTMLDivElement>("#mon-cfg-feedback");
    const saveBtn = this.el<HTMLButtonElement>("#mon-cfg-save-btn");
    const resetBtn = this.el<HTMLButtonElement>("#mon-cfg-reset-btn");
    const setFb = (msg: string, isErr = false) => {
      if (!fb) return;
      fb.textContent = msg;
      fb.classList.toggle("is-error", isErr);
    };

    const targets = this.getActiveTargets();
    if (targets.length === 0) {
      setFb("请至少在顶部勾选一个目标后端。", true);
      return;
    }

    let payload: AdminRuntimeConfigUpdateRequest;
    if (resetToDefault) {
      payload = { dailyLlmCap: null, ipRateLimitMax: null };
    } else {
      const ipRaw = Number.parseInt(this.el<HTMLInputElement>("#mon-cfg-ip-max")?.value ?? "", 10);
      const dailyRaw = Number.parseInt(this.el<HTMLInputElement>("#mon-cfg-daily-cap")?.value ?? "", 10);
      if (!Number.isFinite(ipRaw) || ipRaw < 1 || ipRaw > 1000) {
        setFb("单 IP 每分钟上限须为 1–1000 的正整数。", true);
        return;
      }
      if (!Number.isFinite(dailyRaw) || dailyRaw < 1 || dailyRaw > 1_000_000) {
        setFb("全服每日 AI 上限须为 1–1000000 的正整数。", true);
        return;
      }
      payload = { ipRateLimitMax: ipRaw, dailyLlmCap: dailyRaw };
    }

    if (saveBtn) saveBtn.disabled = true;
    if (resetBtn) resetBtn.disabled = true;
    setFb(resetToDefault ? "正在恢复所选后端默认配置…" : "正在写入所选后端…");

    const results: string[] = [];
    let hasErr = false;
    try {
      for (const target of targets) {
        try {
          const res = await adminPost<AdminRuntimeConfigResponse>(
            target.baseUrl,
            "/api/admin/config",
            target.key,
            payload
          );
          results.push(
            `${target.label} ✓（IP ${res.ipRateLimitMax}次/${res.ipRateLimitWindowSec}s · 日上限 ${res.dailyLlmCap}）`
          );
        } catch (err) {
          hasErr = true;
          results.push(`${target.label} ✕：${err instanceof Error ? err.message : "写入失败"}`);
        }
      }
      await this.refreshMonitor(false);
      // Re-query feedback element since refreshMonitor re-rendered monitor-body
      const freshFb = this.el<HTMLDivElement>("#mon-cfg-feedback");
      if (freshFb) {
        freshFb.textContent = results.join(" ｜ ");
        freshFb.classList.toggle("is-error", hasErr);
      }
    } finally {
      const freshSave = this.el<HTMLButtonElement>("#mon-cfg-save-btn");
      const freshReset = this.el<HTMLButtonElement>("#mon-cfg-reset-btn");
      if (freshSave) freshSave.disabled = false;
      if (freshReset) freshReset.disabled = false;
    }
  }

  private async refreshVerifyStats(): Promise<void> {
    try {
      this.verifyInfo = await adminPost<AdminVerifyResponse>(
        this.primaryBaseUrl,
        "/api/admin/verify",
        this.adminKey,
        {}
      );
      const chip = this.el<HTMLSpanElement>("#top-stats-chip");
      if (chip) {
        chip.textContent = `已发现 ${this.verifyInfo.totalDiscovered} · 实盘 ${this.verifyInfo.totalRecipes} · 预设 ${this.verifyInfo.totalPresets}`;
      }
    } catch {
      // Ignore transient refresh failures
    }
  }

  // ==================== TAB 1: CHAR INSPECTOR ====================
  private setCharFeedback(text: string, isError = false): void {
    const el = this.el<HTMLDivElement>("#char-feedback");
    if (!el) return;
    el.textContent = text;
    el.classList.toggle("is-error", isError);
  }

  private renderCharHistoryBar(): void {
    const bar = this.el<HTMLDivElement>("#char-history-bar");
    if (!bar) return;
    if (this.charHistory.length <= 1) {
      bar.style.display = "none";
      bar.innerHTML = "";
      return;
    }
    const canBack = this.charHistoryIndex > 0;
    const canForward = this.charHistoryIndex < this.charHistory.length - 1;
    const maxVisible = 12;
    const startIdx = Math.max(0, this.charHistory.length - maxVisible);
    const crumbs = this.charHistory
      .slice(startIdx)
      .map((ch, offset) => {
        const idx = startIdx + offset;
        const isCurrent = idx === this.charHistoryIndex;
        const sep = offset > 0 ? `<span>›</span>` : "";
        return `${sep}<button class="history-crumb${isCurrent ? " is-current" : ""}" type="button" data-admin-hist="${idx}" ${isCurrent ? "disabled" : ""}>${escapeHtml(ch)}</button>`;
      })
      .join("");

    bar.style.display = "flex";
    bar.innerHTML = `
      <button id="admin-hist-back" class="btn btn-sm" type="button" ${canBack ? "" : "disabled"}>← 返回</button>
      <button id="admin-hist-fwd" class="btn btn-sm" type="button" ${canForward ? "" : "disabled"}>前进 →</button>
      <div class="history-crumbs">${startIdx > 0 ? "<span>…</span>" : ""}${crumbs}</div>
    `;

    bar.querySelector<HTMLButtonElement>("#admin-hist-back")?.addEventListener("click", () => {
      if (this.charHistoryIndex > 0) {
        const idx = this.charHistoryIndex - 1;
        void this.lookupChar(this.charHistory[idx], { historyMode: "jump", jumpIndex: idx });
      }
    });
    bar.querySelector<HTMLButtonElement>("#admin-hist-fwd")?.addEventListener("click", () => {
      if (this.charHistoryIndex < this.charHistory.length - 1) {
        const idx = this.charHistoryIndex + 1;
        void this.lookupChar(this.charHistory[idx], { historyMode: "jump", jumpIndex: idx });
      }
    });
    bar.querySelectorAll<HTMLButtonElement>("[data-admin-hist]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const idx = Number(btn.dataset.adminHist);
        if (Number.isInteger(idx) && idx >= 0 && idx < this.charHistory.length && idx !== this.charHistoryIndex) {
          void this.lookupChar(this.charHistory[idx], { historyMode: "jump", jumpIndex: idx });
        }
      });
    });
  }

  private async lookupChar(
    rawChar: string,
    opts?: { historyMode?: "push" | "jump"; jumpIndex?: number }
  ): Promise<void> {
    const ch = rawChar.trim();
    if (!ch) {
      this.setCharFeedback("请输入一个汉字。", true);
      return;
    }
    const btn = this.el<HTMLButtonElement>("#char-query-btn");
    if (btn) btn.disabled = true;
    this.setCharFeedback(`正在实时计算「${ch}」的层数与合成树…`);

    try {
      const data = await adminPost<AdminCharInfoResponse>(
        this.primaryBaseUrl,
        "/api/admin/char",
        this.adminKey,
        { char: ch }
      );
      this.currentCharInfo = data;
      this.treeZoom = undefined;
      this.reverseCandidates = [];
      this.reverseFilteredCount = 0;
      this.selectedReverseRank = null;

      if (opts?.historyMode === "jump" && typeof opts.jumpIndex === "number") {
        this.charHistoryIndex = Math.max(0, Math.min(this.charHistory.length - 1, opts.jumpIndex));
      } else if (this.charHistory[this.charHistoryIndex] !== data.char) {
        this.charHistory = this.charHistory.slice(0, this.charHistoryIndex + 1);
        this.charHistory.push(data.char);
        if (this.charHistory.length > 30) {
          this.charHistory = this.charHistory.slice(this.charHistory.length - 30);
        }
        this.charHistoryIndex = this.charHistory.length - 1;
      }

      const input = this.el<HTMLInputElement>("#char-query-input");
      if (input) input.value = data.char;
      this.renderCharHistoryBar();
      this.renderCharInfo(data);
      this.setCharFeedback(
        data.reachable
          ? `查询完成：「${data.char}」当前处于第 ${data.depth} 层，最短路线共 ${data.steps.length} 步。`
          : `警告：「${data.char}」当前从五行不可达！`,
        !data.reachable
      );
    } catch (err) {
      this.setCharFeedback(err instanceof Error ? err.message : "单字查询失败。", true);
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  private buildAdminEdgeMap(info: AdminCharInfoResponse): Map<string, SynthesisEdgeInfo> {
    const map = new Map<string, SynthesisEdgeInfo>();
    for (const s of info.steps) {
      map.set(s.result, {
        pairKey: s.pairKey,
        a: s.a,
        b: s.b,
        result: s.result,
        reason: s.reason,
        depth: s.depth,
        source: s.source,
        fromLive: s.fromLive,
      });
    }
    return map;
  }

  private renderTreeHtml(node: AdminSynthesisTreeNode, isRoot = false): string {
    const rowCls = [
      "tree-node-row",
      isRoot ? "is-root" : "",
      node.isStarter ? "is-starter" : "",
    ]
      .filter(Boolean)
      .join(" ");

    const sourceBadge = node.isStarter
      ? `<span class="badge badge-live">五行本元</span>`
      : node.fromLive
        ? `<span class="badge badge-live">实盘 · ${escapeHtml(node.source || "live")}</span>`
        : `<span class="badge badge-preset">预设 · ${escapeHtml((node.source || "").replace(/^preset:/, "") || "preset")}</span>`;

    const pairParts = node.pairKey ? node.pairKey.split("|") : [];
    const editBtn =
      pairParts.length === 2
        ? `<button class="tree-edit-link" type="button" data-jump-a="${escapeHtml(pairParts[0])}" data-jump-b="${escapeHtml(pairParts[1])}">改配方</button>`
        : "";

    const formulaHint =
      pairParts.length === 2
        ? `<span class="tree-reason">← ${escapeHtml(pairParts[0])} + ${escapeHtml(pairParts[1])}${node.reason ? `（${escapeHtml(node.reason)}）` : ""}</span>`
        : "";

    const refHint = node.refOnly ? `<span class="tree-ref">↗ 同上已展开</span>` : "";

    let childrenHtml = "";
    if (node.children && node.children.length === 2) {
      childrenHtml = `
        <ul class="tree-list">
          ${this.renderTreeHtml(node.children[0], false)}
          ${this.renderTreeHtml(node.children[1], false)}
        </ul>
      `;
    }

    return `
      <li class="tree-item">
        <div class="${rowCls}">
          <span class="tree-depth">D${node.depth}</span>
          <button class="tree-char-btn" type="button" data-drill-char="${escapeHtml(node.char)}">${escapeHtml(node.char)}</button>
          ${sourceBadge}
          ${formulaHint}
          ${refHint}
          ${editBtn}
        </div>
        ${childrenHtml}
      </li>
    `;
  }

  private renderCharInfo(info: AdminCharInfoResponse): void {
    const container = this.el<HTMLDivElement>("#char-result-container");
    if (!container) return;

    const tyIdx = getTongyongIndex(info.char);
    const tyNum = tyIdx <= TONGYONG_TOTAL_COUNT ? `#${String(tyIdx).padStart(4, "0")}` : "—";
    const levelLabel = info.level ? `${["", "一级", "二级", "三级"][info.level]} · ${tyNum}` : "非通规字";
    const depthText = info.reachable
      ? info.isStarter
        ? "第 0 层（五行本元）"
        : `第 ${info.depth} 层（共 ${info.steps.length} 前置步）`
      : "当前不可达";

    let routeContent = "";
    const useVisualWidget = !info.isStarter && info.reachable && this.routeView === "visual";
    if (!info.reachable) {
      routeContent = `<div class="status-box" style="border-color:var(--accent-cinnabar);color:var(--accent-cinnabar);">当前有效配方图（实盘 + 预设）中不存在从「金木水火土」到「${escapeHtml(info.char)}」的连通路径，请检查下方入边或前往配方管理补建。</div>`;
    } else if (info.isStarter) {
      routeContent = `<div class="status-box">「${escapeHtml(info.char)}」为初始五行本元，位于第 0 层，无需前置合成。</div>`;
    } else if (useVisualWidget) {
      routeContent = `<div id="admin-stree-host"></div>`;
    } else if (this.routeView === "outline" && info.tree) {
      routeContent = `<div class="tree-root"><ul class="tree-list">${this.renderTreeHtml(info.tree, true)}</ul></div>`;
    } else {
      routeContent = `
        <div style="overflow-x:auto;">
          <table class="steps-table">
            <thead>
              <tr>
                <th style="width:54px;">层级</th>
                <th style="width:130px;">合成步骤</th>
                <th>思路备注</th>
                <th style="width:135px;">来源</th>
                <th style="width:66px;">操作</th>
              </tr>
            </thead>
            <tbody>
              ${info.steps
                .map(
                  (s) => `
                <tr>
                  <td><strong>D${s.depth}</strong></td>
                  <td class="recipe-pair-expr">
                    <button class="tree-char-btn" style="font-size:15px;" type="button" data-drill-char="${escapeHtml(s.a)}">${escapeHtml(s.a)}</button>
                    +
                    <button class="tree-char-btn" style="font-size:15px;" type="button" data-drill-char="${escapeHtml(s.b)}">${escapeHtml(s.b)}</button>
                    →
                    <button class="tree-char-btn" style="font-size:15px;" type="button" data-drill-char="${escapeHtml(s.result)}">${escapeHtml(s.result)}</button>
                  </td>
                  <td>${escapeHtml(s.reason || "—")}</td>
                  <td><span class="badge ${s.fromLive ? "badge-live" : "badge-preset"}">${s.fromLive ? "实盘" : "预设"} · ${escapeHtml(s.source.replace(/^preset:/, ""))}</span></td>
                  <td><button class="btn btn-sm" type="button" data-jump-a="${escapeHtml(s.a)}" data-jump-b="${escapeHtml(s.b)}">编辑</button></td>
                </tr>`
                )
                .join("")}
            </tbody>
          </table>
        </div>
      `;
    }

    container.innerHTML = `
      <div class="panel-card">
        <div class="char-hero">
          <div class="char-seal${info.discovered ? " is-discovered" : ""}">
            <div class="char-seal-glyph">${escapeHtml(info.char)}</div>
            <div class="char-seal-depth">${info.reachable ? `Depth ${info.depth}` : "断链"}</div>
          </div>
          <div class="char-meta-grid">
            <div class="meta-box">
              <div class="meta-label">当前层数</div>
              <div class="meta-value">${escapeHtml(depthText)}</div>
            </div>
            <div class="meta-box">
              <div class="meta-label">通规分级</div>
              <div class="meta-value">${escapeHtml(levelLabel)}</div>
            </div>
            <div class="meta-box">
              <div class="meta-label">全服解锁状态</div>
              <div class="meta-value">
                ${
                  info.discovered
                    ? `<span class="badge badge-live">已解锁（始制）</span>`
                    : `<span class="badge badge-preset">尚未全服发现</span>`
                }
              </div>
            </div>
            <div class="meta-box">
              <div class="meta-label">全服首得配方 / 时间</div>
              <div class="meta-value" style="font-size:12px;">
                ${info.firstPairKey ? escapeHtml(info.firstPairKey.replace("|", " + ")) : info.isStarter ? "初始自带" : "—"}
                <div style="color:var(--ink-muted);font-weight:400;">${escapeHtml(formatTime(info.discoveredAt))}</div>
              </div>
            </div>
            <div class="meta-box">
              <div class="meta-label">图谱连接度</div>
              <div class="meta-value">入边 ${info.incomingRecipes.length} 条 · 出边 ${info.outgoingCount} 条</div>
            </div>
          </div>
        </div>

        <div class="flavor-bar">
          <span style="font-size:12px;color:var(--ink-muted);">四字风味文本：</span>
          <span id="char-flavor-display" class="flavor-display">${escapeHtml(info.flavor || "（尚无风味）")}</span>
          ${info.flavorIsPreset ? `<span class="badge badge-preset">预置·未解锁</span>` : ""}
          <input id="char-flavor-input" class="input" style="width:130px;height:30px;" maxlength="8" placeholder="输入四字风味" value="${escapeHtml(info.flavor)}" />
          <button id="char-flavor-save-btn" class="btn btn-sm btn-jade" type="button" title="写入上方勾选的全部目标后端（未解锁字存入隐藏预置表，不影响全服始制）">保存风味</button>
          <button id="char-flavor-ai-btn" class="btn btn-sm" type="button">${info.discovered ? "AI 重写并保存" : "AI 预写并保存"}</button>
          <span id="char-flavor-msg" class="feedback" style="min-height:auto;"></span>
        </div>
      </div>

      <div class="panel-card">
        <div class="panel-card-title">
          <span>最短合成路线（从五行出发）</span>
          <div class="sub-tabs">
            <button id="view-visual-btn" class="sub-tab${this.routeView === "visual" ? " is-active" : ""}" type="button">图形树</button>
            <button id="view-outline-btn" class="sub-tab${this.routeView === "outline" ? " is-active" : ""}" type="button">缩进树</button>
            <button id="view-steps-btn" class="sub-tab${this.routeView === "steps" ? " is-active" : ""}" type="button">分步清单（${info.steps.length}）</button>
          </div>
        </div>
        ${routeContent}
      </div>

      <div class="two-col">
        <div class="panel-card">
          <div class="panel-card-title">
            <span>全部合成配方（入边 ${info.incomingRecipes.length} 条）</span>
            ${
              info.isStarter
                ? ""
                : `<button id="char-rev-reroll-btn" class="btn btn-sm btn-jade" type="button">AI 反向重跑拆解</button>`
            }
          </div>
          <div id="char-rev-box"></div>
          ${
            info.incomingRecipes.length === 0
              ? `<div class="status-box">${info.isStarter ? "五行本元无入边。" : "当前库中无指向此字的配方。"}</div>`
              : `
                <div style="overflow-x:auto;">
                  <table class="steps-table">
                    <thead>
                      <tr>
                        <th>组合</th>
                        <th>深度</th>
                        <th>来源与备注</th>
                        <th>操作</th>
                      </tr>
                    </thead>
                    <tbody>
                      ${info.incomingRecipes
                        .map(
                          (r) => `
                        <tr>
                          <td class="recipe-pair-expr">
                            <button class="tree-char-btn" style="font-size:15px;" type="button" data-drill-char="${escapeHtml(r.a)}">${escapeHtml(r.a)}</button>
                            +
                            <button class="tree-char-btn" style="font-size:15px;" type="button" data-drill-char="${escapeHtml(r.b)}">${escapeHtml(r.b)}</button>
                          </td>
                          <td>${r.depth !== null ? `D${r.depth}` : `<span class="badge badge-danger">不可达</span>`}</td>
                          <td>
                            <span class="badge ${r.fromLive ? "badge-live" : "badge-preset"}">${r.fromLive ? "实盘" : "预设"}</span>
                            <span style="font-size:12px;color:var(--ink-secondary);margin-left:4px;">${escapeHtml(r.reason || r.source)}</span>
                          </td>
                          <td><button class="btn btn-sm" type="button" data-jump-a="${escapeHtml(r.a)}" data-jump-b="${escapeHtml(r.b)}">改写</button></td>
                        </tr>`
                        )
                        .join("")}
                    </tbody>
                  </table>
                </div>
              `
          }
        </div>

        <div class="panel-card">
          <h3 class="panel-card-title">以此字为原料的衍生（共 ${info.outgoingCount} 条${info.outgoingCount > info.outgoingSamples.length ? `，展示前 ${info.outgoingSamples.length} 条` : ""}）</h3>
          ${
            info.outgoingSamples.length === 0
              ? `<div class="status-box">当前无下游衍生（终端叶节点）。</div>`
              : `
                <div class="outgoing-grid">
                  ${info.outgoingSamples
                    .map((r) => {
                      const partner = r.a === info.char ? r.b : r.a;
                      return `
                        <button class="outgoing-pill" type="button" data-drill-char="${escapeHtml(r.result)}" title="${escapeHtml(`${r.a}+${r.b}→${r.result}（${r.reason || r.source}）`)}">
                          <span>+ ${escapeHtml(partner)} →</span>
                          <strong>${escapeHtml(r.result)}</strong>
                          <span class="badge ${r.fromLive ? "badge-live" : "badge-preset"}">${r.depth !== null ? `D${r.depth}` : "?"}</span>
                        </button>`;
                    })
                    .join("")}
                </div>
              `
          }
        </div>
      </div>
    `;

    // Bind dynamic interactions inside char result
    container.querySelector<HTMLButtonElement>("#view-visual-btn")?.addEventListener("click", () => {
      this.routeView = "visual";
      this.renderCharInfo(info);
    });
    container.querySelector<HTMLButtonElement>("#view-outline-btn")?.addEventListener("click", () => {
      this.routeView = "outline";
      this.renderCharInfo(info);
    });
    container.querySelector<HTMLButtonElement>("#view-steps-btn")?.addEventListener("click", () => {
      this.routeView = "steps";
      this.renderCharInfo(info);
    });

    if (useVisualWidget) {
      const host = container.querySelector<HTMLDivElement>("#admin-stree-host");
      if (host) {
        mountSynthesisTreeWidget(host, {
          targetChar: info.char,
          edgeMap: this.buildAdminEdgeMap(info),
          orientation: this.treeOrientation,
          expandDuplicates: this.treeExpandDup,
          linkDuplicates: this.treeLinkDup,
          zoom: this.treeZoom,
          boardHeight: this.treeBoardHeight,
          showSourceLegend: true,
          onOrientationChange: (o) => {
            this.treeOrientation = o;
          },
          onExpandDuplicatesChange: (v) => {
            this.treeExpandDup = v;
          },
          onLinkDuplicatesChange: (v) => {
            this.treeLinkDup = v;
          },
          onZoomChange: (z) => {
            this.treeZoom = z;
          },
          onBoardHeightChange: (h) => {
            this.treeBoardHeight = h;
          },
          onDrillChar: (nextChar) => {
            void this.lookupChar(nextChar);
          },
          onEditRecipe: (a, b) => {
            this.jumpToRecipeEditor(a, b);
          },
          onNotice: (msg, isErr) => {
            this.setCharFeedback(msg, Boolean(isErr));
          },
        });
      }
    }

    container.querySelectorAll<HTMLElement>("[data-drill-char]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const nextChar = btn.dataset.drillChar ?? "";
        if (nextChar) void this.lookupChar(nextChar);
      });
    });

    container.querySelectorAll<HTMLElement>("[data-jump-a]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const a = btn.dataset.jumpA ?? "";
        const b = btn.dataset.jumpB ?? "";
        if (a && b) this.jumpToRecipeEditor(a, b);
      });
    });

    container.querySelector<HTMLButtonElement>("#char-flavor-save-btn")?.addEventListener("click", () => {
      void this.updateCharFlavor(info.char, false);
    });
    container.querySelector<HTMLButtonElement>("#char-flavor-ai-btn")?.addEventListener("click", () => {
      void this.updateCharFlavor(info.char, true);
    });
    container.querySelector<HTMLButtonElement>("#char-rev-reroll-btn")?.addEventListener("click", () => {
      void this.handleCharReverseReroll(info);
    });

    this.renderCharReverseBox(info);
  }

  private renderCharReverseBox(info: AdminCharInfoResponse): void {
    const box = this.el<HTMLDivElement>("#char-rev-box");
    if (!box) return;
    if (this.reverseCandidates.length === 0 && this.reverseFilteredCount === 0) {
      box.innerHTML = "";
      return;
    }

    if (this.reverseCandidates.length === 0) {
      box.innerHTML = `<div class="status-box" style="border-color:var(--accent-cinnabar);color:var(--accent-cinnabar);">本次 AI 返回的拆解候选均已被占用或成环（共过滤 ${this.reverseFilteredCount} 条），请重试一次。</div>`;
      return;
    }

    const picked =
      this.reverseCandidates.find((c) => c.rank === this.selectedReverseRank) ??
      this.reverseCandidates[0];
    this.selectedReverseRank = picked.rank;

    const replaceOptions = info.incomingRecipes
      .map(
        (r) =>
          `<option value="${escapeHtml(r.pairKey)}">${escapeHtml(r.a)} + ${escapeHtml(r.b)}（${r.fromLive ? "实盘" : "预设"}）</option>`
      )
      .join("");

    box.innerHTML = `
      <div style="display:flex;flex-direction:column;gap:10px;padding:12px;background:var(--bg-paper);border:1px solid var(--accent-jade);">
        <div style="font-size:12px;color:var(--accent-jade);font-weight:600;">
          反向重跑顺位候选（共 ${this.reverseCandidates.length} 条可用，均未占用且无环${this.reverseFilteredCount > 0 ? `；已过滤 ${this.reverseFilteredCount} 条占用/成环候选` : ""}）：
        </div>
        <div class="cand-grid">
          ${this.reverseCandidates
            .map(
              (c) => `
            <button class="cand-card${c.rank === picked.rank ? " is-picked" : ""}" type="button" data-char-rev-rank="${c.rank}">
              <div class="cand-head">
                <span class="cand-rank">第 ${c.rank} 顺位 · 预计 D${c.newDepth}</span>
                <span class="cand-char" style="font-size:18px;">${escapeHtml(c.a)} + ${escapeHtml(c.b)}</span>
              </div>
              <div class="cand-reason">${escapeHtml(c.reason || "—")}</div>
              <div class="cand-flavor">${escapeHtml(c.a)}(D${c.aDepth}) + ${escapeHtml(c.b)}(D${c.bDepth}) → ${escapeHtml(info.char)} · 未占用</div>
            </button>`
            )
            .join("")}
        </div>
        <div class="row" style="padding-top:6px;border-top:1px dashed var(--line-subtle);">
          <button id="char-rev-add-btn" class="btn btn-sm btn-primary" type="button">写入隐藏配方（保留旧路）</button>
          ${
            info.incomingRecipes.length > 0
              ? `
                <select id="char-rev-replace-select" class="input" style="width:auto;height:28px;font-size:12px;">
                  ${replaceOptions}
                </select>
                <button id="char-rev-replace-btn" class="btn btn-sm btn-jade" type="button">替换所选旧入边</button>
              `
              : ""
          }
          <button id="char-rev-load-btn" class="btn btn-sm" type="button">载入配方编辑器</button>
        </div>
      </div>
    `;

    box.querySelectorAll<HTMLButtonElement>("[data-char-rev-rank]").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.selectedReverseRank = Number(btn.dataset.charRevRank);
        this.renderCharReverseBox(info);
      });
    });

    box.querySelector<HTMLButtonElement>("#char-rev-add-btn")?.addEventListener("click", () => {
      void this.applyCharReverseCandidate(info, picked, null);
    });
    box.querySelector<HTMLButtonElement>("#char-rev-replace-btn")?.addEventListener("click", () => {
      const oldKey = box.querySelector<HTMLSelectElement>("#char-rev-replace-select")?.value ?? "";
      if (oldKey) void this.applyCharReverseCandidate(info, picked, oldKey);
    });
    box.querySelector<HTMLButtonElement>("#char-rev-load-btn")?.addEventListener("click", () => {
      this.loadReverseIntoRecipeEditor(picked, info.char, info.flavor);
    });
  }

  private async handleCharReverseReroll(info: AdminCharInfoResponse): Promise<void> {
    const btn = this.el<HTMLButtonElement>("#char-rev-reroll-btn");
    const box = this.el<HTMLDivElement>("#char-rev-box");
    if (btn) {
      btn.disabled = true;
      btn.textContent = "AI 拆解中…";
    }
    if (box) {
      box.innerHTML = `<div class="status-box">正在调用 AI 为「<strong>${escapeHtml(info.char)}</strong>」反向重跑拆解配方（自动排除已占用与成环组合），请稍候…</div>`;
    }
    this.setCharFeedback(`正在请 AI 为「${info.char}」重跑反向拆解配方…`);
    try {
      const res = await adminPost<AdminReverseRerollResponse>(
        this.primaryBaseUrl,
        "/api/admin/reverse-reroll",
        this.adminKey,
        { char: info.char }
      );
      this.reverseCandidates = res.candidates;
      this.reverseFilteredCount = res.filteredCount;
      this.selectedReverseRank = res.candidates[0]?.rank ?? null;
      this.renderCharReverseBox(info);
      this.setCharFeedback(
        res.candidates.length > 0
          ? `反向重跑完成：返回 ${res.candidates.length} 个未占用无环顺位（已过滤 ${res.filteredCount} 个冲突/成环候选）。`
          : `本次返回候选均被过滤（${res.filteredCount} 条），请点击按钮重试。`,
        res.candidates.length === 0
      );
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : "反向重跑失败。";
      if (box) {
        box.innerHTML = `<div class="status-box" style="border-color:var(--accent-cinnabar);color:var(--accent-cinnabar);">反向重跑失败：${escapeHtml(errMsg)}</div>`;
      }
      this.setCharFeedback(errMsg, true);
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = "AI 反向重跑拆解";
      }
    }
  }

  private async applyCharReverseCandidate(
    info: AdminCharInfoResponse,
    cand: AdminReverseCandidate,
    replaceOldPairKey: string | null
  ): Promise<void> {
    const targets = this.getActiveTargets();
    if (targets.length === 0) {
      this.setCharFeedback("请先在顶部勾选至少一个目标后端。", true);
      return;
    }
    if (targets.some((t) => !t.key)) {
      this.setCharFeedback("所选后端缺少管理员口令。", true);
      return;
    }

    this.setCharFeedback(
      replaceOldPairKey
        ? `正在向 ${targets.length} 个后端写入「${cand.a} + ${cand.b} → ${info.char}」并删除旧配方「${replaceOldPairKey.replace("|", "+")}」…`
        : `正在向 ${targets.length} 个后端写入隐藏配方「${cand.a} + ${cand.b} → ${info.char}」…`
    );

    const results = await Promise.allSettled(
      targets.map(async (t) => {
        await adminPost<AdminOverrideResponse>(
          t.baseUrl,
          "/api/admin/override",
          t.key,
          {
            a: cand.a,
            b: cand.b,
            result: info.char,
            reason: cand.reason,
          } satisfies AdminOverrideRequest
        );
        if (replaceOldPairKey) {
          const [oldA, oldB] = replaceOldPairKey.split("|");
          if (oldA && oldB) {
            await adminPost<AdminOverrideResponse>(
              t.baseUrl,
              "/api/admin/override",
              t.key,
              {
                a: oldA,
                b: oldB,
                result: null,
                reason: "",
                deleteRecipe: true,
              } satisfies AdminOverrideRequest
            );
          }
        }
        return t.label;
      })
    );

    const summaryParts: string[] = [];
    let anyFailed = false;
    for (let i = 0; i < results.length; i += 1) {
      const r = results[i];
      const label = targets[i].label;
      if (r.status === "fulfilled") {
        summaryParts.push(
          replaceOldPairKey
            ? `${label}：已替换旧路并写入「${cand.a} + ${cand.b} → ${info.char}」`
            : `${label}：已写入隐藏配方「${cand.a} + ${cand.b} → ${info.char}」`
        );
      } else {
        anyFailed = true;
        const msg = r.reason instanceof Error ? r.reason.message : "失败";
        summaryParts.push(`${label}失败（${msg}）`);
      }
    }

    await this.refreshVerifyStats();
    await this.lookupChar(info.char, { historyMode: "jump", jumpIndex: this.charHistoryIndex });
    this.setCharFeedback(summaryParts.join(" ｜ "), anyFailed);
  }

  private loadReverseIntoRecipeEditor(
    cand: AdminReverseCandidate,
    targetChar: string,
    existingFlavor = ""
  ): void {
    this.switchTab("recipe");
    const aEl = this.el<HTMLInputElement>("#admin-char-a");
    const bEl = this.el<HTMLInputElement>("#admin-char-b");
    if (aEl) aEl.value = cand.a;
    if (bEl) bEl.value = cand.b;
    this.fillEditor({
      result: targetChar,
      reason: cand.reason,
      flavor: existingFlavor,
    });
    this.setRecipeFeedback(
      `已载入反向第 ${cand.rank} 顺位「${cand.a} + ${cand.b} → ${targetChar}」（预计 D${cand.newDepth}，未占用），确认后点击「覆写所选后端」写入隐藏表。`
    );
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  private async updateCharFlavor(char: string, regenerate: boolean): Promise<void> {
    const input = this.el<HTMLInputElement>("#char-flavor-input");
    const msg = this.el<HTMLSpanElement>("#char-flavor-msg");
    const display = this.el<HTMLSpanElement>("#char-flavor-display");
    const saveBtn = this.el<HTMLButtonElement>("#char-flavor-save-btn");
    const aiBtn = this.el<HTMLButtonElement>("#char-flavor-ai-btn");

    const targets = this.getActiveTargets();
    if (targets.length === 0) {
      if (msg) {
        msg.textContent = "请先在顶部勾选至少一个目标后端。";
        msg.classList.add("is-error");
      }
      return;
    }
    if (targets.some((t) => !t.key)) {
      if (msg) {
        msg.textContent = "所选后端缺少管理员口令。";
        msg.classList.add("is-error");
      }
      return;
    }

    const flavorText = (input?.value ?? "").trim();
    if (!regenerate && !flavorText) {
      if (msg) {
        msg.textContent = "请输入四字风味文本。";
        msg.classList.add("is-error");
      }
      return;
    }

    if (saveBtn) saveBtn.disabled = true;
    if (aiBtn) aiBtn.disabled = true;
    if (msg) {
      msg.classList.remove("is-error");
      msg.textContent = regenerate
        ? "正在请 AI 生成四字风味…"
        : `正在向 ${targets.length} 个后端保存风味…`;
    }

    try {
      const summaryParts: string[] = [];
      let anyFailed = false;
      let resolvedFlavor = flavorText;

      if (regenerate) {
        // Generate once on the first selected target so all backends receive the exact same 4-char flavor
        const firstTarget = targets[0];
        const firstRes = await adminPost<AdminFlavorUpdateResponse>(
          firstTarget.baseUrl,
          "/api/admin/flavor",
          firstTarget.key,
          { char, regenerate: true }
        );
        resolvedFlavor = firstRes.flavor;
        if (input) input.value = resolvedFlavor;
        if (firstRes.discovered) {
          summaryParts.push(`${firstTarget.label}：已更新为「${resolvedFlavor}」`);
        } else {
          summaryParts.push(`${firstTarget.label}：已预置风味「${resolvedFlavor}」（未提前解锁）`);
        }
        if (firstTarget.baseUrl === this.primaryBaseUrl) {
          if (display) display.textContent = resolvedFlavor;
          if (this.currentCharInfo && this.currentCharInfo.char === char) {
            this.currentCharInfo.flavor = resolvedFlavor;
            this.currentCharInfo.flavorIsPreset = !firstRes.discovered;
          }
        }

        if (targets.length > 1 && resolvedFlavor) {
          const rest = targets.slice(1);
          const restResults = await Promise.allSettled(
            rest.map((t) =>
              adminPost<AdminFlavorUpdateResponse>(t.baseUrl, "/api/admin/flavor", t.key, {
                char,
                flavor: resolvedFlavor,
              })
            )
          );
          for (let i = 0; i < restResults.length; i += 1) {
            const r = restResults[i];
            const t = rest[i];
            if (r.status === "fulfilled") {
              summaryParts.push(
                r.value.discovered
                  ? `${t.label}：已同步为「${r.value.flavor}」`
                  : `${t.label}：已预置风味「${r.value.flavor}」（未提前解锁）`
              );
              if (t.baseUrl === this.primaryBaseUrl) {
                if (display) display.textContent = r.value.flavor;
                if (this.currentCharInfo && this.currentCharInfo.char === char) {
                  this.currentCharInfo.flavor = r.value.flavor;
                  this.currentCharInfo.flavorIsPreset = !r.value.discovered;
                }
              }
            } else {
              anyFailed = true;
              const errText = r.reason instanceof Error ? r.reason.message : "失败";
              summaryParts.push(`${t.label}失败（${errText}）`);
            }
          }
        }
      } else {
        const results = await Promise.allSettled(
          targets.map((t) =>
            adminPost<AdminFlavorUpdateResponse>(t.baseUrl, "/api/admin/flavor", t.key, {
              char,
              flavor: flavorText,
            })
          )
        );
        for (let i = 0; i < results.length; i += 1) {
          const r = results[i];
          const t = targets[i];
          if (r.status === "fulfilled") {
            resolvedFlavor = r.value.flavor;
            if (input) input.value = resolvedFlavor;
            if (t.baseUrl === this.primaryBaseUrl) {
              if (display) display.textContent = resolvedFlavor;
              if (this.currentCharInfo && this.currentCharInfo.char === char) {
                this.currentCharInfo.flavor = resolvedFlavor;
                this.currentCharInfo.flavorIsPreset = !r.value.discovered;
              }
            }
            summaryParts.push(
              r.value.discovered
                ? `${t.label}：已更新为「${resolvedFlavor}」`
                : `${t.label}：已预置风味「${resolvedFlavor}」（未提前解锁）`
            );
          } else {
            anyFailed = true;
            const errText = r.reason instanceof Error ? r.reason.message : "失败";
            summaryParts.push(`${t.label}失败（${errText}）`);
          }
        }
      }

      if (msg) {
        msg.classList.toggle("is-error", anyFailed);
        msg.textContent = summaryParts.join(" ｜ ");
      }
    } catch (err) {
      if (msg) {
        msg.classList.add("is-error");
        msg.textContent = err instanceof Error ? err.message : "风味操作失败。";
      }
    } finally {
      if (saveBtn) saveBtn.disabled = false;
      if (aiBtn) aiBtn.disabled = false;
    }
  }

  private jumpToRecipeEditor(a: string, b: string): void {
    this.switchTab("recipe");
    const aEl = this.el<HTMLInputElement>("#admin-char-a");
    const bEl = this.el<HTMLInputElement>("#admin-char-b");
    if (aEl) aEl.value = a;
    if (bEl) bEl.value = b;
    this.candidates = [];
    this.renderCandidates();
    this.setRecipeFeedback("");
    void this.handleLookup();
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  // ==================== TAB 2: RECIPE MANAGER ====================
  private getPair(): { a: string; b: string } | null {
    const a = (this.el<HTMLInputElement>("#admin-char-a")?.value ?? "").trim();
    const b = (this.el<HTMLInputElement>("#admin-char-b")?.value ?? "").trim();
    if (!a || !b) {
      this.setRecipeFeedback("请先输入甲、乙两个汉字。", true);
      return null;
    }
    return { a, b };
  }

  private getActiveTargets(): Array<{ label: string; baseUrl: string; key: string }> {
    const targets: Array<{ label: string; baseUrl: string; key: string }> = [];
    const localChecked = this.el<HTMLInputElement>("#admin-target-local")?.checked ?? true;
    const remoteChecked = this.el<HTMLInputElement>("#admin-target-remote")?.checked ?? false;

    if (localChecked) {
      targets.push({
        label: this.primaryBaseUrl ? "主后端" : "本地后端",
        baseUrl: this.primaryBaseUrl,
        key: this.adminKey,
      });
    }
    if (remoteChecked) {
      const remoteUrl = (this.el<HTMLInputElement>("#admin-remote-url")?.value ?? "")
        .trim()
        .replace(/\/+$/, "");
      const remoteKey =
        (this.el<HTMLInputElement>("#admin-remote-key")?.value ?? "").trim() || this.adminKey;
      if (remoteUrl && remoteUrl !== this.primaryBaseUrl) {
        targets.push({ label: "第二后端", baseUrl: remoteUrl, key: remoteKey });
      }
    }
    return targets;
  }

  private getReadTarget(): { baseUrl: string; key: string } | null {
    const targets = this.getActiveTargets();
    if (targets.length === 0) {
      this.setRecipeFeedback("请至少勾选一个目标后端。", true);
      return null;
    }
    return targets[0];
  }

  private setRecipeBusy(flag: boolean, message?: string): void {
    this.busy = flag;
    for (const id of [
      "#admin-lookup-btn",
      "#admin-reroll-btn",
      "#admin-rev-lookup-btn",
      "#admin-rev-reroll-btn",
      "#admin-draft-btn",
      "#admin-apply-btn",
      "#admin-delete-btn",
    ]) {
      const btn = this.el<HTMLButtonElement>(id);
      if (btn) btn.disabled = flag;
    }
    if (message !== undefined) this.setRecipeFeedback(message);
  }

  private setRecipeFeedback(text: string, isError = false): void {
    const box = this.el<HTMLDivElement>("#admin-feedback");
    if (!box) return;
    box.textContent = text;
    box.classList.toggle("is-error", isError);
  }

  private fillEditor(params: { result: string | null; reason: string; flavor: string }): void {
    const resultInput = this.el<HTMLInputElement>("#admin-result");
    const setNullCheck = this.el<HTMLInputElement>("#admin-set-null");
    const reasonInput = this.el<HTMLInputElement>("#admin-reason");
    const flavorInput = this.el<HTMLInputElement>("#admin-flavor");

    if (setNullCheck && resultInput) {
      const isNull = params.result === null;
      setNullCheck.checked = isNull;
      resultInput.disabled = isNull;
      resultInput.value = params.result ?? "";
    }
    if (reasonInput) reasonInput.value = params.reason;
    if (flavorInput) flavorInput.value = params.flavor;
  }

  private renderCandidates(): void {
    const container = this.el<HTMLDivElement>("#admin-candidates");
    if (!container) return;
    if (this.candidates.length === 0) {
      container.innerHTML = "";
      return;
    }
    container.innerHTML = this.candidates
      .map(
        (c) => `
        <button class="cand-card" type="button" data-rank="${c.rank}">
          <div class="cand-head">
            <span class="cand-rank">第 ${c.rank} 顺位</span>
            <span class="cand-char">${escapeHtml(c.char)}</span>
          </div>
          <div class="cand-reason">${escapeHtml(c.reason || "—")}</div>
          <div class="cand-flavor">${c.existingFlavor ? `库中风味：${escapeHtml(c.existingFlavor)}` : "尚未生成风味"}</div>
        </button>`
      )
      .join("");

    container.querySelectorAll<HTMLButtonElement>(".cand-card").forEach((btn) => {
      btn.addEventListener("click", () => {
        const rank = Number(btn.dataset.rank);
        const picked = this.candidates.find((c) => c.rank === rank);
        if (!picked) return;
        this.fillEditor({
          result: picked.char,
          reason: picked.reason,
          flavor: picked.existingFlavor,
        });
        container
          .querySelectorAll(".cand-card")
          .forEach((el) => el.classList.toggle("is-picked", el === btn));
        this.setRecipeFeedback(`已选中第 ${picked.rank} 顺位「${picked.char}」，确认后点击「覆写所选后端」。`);
      });
    });
  }

  private async handleLookup(): Promise<void> {
    if (this.busy) return;
    const pair = this.getPair();
    const target = this.getReadTarget();
    if (!pair || !target) return;

    this.setRecipeBusy(true, "查询当前缓存中…");
    try {
      const data = await adminPost<AdminLookupResponse>(
        target.baseUrl,
        "/api/admin/lookup",
        target.key,
        pair
      );
      const infoEl = this.el<HTMLDivElement>("#admin-current-info");
      if (infoEl) {
        if (!data.exists) {
          infoEl.innerHTML = `<strong>${escapeHtml(data.a)} + ${escapeHtml(data.b)}</strong>：当前库中尚无缓存。`;
        } else {
          const resLabel = data.result
            ? `<strong>${escapeHtml(data.result)}</strong>`
            : "<strong>（无果）</strong>";
          const inspectBtn = data.result
            ? `<button id="lookup-inspect-result" class="btn btn-sm" style="margin-left:10px;" type="button">查「${escapeHtml(data.result)}」档案与合成树 →</button>`
            : "";
          infoEl.innerHTML = `
            <div style="display:flex;align-items:center;flex-wrap:wrap;gap:6px;">
              <span>当前缓存：${escapeHtml(data.a)} + ${escapeHtml(data.b)} → ${resLabel}（来源：${escapeHtml(data.model || "未知")}）</span>
              ${inspectBtn}
            </div>
            <div style="margin-top:4px;font-size:12px;">备注：${escapeHtml(data.reason || "—")} · 风味：${escapeHtml(data.flavor || "—")}</div>
          `;
          infoEl.querySelector<HTMLButtonElement>("#lookup-inspect-result")?.addEventListener("click", () => {
            if (data.result) {
              this.switchTab("char");
              void this.lookupChar(data.result);
            }
          });
        }
      }
      if (data.exists) {
        this.fillEditor({
          result: data.result,
          reason: data.reason,
          flavor: data.flavor,
        });
      }
      this.setRecipeFeedback("查询完成。");
    } catch (err) {
      this.setRecipeFeedback(err instanceof Error ? err.message : "查询失败。", true);
    } finally {
      this.setRecipeBusy(false);
    }
  }

  private async handleReroll(): Promise<void> {
    if (this.busy) return;
    const pair = this.getPair();
    const target = this.getReadTarget();
    if (!pair || !target) return;

    this.setRecipeBusy(true, "正在调用 AI 重跑全部顺位候选…");
    try {
      const data = await adminPost<AdminRerollResponse>(
        target.baseUrl,
        "/api/admin/reroll",
        target.key,
        pair
      );
      this.candidates = data.candidates;
      this.renderCandidates();
      if (data.candidates.length === 0) {
        this.fillEditor({ result: null, reason: "", flavor: "" });
        this.setRecipeFeedback("AI 判定本组合为无果（0 候选）。");
      } else {
        const first = data.candidates[0];
        this.fillEditor({
          result: first.char,
          reason: first.reason,
          flavor: first.existingFlavor,
        });
        this.el(".cand-card")?.classList.add("is-picked");
        this.setRecipeFeedback(`重跑完成，共返回 ${data.candidates.length} 个顺位候选；点击任意卡片可切换采用。`);
      }
    } catch (err) {
      this.setRecipeFeedback(err instanceof Error ? err.message : "重跑失败。", true);
    } finally {
      this.setRecipeBusy(false);
    }
  }

  private renderRecipeReverseCandidates(): void {
    const container = this.el<HTMLDivElement>("#admin-rev-candidates");
    if (!container) return;
    if (this.recipeReverseCandidates.length === 0) {
      container.innerHTML = "";
      return;
    }
    const targetChar = this.recipeReverseTarget;
    container.innerHTML = this.recipeReverseCandidates
      .map(
        (c) => `
        <button class="cand-card" type="button" data-recipe-rev-rank="${c.rank}">
          <div class="cand-head">
            <span class="cand-rank">第 ${c.rank} 顺位 · 预计 D${c.newDepth}</span>
            <span class="cand-char" style="font-size:19px;">${escapeHtml(c.a)} + ${escapeHtml(c.b)}</span>
          </div>
          <div class="cand-reason">${escapeHtml(c.reason || "—")}</div>
          <div class="cand-flavor">${escapeHtml(c.a)}(D${c.aDepth}) + ${escapeHtml(c.b)}(D${c.bDepth}) → ${escapeHtml(targetChar)} · 未占用</div>
        </button>`
      )
      .join("");

    container.querySelectorAll<HTMLButtonElement>("[data-recipe-rev-rank]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const rank = Number(btn.dataset.recipeRevRank);
        const picked = this.recipeReverseCandidates.find((c) => c.rank === rank);
        if (!picked) return;
        const aEl = this.el<HTMLInputElement>("#admin-char-a");
        const bEl = this.el<HTMLInputElement>("#admin-char-b");
        if (aEl) aEl.value = picked.a;
        if (bEl) bEl.value = picked.b;
        this.fillEditor({ result: targetChar, reason: picked.reason, flavor: "" });
        container
          .querySelectorAll(".cand-card")
          .forEach((el) => el.classList.toggle("is-picked", el === btn));
        this.setRecipeFeedback(
          `已采纳反向第 ${picked.rank} 顺位「${picked.a} + ${picked.b} → ${targetChar}」（未占用，预计 D${picked.newDepth}），点击「覆写所选后端」即可写入隐藏预设表。`
        );
      });
    });
  }

  private setReverseInfo(html: string, isError = false): void {
    const infoBox = this.el<HTMLDivElement>("#admin-rev-info");
    if (!infoBox) return;
    infoBox.style.display = "";
    infoBox.style.borderColor = isError ? "var(--accent-cinnabar)" : "";
    infoBox.style.color = isError ? "var(--accent-cinnabar)" : "";
    infoBox.innerHTML = html;
  }

  private async handleRecipeReverseLookup(): Promise<void> {
    if (this.busy) return;
    const target = this.getReadTarget();
    if (!target) {
      this.setReverseInfo("请先在上方勾选至少一个目标后端。", true);
      return;
    }
    const ch = (this.el<HTMLInputElement>("#admin-rev-target")?.value ?? "").trim();
    if (!ch) {
      this.setReverseInfo("请先输入需要查询的目标单字。", true);
      this.setRecipeFeedback("请先输入需要查询的目标单字。", true);
      return;
    }

    const lookupBtn = this.el<HTMLButtonElement>("#admin-rev-lookup-btn");
    if (lookupBtn) lookupBtn.textContent = "查询中…";
    this.setReverseInfo(`正在查询「<strong>${escapeHtml(ch)}</strong>」当前全部入边配方与层数…`);
    this.setRecipeBusy(true, `查询「${ch}」当前入边配方中…`);

    try {
      const info = await adminPost<AdminCharInfoResponse>(
        target.baseUrl,
        "/api/admin/char",
        target.key,
        { char: ch }
      );
      const depthStr = info.reachable ? `D${info.depth}` : "不可达";
      const discStr = info.discovered ? "已全服解锁" : "未解锁";
      const rowsHtml =
        info.incomingRecipes.length === 0
          ? `<div style="margin-top:6px;color:var(--ink-muted);">${info.isStarter ? "五行本元无入边配方。" : "当前库中尚无指向该字的配方。"}</div>`
          : `
            <div style="margin-top:8px;display:flex;flex-direction:column;gap:6px;">
              ${info.incomingRecipes
                .map(
                  (r) => `
                <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:6px;padding:4px 8px;background:var(--bg-card);border:1px solid var(--line-subtle);">
                  <span>
                    <strong style="font-family:var(--font-serif);font-size:15px;">${escapeHtml(r.a)} + ${escapeHtml(r.b)}</strong>
                    → <strong>${escapeHtml(info.char)}</strong>
                    <span class="badge ${r.fromLive ? "badge-live" : "badge-preset"}" style="margin-left:4px;">${r.fromLive ? "实盘" : "预设"} · ${r.depth !== null ? `D${r.depth}` : "?"}</span>
                    <span style="font-size:12px;color:var(--ink-secondary);margin-left:4px;">${escapeHtml(r.reason || r.source)}</span>
                  </span>
                  <button class="btn btn-sm" type="button" data-rev-load-a="${escapeHtml(r.a)}" data-rev-load-b="${escapeHtml(r.b)}" data-rev-load-r="${escapeHtml(r.reason)}">载入编辑</button>
                </div>`
                )
                .join("")}
            </div>
          `;

      this.setReverseInfo(`
        <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:6px;">
          <span>
            当前档案：<strong>${escapeHtml(info.char)}</strong>（${depthStr} · ${discStr} · 风味：${escapeHtml(info.flavor || "无")} · 共 ${info.incomingRecipes.length} 条入边）
          </span>
          <button id="rev-open-tree-btn" class="btn btn-sm" type="button">查看完整合成树 →</button>
        </div>
        ${rowsHtml}
      `);

      const infoBox = this.el<HTMLDivElement>("#admin-rev-info");
      infoBox?.querySelector<HTMLButtonElement>("#rev-open-tree-btn")?.addEventListener("click", () => {
        this.switchTab("char");
        void this.lookupChar(info.char);
      });
      infoBox?.querySelectorAll<HTMLButtonElement>("[data-rev-load-a]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const a = btn.dataset.revLoadA ?? "";
          const b = btn.dataset.revLoadB ?? "";
          const reason = btn.dataset.revLoadR ?? "";
          const aEl = this.el<HTMLInputElement>("#admin-char-a");
          const bEl = this.el<HTMLInputElement>("#admin-char-b");
          if (aEl) aEl.value = a;
          if (bEl) bEl.value = b;
          this.fillEditor({ result: info.char, reason, flavor: info.flavor });
          this.setRecipeFeedback(`已载入现有配方「${a} + ${b} → ${info.char}」，可修改或删除。`);
        });
      });

      this.setRecipeFeedback(`已查得「${info.char}」当前 ${info.incomingRecipes.length} 条入边配方。`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "查询失败。";
      this.setReverseInfo(`查询失败：${escapeHtml(msg)}`, true);
      this.setRecipeFeedback(msg, true);
    } finally {
      if (lookupBtn) lookupBtn.textContent = "查当前";
      this.setRecipeBusy(false);
    }
  }

  private async handleRecipeReverseReroll(): Promise<void> {
    if (this.busy) return;
    const target = this.getReadTarget();
    if (!target) {
      this.setReverseInfo("请先在上方勾选至少一个目标后端。", true);
      return;
    }
    const ch = (this.el<HTMLInputElement>("#admin-rev-target")?.value ?? "").trim();
    if (!ch) {
      this.setReverseInfo("请先输入需要反向拆解的目标单字。", true);
      this.setRecipeFeedback("请先输入需要反向拆解的目标单字。", true);
      return;
    }

    const rerollBtn = this.el<HTMLButtonElement>("#admin-rev-reroll-btn");
    if (rerollBtn) rerollBtn.textContent = "AI 拆解中…";
    this.recipeReverseCandidates = [];
    this.renderRecipeReverseCandidates();
    this.setReverseInfo(`正在调用 AI 为「<strong>${escapeHtml(ch)}</strong>」反向重跑拆解顺位（自动排除已占用与成环组合），请稍候…`);
    this.setRecipeBusy(true, `正在请 AI 为「${ch}」反向重跑拆解顺位…`);
    try {
      const data = await adminPost<AdminReverseRerollResponse>(
        target.baseUrl,
        "/api/admin/reverse-reroll",
        target.key,
        { char: ch }
      );
      this.recipeReverseTarget = data.char;
      this.recipeReverseCandidates = data.candidates;
      this.renderRecipeReverseCandidates();

      if (data.candidates.length > 0) {
        this.setReverseInfo(
          `目标字 <strong>${escapeHtml(data.char)}</strong>（当前 ${data.currentDepth !== null ? `D${data.currentDepth}` : "不可达"}）：返回 <strong>${data.candidates.length}</strong> 个未占用且无环的拆解顺位（已自动过滤 ${data.filteredCount} 条冲突/成环候选）。点击任意卡片填入下方覆写表单。`
        );
        const first = data.candidates[0];
        const aEl = this.el<HTMLInputElement>("#admin-char-a");
        const bEl = this.el<HTMLInputElement>("#admin-char-b");
        if (aEl) aEl.value = first.a;
        if (bEl) bEl.value = first.b;
        this.fillEditor({ result: data.char, reason: first.reason, flavor: "" });
        this.el("#admin-rev-candidates .cand-card")?.classList.add("is-picked");
        this.setRecipeFeedback(
          `反向重跑完成，已默认选中第 1 顺位「${first.a} + ${first.b} → ${data.char}」，可点击其他卡片切换。`
        );
      } else {
        this.setReverseInfo(
          `目标字 <strong>${escapeHtml(data.char)}</strong>：本次 AI 返回的候选均已被占用或成环（已过滤 ${data.filteredCount} 条），请再试一次。`,
          true
        );
        this.setRecipeFeedback("本次无未占用无环候选，请再试一次。", true);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "反向重跑失败。";
      this.setReverseInfo(`反向重跑失败：${escapeHtml(msg)}`, true);
      this.setRecipeFeedback(msg, true);
    } finally {
      if (rerollBtn) rerollBtn.textContent = "反向重跑 AI 拆解";
      this.setRecipeBusy(false);
    }
  }

  private async handleDraft(): Promise<void> {
    if (this.busy) return;
    const pair = this.getPair();
    const target = this.getReadTarget();
    if (!pair || !target) return;

    const result = (this.el<HTMLInputElement>("#admin-result")?.value ?? "").trim();
    if (!result) {
      this.setRecipeFeedback("请先在「新结果单字」输入目标汉字。", true);
      return;
    }

    this.setRecipeBusy(true, `正在请 AI 为「${pair.a} + ${pair.b} → ${result}」代写备注与四字风味…`);
    try {
      const data = await adminPost<AdminDraftResponse>(
        target.baseUrl,
        "/api/admin/draft",
        target.key,
        { a: pair.a, b: pair.b, result }
      );
      this.fillEditor({
        result: data.result,
        reason: data.reason,
        flavor: data.flavor || data.existingFlavor,
      });
      const hint = data.existingFlavor
        ? `（库中已有风味「${data.existingFlavor}」，勾选「强制覆盖」才会替换）`
        : "（该字尚未全服发现，覆写时风味将存入隐藏预置表，待首位玩家首得时直接启用）";
      this.setRecipeFeedback(`AI 代写完成${hint}。`);
    } catch (err) {
      this.setRecipeFeedback(err instanceof Error ? err.message : "代写失败。", true);
    } finally {
      this.setRecipeBusy(false);
    }
  }

  private async handleOverride(deleteRecipe: boolean): Promise<void> {
    if (this.busy) return;
    const pair = this.getPair();
    if (!pair) return;
    const targets = this.getActiveTargets();
    if (targets.length === 0) {
      this.setRecipeFeedback("请至少勾选一个目标后端。", true);
      return;
    }
    if (targets.some((t) => !t.key)) {
      this.setRecipeFeedback("所选后端缺少管理员口令。", true);
      return;
    }

    const setNull = this.el<HTMLInputElement>("#admin-set-null")?.checked ?? false;
    const resultRaw = (this.el<HTMLInputElement>("#admin-result")?.value ?? "").trim();
    if (!deleteRecipe && !setNull && !resultRaw) {
      this.setRecipeFeedback("请输入新结果单字，或勾选「设为无果」。", true);
      return;
    }
    if (deleteRecipe && !window.confirm(`确认删除「${pair.a} + ${pair.b}」在所选后端的缓存？`)) {
      return;
    }

    const payload: AdminOverrideRequest = {
      a: pair.a,
      b: pair.b,
      result: deleteRecipe || setNull ? null : resultRaw,
      reason: (this.el<HTMLInputElement>("#admin-reason")?.value ?? "").trim(),
      flavor: (this.el<HTMLInputElement>("#admin-flavor")?.value ?? "").trim(),
      overwriteFlavor: this.el<HTMLInputElement>("#admin-overwrite-flavor")?.checked ?? false,
      deleteRecipe,
    };

    this.setRecipeBusy(true, `正在写入 ${targets.length} 个目标后端…`);
    try {
      const results = await Promise.allSettled(
        targets.map(async (t) => ({
          label: t.label,
          data: await adminPost<AdminOverrideResponse>(
            t.baseUrl,
            "/api/admin/override",
            t.key,
            payload
          ),
        }))
      );

      const summaryParts: string[] = [];
      let anyFailed = false;
      for (let i = 0; i < results.length; i += 1) {
        const res = results[i];
        const label = targets[i].label;
        if (res.status === "fulfilled") {
          summaryParts.push(
            deleteRecipe
              ? `${label}：已删除缓存`
              : res.value.data.hidden
                ? `${label}：已写入隐藏配方「${res.value.data.result}」（未提前解锁）`
                : `${label}：已覆写为「${res.value.data.result ?? "无果"}」`
          );
        } else {
          anyFailed = true;
          const msg = res.reason instanceof Error ? res.reason.message : "失败";
          summaryParts.push(`${label}失败（${msg}）`);
        }
      }
      this.setRecipeFeedback(summaryParts.join(" ｜ "), anyFailed);
      void this.refreshVerifyStats();
    } finally {
      this.setRecipeBusy(false);
    }
  }
}

const rootEl = document.querySelector<HTMLElement>("#admin-app");
if (rootEl) {
  const app = new AdminStandaloneApp(rootEl);
  void app.init();
}
