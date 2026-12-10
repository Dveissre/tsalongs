import type {
  AdminDraftResponse,
  AdminLookupResponse,
  AdminOverrideRequest,
  AdminOverrideResponse,
  AdminRankedCandidate,
  AdminRerollResponse,
  ApiErrorResponse,
} from "../../shared/protocol.ts";
import { API_BASE_URL } from "../config.ts";

const ADMIN_KEY_SESSION_STORAGE = "tsalongs:admin:key";
const ADMIN_REMOTE_URL_STORAGE = "tsalongs:admin:remote-url";
const ADMIN_REMOTE_KEY_SESSION_STORAGE = "tsalongs:admin:remote-key";
const ADMIN_SYNC_REMOTE_STORAGE = "tsalongs:admin:sync-remote";

export interface AdminPanelCallbacks {
  onApplied: (res: AdminOverrideResponse) => void;
  onToast: (title: string, sub?: string) => void;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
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
    throw new Error(err?.error ?? `请求失败（HTTP ${res.status}）`);
  }
  return data as T;
}

export class AdminPanelController {
  private readonly callbacks: AdminPanelCallbacks;
  private candidates: AdminRankedCandidate[] = [];
  private busy = false;

  constructor(callbacks: AdminPanelCallbacks) {
    this.callbacks = callbacks;
  }

  getModalHtml(): string {
    const currentLabel = API_BASE_URL || "当前本地后端 (/api)";
    return `
      <div id="admin-modal" class="modal-backdrop" role="dialog" aria-modal="true">
        <div class="modal-card modal-card-wide">
          <div class="modal-header">
            <span class="modal-title">配方管理后台</span>
            <button class="modal-close" data-close-modal="admin-modal" type="button">×</button>
          </div>

          <div class="admin-body">
            <section class="admin-section">
              <div class="admin-row">
                <label class="admin-field grow">
                  <span>管理员密钥（X-Admin-Key）</span>
                  <input id="admin-key" type="password" class="admin-input" placeholder="填入 ADMIN_SECRET（仅存于当前会话）" autocomplete="off" />
                </label>
              </div>
              <div class="admin-targets">
                <label class="admin-check">
                  <input id="admin-target-local" type="checkbox" checked />
                  <span>覆写当前后端（${escapeHtml(currentLabel)}）</span>
                </label>
                <label class="admin-check">
                  <input id="admin-target-remote" type="checkbox" />
                  <span>同时覆写线上后端</span>
                </label>
              </div>
              <div id="admin-remote-box" class="admin-remote-box" style="display:none">
                <label class="admin-field grow">
                  <span>线上 Worker 地址</span>
                  <input id="admin-remote-url" type="url" class="admin-input" placeholder="https://tsalongs-api.fukurei.dev" />
                </label>
                <label class="admin-field grow">
                  <span>线上密钥（留空则复用上方密钥）</span>
                  <input id="admin-remote-key" type="password" class="admin-input" placeholder="可留空" autocomplete="off" />
                </label>
              </div>
            </section>

            <section class="admin-section">
              <div class="admin-row admin-pair-row">
                <input id="admin-char-a" class="admin-char-input" maxlength="2" placeholder="甲" />
                <span class="admin-plus">+</span>
                <input id="admin-char-b" class="admin-char-input" maxlength="2" placeholder="乙" />
                <button id="admin-lookup-btn" class="action-btn" type="button">查当前</button>
                <button id="admin-reroll-btn" class="action-btn is-primary" type="button">重跑 AI</button>
              </div>
              <div id="admin-current-info" class="admin-status-box">输入两字后可查询当前缓存或重跑 AI 候选。</div>
              <div id="admin-candidates" class="admin-candidates"></div>
            </section>

            <section class="admin-section">
              <div class="admin-row">
                <label class="admin-field" style="width:92px">
                  <span>新结果单字</span>
                  <input id="admin-result" class="admin-input admin-char-small" maxlength="2" placeholder="单字" />
                </label>
                <label class="admin-check admin-null-check">
                  <input id="admin-set-null" type="checkbox" />
                  <span>设为无果</span>
                </label>
                <button id="admin-draft-btn" class="action-btn" type="button">AI 代写备注与风味</button>
              </div>
              <div class="admin-row">
                <label class="admin-field grow">
                  <span>思路备注（白话 6–16 字）</span>
                  <input id="admin-reason" class="admin-input" maxlength="24" placeholder="说明由两字推出该字的联想逻辑" />
                </label>
              </div>
              <div class="admin-row">
                <label class="admin-field" style="width:150px">
                  <span>单字风味（4 字）</span>
                  <input id="admin-flavor" class="admin-input" maxlength="8" placeholder="恰好四字" />
                </label>
                <label class="admin-check admin-null-check">
                  <input id="admin-overwrite-flavor" type="checkbox" />
                  <span>强制覆盖该字已有风味</span>
                </label>
              </div>
              <div id="admin-feedback" class="admin-feedback"></div>
              <div class="btn-row">
                <button id="admin-apply-btn" class="action-btn is-primary" type="button">覆写所选后端</button>
                <button id="admin-delete-btn" class="action-btn is-danger" type="button">删除此缓存</button>
              </div>
            </section>
          </div>
        </div>
      </div>
    `;
  }

  mount(): void {
    const keyInput = this.el<HTMLInputElement>("#admin-key");
    const remoteCheck = this.el<HTMLInputElement>("#admin-target-remote");
    const remoteBox = this.el<HTMLDivElement>("#admin-remote-box");
    const remoteUrlInput = this.el<HTMLInputElement>("#admin-remote-url");
    const remoteKeyInput = this.el<HTMLInputElement>("#admin-remote-key");
    const setNullCheck = this.el<HTMLInputElement>("#admin-set-null");
    const resultInput = this.el<HTMLInputElement>("#admin-result");

    if (keyInput) {
      keyInput.value = sessionStorage.getItem(ADMIN_KEY_SESSION_STORAGE) ?? "";
      keyInput.addEventListener("input", () => {
        sessionStorage.setItem(ADMIN_KEY_SESSION_STORAGE, keyInput.value.trim());
      });
    }
    if (remoteUrlInput) {
      remoteUrlInput.value =
        localStorage.getItem(ADMIN_REMOTE_URL_STORAGE) ??
        "https://tsalongs-api.fukurei.dev";
      remoteUrlInput.addEventListener("input", () => {
        localStorage.setItem(ADMIN_REMOTE_URL_STORAGE, remoteUrlInput.value.trim());
      });
    }
    if (remoteKeyInput) {
      remoteKeyInput.value = sessionStorage.getItem(ADMIN_REMOTE_KEY_SESSION_STORAGE) ?? "";
      remoteKeyInput.addEventListener("input", () => {
        sessionStorage.setItem(ADMIN_REMOTE_KEY_SESSION_STORAGE, remoteKeyInput.value.trim());
      });
    }
    if (remoteCheck && remoteBox) {
      const savedSync = localStorage.getItem(ADMIN_SYNC_REMOTE_STORAGE) === "1";
      remoteCheck.checked = savedSync;
      remoteBox.style.display = savedSync ? "flex" : "none";
      remoteCheck.addEventListener("change", () => {
        remoteBox.style.display = remoteCheck.checked ? "flex" : "none";
        localStorage.setItem(ADMIN_SYNC_REMOTE_STORAGE, remoteCheck.checked ? "1" : "0");
      });
    }
    if (setNullCheck && resultInput) {
      setNullCheck.addEventListener("change", () => {
        resultInput.disabled = setNullCheck.checked;
        if (setNullCheck.checked) resultInput.value = "";
      });
    }

    this.el<HTMLButtonElement>("#admin-lookup-btn")?.addEventListener("click", () => {
      void this.handleLookup();
    });
    this.el<HTMLButtonElement>("#admin-reroll-btn")?.addEventListener("click", () => {
      void this.handleReroll();
    });
    this.el<HTMLButtonElement>("#admin-draft-btn")?.addEventListener("click", () => {
      void this.handleDraft();
    });
    this.el<HTMLButtonElement>("#admin-apply-btn")?.addEventListener("click", () => {
      void this.handleOverride(false);
    });
    this.el<HTMLButtonElement>("#admin-delete-btn")?.addEventListener("click", () => {
      void this.handleOverride(true);
    });
  }

  open(prefillA?: string, prefillB?: string): void {
    const modal = this.el<HTMLDivElement>("#admin-modal");
    if (!modal) return;
    if (prefillA && prefillB) {
      const inputA = this.el<HTMLInputElement>("#admin-char-a");
      const inputB = this.el<HTMLInputElement>("#admin-char-b");
      if (inputA) inputA.value = prefillA;
      if (inputB) inputB.value = prefillB;
      this.candidates = [];
      this.renderCandidates();
      this.setFeedback("");
      modal.classList.add("is-open");
      if (this.getPrimaryKey()) {
        void this.handleLookup();
      }
      return;
    }
    modal.classList.add("is-open");
  }

  private el<T extends HTMLElement>(selector: string): T | null {
    return document.querySelector<T>(selector);
  }

  private getPrimaryKey(): string {
    return (this.el<HTMLInputElement>("#admin-key")?.value ?? "").trim();
  }

  private getPair(): { a: string; b: string } | null {
    const a = (this.el<HTMLInputElement>("#admin-char-a")?.value ?? "").trim();
    const b = (this.el<HTMLInputElement>("#admin-char-b")?.value ?? "").trim();
    if (!a || !b) {
      this.setFeedback("请先输入甲、乙两个汉字。", true);
      return null;
    }
    return { a, b };
  }

  private getActiveTargets(): Array<{ label: string; baseUrl: string; key: string }> {
    const targets: Array<{ label: string; baseUrl: string; key: string }> = [];
    const primaryKey = this.getPrimaryKey();
    const localChecked = this.el<HTMLInputElement>("#admin-target-local")?.checked ?? true;
    const remoteChecked = this.el<HTMLInputElement>("#admin-target-remote")?.checked ?? false;

    if (localChecked) {
      targets.push({
        label: API_BASE_URL ? "当前后端" : "本地后端",
        baseUrl: API_BASE_URL,
        key: primaryKey,
      });
    }
    if (remoteChecked) {
      const remoteUrl = (this.el<HTMLInputElement>("#admin-remote-url")?.value ?? "")
        .trim()
        .replace(/\/+$/, "");
      const remoteKey =
        (this.el<HTMLInputElement>("#admin-remote-key")?.value ?? "").trim() || primaryKey;
      if (remoteUrl && remoteUrl !== API_BASE_URL) {
        targets.push({ label: "线上后端", baseUrl: remoteUrl, key: remoteKey });
      }
    }
    return targets;
  }

  private getReadTarget(): { baseUrl: string; key: string } | null {
    const targets = this.getActiveTargets();
    if (targets.length === 0) {
      this.setFeedback("请至少勾选一个目标后端。", true);
      return null;
    }
    const target = targets[0];
    if (!target.key) {
      this.setFeedback("请先填写管理员密钥（ADMIN_SECRET）。", true);
      return null;
    }
    return target;
  }

  private setBusy(flag: boolean, message?: string): void {
    this.busy = flag;
    for (const id of [
      "#admin-lookup-btn",
      "#admin-reroll-btn",
      "#admin-draft-btn",
      "#admin-apply-btn",
      "#admin-delete-btn",
    ]) {
      const btn = this.el<HTMLButtonElement>(id);
      if (btn) btn.disabled = flag;
    }
    if (message !== undefined) this.setFeedback(message);
  }

  private setFeedback(text: string, isError = false): void {
    const box = this.el<HTMLDivElement>("#admin-feedback");
    if (!box) return;
    box.textContent = text;
    box.classList.toggle("is-error", isError);
  }

  private fillEditor(params: {
    result: string | null;
    reason: string;
    flavor: string;
  }): void {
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
        this.setFeedback(`已选中第 ${picked.rank} 顺位「${picked.char}」，确认后点击「覆写所选后端」。`);
      });
    });
  }

  private async handleLookup(): Promise<void> {
    if (this.busy) return;
    const pair = this.getPair();
    const target = this.getReadTarget();
    if (!pair || !target) return;

    this.setBusy(true, "查询当前缓存中…");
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
          infoEl.innerHTML = `<strong>${data.a} + ${data.b}</strong>：当前库中尚无缓存。`;
        } else {
          const resLabel = data.result ? `<strong>${data.result}</strong>` : "<strong>（无果）</strong>";
          infoEl.innerHTML = `当前缓存：${data.a} + ${data.b} → ${resLabel}（来源：${escapeHtml(data.model || "未知")}）<br/>备注：${escapeHtml(data.reason || "—")} · 字笺：${escapeHtml(data.flavor || "—")}`;
        }
      }
      if (data.exists) {
        this.fillEditor({
          result: data.result,
          reason: data.reason,
          flavor: data.flavor,
        });
      }
      this.setFeedback("查询完成。");
    } catch (err) {
      this.setFeedback(err instanceof Error ? err.message : "查询失败。", true);
    } finally {
      this.setBusy(false);
    }
  }

  private async handleReroll(): Promise<void> {
    if (this.busy) return;
    const pair = this.getPair();
    const target = this.getReadTarget();
    if (!pair || !target) return;

    this.setBusy(true, "正在调用 AI 重跑全部顺位候选…");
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
        this.setFeedback("AI 判定本组合为无果（0 候选）。");
      } else {
        const first = data.candidates[0];
        this.fillEditor({
          result: first.char,
          reason: first.reason,
          flavor: first.existingFlavor,
        });
        this.el(".cand-card")?.classList.add("is-picked");
        this.setFeedback(`重跑完成，共返回 ${data.candidates.length} 个顺位候选；点击任意卡片可切换采用。`);
      }
    } catch (err) {
      this.setFeedback(err instanceof Error ? err.message : "重跑失败。", true);
    } finally {
      this.setBusy(false);
    }
  }

  private async handleDraft(): Promise<void> {
    if (this.busy) return;
    const pair = this.getPair();
    const target = this.getReadTarget();
    if (!pair || !target) return;

    const result = (this.el<HTMLInputElement>("#admin-result")?.value ?? "").trim();
    if (!result) {
      this.setFeedback("请先在「新结果单字」输入目标汉字。", true);
      return;
    }

    this.setBusy(true, `正在请 AI 为「${pair.a} + ${pair.b} → ${result}」代写备注与四字风味…`);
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
      const existingHint = data.existingFlavor
        ? `（库中原有风味「${data.existingFlavor}」，勾选「强制覆盖」才会替换）`
        : "（该字为新风味，覆写时将自动写入）";
      this.setFeedback(`AI 代写完成${existingHint}。`);
    } catch (err) {
      this.setFeedback(err instanceof Error ? err.message : "代写失败。", true);
    } finally {
      this.setBusy(false);
    }
  }

  private async handleOverride(deleteRecipe: boolean): Promise<void> {
    if (this.busy) return;
    const pair = this.getPair();
    if (!pair) return;
    const targets = this.getActiveTargets();
    if (targets.length === 0) {
      this.setFeedback("请至少勾选一个目标后端。", true);
      return;
    }
    if (targets.some((t) => !t.key)) {
      this.setFeedback("所选后端缺少管理员密钥。", true);
      return;
    }

    const setNull = this.el<HTMLInputElement>("#admin-set-null")?.checked ?? false;
    const resultRaw = (this.el<HTMLInputElement>("#admin-result")?.value ?? "").trim();
    if (!deleteRecipe && !setNull && !resultRaw) {
      this.setFeedback("请输入新结果单字，或勾选「设为无果」。", true);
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

    this.setBusy(true, `正在写入 ${targets.length} 个目标后端…`);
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
      let primarySuccess: AdminOverrideResponse | null = null;
      let anyFailed = false;

      for (let i = 0; i < results.length; i += 1) {
        const res = results[i];
        const label = targets[i].label;
        if (res.status === "fulfilled") {
          if (!primarySuccess) primarySuccess = res.value.data;
          summaryParts.push(
            deleteRecipe
              ? `${label}：已删除缓存`
              : `${label}：已覆写为「${res.value.data.result ?? "无果"}」`
          );
        } else {
          anyFailed = true;
          const msg = res.reason instanceof Error ? res.reason.message : "失败";
          summaryParts.push(`${label}失败（${msg}）`);
        }
      }

      if (primarySuccess) {
        this.callbacks.onApplied(primarySuccess);
        this.callbacks.onToast(
          deleteRecipe ? "缓存已删除" : `已覆写 ${pair.a} + ${pair.b} → ${primarySuccess.result ?? "无果"}`,
          summaryParts.join(" ｜ ")
        );
      }
      this.setFeedback(summaryParts.join(" ｜ "), anyFailed);
    } finally {
      this.setBusy(false);
    }
  }
}
