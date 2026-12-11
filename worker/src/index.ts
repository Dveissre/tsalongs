import type { D1Database } from "@cloudflare/workers-types";
import type {
  AdminCharInfoResponse,
  AdminCharRecipeItem,
  AdminDraftResponse,
  AdminFlavorUpdateRequest,
  AdminFlavorUpdateResponse,
  AdminLookupResponse,
  AdminMonitorDailyUsageItem,
  AdminMonitorDiscoveryItem,
  AdminMonitorRecipeItem,
  AdminMonitorResponse,
  AdminOverrideRequest,
  AdminOverrideResponse,
  AdminRankedCandidate,
  AdminReportCharTuple,
  AdminReportHubItem,
  AdminReportLayerItem,
  AdminReportResponse,
  AdminRerollResponse,
  AdminReverseCandidate,
  AdminReverseRerollResponse,
  AdminRuntimeConfigResponse,
  AdminRuntimeConfigUpdateRequest,
  AdminSynthesisStep,
  AdminSynthesisTreeNode,
  AdminVerifyResponse,
  ApiErrorCode,
  ApiErrorResponse,
  CraftRequest,
  CraftResponse,
  FlavorsRequest,
  FlavorsResponse,
  SessionRequest,
  SessionResponse,
  StatsResponse,
} from "../../shared/protocol.ts";
import {
  STARTER_CHARS,
  TONGYONG_LEVEL_1,
  TONGYONG_LEVEL_2,
  TONGYONG_LEVEL_3,
  TONGYONG_TOTAL_COUNT,
  getCharLevel,
  getTongyongIndex,
  isValidTongyongChar,
  normalizeCandidateChar,
  normalizePairKey,
} from "../../shared/tongyong-charset.ts";
import {
  hashIp,
  signSessionToken,
  timingSafeEqualString,
  verifySessionToken,
  verifyTurnstileToken,
} from "./auth.ts";
import {
  callDeepSeekReverseSynthesis,
  callDeepSeekSynthesis,
  cleanFlavor,
  generateCharFlavor,
  generateRecipeReason,
  type ReasoningMode,
} from "./deepseek.ts";

export interface Env {
  DB: D1Database;
  DEEPSEEK_API_KEY: string;
  SESSION_SECRET: string;
  ADMIN_SECRET?: string;
  TURNSTILE_SECRET_KEY?: string;
  DEEPSEEK_MODEL?: string;
  DEEPSEEK_REASONING_MODE?: string;
  ALLOWED_ORIGINS?: string;
  DAILY_LLM_CAP?: string;
  IP_RATE_LIMIT_MAX?: string;
  IP_RATE_LIMIT_WINDOW_SEC?: string;
  SESSION_TTL_SEC?: string;
  ALLOW_DEV_BYPASS_TURNSTILE?: string;
}

export interface WorkerDeps {
  synthesize?: typeof callDeepSeekSynthesis;
  reverseSynthesize?: typeof callDeepSeekReverseSynthesis;
  generateFlavor?: typeof generateCharFlavor;
  generateReason?: typeof generateRecipeReason;
  verifyTurnstile?: typeof verifyTurnstileToken;
  now?: () => number;
  enableMemoryCache?: boolean;
}

interface GlobalCounters {
  totalDiscovered: number;
  totalRecipes: number;
  totalNullRecipes: number;
  totalPresets: number;
  totalPresetFlavors: number;
  l1Discovered: number;
  l2Discovered: number;
  l3Discovered: number;
}

interface CounterDelta {
  discovered?: number;
  recipes?: number;
  nullRecipes?: number;
  presets?: number;
  presetFlavors?: number;
  l1?: number;
  l2?: number;
  l3?: number;
}

const MEMORY_CACHE_TTL_MS = 15_000;
let cachedCounters: { value: GlobalCounters; fetchedAt: number } | null = null;
let cachedStarterFlavors: { value: Record<string, string>; fetchedAt: number } | null = null;
let cachedRuntimeConfigRow: {
  dailyLlmCapOverride: number | null;
  ipRateLimitMaxOverride: number | null;
  updatedAt: number;
  fetchedAt: number;
} | null = null;

export function resetWorkerRuntimeCache(): void {
  cachedCounters = null;
  cachedStarterFlavors = null;
  cachedRuntimeConfigRow = null;
}

function invalidateCounterCache(includeStarterFlavors = false): void {
  cachedCounters = null;
  if (includeStarterFlavors) {
    cachedStarterFlavors = null;
  }
}

function invalidateRuntimeConfigCache(): void {
  cachedRuntimeConfigRow = null;
}

function toOptionalPositiveInt(raw: unknown): number | null {
  if (raw === null || raw === undefined) return null;
  const num = Number(raw);
  if (!Number.isFinite(num) || !Number.isInteger(num) || num <= 0) return null;
  return num;
}

async function resolveRuntimeConfig(
  db: D1Database,
  env: Env,
  now: number,
  enableMemoryCache: boolean
): Promise<AdminRuntimeConfigResponse> {
  const dailyLlmCapDefault = parsePositiveInt(env.DAILY_LLM_CAP, 10000);
  const ipRateLimitMaxDefault = parsePositiveInt(env.IP_RATE_LIMIT_MAX, 6);
  const ipRateLimitWindowSec = parsePositiveInt(env.IP_RATE_LIMIT_WINDOW_SEC, 60);

  let dailyLlmCapOverride: number | null = null;
  let ipRateLimitMaxOverride: number | null = null;
  let updatedAt = 0;

  if (
    enableMemoryCache &&
    cachedRuntimeConfigRow &&
    now - cachedRuntimeConfigRow.fetchedAt < MEMORY_CACHE_TTL_MS
  ) {
    dailyLlmCapOverride = cachedRuntimeConfigRow.dailyLlmCapOverride;
    ipRateLimitMaxOverride = cachedRuntimeConfigRow.ipRateLimitMaxOverride;
    updatedAt = cachedRuntimeConfigRow.updatedAt;
  } else {
    try {
      const row = await db
        .prepare(
          "SELECT daily_llm_cap, ip_rate_limit_max, updated_at FROM runtime_config WHERE id = 1"
        )
        .first<{
          daily_llm_cap: number | null;
          ip_rate_limit_max: number | null;
          updated_at: number;
        }>();
      if (row) {
        dailyLlmCapOverride = toOptionalPositiveInt(row.daily_llm_cap);
        ipRateLimitMaxOverride = toOptionalPositiveInt(row.ip_rate_limit_max);
        updatedAt = Number(row.updated_at ?? 0);
      }
    } catch {
      // Fallback gracefully when migration 0010 has not yet been applied
    }
    if (enableMemoryCache) {
      cachedRuntimeConfigRow = {
        dailyLlmCapOverride,
        ipRateLimitMaxOverride,
        updatedAt,
        fetchedAt: now,
      };
    }
  }

  return {
    ok: true,
    dailyLlmCap: dailyLlmCapOverride ?? dailyLlmCapDefault,
    dailyLlmCapOverride,
    dailyLlmCapDefault,
    ipRateLimitMax: ipRateLimitMaxOverride ?? ipRateLimitMaxDefault,
    ipRateLimitMaxOverride,
    ipRateLimitMaxDefault,
    ipRateLimitWindowSec,
    updatedAt,
  };
}

async function upsertRuntimeConfig(
  db: D1Database,
  dailyLlmCap: number | null,
  ipRateLimitMax: number | null,
  now: number
): Promise<void> {
  const sql =
    "INSERT INTO runtime_config (id, daily_llm_cap, ip_rate_limit_max, updated_at) VALUES (1, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET daily_llm_cap = excluded.daily_llm_cap, ip_rate_limit_max = excluded.ip_rate_limit_max, updated_at = excluded.updated_at";
  try {
    await db.prepare(sql).bind(dailyLlmCap, ipRateLimitMax, now).run();
  } catch {
    await db
      .prepare(
        "CREATE TABLE IF NOT EXISTS runtime_config (id INTEGER PRIMARY KEY CHECK (id = 1), daily_llm_cap INTEGER, ip_rate_limit_max INTEGER, updated_at INTEGER NOT NULL DEFAULT 0)"
      )
      .run();
    await db.prepare(sql).bind(dailyLlmCap, ipRateLimitMax, now).run();
  }
  invalidateRuntimeConfigCache();
}

interface RecipeRow {
  pair_key: string;
  char_a: string;
  char_b: string;
  result_char: string | null;
  reason: string;
  model?: string;
  created_at?: number;
}

interface PresetRecipeRow {
  pair_key: string;
  char_a: string;
  char_b: string;
  result_char: string;
  reason: string;
  source: string;
}

async function lookupPresetRecipe(
  db: D1Database,
  pairKey: string
): Promise<PresetRecipeRow | null> {
  try {
    const row = await db
      .prepare(
        "SELECT pair_key, char_a, char_b, result_char, reason, source FROM preset_recipes WHERE pair_key = ?"
      )
      .bind(pairKey)
      .first<PresetRecipeRow>();
    return row ?? null;
  } catch {
    return null;
  }
}

async function lookupPresetFlavor(db: D1Database, char: string | null): Promise<string> {
  if (!char) return "";
  try {
    const row = await db
      .prepare("SELECT flavor FROM preset_flavors WHERE char = ?")
      .bind(char)
      .first<{ flavor?: string }>();
    return typeof row?.flavor === "string" ? row.flavor.trim() : "";
  } catch {
    return "";
  }
}

async function upsertPresetFlavor(
  db: D1Database,
  char: string,
  flavor: string,
  now: number
): Promise<boolean> {
  const existing = await lookupPresetFlavor(db, char);
  const inserted = !existing;
  try {
    await db
      .prepare(
        "INSERT INTO preset_flavors (char, flavor, updated_at) VALUES (?, ?, ?) ON CONFLICT(char) DO UPDATE SET flavor = excluded.flavor, updated_at = excluded.updated_at"
      )
      .bind(char, flavor, now)
      .run();
  } catch {
    // Auto-create table on first write if migration 0008 has not been applied yet
    await db
      .prepare(
        "CREATE TABLE IF NOT EXISTS preset_flavors (char TEXT PRIMARY KEY, flavor TEXT NOT NULL, updated_at INTEGER NOT NULL DEFAULT 0)"
      )
      .run();
    await db
      .prepare(
        "INSERT INTO preset_flavors (char, flavor, updated_at) VALUES (?, ?, ?) ON CONFLICT(char) DO UPDATE SET flavor = excluded.flavor, updated_at = excluded.updated_at"
      )
      .bind(char, flavor, now)
      .run();
  }
  if (inserted) {
    await adjustGlobalCounters(db, { presetFlavors: 1 }, now);
  }
  return inserted;
}

async function deletePresetFlavor(db: D1Database, char: string, now = Date.now()): Promise<boolean> {
  try {
    const res = await db.prepare("DELETE FROM preset_flavors WHERE char = ?").bind(char).run();
    const deleted = (res.meta.changes ?? 0) > 0;
    if (deleted) {
      await adjustGlobalCounters(db, { presetFlavors: -1 }, now);
    }
    return deleted;
  } catch {
    // Ignore if preset_flavors table does not exist yet
    return false;
  }
}

async function countTotalPresetFlavors(db: D1Database): Promise<number> {
  try {
    const row = await db
      .prepare("SELECT COUNT(*) AS cnt FROM preset_flavors")
      .first<{ cnt: number }>();
    return Number(row?.cnt ?? 0);
  } catch {
    return 0;
  }
}

async function getAdminCharFlavor(db: D1Database, char: string | null): Promise<string> {
  if (!char) return "";
  const live = await getCharFlavor(db, char);
  if (live) return live;
  return lookupPresetFlavor(db, char);
}

function getTodayStartMs(now = Date.now()): number {
  const offset = 8 * 3600 * 1000;
  const shifted = now + offset;
  const dayStartShifted = Math.floor(shifted / 86_400_000) * 86_400_000;
  return dayStartShifted - offset;
}

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  const num = Number.parseInt(String(raw ?? ""), 10);
  return Number.isFinite(num) && num > 0 ? num : fallback;
}

function getTodayKey(now = Date.now()): string {
  // Align daily budget reset with UTC+8 midnight
  const utc8 = new Date(now + 8 * 3600 * 1000);
  return utc8.toISOString().slice(0, 10);
}

function resolveCorsOrigin(request: Request, env: Env): string | null {
  const raw = String(env.ALLOWED_ORIGINS || "*").trim();
  const allowed = raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (allowed.length === 0 || allowed.includes("*")) return "*";
  if (env.ALLOW_DEV_BYPASS_TURNSTILE === "true") {
    allowed.push("http://127.0.0.1:5190", "http://localhost:5190");
  }
  const origin = request.headers.get("Origin") || "";
  if (origin && allowed.includes(origin)) return origin;
  return null;
}

function corsHeaders(allowOrigin: string | null): Record<string, string> {
  const headers: Record<string, string> = {
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Admin-Key",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
  };
  if (allowOrigin) {
    headers["Access-Control-Allow-Origin"] = allowOrigin;
  }
  return headers;
}

function jsonResponse(
  payload: unknown,
  status: number,
  allowOrigin: string | null
): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...corsHeaders(allowOrigin),
    },
  });
}

function errorResponse(
  error: string,
  code: ApiErrorCode,
  status: number,
  allowOrigin: string | null
): Response {
  const payload: ApiErrorResponse = { error, code };
  return jsonResponse(payload, status, allowOrigin);
}

async function readGlobalCounters(
  db: D1Database,
  now: number,
  enableMemoryCache: boolean
): Promise<GlobalCounters> {
  if (
    enableMemoryCache &&
    cachedCounters &&
    now - cachedCounters.fetchedAt < MEMORY_CACHE_TTL_MS
  ) {
    return { ...cachedCounters.value };
  }

  try {
    const row = await db
      .prepare(
        "SELECT total_discovered, total_recipes, total_null_recipes, total_presets, total_preset_flavors, l1_discovered, l2_discovered, l3_discovered FROM global_counters WHERE id = 1"
      )
      .first<{
        total_discovered: number;
        total_recipes: number;
        total_null_recipes: number;
        total_presets: number;
        total_preset_flavors: number;
        l1_discovered: number;
        l2_discovered: number;
        l3_discovered: number;
      }>();

    if (row) {
      const value: GlobalCounters = {
        totalDiscovered: Number(row.total_discovered ?? STARTER_CHARS.length),
        totalRecipes: Number(row.total_recipes ?? 0),
        totalNullRecipes: Number(row.total_null_recipes ?? 0),
        totalPresets: Number(row.total_presets ?? 0),
        totalPresetFlavors: Number(row.total_preset_flavors ?? 0),
        l1Discovered: Number(row.l1_discovered ?? -1),
        l2Discovered: Number(row.l2_discovered ?? 0),
        l3Discovered: Number(row.l3_discovered ?? 0),
      };
      if (enableMemoryCache) {
        cachedCounters = { value, fetchedAt: now };
      }
      return { ...value };
    }
  } catch {
    // Fallback when migration 0009 has not yet been applied
  }

  const [discRow, recRow, nullRecRow, totalPresets, totalPresetFlavors] = await Promise.all([
    db.prepare("SELECT COUNT(*) AS cnt FROM discovered_chars").first<{ cnt: number }>(),
    db.prepare("SELECT COUNT(*) AS cnt FROM recipes").first<{ cnt: number }>(),
    db
      .prepare("SELECT COUNT(*) AS cnt FROM recipes WHERE result_char IS NULL")
      .first<{ cnt: number }>(),
    countTotalPresets(db),
    countTotalPresetFlavors(db),
  ]);

  const fallback: GlobalCounters = {
    totalDiscovered: Number(discRow?.cnt ?? STARTER_CHARS.length),
    totalRecipes: Number(recRow?.cnt ?? 0),
    totalNullRecipes: Number(nullRecRow?.cnt ?? 0),
    totalPresets,
    totalPresetFlavors,
    l1Discovered: -1,
    l2Discovered: 0,
    l3Discovered: 0,
  };

  if (enableMemoryCache) {
    cachedCounters = { value: fallback, fetchedAt: now };
  }
  return { ...fallback };
}

async function adjustGlobalCounters(
  db: D1Database,
  delta: CounterDelta,
  now: number
): Promise<void> {
  const dDisc = delta.discovered ?? 0;
  const dRec = delta.recipes ?? 0;
  const dNull = delta.nullRecipes ?? 0;
  const dPresets = delta.presets ?? 0;
  const dPFlavors = delta.presetFlavors ?? 0;
  const dL1 = delta.l1 ?? 0;
  const dL2 = delta.l2 ?? 0;
  const dL3 = delta.l3 ?? 0;

  if (
    dDisc === 0 &&
    dRec === 0 &&
    dNull === 0 &&
    dPresets === 0 &&
    dPFlavors === 0 &&
    dL1 === 0 &&
    dL2 === 0 &&
    dL3 === 0
  ) {
    return;
  }

  invalidateCounterCache(false);

  try {
    await db
      .prepare(
        `UPDATE global_counters SET
          total_discovered = MAX(0, total_discovered + ?),
          total_recipes = MAX(0, total_recipes + ?),
          total_null_recipes = MAX(0, total_null_recipes + ?),
          total_presets = MAX(0, total_presets + ?),
          total_preset_flavors = MAX(0, total_preset_flavors + ?),
          l1_discovered = CASE WHEN l1_discovered >= 0 THEN MAX(0, l1_discovered + ?) ELSE l1_discovered END,
          l2_discovered = CASE WHEN l1_discovered >= 0 THEN MAX(0, l2_discovered + ?) ELSE l2_discovered END,
          l3_discovered = CASE WHEN l1_discovered >= 0 THEN MAX(0, l3_discovered + ?) ELSE l3_discovered END,
          updated_at = ?
        WHERE id = 1`
      )
      .bind(dDisc, dRec, dNull, dPresets, dPFlavors, dL1, dL2, dL3, now)
      .run();
  } catch {
    // Ignore if global_counters table does not exist yet
  }
}

async function ensureLevelCountsBackfilled(
  db: D1Database,
  counters: GlobalCounters,
  now: number,
  enableMemoryCache: boolean
): Promise<GlobalCounters> {
  if (counters.l1Discovered >= 0) return counters;

  const allDiscoveredRows = await db
    .prepare("SELECT char FROM discovered_chars")
    .all<{ char: string }>();

  let l1 = 0;
  let l2 = 0;
  let l3 = 0;
  const list = allDiscoveredRows.results ?? [];
  for (const row of list) {
    const lv = getCharLevel(row.char);
    if (lv === 1) l1 += 1;
    else if (lv === 2) l2 += 1;
    else if (lv === 3) l3 += 1;
  }

  const next: GlobalCounters = {
    ...counters,
    totalDiscovered: list.length,
    l1Discovered: l1,
    l2Discovered: l2,
    l3Discovered: l3,
  };

  try {
    await db
      .prepare(
        "UPDATE global_counters SET total_discovered = ?, l1_discovered = ?, l2_discovered = ?, l3_discovered = ?, updated_at = ? WHERE id = 1"
      )
      .bind(next.totalDiscovered, l1, l2, l3, now)
      .run();
  } catch {
    // Ignore if global_counters table does not exist yet
  }

  if (enableMemoryCache) {
    cachedCounters = { value: next, fetchedAt: now };
  }
  return next;
}

async function countTotalDiscovered(
  db: D1Database,
  now = Date.now(),
  enableMemoryCache = false
): Promise<number> {
  const counters = await readGlobalCounters(db, now, enableMemoryCache);
  return counters.totalDiscovered;
}

async function readStarterFlavors(
  db: D1Database,
  now: number,
  enableMemoryCache: boolean
): Promise<Record<string, string>> {
  if (
    enableMemoryCache &&
    cachedStarterFlavors &&
    now - cachedStarterFlavors.fetchedAt < MEMORY_CACHE_TTL_MS
  ) {
    return { ...cachedStarterFlavors.value };
  }

  const starterRows = await db
    .prepare("SELECT char, flavor FROM discovered_chars WHERE char IN (?, ?, ?, ?, ?)")
    .bind(...STARTER_CHARS)
    .all<{ char: string; flavor?: string }>();

  const starterFlavors: Record<string, string> = {};
  for (const row of starterRows.results ?? []) {
    if (row.char && typeof row.flavor === "string" && row.flavor.trim()) {
      starterFlavors[row.char] = row.flavor.trim();
    }
  }
  if (enableMemoryCache) {
    cachedStarterFlavors = { value: starterFlavors, fetchedAt: now };
  }
  return { ...starterFlavors };
}

async function getCharFlavor(db: D1Database, char: string | null): Promise<string> {
  if (!char) return "";
  const row = await db
    .prepare("SELECT flavor FROM discovered_chars WHERE char = ?")
    .bind(char)
    .first<{ flavor?: string }>();
  return typeof row?.flavor === "string" ? row.flavor : "";
}

async function handleHealth(env: Env, allowOrigin: string | null): Promise<Response> {
  try {
    await env.DB.prepare("SELECT 1 AS ok").first<{ ok: number }>();
    return jsonResponse({ ok: true, db: "connected" }, 200, allowOrigin);
  } catch {
    return errorResponse("数据库连接异常。", "UPSTREAM_ERROR", 503, allowOrigin);
  }
}

async function handleStats(
  env: Env,
  allowOrigin: string | null,
  deps: Required<WorkerDeps>
): Promise<Response> {
  const now = deps.now();
  const day = getTodayKey(now);

  const [counters, runtimeCfg, usageRow, starterFlavors] = await Promise.all([
    readGlobalCounters(env.DB, now, deps.enableMemoryCache),
    resolveRuntimeConfig(env.DB, env, now, deps.enableMemoryCache),
    env.DB.prepare("SELECT llm_calls FROM daily_usage WHERE day = ?")
      .bind(day)
      .first<{ llm_calls: number }>(),
    readStarterFlavors(env.DB, now, deps.enableMemoryCache),
  ]);

  const payload: StatsResponse = {
    starterChars: STARTER_CHARS,
    starterFlavors,
    totalPool: TONGYONG_TOTAL_COUNT,
    totalDiscovered: counters.totalDiscovered,
    totalRecipes: counters.totalRecipes,
    dailyCapReached: Number(usageRow?.llm_calls ?? 0) >= runtimeCfg.dailyLlmCap,
  };
  return jsonResponse(payload, 200, allowOrigin);
}

async function handleFlavors(
  request: Request,
  env: Env,
  allowOrigin: string | null
): Promise<Response> {
  let body: Partial<FlavorsRequest>;
  try {
    body = (await request.json()) as Partial<FlavorsRequest>;
  } catch {
    return errorResponse("请求体须为 JSON。", "INVALID_REQUEST", 400, allowOrigin);
  }

  if (!Array.isArray(body?.chars)) {
    return errorResponse("请提供汉字列表 chars。", "INVALID_REQUEST", 400, allowOrigin);
  }

  const uniqueChars: string[] = [];
  const seen = new Set<string>();
  for (const raw of body.chars) {
    if (typeof raw !== "string") continue;
    const ch = raw.trim();
    if (!isValidTongyongChar(ch) || seen.has(ch)) continue;
    seen.add(ch);
    uniqueChars.push(ch);
    if (uniqueChars.length >= 800) break;
  }

  const flavors: Record<string, string> = {};
  // Cloudflare D1 caps bound parameters at 100 per SQL statement; chunk safely at 80.
  const CHUNK_SIZE = 80;
  for (let i = 0; i < uniqueChars.length; i += CHUNK_SIZE) {
    const chunk = uniqueChars.slice(i, i + CHUNK_SIZE);
    const placeholders = chunk.map(() => "?").join(", ");
    const res = await env.DB.prepare(
      `SELECT char, flavor FROM discovered_chars WHERE char IN (${placeholders})`
    )
      .bind(...chunk)
      .all<{ char: string; flavor?: string }>();
    for (const row of res.results ?? []) {
      if (row.char && typeof row.flavor === "string" && row.flavor.trim()) {
        flavors[row.char] = row.flavor.trim();
      }
    }
  }

  const payload: FlavorsResponse = { flavors };
  return jsonResponse(payload, 200, allowOrigin);
}

async function handleSession(
  request: Request,
  env: Env,
  allowOrigin: string | null,
  deps: Required<WorkerDeps>
): Promise<Response> {
  if (!env.SESSION_SECRET) {
    return errorResponse("服务未配置 SESSION_SECRET。", "SERVER_MISCONFIGURED", 500, allowOrigin);
  }

  let body: SessionRequest = {};
  try {
    body = (await request.json()) as SessionRequest;
  } catch {
    body = {};
  }

  const clientIp = request.headers.get("CF-Connecting-IP") || "127.0.0.1";
  const allowBypass = env.ALLOW_DEV_BYPASS_TURNSTILE === "true";

  if (!allowBypass) {
    if (!env.TURNSTILE_SECRET_KEY) {
      return errorResponse(
        "服务未配置 TURNSTILE_SECRET_KEY。",
        "SERVER_MISCONFIGURED",
        500,
        allowOrigin
      );
    }
    const token = typeof body.turnstileToken === "string" ? body.turnstileToken.trim() : "";
    if (!token) {
      return errorResponse("缺少人机验证令牌。", "TURNSTILE_FAILED", 403, allowOrigin);
    }
    const verified = await deps.verifyTurnstile(env.TURNSTILE_SECRET_KEY, token, clientIp);
    if (!verified) {
      return errorResponse("人机验证未通过，请刷新重试。", "TURNSTILE_FAILED", 403, allowOrigin);
    }
  }

  const ipHash = await hashIp(clientIp, env.SESSION_SECRET);
  const ttlSec = parsePositiveInt(env.SESSION_TTL_SEC, 21600);
  const signed = await signSessionToken(env.SESSION_SECRET, ipHash, ttlSec, deps.now());
  const payload: SessionResponse = {
    token: signed.token,
    expiresAt: signed.expiresAt,
  };
  return jsonResponse(payload, 200, allowOrigin);
}

async function checkAndConsumeIpMissQuota(
  db: D1Database,
  ipHash: string,
  maxPerWindow: number,
  windowMs: number,
  now: number
): Promise<boolean> {
  const row = await db
    .prepare("SELECT window_start, miss_count FROM ip_rate_limits WHERE ip_hash = ?")
    .bind(ipHash)
    .first<{ window_start: number; miss_count: number }>();

  if (!row || now - row.window_start >= windowMs) {
    await db
      .prepare(
        "INSERT INTO ip_rate_limits (ip_hash, window_start, miss_count) VALUES (?, ?, 1) ON CONFLICT(ip_hash) DO UPDATE SET window_start = excluded.window_start, miss_count = 1"
      )
      .bind(ipHash, now)
      .run();
    return true;
  }

  if (row.miss_count >= maxPerWindow) {
    return false;
  }

  await db
    .prepare("UPDATE ip_rate_limits SET miss_count = miss_count + 1 WHERE ip_hash = ?")
    .bind(ipHash)
    .run();
  return true;
}

async function tryConsumeDailyLlmQuota(
  db: D1Database,
  day: string,
  dailyCap: number,
  now: number
): Promise<boolean> {
  await db
    .prepare("INSERT OR IGNORE INTO daily_usage (day, llm_calls, updated_at) VALUES (?, 0, ?)")
    .bind(day, now)
    .run();

  const updated = await db
    .prepare(
      "UPDATE daily_usage SET llm_calls = llm_calls + 1, updated_at = ? WHERE day = ? AND llm_calls < ?"
    )
    .bind(now, day, dailyCap)
    .run();

  return (updated.meta.changes ?? 0) === 1;
}

async function handleCraft(
  request: Request,
  env: Env,
  allowOrigin: string | null,
  deps: Required<WorkerDeps>
): Promise<Response> {
  if (!env.SESSION_SECRET || !env.DEEPSEEK_API_KEY) {
    return errorResponse("代理服务缺少必要密钥配置。", "SERVER_MISCONFIGURED", 500, allowOrigin);
  }

  const now = deps.now();
  const authHeader = request.headers.get("Authorization") || "";
  const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
  const session = token ? await verifySessionToken(env.SESSION_SECRET, token, now) : null;
  if (!session) {
    return errorResponse("会话无效或已过期。", "UNAUTHORIZED", 401, allowOrigin);
  }

  let input: CraftRequest;
  try {
    input = (await request.json()) as CraftRequest;
  } catch {
    return errorResponse("请求体须为 JSON。", "INVALID_REQUEST", 400, allowOrigin);
  }

  const rawA = typeof input?.a === "string" ? input.a.trim() : "";
  const rawB = typeof input?.b === "string" ? input.b.trim() : "";
  if (!isValidTongyongChar(rawA) || !isValidTongyongChar(rawB)) {
    return errorResponse("仅支持《通用规范汉字表》内的单个简体汉字。", "INVALID_CHAR", 400, allowOrigin);
  }

  const { pairKey, charA, charB } = normalizePairKey(rawA, rawB);

  // Verify both input characters are already unlocked globally (anti-scraping boundary)
  const requiredCount = charA === charB ? 1 : 2;
  const unlockedRow = await env.DB.prepare(
    "SELECT COUNT(*) AS cnt FROM discovered_chars WHERE char IN (?, ?)"
  )
    .bind(charA, charB)
    .first<{ cnt: number }>();
  if (Number(unlockedRow?.cnt ?? 0) < requiredCount) {
    return errorResponse("参与合成的汉字尚未在全服解锁。", "CHAR_NOT_UNLOCKED", 400, allowOrigin);
  }

  // Fast path: check global recipe cache (zero LLM cost, does not count against quotas)
  const cached = await env.DB.prepare(
    "SELECT pair_key, char_a, char_b, result_char, reason FROM recipes WHERE pair_key = ?"
  )
    .bind(pairKey)
    .first<RecipeRow>();

  if (cached) {
    const [totalDiscovered, flavor] = await Promise.all([
      countTotalDiscovered(env.DB, now, deps.enableMemoryCache),
      getCharFlavor(env.DB, cached.result_char),
    ]);
    const payload: CraftResponse = {
      pairKey: cached.pair_key,
      a: cached.char_a,
      b: cached.char_b,
      result: cached.result_char,
      reason: cached.reason,
      flavor,
      cached: true,
      isFirstDiscovery: false,
      totalDiscovered,
    };
    return jsonResponse(payload, 200, allowOrigin);
  }

  const model = String(env.DEEPSEEK_MODEL || "deepseek-flash").trim();

  // Helper to commit a newly realized recipe (from hidden preset_recipes OR live LLM),
  // handle concurrent insert races, and award genuine global First Discovery (始制) + flavor.
  const commitAndRespond = async (
    resultChar: string | null,
    reason: string,
    recordModel: string
  ): Promise<Response> => {
    const insertRecipe = await env.DB.prepare(
      "INSERT OR IGNORE INTO recipes (pair_key, char_a, char_b, result_char, reason, model, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)"
    )
      .bind(pairKey, charA, charB, resultChar, reason, recordModel, now)
      .run();

    if ((insertRecipe.meta.changes ?? 0) === 0) {
      const existing = await env.DB.prepare(
        "SELECT pair_key, char_a, char_b, result_char, reason FROM recipes WHERE pair_key = ?"
      )
        .bind(pairKey)
        .first<RecipeRow>();
      const [totalDiscovered, flavor] = await Promise.all([
        countTotalDiscovered(env.DB, now, deps.enableMemoryCache),
        getCharFlavor(env.DB, existing?.result_char ?? null),
      ]);
      if (existing) {
        const payload: CraftResponse = {
          pairKey: existing.pair_key,
          a: existing.char_a,
          b: existing.char_b,
          result: existing.result_char,
          reason: existing.reason,
          flavor,
          cached: true,
          isFirstDiscovery: false,
          totalDiscovered,
        };
        return jsonResponse(payload, 200, allowOrigin);
      }
    }

    const delta: CounterDelta = {
      recipes: 1,
      nullRecipes: resultChar === null ? 1 : 0,
    };

    let isFirstDiscovery = false;
    let flavor = "";
    if (resultChar) {
      const insertDiscovered = await env.DB.prepare(
        "INSERT OR IGNORE INTO discovered_chars (char, first_pair_key, discovered_at) VALUES (?, ?, ?)"
      )
        .bind(resultChar, pairKey, now)
        .run();
      isFirstDiscovery = (insertDiscovered.meta.changes ?? 0) === 1;

      if (isFirstDiscovery) {
        delta.discovered = 1;
        const lv = getCharLevel(resultChar);
        if (lv === 1) delta.l1 = 1;
        else if (lv === 2) delta.l2 = 1;
        else if (lv === 3) delta.l3 = 1;

        const presetFlavor = await lookupPresetFlavor(env.DB, resultChar);
        if (presetFlavor) {
          flavor = presetFlavor;
          await env.DB.prepare("UPDATE discovered_chars SET flavor = ? WHERE char = ?")
            .bind(flavor, resultChar)
            .run();
          await deletePresetFlavor(env.DB, resultChar, now);
        } else {
          flavor = await deps.generateFlavor({
            apiKey: env.DEEPSEEK_API_KEY,
            model,
            char: resultChar,
          });
          if (flavor) {
            await env.DB.prepare("UPDATE discovered_chars SET flavor = ? WHERE char = ?")
              .bind(flavor, resultChar)
              .run();
          }
        }
      } else {
        flavor = await getCharFlavor(env.DB, resultChar);
      }
    }

    await adjustGlobalCounters(env.DB, delta, now);
    const totalDiscovered = await countTotalDiscovered(env.DB, now, deps.enableMemoryCache);
    const payload: CraftResponse = {
      pairKey,
      a: charA,
      b: charB,
      result: resultChar,
      reason,
      flavor,
      cached: false,
      isFirstDiscovery,
      totalDiscovered,
    };
    return jsonResponse(payload, 200, allowOrigin);
  };

  // Hidden connectivity preset lookup: zero synthesis LLM cost, does not consume quotas,
  // yet promotes to `recipes` and awards real global First Discovery (始制) on first craft.
  const preset = await lookupPresetRecipe(env.DB, pairKey);
  if (preset) {
    const presetModel = preset.source ? `preset:${preset.source}` : "preset";
    return commitAndRespond(preset.result_char, preset.reason, presetModel);
  }

  // Cache miss path: enforce per-IP rate limit and global daily hard cap
  const runtimeCfg = await resolveRuntimeConfig(env.DB, env, now, deps.enableMemoryCache);
  const clientIp = request.headers.get("CF-Connecting-IP") || "127.0.0.1";
  const ipHash = await hashIp(clientIp, env.SESSION_SECRET);
  const ipMax = runtimeCfg.ipRateLimitMax;
  const ipWindowMs = runtimeCfg.ipRateLimitWindowSec * 1000;

  const ipAllowed = await checkAndConsumeIpMissQuota(env.DB, ipHash, ipMax, ipWindowMs, now);
  if (!ipAllowed) {
    return errorResponse(
      `新配方探索过于频繁（每分钟限 ${ipMax} 次），请稍后再试。`,
      "IP_RATE_LIMITED",
      429,
      allowOrigin
    );
  }

  const dailyCap = runtimeCfg.dailyLlmCap;
  const day = getTodayKey(now);
  const withinDailyCap = await tryConsumeDailyLlmQuota(env.DB, day, dailyCap, now);
  if (!withinDailyCap) {
    return errorResponse(
      "今日造字炉火已歇，已发现的全服配方仍可继续探索。",
      "DAILY_CAP_REACHED",
      503,
      allowOrigin
    );
  }

  const rawReasoning = String(env.DEEPSEEK_REASONING_MODE || "low").trim();
  const reasoningMode: ReasoningMode =
    rawReasoning === "off" || rawReasoning === "default" ? rawReasoning : "low";
  const llm = await deps.synthesize({
    apiKey: env.DEEPSEEK_API_KEY,
    model,
    charA,
    charB,
    reasoningMode,
  });

  if (!llm.ok) {
    // Never cache transient upstream failures
    const detail = /insufficient\s*balance/i.test(llm.detail)
      ? "造字炉火将熄，请通知作者拨炭添薪。"
      : llm.detail;
    return errorResponse(detail, "UPSTREAM_ERROR", llm.status, allowOrigin);
  }

  return commitAndRespond(llm.synthesis.result, llm.synthesis.reason, model);
}

async function requireAdminAuth(
  request: Request,
  env: Env,
  allowOrigin: string | null
): Promise<Response | null> {
  const expected = String(env.ADMIN_SECRET || "").trim();
  if (!expected) {
    return errorResponse("服务端未配置 ADMIN_SECRET，后台功能已禁用。", "SERVER_MISCONFIGURED", 503, allowOrigin);
  }
  const provided = String(request.headers.get("X-Admin-Key") || "").trim();
  if (!provided || !(await timingSafeEqualString(provided, expected))) {
    return errorResponse("管理员密钥无效。", "UNAUTHORIZED", 401, allowOrigin);
  }
  return null;
}

function parseAdminPair(
  rawA: unknown,
  rawB: unknown
): { pairKey: string; charA: string; charB: string } | null {
  const a = typeof rawA === "string" ? normalizeCandidateChar(rawA) : null;
  const b = typeof rawB === "string" ? normalizeCandidateChar(rawB) : null;
  if (!a || !b) return null;
  return normalizePairKey(a, b);
}

async function handleAdminLookup(
  request: Request,
  env: Env,
  allowOrigin: string | null
): Promise<Response> {
  const authErr = await requireAdminAuth(request, env, allowOrigin);
  if (authErr) return authErr;

  let input: { a?: unknown; b?: unknown };
  try {
    input = (await request.json()) as { a?: unknown; b?: unknown };
  } catch {
    return errorResponse("请求体须为 JSON。", "INVALID_REQUEST", 400, allowOrigin);
  }

  const pair = parseAdminPair(input?.a, input?.b);
  if (!pair) {
    return errorResponse("请输入两个合法的通规简体单字。", "INVALID_CHAR", 400, allowOrigin);
  }

  const row = await env.DB.prepare(
    "SELECT pair_key, char_a, char_b, result_char, reason, model, created_at FROM recipes WHERE pair_key = ?"
  )
    .bind(pair.pairKey)
    .first<RecipeRow>();

  const preset = row ? null : await lookupPresetRecipe(env.DB, pair.pairKey);
  const activeResult = row ? row.result_char : (preset?.result_char ?? null);
  const flavor = activeResult ? await getAdminCharFlavor(env.DB, activeResult) : "";
  const payload: AdminLookupResponse = {
    pairKey: pair.pairKey,
    a: pair.charA,
    b: pair.charB,
    exists: Boolean(row || preset),
    result: activeResult,
    reason: row ? row.reason : (preset?.reason ?? ""),
    model: row
      ? (row.model ?? "")
      : preset
        ? preset.source
          ? `preset:${preset.source}`
          : "preset"
        : "",
    flavor,
    createdAt: row?.created_at ?? null,
  };
  return jsonResponse(payload, 200, allowOrigin);
}

async function handleAdminReroll(
  request: Request,
  env: Env,
  allowOrigin: string | null,
  deps: Required<WorkerDeps>
): Promise<Response> {
  const authErr = await requireAdminAuth(request, env, allowOrigin);
  if (authErr) return authErr;

  if (!env.DEEPSEEK_API_KEY) {
    return errorResponse("服务未配置 DEEPSEEK_API_KEY。", "SERVER_MISCONFIGURED", 500, allowOrigin);
  }

  let input: { a?: unknown; b?: unknown; reasoningMode?: unknown };
  try {
    input = (await request.json()) as { a?: unknown; b?: unknown; reasoningMode?: unknown };
  } catch {
    return errorResponse("请求体须为 JSON。", "INVALID_REQUEST", 400, allowOrigin);
  }

  const pair = parseAdminPair(input?.a, input?.b);
  if (!pair) {
    return errorResponse("请输入两个合法的通规简体单字。", "INVALID_CHAR", 400, allowOrigin);
  }

  const model = String(env.DEEPSEEK_MODEL || "deepseek-flash").trim();
  const rawReasoning =
    typeof input?.reasoningMode === "string"
      ? input.reasoningMode
      : String(env.DEEPSEEK_REASONING_MODE || "low").trim();
  const reasoningMode: ReasoningMode =
    rawReasoning === "off" || rawReasoning === "default" ? rawReasoning : "low";

  const llm = await deps.synthesize({
    apiKey: env.DEEPSEEK_API_KEY,
    model,
    charA: pair.charA,
    charB: pair.charB,
    reasoningMode,
  });

  if (!llm.ok) {
    return errorResponse(llm.detail, "UPSTREAM_ERROR", llm.status, allowOrigin);
  }

  const ordered = llm.synthesis.result
    ? [
        { char: llm.synthesis.result, reason: llm.synthesis.reason },
        ...llm.synthesis.alternatives,
      ]
    : [];

  const candidates: AdminRankedCandidate[] = await Promise.all(
    ordered.map(async (item, index) => ({
      rank: index + 1,
      char: item.char,
      reason: item.reason,
      existingFlavor: await getAdminCharFlavor(env.DB, item.char),
    }))
  );

  const payload: AdminRerollResponse = {
    pairKey: pair.pairKey,
    a: pair.charA,
    b: pair.charB,
    impossible: candidates.length === 0,
    candidates,
  };
  return jsonResponse(payload, 200, allowOrigin);
}

async function handleAdminDraft(
  request: Request,
  env: Env,
  allowOrigin: string | null,
  deps: Required<WorkerDeps>
): Promise<Response> {
  const authErr = await requireAdminAuth(request, env, allowOrigin);
  if (authErr) return authErr;

  if (!env.DEEPSEEK_API_KEY) {
    return errorResponse("服务未配置 DEEPSEEK_API_KEY。", "SERVER_MISCONFIGURED", 500, allowOrigin);
  }

  let input: { a?: unknown; b?: unknown; result?: unknown };
  try {
    input = (await request.json()) as { a?: unknown; b?: unknown; result?: unknown };
  } catch {
    return errorResponse("请求体须为 JSON。", "INVALID_REQUEST", 400, allowOrigin);
  }

  const pair = parseAdminPair(input?.a, input?.b);
  const resultChar = typeof input?.result === "string" ? normalizeCandidateChar(input.result) : null;
  if (!pair || !resultChar) {
    return errorResponse("输入字与结果字均须为通规简体单字。", "INVALID_CHAR", 400, allowOrigin);
  }
  if (resultChar === pair.charA || resultChar === pair.charB) {
    return errorResponse("结果字不能与输入字相同。", "INVALID_CHAR", 400, allowOrigin);
  }

  const model = String(env.DEEPSEEK_MODEL || "deepseek-flash").trim();
  const [reason, flavor, existingFlavor] = await Promise.all([
    deps.generateReason({
      apiKey: env.DEEPSEEK_API_KEY,
      model,
      charA: pair.charA,
      charB: pair.charB,
      result: resultChar,
    }),
    deps.generateFlavor({
      apiKey: env.DEEPSEEK_API_KEY,
      model,
      char: resultChar,
    }),
    getAdminCharFlavor(env.DB, resultChar),
  ]);

  const payload: AdminDraftResponse = {
    pairKey: pair.pairKey,
    a: pair.charA,
    b: pair.charB,
    result: resultChar,
    reason,
    flavor,
    existingFlavor,
  };
  return jsonResponse(payload, 200, allowOrigin);
}

async function handleAdminOverride(
  request: Request,
  env: Env,
  allowOrigin: string | null,
  deps: Required<WorkerDeps>
): Promise<Response> {
  const authErr = await requireAdminAuth(request, env, allowOrigin);
  if (authErr) return authErr;

  let input: AdminOverrideRequest;
  try {
    input = (await request.json()) as AdminOverrideRequest;
  } catch {
    return errorResponse("请求体须为 JSON。", "INVALID_REQUEST", 400, allowOrigin);
  }

  const pair = parseAdminPair(input?.a, input?.b);
  if (!pair) {
    return errorResponse("请输入两个合法的通规简体单字。", "INVALID_CHAR", 400, allowOrigin);
  }

  const now = deps.now();
  const [prevRecipeRow, prevPresetRow] = await Promise.all([
    env.DB.prepare("SELECT result_char FROM recipes WHERE pair_key = ?")
      .bind(pair.pairKey)
      .first<{ result_char: string | null }>(),
    lookupPresetRecipe(env.DB, pair.pairKey),
  ]);

  if (input.deleteRecipe) {
    const delRec = await env.DB.prepare("DELETE FROM recipes WHERE pair_key = ?")
      .bind(pair.pairKey)
      .run();
    let presetDeleted = false;
    try {
      const delPreset = await env.DB.prepare("DELETE FROM preset_recipes WHERE pair_key = ?")
        .bind(pair.pairKey)
        .run();
      presetDeleted = (delPreset.meta.changes ?? 0) > 0;
    } catch {
      // Ignore if preset_recipes table is not present
    }
    const recDeleted = (delRec.meta.changes ?? 0) > 0;
    await adjustGlobalCounters(
      env.DB,
      {
        recipes: recDeleted ? -1 : 0,
        nullRecipes: recDeleted && prevRecipeRow?.result_char === null ? -1 : 0,
        presets: presetDeleted ? -1 : 0,
      },
      now
    );
    const totalDiscovered = await countTotalDiscovered(env.DB, now, deps.enableMemoryCache);
    const payload: AdminOverrideResponse = {
      ok: true,
      deleted: true,
      pairKey: pair.pairKey,
      a: pair.charA,
      b: pair.charB,
      result: null,
      reason: "",
      flavor: "",
      totalDiscovered,
    };
    return jsonResponse(payload, 200, allowOrigin);
  }

  let resultChar: string | null = null;
  if (input.result !== null && String(input.result).trim() !== "") {
    resultChar = normalizeCandidateChar(String(input.result));
    if (!resultChar) {
      return errorResponse("结果字不在 8,105 通规字表内。", "INVALID_CHAR", 400, allowOrigin);
    }
    if (resultChar === pair.charA || resultChar === pair.charB) {
      return errorResponse("结果字不能等于输入字本身。", "INVALID_CHAR", 400, allowOrigin);
    }
  }

  const reason = resultChar
    ? Array.from(String(input.reason ?? "").replace(/[\r\n\t]/g, "").trim())
        .slice(0, 24)
        .join("")
    : "";

  let finalFlavor = "";
  let hidden = false;
  if (resultChar) {
    // Store admin-overridden recipes in hidden `preset_recipes` and clear any old `recipes` cache
    // so the char is NOT prematurely marked globally discovered (preserving genuine First Discovery 始制).
    const delRec = await env.DB.prepare("DELETE FROM recipes WHERE pair_key = ?")
      .bind(pair.pairKey)
      .run();
    await env.DB.prepare(
      "INSERT INTO preset_recipes (pair_key, char_a, char_b, result_char, reason, source) VALUES (?, ?, ?, ?, ?, 'admin') ON CONFLICT(pair_key) DO UPDATE SET result_char = excluded.result_char, reason = excluded.reason, source = 'admin'"
    )
      .bind(pair.pairKey, pair.charA, pair.charB, resultChar, reason)
      .run();
    hidden = true;

    const recDeleted = (delRec.meta.changes ?? 0) > 0;
    await adjustGlobalCounters(
      env.DB,
      {
        recipes: recDeleted ? -1 : 0,
        nullRecipes: recDeleted && prevRecipeRow?.result_char === null ? -1 : 0,
        presets: prevPresetRow ? 0 : 1,
      },
      now
    );

    // Update live flavor if already discovered; otherwise store in hidden `preset_flavors`
    // without touching `discovered_chars` (preserving genuine First Discovery 始制).
    const discRow = await env.DB.prepare(
      "SELECT char, first_pair_key, flavor, discovered_at FROM discovered_chars WHERE char = ?"
    )
      .bind(resultChar)
      .first<DiscoveredCharDetailRow>();

    const providedFlavor = cleanFlavor(input.flavor ?? "");
    if (discRow) {
      const existingFlavor = discRow.flavor ?? "";
      if (providedFlavor && (input.overwriteFlavor || !existingFlavor)) {
        finalFlavor = providedFlavor;
        await env.DB.prepare("UPDATE discovered_chars SET flavor = ? WHERE char = ?")
          .bind(finalFlavor, resultChar)
          .run();
        if ((STARTER_CHARS as readonly string[]).includes(resultChar)) {
          invalidateCounterCache(true);
        }
        await deletePresetFlavor(env.DB, resultChar, now);
      } else {
        finalFlavor = existingFlavor;
      }
    } else {
      const existingPreset = await lookupPresetFlavor(env.DB, resultChar);
      if (providedFlavor && (input.overwriteFlavor || !existingPreset)) {
        finalFlavor = providedFlavor;
        await upsertPresetFlavor(env.DB, resultChar, finalFlavor, now);
      } else {
        finalFlavor = existingPreset;
      }
    }
  } else {
    // Explicit "no result" (无果) cannot be stored in preset_recipes (NOT NULL);
    // clear preset_recipes and cache NULL in recipes without touching discovered_chars.
    let presetDeleted = false;
    try {
      const delPreset = await env.DB.prepare("DELETE FROM preset_recipes WHERE pair_key = ?")
        .bind(pair.pairKey)
        .run();
      presetDeleted = (delPreset.meta.changes ?? 0) > 0;
    } catch {
      // Ignore if preset_recipes table is not present
    }
    await env.DB.prepare(
      "INSERT INTO recipes (pair_key, char_a, char_b, result_char, reason, model, created_at) VALUES (?, ?, ?, ?, ?, 'admin', ?) ON CONFLICT(pair_key) DO UPDATE SET result_char = excluded.result_char, reason = excluded.reason, model = 'admin', created_at = excluded.created_at"
    )
      .bind(pair.pairKey, pair.charA, pair.charB, null, "", now)
      .run();
    await adjustGlobalCounters(
      env.DB,
      {
        recipes: prevRecipeRow ? 0 : 1,
        nullRecipes: prevRecipeRow?.result_char === null ? 0 : 1,
        presets: presetDeleted ? -1 : 0,
      },
      now
    );
  }

  const totalDiscovered = await countTotalDiscovered(env.DB, now, deps.enableMemoryCache);
  const payload: AdminOverrideResponse = {
    ok: true,
    hidden,
    pairKey: pair.pairKey,
    a: pair.charA,
    b: pair.charB,
    result: resultChar,
    reason,
    flavor: finalFlavor,
    totalDiscovered,
  };
  return jsonResponse(payload, 200, allowOrigin);
}

interface DiscoveredCharDetailRow {
  char: string;
  first_pair_key: string | null;
  flavor: string;
  discovered_at: number;
}

interface GraphEdgeLite {
  pairKey: string;
  a: string;
  b: string;
  result: string;
  reason: string;
  source: string;
  fromLive: boolean;
}

async function countTotalPresets(db: D1Database): Promise<number> {
  try {
    const row = await db.prepare("SELECT COUNT(*) AS cnt FROM preset_recipes").first<{ cnt: number }>();
    return Number(row?.cnt ?? 0);
  } catch {
    return 0;
  }
}

async function handleAdminVerify(
  request: Request,
  env: Env,
  allowOrigin: string | null,
  deps: Required<WorkerDeps>
): Promise<Response> {
  const authErr = await requireAdminAuth(request, env, allowOrigin);
  if (authErr) return authErr;

  const counters = await readGlobalCounters(env.DB, deps.now(), deps.enableMemoryCache);

  const payload: AdminVerifyResponse = {
    ok: true,
    totalDiscovered: counters.totalDiscovered,
    totalRecipes: counters.totalRecipes,
    totalPresets: counters.totalPresets,
    model: String(env.DEEPSEEK_MODEL || "deepseek-flash").trim(),
  };
  return jsonResponse(payload, 200, allowOrigin);
}

async function loadMergedActiveEdges(db: D1Database): Promise<GraphEdgeLite[]> {
  const [liveRes, presetRes] = await Promise.all([
    db
      .prepare(
        "SELECT pair_key, char_a, char_b, result_char, reason, model FROM recipes WHERE result_char IS NOT NULL"
      )
      .all<RecipeRow>(),
    db
      .prepare(
        "SELECT pair_key, char_a, char_b, result_char, reason, source FROM preset_recipes"
      )
      .all<PresetRecipeRow>()
      .catch(() => ({ results: [] as PresetRecipeRow[] })),
  ]);

  const merged = new Map<string, GraphEdgeLite>();
  for (const row of presetRes.results ?? []) {
    if (!row.result_char) continue;
    merged.set(row.pair_key, {
      pairKey: row.pair_key,
      a: row.char_a,
      b: row.char_b,
      result: row.result_char,
      reason: row.reason ?? "",
      source: row.source ? `preset:${row.source}` : "preset",
      fromLive: false,
    });
  }
  for (const row of liveRes.results ?? []) {
    if (!row.result_char) continue;
    merged.set(row.pair_key, {
      pairKey: row.pair_key,
      a: row.char_a,
      b: row.char_b,
      result: row.result_char,
      reason: row.reason ?? "",
      source: row.model || "live",
      fromLive: true,
    });
  }
  return Array.from(merged.values());
}

function computeHypergraphBfs(
  edges: GraphEdgeLite[],
  bannedChar?: string
): {
  depth: Map<string, number>;
  parentEdge: Map<string, GraphEdgeLite>;
} {
  const depth = new Map<string, number>();
  const parentEdge = new Map<string, GraphEdgeLite>();
  const queue: string[] = [];

  for (const ch of STARTER_CHARS) {
    if (ch === bannedChar) continue;
    depth.set(ch, 0);
    queue.push(ch);
  }

  const adj = new Map<string, number[]>();
  for (let i = 0; i < edges.length; i += 1) {
    const e = edges[i];
    if (bannedChar && (e.a === bannedChar || e.b === bannedChar || e.result === bannedChar)) {
      continue;
    }
    const listA = adj.get(e.a);
    if (listA) listA.push(i);
    else adj.set(e.a, [i]);

    if (e.b !== e.a) {
      const listB = adj.get(e.b);
      if (listB) listB.push(i);
      else adj.set(e.b, [i]);
    }
  }

  let head = 0;
  while (head < queue.length) {
    const u = queue[head++];
    const list = adj.get(u);
    if (!list) continue;
    for (let k = 0; k < list.length; k += 1) {
      const e = edges[list[k]];
      const da = depth.get(e.a);
      const db = depth.get(e.b);
      if (da === undefined || db === undefined) continue;
      const cand = Math.max(da, db) + 1;
      const prev = depth.get(e.result);
      if (prev === undefined || cand < prev) {
        depth.set(e.result, cand);
        parentEdge.set(e.result, e);
        queue.push(e.result);
      } else if (cand === prev && e.fromLive) {
        const prevEdge = parentEdge.get(e.result);
        if (prevEdge && !prevEdge.fromLive) {
          parentEdge.set(e.result, e);
        }
      }
    }
  }

  return { depth, parentEdge };
}

async function handleAdminChar(
  request: Request,
  env: Env,
  allowOrigin: string | null
): Promise<Response> {
  const authErr = await requireAdminAuth(request, env, allowOrigin);
  if (authErr) return authErr;

  let input: { char?: unknown };
  try {
    input = (await request.json()) as { char?: unknown };
  } catch {
    return errorResponse("请求体须为 JSON。", "INVALID_REQUEST", 400, allowOrigin);
  }

  const target = typeof input?.char === "string" ? normalizeCandidateChar(input.char) : null;
  if (!target) {
    return errorResponse("请输入一个合法的通规简体单字。", "INVALID_CHAR", 400, allowOrigin);
  }

  const [discRow, presetFlavor, edges] = await Promise.all([
    env.DB.prepare(
      "SELECT char, first_pair_key, flavor, discovered_at FROM discovered_chars WHERE char = ?"
    )
      .bind(target)
      .first<DiscoveredCharDetailRow>(),
    lookupPresetFlavor(env.DB, target),
    loadMergedActiveEdges(env.DB),
  ]);

  const { depth, parentEdge } = computeHypergraphBfs(edges);
  const starterSet = new Set<string>(STARTER_CHARS);
  const targetDepth = depth.get(target) ?? null;
  const reachable = targetDepth !== null;

  const expanded = new Set<string>();
  const buildTree = (ch: string): AdminSynthesisTreeNode => {
    const d = depth.get(ch) ?? 0;
    const isStarter = starterSet.has(ch);
    if (isStarter) {
      return { char: ch, depth: 0, isStarter: true };
    }
    const edge = parentEdge.get(ch);
    if (!edge) {
      return { char: ch, depth: d, isStarter: false };
    }
    if (expanded.has(ch)) {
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
    return {
      char: ch,
      depth: d,
      isStarter: false,
      pairKey: edge.pairKey,
      reason: edge.reason,
      source: edge.source,
      fromLive: edge.fromLive,
      children: [buildTree(edge.a), buildTree(edge.b)],
    };
  };

  let tree: AdminSynthesisTreeNode | null = null;
  const steps: AdminSynthesisStep[] = [];
  if (reachable) {
    tree = buildTree(target);
    const needed = new Set<string>();
    const collect = (ch: string) => {
      if (needed.has(ch) || starterSet.has(ch)) return;
      const edge = parentEdge.get(ch);
      if (!edge) return;
      collect(edge.a);
      collect(edge.b);
      needed.add(ch);
    };
    collect(target);
    const ordered = Array.from(needed).sort((x, y) => {
      const dx = depth.get(x) ?? 0;
      const dy = depth.get(y) ?? 0;
      return dx !== dy ? dx - dy : x.localeCompare(y);
    });
    for (const ch of ordered) {
      const e = parentEdge.get(ch);
      if (!e) continue;
      steps.push({
        depth: depth.get(ch) ?? 0,
        pairKey: e.pairKey,
        a: e.a,
        b: e.b,
        result: e.result,
        reason: e.reason,
        source: e.source,
        fromLive: e.fromLive,
      });
    }
  }

  const toItem = (e: GraphEdgeLite): AdminCharRecipeItem => {
    const aDepth = depth.get(e.a) ?? null;
    const bDepth = depth.get(e.b) ?? null;
    return {
      pairKey: e.pairKey,
      a: e.a,
      b: e.b,
      result: e.result,
      reason: e.reason,
      source: e.source,
      fromLive: e.fromLive,
      aDepth,
      bDepth,
      depth: aDepth !== null && bDepth !== null ? Math.max(aDepth, bDepth) + 1 : null,
    };
  };

  const incomingRecipes = edges
    .filter((e) => e.result === target)
    .map(toItem)
    .sort((x, y) => {
      const dx = x.depth ?? 999;
      const dy = y.depth ?? 999;
      if (dx !== dy) return dx - dy;
      if (x.fromLive !== y.fromLive) return x.fromLive ? -1 : 1;
      return x.pairKey.localeCompare(y.pairKey);
    });

  const allOutgoing = edges.filter((e) => e.a === target || e.b === target);
  const outgoingSamples = allOutgoing
    .map(toItem)
    .sort((x, y) => {
      if (x.fromLive !== y.fromLive) return x.fromLive ? -1 : 1;
      const dx = x.depth ?? 999;
      const dy = y.depth ?? 999;
      if (dx !== dy) return dx - dy;
      return x.result.localeCompare(y.result);
    })
    .slice(0, 60);

  const rawLevel = getCharLevel(target);
  const payload: AdminCharInfoResponse = {
    char: target,
    level: rawLevel === 0 ? null : rawLevel,
    isStarter: starterSet.has(target),
    discovered: Boolean(discRow),
    flavor: discRow?.flavor || presetFlavor || "",
    flavorIsPreset: !discRow && Boolean(presetFlavor),
    firstPairKey: discRow?.first_pair_key ?? null,
    discoveredAt: discRow?.discovered_at ?? null,
    reachable,
    depth: targetDepth,
    tree,
    steps,
    incomingRecipes,
    outgoingCount: allOutgoing.length,
    outgoingSamples,
  };
  return jsonResponse(payload, 200, allowOrigin);
}

async function handleAdminFlavor(
  request: Request,
  env: Env,
  allowOrigin: string | null,
  deps: Required<WorkerDeps>
): Promise<Response> {
  const authErr = await requireAdminAuth(request, env, allowOrigin);
  if (authErr) return authErr;

  let input: AdminFlavorUpdateRequest;
  try {
    input = (await request.json()) as AdminFlavorUpdateRequest;
  } catch {
    return errorResponse("请求体须为 JSON。", "INVALID_REQUEST", 400, allowOrigin);
  }

  const target = typeof input?.char === "string" ? normalizeCandidateChar(input.char) : null;
  if (!target) {
    return errorResponse("请输入一个合法的通规简体单字。", "INVALID_CHAR", 400, allowOrigin);
  }

  const existingRow = await env.DB.prepare(
    "SELECT char, first_pair_key, flavor, discovered_at FROM discovered_chars WHERE char = ?"
  )
    .bind(target)
    .first<DiscoveredCharDetailRow>();

  let nextFlavor = "";
  if (input.regenerate) {
    if (!env.DEEPSEEK_API_KEY) {
      return errorResponse("服务未配置 DEEPSEEK_API_KEY。", "SERVER_MISCONFIGURED", 500, allowOrigin);
    }
    const model = String(env.DEEPSEEK_MODEL || "deepseek-flash").trim();
    nextFlavor = await deps.generateFlavor({
      apiKey: env.DEEPSEEK_API_KEY,
      model,
      char: target,
    });
    if (!nextFlavor) {
      return errorResponse("AI 未能生成合法四字风味。", "UPSTREAM_ERROR", 502, allowOrigin);
    }
  } else {
    nextFlavor = cleanFlavor(input.flavor ?? "");
    if (!nextFlavor) {
      return errorResponse("风味文本须为四字中文。", "INVALID_REQUEST", 400, allowOrigin);
    }
  }

  const now = deps.now();
  if (existingRow) {
    await env.DB.prepare("UPDATE discovered_chars SET flavor = ? WHERE char = ?")
      .bind(nextFlavor, target)
      .run();
    if ((STARTER_CHARS as readonly string[]).includes(target)) {
      invalidateCounterCache(true);
    }
    await deletePresetFlavor(env.DB, target, now);
  } else {
    await upsertPresetFlavor(env.DB, target, nextFlavor, now);
  }

  const payload: AdminFlavorUpdateResponse = {
    ok: true,
    char: target,
    flavor: nextFlavor,
    discovered: Boolean(existingRow),
    preset: !existingRow,
  };
  return jsonResponse(payload, 200, allowOrigin);
}

async function handleAdminMonitor(
  request: Request,
  env: Env,
  allowOrigin: string | null,
  deps: Required<WorkerDeps>
): Promise<Response> {
  const authErr = await requireAdminAuth(request, env, allowOrigin);
  if (authErr) return authErr;

  let input: { limit?: unknown } = {};
  try {
    input = (await request.json()) as { limit?: unknown };
  } catch {
    input = {};
  }
  const rawLimit = Number(input?.limit ?? 50);
  const limit = Number.isFinite(rawLimit) ? Math.max(5, Math.min(200, Math.floor(rawLimit))) : 50;

  const now = deps.now();
  const todayKey = getTodayKey(now);
  const todayStartMs = getTodayStartMs(now);

  const [
    rawCounters,
    runtimeCfg,
    todayDiscRow,
    todayRecRow,
    todayUsageRow,
    recentDiscRes,
    recentRecRes,
    usageHistRes,
  ] = await Promise.all([
    readGlobalCounters(env.DB, now, deps.enableMemoryCache),
    resolveRuntimeConfig(env.DB, env, now, deps.enableMemoryCache),
    env.DB.prepare("SELECT COUNT(*) AS cnt FROM discovered_chars WHERE discovered_at >= ?")
      .bind(todayStartMs)
      .first<{ cnt: number }>(),
    env.DB.prepare("SELECT COUNT(*) AS cnt FROM recipes WHERE created_at >= ?")
      .bind(todayStartMs)
      .first<{ cnt: number }>(),
    env.DB.prepare("SELECT llm_calls FROM daily_usage WHERE day = ?")
      .bind(todayKey)
      .first<{ llm_calls: number }>(),
    env.DB.prepare(
      "SELECT d.char, d.first_pair_key, d.flavor, d.discovered_at, r.reason, r.model FROM discovered_chars d LEFT JOIN recipes r ON r.pair_key = d.first_pair_key WHERE d.discovered_at > 0 ORDER BY d.discovered_at DESC LIMIT ?"
    )
      .bind(limit)
      .all<{
        char: string;
        first_pair_key: string | null;
        flavor: string;
        discovered_at: number;
        reason: string | null;
        model: string | null;
      }>(),
    env.DB.prepare(
      "SELECT pair_key, char_a, char_b, result_char, reason, model, created_at FROM recipes ORDER BY created_at DESC LIMIT 30"
    ).all<RecipeRow>(),
    env.DB.prepare(
      "SELECT day, llm_calls, updated_at FROM daily_usage ORDER BY day DESC LIMIT 7"
    ).all<{ day: string; llm_calls: number; updated_at: number }>(),
  ]);

  const counters = await ensureLevelCountsBackfilled(
    env.DB,
    rawCounters,
    now,
    deps.enableMemoryCache
  );

  const recentDiscoveries: AdminMonitorDiscoveryItem[] = (recentDiscRes.results ?? []).map((r) => {
    const lv = getCharLevel(r.char);
    const tyIdx = getTongyongIndex(r.char);
    return {
      char: r.char,
      level: lv === 0 ? null : lv,
      tongyongIndex: tyIdx <= TONGYONG_TOTAL_COUNT ? tyIdx : null,
      firstPairKey: r.first_pair_key,
      flavor: r.flavor ?? "",
      reason: r.reason ?? "",
      model: r.model ?? "",
      discoveredAt: Number(r.discovered_at ?? 0),
    };
  });

  const recentRecipes: AdminMonitorRecipeItem[] = (recentRecRes.results ?? []).map((r) => ({
    pairKey: r.pair_key,
    a: r.char_a,
    b: r.char_b,
    result: r.result_char ?? null,
    reason: r.reason ?? "",
    model: r.model ?? "",
    createdAt: Number(r.created_at ?? 0),
  }));

  const dailyUsageHistory: AdminMonitorDailyUsageItem[] = (usageHistRes.results ?? []).map((r) => ({
    day: r.day,
    llmCalls: Number(r.llm_calls ?? 0),
    updatedAt: Number(r.updated_at ?? 0),
  }));

  const payload: AdminMonitorResponse = {
    serverTime: now,
    todayKey,
    totalPool: TONGYONG_TOTAL_COUNT,
    totalDiscovered: counters.totalDiscovered,
    totalRecipes: counters.totalRecipes,
    totalNullRecipes: counters.totalNullRecipes,
    totalPresets: counters.totalPresets,
    totalPresetFlavors: counters.totalPresetFlavors,
    todayDiscovered: Number(todayDiscRow?.cnt ?? 0),
    todayRecipes: Number(todayRecRow?.cnt ?? 0),
    todayLlmCalls: Number(todayUsageRow?.llm_calls ?? 0),
    dailyLlmCap: runtimeCfg.dailyLlmCap,
    runtimeConfig: runtimeCfg,
    levelCounts: {
      l1: counters.l1Discovered,
      l2: counters.l2Discovered,
      l3: counters.l3Discovered,
    },
    recentDiscoveries,
    recentRecipes,
    dailyUsageHistory,
  };
  return jsonResponse(payload, 200, allowOrigin);
}

async function handleAdminReverseReroll(
  request: Request,
  env: Env,
  allowOrigin: string | null,
  deps: Required<WorkerDeps>
): Promise<Response> {
  const authErr = await requireAdminAuth(request, env, allowOrigin);
  if (authErr) return authErr;

  if (!env.DEEPSEEK_API_KEY) {
    return errorResponse("服务未配置 DEEPSEEK_API_KEY。", "SERVER_MISCONFIGURED", 500, allowOrigin);
  }

  let input: { char?: unknown; reasoningMode?: unknown };
  try {
    input = (await request.json()) as { char?: unknown; reasoningMode?: unknown };
  } catch {
    return errorResponse("请求体须为 JSON。", "INVALID_REQUEST", 400, allowOrigin);
  }

  const target = typeof input?.char === "string" ? normalizeCandidateChar(input.char) : null;
  if (!target) {
    return errorResponse("请输入一个合法的通规简体单字。", "INVALID_CHAR", 400, allowOrigin);
  }
  if ((STARTER_CHARS as readonly string[]).includes(target)) {
    return errorResponse("五行本元无需反向拆解。", "INVALID_CHAR", 400, allowOrigin);
  }

  const [edges, allLiveKeysRes] = await Promise.all([
    loadMergedActiveEdges(env.DB),
    env.DB.prepare("SELECT pair_key FROM recipes").all<{ pair_key: string }>(),
  ]);

  const occupiedPairs = new Set<string>();
  for (const e of edges) occupiedPairs.add(e.pairKey);
  for (const row of allLiveKeysRes.results ?? []) occupiedPairs.add(row.pair_key);

  const { depth: depthAll } = computeHypergraphBfs(edges);
  const { depth: depthWithoutTarget } = computeHypergraphBfs(edges, target);

  const existingIncoming = edges.filter((e) => e.result === target);
  const existingPairKeys = existingIncoming.map((e) => e.pairKey);
  const existingPairLabels = existingIncoming.map((e) => `${e.a}+${e.b}`);

  const model = String(env.DEEPSEEK_MODEL || "deepseek-flash").trim();
  const rawReasoning =
    typeof input?.reasoningMode === "string"
      ? input.reasoningMode
      : String(env.DEEPSEEK_REASONING_MODE || "low").trim();
  const reasoningMode: ReasoningMode =
    rawReasoning === "off" || rawReasoning === "default" ? rawReasoning : "low";

  const runReversePass = async (avoidList: string[]) => {
    const llm = await deps.reverseSynthesize({
      apiKey: env.DEEPSEEK_API_KEY,
      model,
      targetChar: target,
      existingPairs: avoidList,
      reasoningMode,
    });
    if (!llm.ok) return llm;

    const kept: AdminReverseCandidate[] = [];
    const rejectedPairs: string[] = [];
    let filtered = 0;

    for (const item of llm.candidates) {
      if (occupiedPairs.has(item.pairKey)) {
        filtered += 1;
        rejectedPairs.push(`${item.a}+${item.b}`);
        continue;
      }
      const aDepth = depthWithoutTarget.get(item.a);
      const bDepth = depthWithoutTarget.get(item.b);
      if (aDepth === undefined || bDepth === undefined) {
        filtered += 1;
        rejectedPairs.push(`${item.a}+${item.b}`);
        continue;
      }
      kept.push({
        rank: kept.length + 1,
        pairKey: item.pairKey,
        a: item.a,
        b: item.b,
        reason: item.reason,
        aDepth,
        bDepth,
        newDepth: Math.max(aDepth, bDepth) + 1,
      });
    }
    return { ok: true as const, kept, filtered, rejectedPairs };
  };

  const pass1 = await runReversePass(existingPairLabels);
  if (!pass1.ok) {
    return errorResponse(pass1.detail, "UPSTREAM_ERROR", pass1.status, allowOrigin);
  }

  let candidates = pass1.kept;
  let filteredCount = pass1.filtered;

  // If every candidate in pass 1 collided or formed a cycle, retry once with rejected pairs added to avoid list
  if (candidates.length === 0 && pass1.rejectedPairs.length > 0) {
    const combinedAvoid = Array.from(new Set([...existingPairLabels, ...pass1.rejectedPairs]));
    const pass2 = await runReversePass(combinedAvoid);
    if (pass2.ok) {
      candidates = pass2.kept;
      filteredCount += pass2.filtered;
    }
  }

  const payload: AdminReverseRerollResponse = {
    char: target,
    currentDepth: depthAll.get(target) ?? null,
    candidates,
    filteredCount,
    existingPairKeys,
  };
  return jsonResponse(payload, 200, allowOrigin);
}

async function handleAdminConfig(
  request: Request,
  env: Env,
  allowOrigin: string | null,
  deps: Required<WorkerDeps>
): Promise<Response> {
  const authErr = await requireAdminAuth(request, env, allowOrigin);
  if (authErr) return authErr;

  let body: AdminRuntimeConfigUpdateRequest = {};
  try {
    const parsed = (await request.json()) as AdminRuntimeConfigUpdateRequest | null;
    if (parsed && typeof parsed === "object") {
      body = parsed;
    }
  } catch {
    body = {};
  }

  const now = deps.now();
  const hasDaily = Object.prototype.hasOwnProperty.call(body, "dailyLlmCap");
  const hasIp = Object.prototype.hasOwnProperty.call(body, "ipRateLimitMax");

  if (hasDaily || hasIp) {
    const current = await resolveRuntimeConfig(env.DB, env, now, false);

    let nextDaily = current.dailyLlmCapOverride;
    if (hasDaily) {
      if (body.dailyLlmCap === null) {
        nextDaily = null;
      } else {
        const parsed = toOptionalPositiveInt(body.dailyLlmCap);
        if (parsed === null || parsed > 1_000_000) {
          return errorResponse(
            "每日 AI 上限须为 1–1000000 的正整数（或 null 恢复默认）。",
            "INVALID_REQUEST",
            400,
            allowOrigin
          );
        }
        nextDaily = parsed;
      }
    }

    let nextIp = current.ipRateLimitMaxOverride;
    if (hasIp) {
      if (body.ipRateLimitMax === null) {
        nextIp = null;
      } else {
        const parsed = toOptionalPositiveInt(body.ipRateLimitMax);
        if (parsed === null || parsed > 1000) {
          return errorResponse(
            "单 IP 每分钟上限须为 1–1000 的正整数（或 null 恢复默认）。",
            "INVALID_REQUEST",
            400,
            allowOrigin
          );
        }
        nextIp = parsed;
      }
    }

    await upsertRuntimeConfig(env.DB, nextDaily, nextIp, now);
  }

  const fresh = await resolveRuntimeConfig(env.DB, env, now, false);
  return jsonResponse(fresh, 200, allowOrigin);
}

let cachedAllTongyongChars: string[] | null = null;
function getAllTongyongChars(): string[] {
  if (!cachedAllTongyongChars) {
    cachedAllTongyongChars = [
      ...Array.from(TONGYONG_LEVEL_1),
      ...Array.from(TONGYONG_LEVEL_2),
      ...Array.from(TONGYONG_LEVEL_3),
    ];
  }
  return cachedAllTongyongChars;
}

async function handleAdminReport(
  request: Request,
  env: Env,
  allowOrigin: string | null,
  deps: Required<WorkerDeps>
): Promise<Response> {
  const authErr = await requireAdminAuth(request, env, allowOrigin);
  if (authErr) return authErr;

  const now = deps.now();

  const [discRes, liveRes, presetRes] = await Promise.all([
    env.DB.prepare("SELECT char FROM discovered_chars").all<{ char: string }>(),
    env.DB.prepare(
      "SELECT pair_key, char_a, char_b, result_char, model FROM recipes"
    ).all<{
      pair_key: string;
      char_a: string;
      char_b: string;
      result_char: string | null;
      model: string;
    }>(),
    env.DB.prepare(
      "SELECT pair_key, char_a, char_b, result_char, source FROM preset_recipes"
    )
      .all<{
        pair_key: string;
        char_a: string;
        char_b: string;
        result_char: string;
        source: string;
      }>()
      .catch(() => ({ results: [] as Array<{
        pair_key: string;
        char_a: string;
        char_b: string;
        result_char: string;
        source: string;
      }> })),
  ]);

  const discoveredSet = new Set<string>();
  for (const row of discRes.results ?? []) {
    if (row.char) discoveredSet.add(row.char);
  }

  const merged = new Map<string, GraphEdgeLite>();
  const presetEdges: GraphEdgeLite[] = [];
  const hiddenPresetKeys = new Set<string>();
  const presetRows = presetRes.results ?? [];
  for (const p of presetRows) {
    if (!p.result_char) continue;
    hiddenPresetKeys.add(p.pair_key);
    const edge: GraphEdgeLite = {
      pairKey: p.pair_key,
      a: p.char_a,
      b: p.char_b,
      result: p.result_char,
      reason: "",
      source: p.source ? `preset:${p.source}` : "preset",
      fromLive: false,
    };
    presetEdges.push(edge);
    merged.set(p.pair_key, edge);
  }

  let liveValidRecipes = 0;
  let liveNullRecipes = 0;
  let liveAiRecipes = 0;
  let livePresetPromoted = 0;
  let liveSeedRecipes = 0;
  let liveAdminRecipes = 0;
  const liveOutDeg = new Map<string, number>();
  const liveInDeg = new Map<string, number>();

  const liveRows = liveRes.results ?? [];
  for (const r of liveRows) {
    const m = String(r.model ?? "");
    if (m.startsWith("preset:") || m === "preset") livePresetPromoted += 1;
    else if (m === "seed") liveSeedRecipes += 1;
    else if (m === "admin") liveAdminRecipes += 1;
    else liveAiRecipes += 1;

    if (!r.result_char) {
      liveNullRecipes += 1;
      continue;
    }
    liveValidRecipes += 1;
    hiddenPresetKeys.delete(r.pair_key);
    liveOutDeg.set(r.char_a, (liveOutDeg.get(r.char_a) ?? 0) + 1);
    if (r.char_b !== r.char_a) {
      liveOutDeg.set(r.char_b, (liveOutDeg.get(r.char_b) ?? 0) + 1);
    }
    liveInDeg.set(r.result_char, (liveInDeg.get(r.result_char) ?? 0) + 1);
    merged.set(r.pair_key, {
      pairKey: r.pair_key,
      a: r.char_a,
      b: r.char_b,
      result: r.result_char,
      reason: "",
      source: m || "live",
      fromLive: true,
    });
  }

  const mergedEdges = Array.from(merged.values());
  const { depth, parentEdge } = computeHypergraphBfs(mergedEdges);
  const { depth: presetOnlyDepth } = computeHypergraphBfs(presetEdges);

  const totalOutDeg = new Map<string, number>();
  const totalInDeg = new Map<string, number>();
  for (const e of mergedEdges) {
    totalOutDeg.set(e.a, (totalOutDeg.get(e.a) ?? 0) + 1);
    if (e.b !== e.a) {
      totalOutDeg.set(e.b, (totalOutDeg.get(e.b) ?? 0) + 1);
    }
    totalInDeg.set(e.result, (totalInDeg.get(e.result) ?? 0) + 1);
  }

  const allChars = getAllTongyongChars();
  const layerMap = new Map<number, AdminReportLayerItem>();
  const lvAcc = {
    1: { total: 0, disc: 0, dSum: 0, dReach: 0, discDSum: 0, discDReach: 0 },
    2: { total: 0, disc: 0, dSum: 0, dReach: 0, discDSum: 0, discDReach: 0 },
    3: { total: 0, disc: 0, dSum: 0, dReach: 0, discDSum: 0, discDReach: 0 },
  };

  let maxDepth = 0;
  let sumDepthAll = 0;
  let reachableCount = 0;
  let sumDepthDisc = 0;
  let discReachableCount = 0;
  let shortcutCharsCount = 0;
  const unreachableChars: string[] = [];
  const charTuples: AdminReportCharTuple[] = [];

  for (let i = 0; i < allChars.length; i += 1) {
    const ch = allChars[i];
    const tyIdx = i + 1;
    const rawLv = getCharLevel(ch);
    const lv: 1 | 2 | 3 = rawLv === 2 ? 2 : rawLv === 3 ? 3 : 1;
    const isDisc = discoveredSet.has(ch);
    const d = depth.get(ch);
    const pe = parentEdge.get(ch);
    const pairStr = pe ? `${pe.a}+${pe.b}` : "";
    const fromLive: 0 | 1 = pe?.fromLive ? 1 : 0;
    const od = totalOutDeg.get(ch) ?? 0;
    const id = totalInDeg.get(ch) ?? 0;

    lvAcc[lv].total += 1;
    if (isDisc) lvAcc[lv].disc += 1;

    if (d === undefined) {
      unreachableChars.push(ch);
      charTuples.push([ch, tyIdx, lv, -1, isDisc ? 1 : 0, od, id, "", 0]);
      continue;
    }

    reachableCount += 1;
    sumDepthAll += d;
    if (d > maxDepth) maxDepth = d;
    lvAcc[lv].dSum += d;
    lvAcc[lv].dReach += 1;

    if (isDisc) {
      discReachableCount += 1;
      sumDepthDisc += d;
      lvAcc[lv].discDSum += d;
      lvAcc[lv].discDReach += 1;
    }

    const pd = presetOnlyDepth.get(ch);
    if (pd !== undefined && d < pd) {
      shortcutCharsCount += 1;
    }

    let st = layerMap.get(d);
    if (!st) {
      st = {
        depth: d,
        total: 0,
        discovered: 0,
        undiscovered: 0,
        l1: 0,
        l2: 0,
        l3: 0,
        l1Discovered: 0,
        l2Discovered: 0,
        l3Discovered: 0,
        liveShortestCount: 0,
      };
      layerMap.set(d, st);
    }
    st.total += 1;
    if (isDisc) st.discovered += 1;
    else st.undiscovered += 1;
    if (lv === 1) {
      st.l1 += 1;
      if (isDisc) st.l1Discovered += 1;
    } else if (lv === 2) {
      st.l2 += 1;
      if (isDisc) st.l2Discovered += 1;
    } else {
      st.l3 += 1;
      if (isDisc) st.l3Discovered += 1;
    }
    if (fromLive === 1) st.liveShortestCount += 1;

    charTuples.push([ch, tyIdx, lv, d, isDisc ? 1 : 0, od, id, pairStr, fromLive]);
  }

  const toHubItem = (t: AdminReportCharTuple): AdminReportHubItem => ({
    char: t[0],
    tongyongIndex: t[1],
    level: t[2],
    depth: t[3] >= 0 ? t[3] : null,
    discovered: t[4] === 1,
    outDegree: t[5],
    liveOutDegree: liveOutDeg.get(t[0]) ?? 0,
    inDegree: t[6],
    liveInDegree: liveInDeg.get(t[0]) ?? 0,
    shortestPair: t[7],
    fromLive: t[8] === 1,
  });

  const undiscoveredHubs = charTuples
    .filter((t) => t[4] === 0 && t[5] > 0)
    .sort((a, b) => b[5] - a[5] || (a[3] < 0 ? 999 : a[3]) - (b[3] < 0 ? 999 : b[3]) || a[1] - b[1])
    .slice(0, 30)
    .map(toHubItem);

  const globalHubs = charTuples
    .filter((t) => t[5] > 0)
    .sort((a, b) => b[5] - a[5] || a[1] - b[1])
    .slice(0, 30)
    .map(toHubItem);

  const liveHubs = charTuples
    .filter((t) => (liveOutDeg.get(t[0]) ?? 0) > 0)
    .sort((a, b) => (liveOutDeg.get(b[0]) ?? 0) - (liveOutDeg.get(a[0]) ?? 0) || b[5] - a[5])
    .slice(0, 25)
    .map(toHubItem);

  const topConvergent = charTuples
    .filter((t) => t[6] > 0)
    .sort((a, b) => b[6] - a[6] || a[1] - b[1])
    .slice(0, 25)
    .map(toHubItem);

  const deepUndiscoveredL1 = charTuples
    .filter((t) => t[2] === 1 && t[4] === 0 && t[3] >= 8)
    .sort((a, b) => b[3] - a[3] || b[5] - a[5] || a[1] - b[1])
    .slice(0, 60)
    .map(toHubItem);

  const shallowL3 = charTuples
    .filter((t) => t[2] === 3 && t[3] >= 0 && t[3] <= 4)
    .sort((a, b) => a[3] - b[3] || a[1] - b[1])
    .slice(0, 80)
    .map(toHubItem);

  const round2 = (v: number) => Math.round(v * 100) / 100;
  const layers = Array.from(layerMap.values()).sort((a, b) => a.depth - b.depth);

  const payload: AdminReportResponse = {
    generatedAt: now,
    totalPool: TONGYONG_TOTAL_COUNT,
    discoveredCount: discoveredSet.size,
    undiscoveredCount: Math.max(0, TONGYONG_TOTAL_COUNT - discoveredSet.size),
    reachableCount,
    unreachableChars,
    mergedActiveEdges: mergedEdges.length,
    liveRecipesTotal: liveRows.length,
    liveValidRecipes,
    liveNullRecipes,
    liveAiRecipes,
    livePresetPromoted,
    liveSeedRecipes,
    liveAdminRecipes,
    presetsTotal: presetRows.length,
    presetsRemainingHidden: hiddenPresetKeys.size,
    maxDepth,
    meanDepthAll: reachableCount > 0 ? round2(sumDepthAll / reachableCount) : 0,
    meanDepthDiscovered: discReachableCount > 0 ? round2(sumDepthDisc / discReachableCount) : 0,
    shortcutCharsCount,
    layers,
    levelSummary: {
      l1: {
        total: lvAcc[1].total,
        discovered: lvAcc[1].disc,
        meanDepthAll: lvAcc[1].dReach > 0 ? round2(lvAcc[1].dSum / lvAcc[1].dReach) : 0,
        meanDepthDiscovered: lvAcc[1].discDReach > 0 ? round2(lvAcc[1].discDSum / lvAcc[1].discDReach) : 0,
      },
      l2: {
        total: lvAcc[2].total,
        discovered: lvAcc[2].disc,
        meanDepthAll: lvAcc[2].dReach > 0 ? round2(lvAcc[2].dSum / lvAcc[2].dReach) : 0,
        meanDepthDiscovered: lvAcc[2].discDReach > 0 ? round2(lvAcc[2].discDSum / lvAcc[2].discDReach) : 0,
      },
      l3: {
        total: lvAcc[3].total,
        discovered: lvAcc[3].disc,
        meanDepthAll: lvAcc[3].dReach > 0 ? round2(lvAcc[3].dSum / lvAcc[3].dReach) : 0,
        meanDepthDiscovered: lvAcc[3].discDReach > 0 ? round2(lvAcc[3].discDSum / lvAcc[3].discDReach) : 0,
      },
    },
    charTuples,
    undiscoveredHubs,
    globalHubs,
    liveHubs,
    topConvergent,
    deepUndiscoveredL1,
    shallowL3,
  };
  return jsonResponse(payload, 200, allowOrigin);
}

export async function handleWorkerRequest(
  request: Request,
  env: Env,
  overrides: WorkerDeps = {}
): Promise<Response> {
  const deps: Required<WorkerDeps> = {
    synthesize: overrides.synthesize ?? callDeepSeekSynthesis,
    reverseSynthesize: overrides.reverseSynthesize ?? callDeepSeekReverseSynthesis,
    generateFlavor: overrides.generateFlavor ?? generateCharFlavor,
    generateReason: overrides.generateReason ?? generateRecipeReason,
    verifyTurnstile: overrides.verifyTurnstile ?? verifyTurnstileToken,
    now: overrides.now ?? (() => Date.now()),
    enableMemoryCache: overrides.enableMemoryCache ?? false,
  };

  const allowOrigin = resolveCorsOrigin(request, env);

  if (request.method === "OPTIONS") {
    if (!allowOrigin) {
      return new Response("Origin not allowed", { status: 403 });
    }
    return new Response(null, { status: 204, headers: corsHeaders(allowOrigin) });
  }

  if (!allowOrigin) {
    return errorResponse("来源域名未被允许访问。", "ORIGIN_FORBIDDEN", 403, null);
  }

  try {
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/api/health") {
      return await handleHealth(env, allowOrigin);
    }
    if (request.method === "GET" && url.pathname === "/api/stats") {
      return await handleStats(env, allowOrigin, deps);
    }
    if (request.method === "POST" && url.pathname === "/api/flavors") {
      return await handleFlavors(request, env, allowOrigin);
    }
    if (request.method === "POST" && url.pathname === "/api/session") {
      return await handleSession(request, env, allowOrigin, deps);
    }
    if (request.method === "POST" && url.pathname === "/api/craft") {
      return await handleCraft(request, env, allowOrigin, deps);
    }
    if (request.method === "POST" && url.pathname === "/api/admin/verify") {
      return await handleAdminVerify(request, env, allowOrigin, deps);
    }
    if (request.method === "POST" && url.pathname === "/api/admin/monitor") {
      return await handleAdminMonitor(request, env, allowOrigin, deps);
    }
    if (request.method === "POST" && url.pathname === "/api/admin/report") {
      return await handleAdminReport(request, env, allowOrigin, deps);
    }
    if (request.method === "POST" && url.pathname === "/api/admin/config") {
      return await handleAdminConfig(request, env, allowOrigin, deps);
    }
    if (request.method === "POST" && url.pathname === "/api/admin/char") {
      return await handleAdminChar(request, env, allowOrigin);
    }
    if (request.method === "POST" && url.pathname === "/api/admin/flavor") {
      return await handleAdminFlavor(request, env, allowOrigin, deps);
    }
    if (request.method === "POST" && url.pathname === "/api/admin/lookup") {
      return await handleAdminLookup(request, env, allowOrigin);
    }
    if (request.method === "POST" && url.pathname === "/api/admin/reroll") {
      return await handleAdminReroll(request, env, allowOrigin, deps);
    }
    if (request.method === "POST" && url.pathname === "/api/admin/reverse-reroll") {
      return await handleAdminReverseReroll(request, env, allowOrigin, deps);
    }
    if (request.method === "POST" && url.pathname === "/api/admin/draft") {
      return await handleAdminDraft(request, env, allowOrigin, deps);
    }
    if (request.method === "POST" && url.pathname === "/api/admin/override") {
      return await handleAdminOverride(request, env, allowOrigin, deps);
    }

    return errorResponse("接口路径不存在。", "INVALID_REQUEST", 404, allowOrigin);
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err ?? "");
    console.error("[worker] unhandled request error:", rawMsg);
    if (/quota|limit|exceeded|rows\s*read|5000000|storage\s*limit/i.test(rawMsg)) {
      return errorResponse(
        "数据库读取额度暂时耗尽，请稍后再试或通知作者。",
        "UPSTREAM_ERROR",
        503,
        allowOrigin
      );
    }
    if (/D1_|SQLITE|database/i.test(rawMsg)) {
      return errorResponse(
        "数据库服务暂时异常，请稍后重试。",
        "UPSTREAM_ERROR",
        503,
        allowOrigin
      );
    }
    return errorResponse("服务端处理异常，请稍后重试。", "UPSTREAM_ERROR", 500, allowOrigin);
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    return handleWorkerRequest(request, env, { enableMemoryCache: true });
  },
};
