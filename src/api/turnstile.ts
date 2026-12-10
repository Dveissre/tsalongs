interface TurnstileRenderOptions {
  sitekey: string;
  appearance?: "always" | "execute" | "interaction-only";
  execution?: "render" | "execute";
  theme?: "light" | "dark" | "auto";
  callback?: (token: string) => void;
  "error-callback"?: (errorCode?: string) => void;
  "expired-callback"?: () => void;
}

interface TurnstileGlobal {
  render: (container: HTMLElement | string, options: TurnstileRenderOptions) => string;
  reset: (widgetId?: string) => void;
  remove: (widgetId?: string) => void;
}

declare global {
  interface Window {
    turnstile?: TurnstileGlobal;
  }
}

const TURNSTILE_SCRIPT_URL =
  "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";

let scriptPromise: Promise<TurnstileGlobal> | null = null;

function loadTurnstileScript(): Promise<TurnstileGlobal> {
  if (typeof window !== "undefined" && window.turnstile) {
    return Promise.resolve(window.turnstile);
  }
  if (scriptPromise) return scriptPromise;

  scriptPromise = new Promise<TurnstileGlobal>((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(
      'script[data-tsalongs-turnstile="1"]'
    );
    const timeout = window.setTimeout(() => {
      scriptPromise = null;
      reject(new Error("人机验证组件加载超时，请检查网络或刷新重试。"));
    }, 15_000);

    const onReady = () => {
      if (window.turnstile) {
        window.clearTimeout(timeout);
        resolve(window.turnstile);
      }
    };

    if (existing) {
      existing.addEventListener("load", onReady, { once: true });
      existing.addEventListener(
        "error",
        () => {
          window.clearTimeout(timeout);
          scriptPromise = null;
          reject(new Error("人机验证脚本加载失败。"));
        },
        { once: true }
      );
      return;
    }

    const script = document.createElement("script");
    script.src = TURNSTILE_SCRIPT_URL;
    script.async = true;
    script.defer = true;
    script.dataset.tsalongsTurnstile = "1";
    script.onload = onReady;
    script.onerror = () => {
      window.clearTimeout(timeout);
      scriptPromise = null;
      reject(new Error("人机验证脚本加载失败。"));
    };
    document.head.appendChild(script);
  });

  return scriptPromise;
}

/**
 * Invisible / interaction-only Cloudflare Turnstile token provider.
 * Normal users see zero UI; if Cloudflare flags an IP, the host surfaces cleanly.
 */
export class TurnstileTokenProvider {
  private readonly siteKey: string;
  private readonly hostSelector: string;
  private widgetId: string | null = null;
  private pendingResolve: ((token: string) => void) | null = null;
  private pendingReject: ((err: Error) => void) | null = null;
  private inflight: Promise<string> | null = null;

  constructor(siteKey: string, hostSelector = "#turnstile-host") {
    this.siteKey = siteKey;
    this.hostSelector = hostSelector;
  }

  private cleanupWidget(): void {
    const id = this.widgetId;
    this.widgetId = null;
    if (id !== null && typeof window !== "undefined" && window.turnstile) {
      try {
        window.turnstile.remove(id);
      } catch {
        // Ignore removal errors if widget was already detached
      }
    }
    const host = document.querySelector<HTMLElement>(this.hostSelector);
    if (host) host.innerHTML = "";
  }

  private settleSuccess(token: string): void {
    const resolve = this.pendingResolve;
    this.pendingResolve = null;
    this.pendingReject = null;
    this.inflight = null;
    // Remove widget right after token is captured so the "Success!" badge never lingers
    this.cleanupWidget();
    resolve?.(token);
  }

  private settleError(message: string): void {
    const reject = this.pendingReject;
    this.pendingResolve = null;
    this.pendingReject = null;
    this.inflight = null;
    this.cleanupWidget();
    reject?.(new Error(message));
  }

  async getToken(): Promise<string> {
    if (this.inflight) return this.inflight;

    this.inflight = (async () => {
      const turnstile = await loadTurnstileScript();
      const host = document.querySelector<HTMLElement>(this.hostSelector);
      if (!host) {
        throw new Error("缺少 Turnstile 挂载节点。");
      }

      return new Promise<string>((resolve, reject) => {
        const timer = window.setTimeout(() => {
          this.settleError("人机验证响应超时，请重试。");
        }, 20_000);

        this.pendingResolve = (token) => {
          window.clearTimeout(timer);
          resolve(token);
        };
        this.pendingReject = (err) => {
          window.clearTimeout(timer);
          reject(err);
        };

        if (this.widgetId !== null) {
          turnstile.reset(this.widgetId);
          return;
        }

        this.widgetId = turnstile.render(host, {
          sitekey: this.siteKey,
          appearance: "interaction-only",
          execution: "render",
          theme: "light",
          callback: (token) => this.settleSuccess(token),
          "error-callback": () => this.settleError("人机验证未通过，请刷新重试。"),
          "expired-callback": () => {
            if (this.widgetId !== null) {
              turnstile.reset(this.widgetId);
            }
          },
        });
      });
    })();

    return this.inflight;
  }
}
