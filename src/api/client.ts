import type {
  ApiErrorCode,
  ApiErrorResponse,
  CraftRequest,
  CraftResponse,
  FlavorsRequest,
  FlavorsResponse,
  SessionRequest,
  SessionResponse,
  StatsResponse,
} from "../../shared/protocol";

export class ApiClientError extends Error {
  readonly status: number;
  readonly code: ApiErrorCode;

  constructor(message: string, status: number, code: ApiErrorCode) {
    super(message);
    this.name = "ApiClientError";
    this.status = status;
    this.code = code;
  }
}

export interface ApiClientOptions {
  baseUrl?: string;
  getTurnstileToken?: () => Promise<string | undefined>;
}

export class TsalongsApiClient {
  private readonly baseUrl: string;
  private readonly getTurnstileToken?: () => Promise<string | undefined>;
  private sessionToken: string | null = null;
  private sessionExpiresAt = 0;

  constructor(options: ApiClientOptions = {}) {
    this.baseUrl = (options.baseUrl ?? import.meta.env.VITE_API_BASE_URL ?? "").replace(/\/+$/, "");
    this.getTurnstileToken = options.getTurnstileToken;
  }

  private url(path: string): string {
    return `${this.baseUrl}${path}`;
  }

  async ensureSession(forceRefresh = false): Promise<string> {
    const now = Date.now();
    if (!forceRefresh && this.sessionToken && now < this.sessionExpiresAt - 60_000) {
      return this.sessionToken;
    }
    const turnstileToken = this.getTurnstileToken ? await this.getTurnstileToken() : undefined;
    const payload: SessionRequest = turnstileToken ? { turnstileToken } : {};
    const res = await fetch(this.url("/api/session"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const data = (await res.json().catch(() => null)) as
      | SessionResponse
      | ApiErrorResponse
      | null;
    if (!res.ok || !data || !("token" in data)) {
      const err = data as ApiErrorResponse | null;
      throw new ApiClientError(
        err?.error ?? `会话初始化失败（HTTP ${res.status}）`,
        res.status,
        err?.code ?? "UNAUTHORIZED"
      );
    }
    this.sessionToken = data.token;
    this.sessionExpiresAt = data.expiresAt;
    return data.token;
  }

  async getStats(): Promise<StatsResponse> {
    const res = await fetch(this.url("/api/stats"), { method: "GET" });
    const data = (await res.json().catch(() => null)) as
      | StatsResponse
      | ApiErrorResponse
      | null;
    if (!res.ok || !data || !("totalPool" in data)) {
      const err = data as ApiErrorResponse | null;
      throw new ApiClientError(
        err?.error ?? `读取全服进度失败（HTTP ${res.status}）`,
        res.status,
        err?.code ?? "UPSTREAM_ERROR"
      );
    }
    return data;
  }

  async syncFlavors(chars: string[]): Promise<Record<string, string>> {
    const merged: Record<string, string> = {};
    const CHUNK = 400;
    for (let i = 0; i < chars.length; i += CHUNK) {
      const slice = chars.slice(i, i + CHUNK);
      if (slice.length === 0) continue;
      const body: FlavorsRequest = { chars: slice };
      const res = await fetch(this.url("/api/flavors"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) break;
      const data = (await res.json().catch(() => null)) as FlavorsResponse | null;
      if (data && data.flavors && typeof data.flavors === "object") {
        Object.assign(merged, data.flavors);
      }
    }
    return merged;
  }

  async craft(a: string, b: string): Promise<CraftResponse> {
    const requestOnce = async (forceRefresh: boolean): Promise<Response> => {
      const token = await this.ensureSession(forceRefresh);
      const body: CraftRequest = { a, b };
      return fetch(this.url("/api/craft"), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(body),
      });
    };

    let res = await requestOnce(false);
    if (res.status === 401) {
      res = await requestOnce(true);
    }

    const data = (await res.json().catch(() => null)) as
      | CraftResponse
      | ApiErrorResponse
      | null;
    if (!res.ok || !data || !("pairKey" in data)) {
      const err = data as ApiErrorResponse | null;
      throw new ApiClientError(
        err?.error ?? `合成请求失败（HTTP ${res.status}）`,
        res.status,
        err?.code ?? "UPSTREAM_ERROR"
      );
    }
    return data;
  }
}
