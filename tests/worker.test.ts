import type { D1Database } from "@cloudflare/workers-types";
import { describe, expect, it, vi } from "vitest";
import type {
  AdminCharInfoResponse,
  AdminDraftResponse,
  AdminFlavorUpdateResponse,
  AdminLookupResponse,
  AdminMonitorResponse,
  AdminOverrideResponse,
  AdminReportResponse,
  AdminRerollResponse,
  AdminReverseRerollResponse,
  AdminRuntimeConfigResponse,
  AdminVerifyResponse,
  CraftResponse,
  FlavorsResponse,
  SessionResponse,
  StatsResponse,
} from "../shared/protocol";
import { handleWorkerRequest, resetWorkerRuntimeCache, type Env } from "../worker/src/index";

/**
 * Lightweight deterministic in-memory D1 mock implementing the exact SQL statements
 * used by worker/src/index.ts so full end-to-end Worker logic runs fast in Vitest.
 */
function createMockD1() {
  const recipes = new Map<
    string,
    {
      pair_key: string;
      char_a: string;
      char_b: string;
      result_char: string | null;
      reason: string;
      model: string;
      created_at: number;
    }
  >();
  const discovered = new Map<
    string,
    { char: string; first_pair_key: string | null; flavor: string; discovered_at: number }
  >([
    ["金", { char: "金", first_pair_key: null, flavor: "藏于山川，百炼成器", discovered_at: 0 }],
    ["木", { char: "木", first_pair_key: null, flavor: "根入厚土，枝向长风", discovered_at: 0 }],
    ["水", { char: "水", first_pair_key: null, flavor: "至柔无形，润物不争", discovered_at: 0 }],
    ["火", { char: "火", first_pair_key: null, flavor: "薪尽而传，照夜化形", discovered_at: 0 }],
    ["土", { char: "土", first_pair_key: null, flavor: "厚德载物，万物所归", discovered_at: 0 }],
  ]);
  const dailyUsage = new Map<string, { day: string; llm_calls: number; updated_at: number }>();
  const ipLimits = new Map<string, { ip_hash: string; window_start: number; miss_count: number }>();
  const presetRecipes = new Map<
    string,
    {
      pair_key: string;
      char_a: string;
      char_b: string;
      result_char: string;
      reason: string;
      source: string;
    }
  >();
  const presetFlavors = new Map<string, { char: string; flavor: string; updated_at: number }>();
  let runtimeConfigRow: {
    daily_llm_cap: number | null;
    ip_rate_limit_max: number | null;
    updated_at: number;
  } | null = null;
  let globalCounters: {
    total_discovered: number;
    total_recipes: number;
    total_null_recipes: number;
    total_presets: number;
    total_preset_flavors: number;
    l1_discovered: number;
    l2_discovered: number;
    l3_discovered: number;
    updated_at: number;
  } | null = null;
  const sqlLog: string[] = [];

  const enableCounters = () => {
    let nullCount = 0;
    for (const r of recipes.values()) {
      if (r.result_char === null) nullCount += 1;
    }
    globalCounters = {
      total_discovered: discovered.size,
      total_recipes: recipes.size,
      total_null_recipes: nullCount,
      total_presets: presetRecipes.size,
      total_preset_flavors: presetFlavors.size,
      l1_discovered: -1,
      l2_discovered: 0,
      l3_discovered: 0,
      updated_at: 0,
    };
  };

  const db = {
    recipes,
    presetRecipes,
    presetFlavors,
    discovered,
    dailyUsage,
    ipLimits,
    sqlLog,
    enableCounters,
    prepare(sql: string) {
      sqlLog.push(sql);
      let bound: unknown[] = [];
      const stmt = {
        bind(...args: unknown[]) {
          bound = args;
          return stmt;
        },
        async first<T>() {
          if (sql.includes("FROM runtime_config WHERE id = 1")) {
            return (runtimeConfigRow ? { ...runtimeConfigRow } : null) as T;
          }
          if (sql.includes("FROM global_counters WHERE id = 1")) {
            if (!globalCounters) {
              throw new Error("no such table: global_counters");
            }
            return { ...globalCounters } as T;
          }
          if (sql.trim() === "SELECT 1 AS ok") {
            return { ok: 1 } as T;
          }
          if (sql.includes("COUNT(*) AS cnt FROM discovered_chars WHERE char IN")) {
            const [a, b] = bound as [string, string];
            const set = new Set([a, b]);
            let cnt = 0;
            for (const ch of set) {
              if (discovered.has(ch)) cnt += 1;
            }
            return { cnt } as T;
          }
          if (sql.includes("COUNT(*) AS cnt FROM discovered_chars WHERE discovered_at >=")) {
            const threshold = Number(bound[0]);
            let cnt = 0;
            for (const row of discovered.values()) {
              if (row.discovered_at >= threshold) cnt += 1;
            }
            return { cnt } as T;
          }
          if (sql.includes("COUNT(*) AS cnt FROM discovered_chars")) {
            return { cnt: discovered.size } as T;
          }
          if (sql.includes("COUNT(*) AS cnt FROM recipes WHERE result_char IS NULL")) {
            let cnt = 0;
            for (const row of recipes.values()) {
              if (row.result_char === null) cnt += 1;
            }
            return { cnt } as T;
          }
          if (sql.includes("COUNT(*) AS cnt FROM recipes WHERE created_at >=")) {
            const threshold = Number(bound[0]);
            let cnt = 0;
            for (const row of recipes.values()) {
              if (row.created_at >= threshold) cnt += 1;
            }
            return { cnt } as T;
          }
          if (sql.includes("COUNT(*) AS cnt FROM recipes")) {
            return { cnt: recipes.size } as T;
          }
          if (sql.includes("COUNT(*) AS cnt FROM preset_recipes")) {
            return { cnt: presetRecipes.size } as T;
          }
          if (sql.includes("COUNT(*) AS cnt FROM preset_flavors")) {
            return { cnt: presetFlavors.size } as T;
          }
          if (sql.includes("FROM daily_usage WHERE day = ?")) {
            const row = dailyUsage.get(String(bound[0]));
            return (row ? { llm_calls: row.llm_calls } : null) as T;
          }
          if (sql.includes("SELECT flavor FROM preset_flavors WHERE char = ?")) {
            const row = presetFlavors.get(String(bound[0]));
            return (row ? { flavor: row.flavor } : null) as T;
          }
          if (sql.includes("SELECT flavor FROM discovered_chars WHERE char = ?")) {
            const row = discovered.get(String(bound[0]));
            return (row ? { flavor: row.flavor } : null) as T;
          }
          if (sql.includes("SELECT char, first_pair_key, flavor, discovered_at FROM discovered_chars WHERE char = ?")) {
            const row = discovered.get(String(bound[0]));
            return (row ?? null) as T;
          }
          if (sql.includes("FROM recipes WHERE pair_key = ?")) {
            const row = recipes.get(String(bound[0]));
            return (row ?? null) as T;
          }
          if (sql.includes("FROM preset_recipes WHERE pair_key = ?")) {
            const row = presetRecipes.get(String(bound[0]));
            return (row ?? null) as T;
          }
          if (sql.includes("FROM ip_rate_limits WHERE ip_hash = ?")) {
            const row = ipLimits.get(String(bound[0]));
            return (row ?? null) as T;
          }
          throw new Error(`Unhandled mock D1 first SQL: ${sql}`);
        },
        async all<T>() {
          if (sql.trim() === "SELECT char FROM discovered_chars") {
            const rows = Array.from(discovered.keys()).map((char) => ({ char }));
            return { results: rows as unknown as T[] };
          }
          if (sql.includes("FROM discovered_chars d LEFT JOIN recipes r")) {
            const limit = Number(bound[0] ?? 50);
            const rows = Array.from(discovered.values())
              .filter((d) => d.discovered_at > 0)
              .sort((a, b) => b.discovered_at - a.discovered_at)
              .slice(0, limit)
              .map((d) => {
                const rec = d.first_pair_key ? recipes.get(d.first_pair_key) : undefined;
                return {
                  char: d.char,
                  first_pair_key: d.first_pair_key,
                  flavor: d.flavor,
                  discovered_at: d.discovered_at,
                  reason: rec?.reason ?? null,
                  model: rec?.model ?? null,
                };
              });
            return { results: rows as unknown as T[] };
          }
          if (sql.includes("FROM recipes ORDER BY created_at DESC LIMIT 30")) {
            const rows = Array.from(recipes.values())
              .sort((a, b) => b.created_at - a.created_at)
              .slice(0, 30);
            return { results: rows as unknown as T[] };
          }
          if (sql.includes("FROM daily_usage ORDER BY day DESC LIMIT 7")) {
            const rows = Array.from(dailyUsage.values())
              .sort((a, b) => b.day.localeCompare(a.day))
              .slice(0, 7);
            return { results: rows as unknown as T[] };
          }
          if (sql.includes("SELECT char, flavor FROM discovered_chars WHERE char IN")) {
            const rows = (bound as string[])
              .map((ch) => discovered.get(ch))
              .filter((r): r is NonNullable<typeof r> => Boolean(r))
              .map((r) => ({ char: r.char, flavor: r.flavor }));
            return { results: rows as unknown as T[] };
          }
          if (sql.includes("FROM recipes WHERE result_char IS NOT NULL")) {
            const rows = Array.from(recipes.values()).filter((r) => r.result_char !== null);
            return { results: rows as unknown as T[] };
          }
          if (sql.trim() === "SELECT pair_key, char_a, char_b, result_char, model FROM recipes") {
            const rows = Array.from(recipes.values());
            return { results: rows as unknown as T[] };
          }
          if (sql.trim() === "SELECT pair_key FROM recipes") {
            const rows = Array.from(recipes.keys()).map((pair_key) => ({ pair_key }));
            return { results: rows as unknown as T[] };
          }
          if (sql.includes("FROM preset_recipes")) {
            const rows = Array.from(presetRecipes.values());
            return { results: rows as unknown as T[] };
          }
          throw new Error(`Unhandled mock D1 all SQL: ${sql}`);
        },
        async run() {
          if (sql.startsWith("INSERT INTO ip_rate_limits")) {
            const [ipHash, windowStart] = bound as [string, number];
            ipLimits.set(ipHash, { ip_hash: ipHash, window_start: windowStart, miss_count: 1 });
            return { meta: { changes: 1 } };
          }
          if (sql.startsWith("UPDATE ip_rate_limits")) {
            const [ipHash] = bound as [string];
            const row = ipLimits.get(ipHash);
            if (row) row.miss_count += 1;
            return { meta: { changes: row ? 1 : 0 } };
          }
          if (sql.startsWith("INSERT OR IGNORE INTO daily_usage")) {
            const [day, updatedAt] = bound as [string, number];
            if (!dailyUsage.has(day)) {
              dailyUsage.set(day, { day, llm_calls: 0, updated_at: updatedAt });
              return { meta: { changes: 1 } };
            }
            return { meta: { changes: 0 } };
          }
          if (sql.startsWith("UPDATE daily_usage SET llm_calls = llm_calls + 1")) {
            const [updatedAt, day, cap] = bound as [number, string, number];
            const row = dailyUsage.get(day);
            if (row && row.llm_calls < cap) {
              row.llm_calls += 1;
              row.updated_at = updatedAt;
              return { meta: { changes: 1 } };
            }
            return { meta: { changes: 0 } };
          }
          if (sql.startsWith("INSERT INTO recipes")) {
            const [pair_key, char_a, char_b, result_char, reason, created_at] = bound as [
              string,
              string,
              string,
              string | null,
              string,
              number,
            ];
            recipes.set(pair_key, {
              pair_key,
              char_a,
              char_b,
              result_char,
              reason,
              model: "admin",
              created_at,
            });
            return { meta: { changes: 1 } };
          }
          if (sql.startsWith("INSERT INTO preset_recipes")) {
            const [pair_key, char_a, char_b, result_char, reason] = bound as [
              string,
              string,
              string,
              string,
              string,
            ];
            presetRecipes.set(pair_key, {
              pair_key,
              char_a,
              char_b,
              result_char,
              reason,
              source: "admin",
            });
            return { meta: { changes: 1 } };
          }
          if (sql.startsWith("DELETE FROM recipes WHERE pair_key = ?")) {
            const deleted = recipes.delete(String(bound[0]));
            return { meta: { changes: deleted ? 1 : 0 } };
          }
          if (sql.startsWith("DELETE FROM preset_recipes WHERE pair_key = ?")) {
            const deleted = presetRecipes.delete(String(bound[0]));
            return { meta: { changes: deleted ? 1 : 0 } };
          }
          if (sql.startsWith("CREATE TABLE IF NOT EXISTS runtime_config")) {
            return { meta: { changes: 0 } };
          }
          if (sql.startsWith("INSERT INTO runtime_config")) {
            const [daily_llm_cap, ip_rate_limit_max, updated_at] = bound as [
              number | null,
              number | null,
              number,
            ];
            runtimeConfigRow = { daily_llm_cap, ip_rate_limit_max, updated_at };
            return { meta: { changes: 1 } };
          }
          if (sql.startsWith("CREATE TABLE IF NOT EXISTS preset_flavors")) {
            return { meta: { changes: 0 } };
          }
          if (sql.startsWith("INSERT INTO preset_flavors")) {
            const [char, flavor, updated_at] = bound as [string, string, number];
            presetFlavors.set(char, { char, flavor, updated_at });
            return { meta: { changes: 1 } };
          }
          if (sql.startsWith("DELETE FROM preset_flavors WHERE char = ?")) {
            const deleted = presetFlavors.delete(String(bound[0]));
            return { meta: { changes: deleted ? 1 : 0 } };
          }
          if (sql.startsWith("INSERT OR IGNORE INTO recipes")) {
            const [pair_key, char_a, char_b, result_char, reason, model, created_at] = bound as [
              string,
              string,
              string,
              string | null,
              string,
              string,
              number,
            ];
            if (recipes.has(pair_key)) {
              return { meta: { changes: 0 } };
            }
            recipes.set(pair_key, { pair_key, char_a, char_b, result_char, reason, model, created_at });
            return { meta: { changes: 1 } };
          }
          if (sql.startsWith("INSERT OR IGNORE INTO discovered_chars")) {
            const [char, first_pair_key, discovered_at] = bound as [string, string, number];
            if (discovered.has(char)) {
              return { meta: { changes: 0 } };
            }
            discovered.set(char, { char, first_pair_key, flavor: "", discovered_at });
            return { meta: { changes: 1 } };
          }
          if (sql.startsWith("UPDATE discovered_chars SET flavor = ? WHERE char = ?")) {
            const [flavor, char] = bound as [string, string];
            const row = discovered.get(char);
            if (row) row.flavor = flavor;
            return { meta: { changes: row ? 1 : 0 } };
          }
          if (sql.includes("UPDATE global_counters SET total_discovered = ?, l1_discovered = ?")) {
            if (!globalCounters) {
              throw new Error("no such table: global_counters");
            }
            const [total, l1, l2, l3, updatedAt] = bound as [number, number, number, number, number];
            globalCounters.total_discovered = total;
            globalCounters.l1_discovered = l1;
            globalCounters.l2_discovered = l2;
            globalCounters.l3_discovered = l3;
            globalCounters.updated_at = updatedAt;
            return { meta: { changes: 1 } };
          }
          if (sql.startsWith("UPDATE global_counters SET")) {
            if (!globalCounters) {
              throw new Error("no such table: global_counters");
            }
            const [dDisc, dRec, dNull, dPresets, dPFlavors, dL1, dL2, dL3, updatedAt] = bound as [
              number,
              number,
              number,
              number,
              number,
              number,
              number,
              number,
              number,
            ];
            globalCounters.total_discovered = Math.max(0, globalCounters.total_discovered + dDisc);
            globalCounters.total_recipes = Math.max(0, globalCounters.total_recipes + dRec);
            globalCounters.total_null_recipes = Math.max(0, globalCounters.total_null_recipes + dNull);
            globalCounters.total_presets = Math.max(0, globalCounters.total_presets + dPresets);
            globalCounters.total_preset_flavors = Math.max(0, globalCounters.total_preset_flavors + dPFlavors);
            if (globalCounters.l1_discovered >= 0) {
              globalCounters.l1_discovered = Math.max(0, globalCounters.l1_discovered + dL1);
              globalCounters.l2_discovered = Math.max(0, globalCounters.l2_discovered + dL2);
              globalCounters.l3_discovered = Math.max(0, globalCounters.l3_discovered + dL3);
            }
            globalCounters.updated_at = updatedAt;
            return { meta: { changes: 1 } };
          }
          throw new Error(`Unhandled mock D1 run SQL: ${sql}`);
        },
      };
      return stmt;
    },
  };

  return db as unknown as D1Database & {
    recipes: typeof recipes;
    presetRecipes: typeof presetRecipes;
    presetFlavors: typeof presetFlavors;
    discovered: typeof discovered;
    dailyUsage: typeof dailyUsage;
    ipLimits: typeof ipLimits;
    sqlLog: string[];
    enableCounters: () => void;
  };
}

function makeEnv(db: D1Database, overrides: Partial<Env> = {}): Env {
  return {
    DB: db,
    DEEPSEEK_API_KEY: "test-key",
    SESSION_SECRET: "test-secret-32-bytes-minimum-value",
    ALLOWED_ORIGINS: "https://dveissre.github.io",
    DAILY_LLM_CAP: "10",
    IP_RATE_LIMIT_MAX: "5",
    IP_RATE_LIMIT_WINDOW_SEC: "60",
    ALLOW_DEV_BYPASS_TURNSTILE: "true",
    ...overrides,
  };
}

async function getSessionToken(env: Env): Promise<string> {
  const res = await handleWorkerRequest(
    new Request("https://api.example.com/api/session", {
      method: "POST",
      headers: {
        Origin: "https://dveissre.github.io",
        "Content-Type": "application/json",
      },
      body: "{}",
    }),
    env
  );
  expect(res.status).toBe(200);
  const data = (await res.json()) as SessionResponse;
  return data.token;
}

describe("Worker API integration", () => {
  it("serves stats, enforces auth & unlocked-char boundary, caches symmetrically, and assigns First Discovery + flavor once", async () => {
    const db = createMockD1();
    const env = makeEnv(db);
    const token = await getSessionToken(env);

    // 1. Stats
    const statsRes = await handleWorkerRequest(
      new Request("https://api.example.com/api/stats", {
        headers: { Origin: "https://dveissre.github.io" },
      }),
      env
    );
    const stats = (await statsRes.json()) as StatsResponse;
    expect(stats.totalDiscovered).toBe(5);
    expect(stats.dailyCapReached).toBe(false);

    // 2. Reject locked char
    const lockedRes = await handleWorkerRequest(
      new Request("https://api.example.com/api/craft", {
        method: "POST",
        headers: {
          Origin: "https://dveissre.github.io",
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ a: "水", b: "龙" }),
      }),
      env
    );
    expect(lockedRes.status).toBe(400);
    expect((await lockedRes.json()).code).toBe("CHAR_NOT_UNLOCKED");

    // 3. First craft (cache miss -> synthesize + first discovery + flavor)
    const synthesize = vi.fn().mockResolvedValue({
      ok: true as const,
      synthesis: { result: "沸", reason: "水受火加热至翻滚沸腾", alternatives: [] },
      rawContent: "{}",
      usage: { promptTokens: 100, completionTokens: 50, cacheHitTokens: 0 },
    });
    const generateFlavor = vi.fn().mockResolvedValue("水火相激，滚涌不息");

    const craft1 = await handleWorkerRequest(
      new Request("https://api.example.com/api/craft", {
        method: "POST",
        headers: {
          Origin: "https://dveissre.github.io",
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ a: "火", b: "水" }),
      }),
      env,
      { synthesize, generateFlavor }
    );
    expect(craft1.status).toBe(200);
    const body1 = (await craft1.json()) as CraftResponse;
    expect(body1.result).toBe("沸");
    expect(body1.flavor).toBe("水火相激，滚涌不息");
    expect(body1.cached).toBe(false);
    expect(body1.isFirstDiscovery).toBe(true);
    expect(body1.totalDiscovered).toBe(6);
    expect(synthesize).toHaveBeenCalledTimes(1);
    expect(generateFlavor).toHaveBeenCalledTimes(1);

    // 4. Reverse order (水 + 火) hits cache: zero LLM calls, keeps stored flavor
    const craft2 = await handleWorkerRequest(
      new Request("https://api.example.com/api/craft", {
        method: "POST",
        headers: {
          Origin: "https://dveissre.github.io",
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ a: "水", b: "火" }),
      }),
      env,
      { synthesize, generateFlavor }
    );
    const body2 = (await craft2.json()) as CraftResponse;
    expect(body2.cached).toBe(true);
    expect(body2.isFirstDiscovery).toBe(false);
    expect(body2.result).toBe("沸");
    expect(body2.flavor).toBe("水火相激，滚涌不息");
    expect(synthesize).toHaveBeenCalledTimes(1);
    expect(generateFlavor).toHaveBeenCalledTimes(1);
  });

  it("enforces global daily cap and IP rate limit only on cache misses while keeping cached recipes playable", async () => {
    const db = createMockD1();
    const env = makeEnv(db, { DAILY_LLM_CAP: "1", IP_RATE_LIMIT_MAX: "5" });
    const token = await getSessionToken(env);

    const synthesize = vi.fn().mockResolvedValue({
      ok: true as const,
      synthesis: { result: "泥", reason: "水土搅合成泥", alternatives: [] },
      rawContent: "{}",
      usage: { promptTokens: 100, completionTokens: 50, cacheHitTokens: 0 },
    });
    const generateFlavor = vi.fn().mockResolvedValue("水土相和，可塑万形");

    // Uses the 1 daily LLM slot
    const okRes = await handleWorkerRequest(
      new Request("https://api.example.com/api/craft", {
        method: "POST",
        headers: {
          Origin: "https://dveissre.github.io",
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ a: "土", b: "水" }),
      }),
      env,
      { synthesize, generateFlavor }
    );
    expect(okRes.status).toBe(200);

    // Uncached pair hits daily cap -> 503
    const capRes = await handleWorkerRequest(
      new Request("https://api.example.com/api/craft", {
        method: "POST",
        headers: {
          Origin: "https://dveissre.github.io",
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ a: "木", b: "火" }),
      }),
      env,
      { synthesize, generateFlavor }
    );
    expect(capRes.status).toBe(503);
    expect((await capRes.json()).code).toBe("DAILY_CAP_REACHED");

    // Already-cached pair STILL works -> 200
    const cachedRes = await handleWorkerRequest(
      new Request("https://api.example.com/api/craft", {
        method: "POST",
        headers: {
          Origin: "https://dveissre.github.io",
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ a: "水", b: "土" }),
      }),
      env,
      { synthesize, generateFlavor }
    );
    expect(cachedRes.status).toBe(200);
    expect(((await cachedRes.json()) as CraftResponse).cached).toBe(true);
  });

  it("never caches transient 502 upstream errors", async () => {
    const db = createMockD1();
    const env = makeEnv(db);
    const token = await getSessionToken(env);

    const failingSynthesize = vi.fn().mockResolvedValue({
      ok: false as const,
      status: 502,
      detail: "上游超时",
    });

    const errRes = await handleWorkerRequest(
      new Request("https://api.example.com/api/craft", {
        method: "POST",
        headers: {
          Origin: "https://dveissre.github.io",
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ a: "木", b: "木" }),
      }),
      env,
      { synthesize: failingSynthesize }
    );
    expect(errRes.status).toBe(502);
    expect(db.recipes.size).toBe(0);
  });

  it("checks D1 via /api/health and enforces Turnstile in production mode", async () => {
    const db = createMockD1();
    const prodEnv = makeEnv(db, {
      ALLOW_DEV_BYPASS_TURNSTILE: "false",
      TURNSTILE_SECRET_KEY: "real-secret",
    });

    const healthRes = await handleWorkerRequest(
      new Request("https://api.example.com/api/health", {
        headers: { Origin: "https://dveissre.github.io" },
      }),
      prodEnv
    );
    expect(healthRes.status).toBe(200);
    expect(await healthRes.json()).toEqual({ ok: true, db: "connected" });

    // Missing token -> 403
    const missingRes = await handleWorkerRequest(
      new Request("https://api.example.com/api/session", {
        method: "POST",
        headers: {
          Origin: "https://dveissre.github.io",
          "Content-Type": "application/json",
        },
        body: "{}",
      }),
      prodEnv
    );
    expect(missingRes.status).toBe(403);
    expect((await missingRes.json()).code).toBe("TURNSTILE_FAILED");

    // Rejected Turnstile -> 403
    const badRes = await handleWorkerRequest(
      new Request("https://api.example.com/api/session", {
        method: "POST",
        headers: {
          Origin: "https://dveissre.github.io",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ turnstileToken: "bad-tok" }),
      }),
      prodEnv,
      { verifyTurnstile: vi.fn().mockResolvedValue(false) }
    );
    expect(badRes.status).toBe(403);

    // Valid Turnstile -> 200 session token
    const goodRes = await handleWorkerRequest(
      new Request("https://api.example.com/api/session", {
        method: "POST",
        headers: {
          Origin: "https://dveissre.github.io",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ turnstileToken: "good-tok" }),
      }),
      prodEnv,
      { verifyTurnstile: vi.fn().mockResolvedValue(true) }
    );
    expect(goodRes.status).toBe(200);
    const session = (await goodRes.json()) as SessionResponse;
    expect(session.token).toContain(".");
  });

  it("protects /api/admin/* with ADMIN_SECRET and supports lookup, reroll, draft, override, and delete", async () => {
    const db = createMockD1();
    const env = makeEnv(db, { ADMIN_SECRET: "super-admin-pass" });

    // Unauthorized without header
    const unauth = await handleWorkerRequest(
      new Request("https://api.example.com/api/admin/lookup", {
        method: "POST",
        headers: { Origin: "https://dveissre.github.io", "Content-Type": "application/json" },
        body: JSON.stringify({ a: "水", b: "火" }),
      }),
      env
    );
    expect(unauth.status).toBe(401);

    const adminHeaders = {
      Origin: "https://dveissre.github.io",
      "Content-Type": "application/json",
      "X-Admin-Key": "super-admin-pass",
    };

    // Reroll returns ranked candidates
    const rerollRes = await handleWorkerRequest(
      new Request("https://api.example.com/api/admin/reroll", {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({ a: "水", b: "火" }),
      }),
      env,
      {
        synthesize: vi.fn().mockResolvedValue({
          ok: true as const,
          synthesis: {
            result: "汽",
            reason: "水遇烈火受热蒸发成水汽",
            alternatives: [{ char: "沸", reason: "水受火煮沸腾" }],
          },
          rawContent: "{}",
          usage: { promptTokens: 50, completionTokens: 30, cacheHitTokens: 0 },
        }),
      }
    );
    expect(rerollRes.status).toBe(200);
    const reroll = (await rerollRes.json()) as AdminRerollResponse;
    expect(reroll.candidates.map((c) => c.char)).toEqual(["汽", "沸"]);
    expect(reroll.candidates[1].rank).toBe(2);

    // Draft reason & 4-char flavor for custom char
    const draftRes = await handleWorkerRequest(
      new Request("https://api.example.com/api/admin/draft", {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({ a: "水", b: "火", result: "蒸" }),
      }),
      env,
      {
        generateReason: vi.fn().mockResolvedValue("水受火热升腾成蒸气"),
        generateFlavor: vi.fn().mockResolvedValue("云蒸霞蔚"),
      }
    );
    expect(draftRes.status).toBe(200);
    const draft = (await draftRes.json()) as AdminDraftResponse;
    expect(draft.reason).toBe("水受火热升腾成蒸气");
    expect(draft.flavor).toBe("云蒸霞蔚");

    // Override writes into hidden preset_recipes without prematurely unlocking discovered_chars
    const overrideRes = await handleWorkerRequest(
      new Request("https://api.example.com/api/admin/override", {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({
          a: "火",
          b: "水",
          result: "蒸",
          reason: "水受火热升腾成蒸气",
          flavor: "云蒸霞蔚",
        }),
      }),
      env
    );
    expect(overrideRes.status).toBe(200);
    const overridden = (await overrideRes.json()) as AdminOverrideResponse;
    expect(overridden.result).toBe("蒸");
    expect(overridden.hidden).toBe(true);
    expect(overridden.totalDiscovered).toBe(5);
    expect(db.discovered.has("蒸")).toBe(false);
    expect(db.recipes.has("水|火")).toBe(false);
    expect(db.presetRecipes.get("水|火")?.result_char).toBe("蒸");
    expect(db.presetRecipes.get("水|火")?.source).toBe("admin");

    // Lookup reflects hidden admin override
    const lookupRes = await handleWorkerRequest(
      new Request("https://api.example.com/api/admin/lookup", {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({ a: "水", b: "火" }),
      }),
      env
    );
    const lookup = (await lookupRes.json()) as AdminLookupResponse;
    expect(lookup.exists).toBe(true);
    expect(lookup.result).toBe("蒸");
    expect(lookup.model).toBe("preset:admin");

    // First real player crafting 水+火 promotes hidden admin recipe and receives genuine First Discovery (始制)
    const playerToken = await getSessionToken(env);
    const craftRes = await handleWorkerRequest(
      new Request("https://api.example.com/api/craft", {
        method: "POST",
        headers: {
          Origin: "https://dveissre.github.io",
          "Content-Type": "application/json",
          Authorization: `Bearer ${playerToken}`,
        },
        body: JSON.stringify({ a: "水", b: "火" }),
      }),
      env,
      { generateFlavor: vi.fn(async () => "云蒸霞蔚") }
    );
    const crafted = (await craftRes.json()) as CraftResponse;
    expect(crafted.result).toBe("蒸");
    expect(crafted.isFirstDiscovery).toBe(true);
    expect(crafted.flavor).toBe("云蒸霞蔚");
    expect(db.discovered.has("蒸")).toBe(true);

    // Delete recipe removes both recipes and preset_recipes cleanly
    const delRes = await handleWorkerRequest(
      new Request("https://api.example.com/api/admin/override", {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({ a: "水", b: "火", result: null, reason: "", deleteRecipe: true }),
      }),
      env
    );
    expect(delRes.status).toBe(200);
    expect(db.recipes.size).toBe(0);
    expect(db.presetRecipes.size).toBe(0);
  });

  it("promotes hidden preset_recipes on first craft, awards First Discovery + flavor, and skips LLM synthesis quota", async () => {
    const db = createMockD1();
    db.presetRecipes.set("木|火", {
      pair_key: "木|火",
      char_a: "木",
      char_b: "火",
      result_char: "炭",
      reason: "木柴经烈火焖烧而成黑炭",
      source: "stage4_l1",
    });

    const env = makeEnv(db, { DAILY_LLM_CAP: "0" }); // Even when daily LLM cap is 0!
    const token = await getSessionToken(env);
    const synthesize = vi.fn();
    const generateFlavor = vi.fn().mockResolvedValue("薪火余温");

    // Stats before craft: preset_recipes is hidden (still only 5 starters discovered, 0 recipes)
    const statsBefore = (await (
      await handleWorkerRequest(
        new Request("https://api.example.com/api/stats", {
          headers: { Origin: "https://dveissre.github.io" },
        }),
        env
      )
    ).json()) as StatsResponse;
    expect(statsBefore.totalDiscovered).toBe(5);
    expect(statsBefore.totalRecipes).toBe(0);

    // First player triggers 木+火 -> hits hidden preset_recipes, earns real 始制!
    const firstRes = await handleWorkerRequest(
      new Request("https://api.example.com/api/craft", {
        method: "POST",
        headers: {
          Origin: "https://dveissre.github.io",
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ a: "火", b: "木" }),
      }),
      env,
      { synthesize, generateFlavor }
    );
    expect(firstRes.status).toBe(200);
    const first = (await firstRes.json()) as CraftResponse;
    expect(first.result).toBe("炭");
    expect(first.reason).toBe("木柴经烈火焖烧而成黑炭");
    expect(first.isFirstDiscovery).toBe(true);
    expect(first.cached).toBe(false);
    expect(first.flavor).toBe("薪火余温");
    expect(first.totalDiscovered).toBe(6);
    expect(synthesize).not.toHaveBeenCalled();
    expect(generateFlavor).toHaveBeenCalledTimes(1);
    expect(db.recipes.get("木|火")?.model).toBe("preset:stage4_l1");
    expect(db.dailyUsage.size).toBe(0);
    expect(db.ipLimits.size).toBe(0);

    // Second player triggers 木+火 -> now hits recipes cache directly
    const secondRes = await handleWorkerRequest(
      new Request("https://api.example.com/api/craft", {
        method: "POST",
        headers: {
          Origin: "https://dveissre.github.io",
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ a: "木", b: "火" }),
      }),
      env,
      { synthesize, generateFlavor }
    );
    const second = (await secondRes.json()) as CraftResponse;
    expect(second.cached).toBe(true);
    expect(second.isFirstDiscovery).toBe(false);
    expect(second.flavor).toBe("薪火余温");
    expect(generateFlavor).toHaveBeenCalledTimes(1);
  });

  it("prioritizes live recipes over preset_recipes and allows admin lookup/delete of presets", async () => {
    const db = createMockD1();
    db.presetRecipes.set("水|火", {
      pair_key: "水|火",
      char_a: "水",
      char_b: "火",
      result_char: "蒸",
      reason: "预设结果",
      source: "stage4_l1",
    });

    const env = makeEnv(db, { ADMIN_SECRET: "adm-secret" });
    const adminHeaders = {
      Origin: "https://dveissre.github.io",
      "Content-Type": "application/json",
      "X-Admin-Key": "adm-secret",
    };

    // Admin lookup sees undiscovered preset recipe
    const preLookup = (await (
      await handleWorkerRequest(
        new Request("https://api.example.com/api/admin/lookup", {
          method: "POST",
          headers: adminHeaders,
          body: JSON.stringify({ a: "水", b: "火" }),
        }),
        env
      )
    ).json()) as AdminLookupResponse;
    expect(preLookup.exists).toBe(true);
    expect(preLookup.result).toBe("蒸");
    expect(preLookup.model).toBe("preset:stage4_l1");

    // Existing live/override recipe always overrides preset_recipes
    db.recipes.set("水|火", {
      pair_key: "水|火",
      char_a: "水",
      char_b: "火",
      result_char: "汽",
      reason: "线上现存配方优先",
      model: "seed",
      created_at: 1,
    });
    const token = await getSessionToken(env);
    const craftRes = (await (
      await handleWorkerRequest(
        new Request("https://api.example.com/api/craft", {
          method: "POST",
          headers: {
            Origin: "https://dveissre.github.io",
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ a: "水", b: "火" }),
        }),
        env
      )
    ).json()) as CraftResponse;
    expect(craftRes.result).toBe("汽");
    expect(craftRes.cached).toBe(true);

    // Admin delete wipes both recipes and preset_recipes
    await handleWorkerRequest(
      new Request("https://api.example.com/api/admin/override", {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({ a: "水", b: "火", result: null, reason: "", deleteRecipe: true }),
      }),
      env
    );
    expect(db.recipes.has("水|火")).toBe(false);
    expect(db.presetRecipes.has("水|火")).toBe(false);
  });

  it("verifies admin passphrase and rejects invalid key on /api/admin/verify", async () => {
    const db = createMockD1();
    db.presetRecipes.set("木|火", {
      pair_key: "木|火",
      char_a: "木",
      char_b: "火",
      result_char: "炭",
      reason: "木烧成炭",
      source: "stage4_l1",
    });
    const env = makeEnv(db, { ADMIN_SECRET: "pass-123" });

    const badRes = await handleWorkerRequest(
      new Request("https://api.example.com/api/admin/verify", {
        method: "POST",
        headers: {
          Origin: "https://dveissre.github.io",
          "Content-Type": "application/json",
          "X-Admin-Key": "wrong-key",
        },
        body: "{}",
      }),
      env
    );
    expect(badRes.status).toBe(401);

    const okRes = await handleWorkerRequest(
      new Request("https://api.example.com/api/admin/verify", {
        method: "POST",
        headers: {
          Origin: "https://dveissre.github.io",
          "Content-Type": "application/json",
          "X-Admin-Key": "pass-123",
        },
        body: "{}",
      }),
      env
    );
    expect(okRes.status).toBe(200);
    const body = (await okRes.json()) as AdminVerifyResponse;
    expect(body.ok).toBe(true);
    expect(body.totalDiscovered).toBe(5);
    expect(body.totalRecipes).toBe(0);
    expect(body.totalPresets).toBe(1);
  });

  it("returns depth, flavor, synthesis tree, steps, and incoming/outgoing edges on /api/admin/char", async () => {
    const db = createMockD1();
    db.recipes.set("木|火", {
      pair_key: "木|火",
      char_a: "木",
      char_b: "火",
      result_char: "炭",
      reason: "木经火烧成炭",
      model: "seed",
      created_at: 1000,
    });
    db.discovered.set("炭", {
      char: "炭",
      first_pair_key: "木|火",
      flavor: "薪尽黑烬",
      discovered_at: 1000,
    });
    db.presetRecipes.set("水|炭", {
      pair_key: "水|炭",
      char_a: "水",
      char_b: "炭",
      result_char: "糖",
      reason: "碳水化合为糖",
      source: "stage4_l1",
    });
    db.presetRecipes.set("水|糖", {
      pair_key: "水|糖",
      char_a: "水",
      char_b: "糖",
      result_char: "甜",
      reason: "糖溶于水即甜",
      source: "stage4_l1",
    });
    db.presetRecipes.set("土|甜", {
      pair_key: "土|甜",
      char_a: "土",
      char_b: "甜",
      result_char: "甘",
      reason: "沃土甘甜",
      source: "stage4_l1",
    });

    const env = makeEnv(db, { ADMIN_SECRET: "adm-tree" });
    const adminHeaders = {
      Origin: "https://dveissre.github.io",
      "Content-Type": "application/json",
      "X-Admin-Key": "adm-tree",
    };

    // Starter char (D0)
    const wood = (await (
      await handleWorkerRequest(
        new Request("https://api.example.com/api/admin/char", {
          method: "POST",
          headers: adminHeaders,
          body: JSON.stringify({ char: "木" }),
        }),
        env
      )
    ).json()) as AdminCharInfoResponse;
    expect(wood.isStarter).toBe(true);
    expect(wood.depth).toBe(0);
    expect(wood.reachable).toBe(true);
    expect(wood.steps).toHaveLength(0);
    expect(wood.outgoingCount).toBe(1);

    // Multi-hop char across live + preset (D3)
    const sweet = (await (
      await handleWorkerRequest(
        new Request("https://api.example.com/api/admin/char", {
          method: "POST",
          headers: adminHeaders,
          body: JSON.stringify({ char: "甜" }),
        }),
        env
      )
    ).json()) as AdminCharInfoResponse;
    expect(sweet.char).toBe("甜");
    expect(sweet.level).toBe(1);
    expect(sweet.discovered).toBe(false);
    expect(sweet.reachable).toBe(true);
    expect(sweet.depth).toBe(3);
    expect(sweet.steps.map((s) => `${s.depth}:${s.result}`)).toEqual(["1:炭", "2:糖", "3:甜"]);
    expect(sweet.tree?.char).toBe("甜");
    expect(sweet.tree?.children?.map((c) => c.char).sort()).toEqual(["水", "糖"]);
    expect(sweet.incomingRecipes).toHaveLength(1);
    expect(sweet.outgoingCount).toBe(1);
    expect(sweet.outgoingSamples[0]?.result).toBe("甘");

    // Unreachable char
    const ice = (await (
      await handleWorkerRequest(
        new Request("https://api.example.com/api/admin/char", {
          method: "POST",
          headers: adminHeaders,
          body: JSON.stringify({ char: "冰" }),
        }),
        env
      )
    ).json()) as AdminCharInfoResponse;
    expect(ice.reachable).toBe(false);
    expect(ice.depth).toBeNull();
    expect(ice.tree).toBeNull();
    expect(ice.steps).toHaveLength(0);
  });

  it("updates flavor for discovered chars and previews AI flavor without polluting undiscovered chars", async () => {
    const db = createMockD1();
    const env = makeEnv(db, { ADMIN_SECRET: "adm-flav" });
    const adminHeaders = {
      Origin: "https://dveissre.github.io",
      "Content-Type": "application/json",
      "X-Admin-Key": "adm-flav",
    };

    // Update existing discovered char
    const updRes = await handleWorkerRequest(
      new Request("https://api.example.com/api/admin/flavor", {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({ char: "水", flavor: "上善若水" }),
      }),
      env
    );
    expect(updRes.status).toBe(200);
    const upd = (await updRes.json()) as AdminFlavorUpdateResponse;
    expect(upd.flavor).toBe("上善若水");
    expect(db.discovered.get("水")?.flavor).toBe("上善若水");

    // Manual pre-write on undiscovered char stores into hidden preset_flavors without unlocking discovered_chars
    const presetRes = await handleWorkerRequest(
      new Request("https://api.example.com/api/admin/flavor", {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({ char: "汽", flavor: "云起腾烟" }),
      }),
      env
    );
    expect(presetRes.status).toBe(200);
    const presetBody = (await presetRes.json()) as AdminFlavorUpdateResponse;
    expect(presetBody.flavor).toBe("云起腾烟");
    expect(presetBody.discovered).toBe(false);
    expect(presetBody.preset).toBe(true);
    expect(db.discovered.has("汽")).toBe(false);
    expect(db.presetFlavors.get("汽")?.flavor).toBe("云起腾烟");

    // Admin char lookup reflects pre-authored flavor with flavorIsPreset = true
    const infoRes = await handleWorkerRequest(
      new Request("https://api.example.com/api/admin/char", {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({ char: "汽" }),
      }),
      env
    );
    expect(infoRes.status).toBe(200);
    const infoBody = (await infoRes.json()) as AdminCharInfoResponse;
    expect(infoBody.discovered).toBe(false);
    expect(infoBody.flavor).toBe("云起腾烟");
    expect(infoBody.flavorIsPreset).toBe(true);

    // First real player crafts 水+火->汽: gets authentic First Discovery (始制) + preset flavor with ZERO flavor LLM call!
    db.presetRecipes.set("水|火", {
      pair_key: "水|火",
      char_a: "水",
      char_b: "火",
      result_char: "汽",
      reason: "水遇火化汽",
      source: "admin",
    });
    const sessionRes = await handleWorkerRequest(
      new Request("https://api.example.com/api/session", {
        method: "POST",
        headers: { Origin: "https://dveissre.github.io", "Content-Type": "application/json" },
        body: JSON.stringify({ turnstileToken: "ok" }),
      }),
      env,
      { verifyTurnstile: vi.fn(async () => true) }
    );
    const { token } = (await sessionRes.json()) as SessionResponse;
    const generateFlavorSpy = vi.fn(async () => "不应调用");
    const craftRes = await handleWorkerRequest(
      new Request("https://api.example.com/api/craft", {
        method: "POST",
        headers: {
          Origin: "https://dveissre.github.io",
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ a: "水", b: "火" }),
      }),
      env,
      { generateFlavor: generateFlavorSpy }
    );
    expect(craftRes.status).toBe(200);
    const craftBody = (await craftRes.json()) as CraftResponse;
    expect(craftBody.isFirstDiscovery).toBe(true);
    expect(craftBody.flavor).toBe("云起腾烟");
    expect(generateFlavorSpy).not.toHaveBeenCalled();
    expect(db.discovered.get("汽")?.flavor).toBe("云起腾烟");
    expect(db.presetFlavors.has("汽")).toBe(false);

    // AI regenerate on another undiscovered char also persists into preset_flavors without unlocking
    const aiRes = await handleWorkerRequest(
      new Request("https://api.example.com/api/admin/flavor", {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({ char: "人", regenerate: true }),
      }),
      env,
      { generateFlavor: vi.fn(async () => "天地灵长") }
    );
    expect(aiRes.status).toBe(200);
    const aiBody = (await aiRes.json()) as AdminFlavorUpdateResponse;
    expect(aiBody.flavor).toBe("天地灵长");
    expect(aiBody.discovered).toBe(false);
    expect(aiBody.preset).toBe(true);
    expect(db.discovered.has("人")).toBe(false);
    expect(db.presetFlavors.get("人")?.flavor).toBe("天地灵长");
  });

  it("reverse-rerolls a target char while strictly filtering occupied pairs and cyclic ingredients", async () => {
    const db = createMockD1();
    // Occupied live recipe
    db.recipes.set("水|火", {
      pair_key: "水|火",
      char_a: "水",
      char_b: "火",
      result_char: "汽",
      reason: "水遇烈火成汽",
      model: "seed",
      created_at: 1,
    });
    // Occupied null live cache
    db.recipes.set("土|火", {
      pair_key: "土|火",
      char_a: "土",
      char_b: "火",
      result_char: null,
      reason: "",
      model: "admin",
      created_at: 2,
    });
    // Occupied preset recipe: 汽 depends on 水|火, and 雾 depends on 汽 (so 雾 depends on 汽!)
    db.presetRecipes.set("木|火", {
      pair_key: "木|火",
      char_a: "木",
      char_b: "火",
      result_char: "炭",
      reason: "木烧成炭",
      source: "stage4_l1",
    });
    db.presetRecipes.set("汽|水", {
      pair_key: "汽|水",
      char_a: "汽",
      char_b: "水",
      result_char: "雾",
      reason: "水汽凝雾",
      source: "stage4_l1",
    });

    const env = makeEnv(db, { ADMIN_SECRET: "adm-rev" });
    const reverseSynthesize = vi.fn().mockResolvedValue({
      ok: true as const,
      rawContent: "{}",
      candidates: [
        // 1. Occupied in live recipes -> MUST filter
        { pairKey: "水|火", a: "水", b: "火", reason: "已占用实盘" },
        // 2. Occupied in null cache -> MUST filter
        { pairKey: "土|火", a: "土", b: "火", reason: "已占用无果缓存" },
        // 3. Occupied in preset_recipes -> MUST filter
        { pairKey: "木|火", a: "木", b: "火", reason: "已占用预设" },
        // 4. Cyclic (雾 requires 汽!) -> MUST filter
        { pairKey: "火|雾", a: "火", b: "雾", reason: "成环依赖" },
        // 5. Free & acyclic (水 D0 + 炭 D1 -> D2) -> KEEP as rank 1
        { pairKey: "水|炭", a: "水", b: "炭", reason: "炽炭入水激起白汽" },
        // 6. Free & acyclic (水 D0 + 金 D0 -> D1) -> KEEP as rank 2
        { pairKey: "水|金", a: "水", b: "金", reason: "红热金属淬水生汽" },
      ],
    });

    const res = await handleWorkerRequest(
      new Request("https://api.example.com/api/admin/reverse-reroll", {
        method: "POST",
        headers: {
          Origin: "https://dveissre.github.io",
          "Content-Type": "application/json",
          "X-Admin-Key": "adm-rev",
        },
        body: JSON.stringify({ char: "汽" }),
      }),
      env,
      { reverseSynthesize }
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as AdminReverseRerollResponse;
    expect(body.char).toBe("汽");
    expect(body.currentDepth).toBe(1);
    expect(body.filteredCount).toBe(4);
    expect(body.candidates).toEqual([
      {
        rank: 1,
        pairKey: "水|炭",
        a: "水",
        b: "炭",
        reason: "炽炭入水激起白汽",
        aDepth: 0,
        bDepth: 1,
        newDepth: 2,
      },
      {
        rank: 2,
        pairKey: "水|金",
        a: "水",
        b: "金",
        reason: "红热金属淬水生汽",
        aDepth: 0,
        bDepth: 0,
        newDepth: 1,
      },
    ]);
  });

  it("returns starterFlavors in /api/stats and syncs requested discovered flavors via /api/flavors", async () => {
    const db = createMockD1();
    db.discovered.set("金", { char: "金", first_pair_key: null, flavor: "金曰从革", discovered_at: 0 });
    db.discovered.set("汽", { char: "汽", first_pair_key: "水|火", flavor: "蒸云化雨", discovered_at: 10 });
    const env = makeEnv(db);

    const statsRes = await handleWorkerRequest(
      new Request("https://api.example.com/api/stats", {
        method: "GET",
        headers: { Origin: "https://dveissre.github.io" },
      }),
      env
    );
    expect(statsRes.status).toBe(200);
    const stats = (await statsRes.json()) as StatsResponse;
    expect(stats.starterFlavors?.["金"]).toBe("金曰从革");

    const flavRes = await handleWorkerRequest(
      new Request("https://api.example.com/api/flavors", {
        method: "POST",
        headers: {
          Origin: "https://dveissre.github.io",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ chars: ["金", "汽", "未", "非法"] }),
      }),
      env
    );
    expect(flavRes.status).toBe(200);
    const flavBody = (await flavRes.json()) as FlavorsResponse;
    expect(flavBody.flavors).toEqual({
      金: "金曰从革",
      汽: "蒸云化雨",
    });
  });

  it("serves real-time global progress and recent discoveries via /api/admin/monitor", async () => {
    const db = createMockD1();
    const now = Date.UTC(2026, 11, 11, 4, 0, 0);
    db.discovered.set("汽", { char: "汽", first_pair_key: "水|火", flavor: "蒸云化雨", discovered_at: now - 5000 });
    db.discovered.set("熔", { char: "熔", first_pair_key: "火|金", flavor: "百炼成流", discovered_at: now - 1000 });
    db.recipes.set("水|火", {
      pair_key: "水|火",
      char_a: "水",
      char_b: "火",
      result_char: "汽",
      reason: "水遇烈火化汽",
      model: "preset:seed",
      created_at: now - 5000,
    });
    db.recipes.set("火|金", {
      pair_key: "火|金",
      char_a: "火",
      char_b: "金",
      result_char: "熔",
      reason: "烈火熔炼金属",
      model: "deepseek-flash",
      created_at: now - 1000,
    });
    db.recipes.set("土|木", {
      pair_key: "土|木",
      char_a: "土",
      char_b: "木",
      result_char: null,
      reason: "",
      model: "deepseek-flash",
      created_at: now - 500,
    });
    db.presetFlavors.set("人", { char: "人", flavor: "天地灵长", updated_at: now });
    db.dailyUsage.set("2026-12-11", { day: "2026-12-11", llm_calls: 42, updated_at: now });

    const env = makeEnv(db, { ADMIN_SECRET: "adm-mon" });
    const res = await handleWorkerRequest(
      new Request("https://api.example.com/api/admin/monitor", {
        method: "POST",
        headers: {
          Origin: "https://dveissre.github.io",
          "Content-Type": "application/json",
          "X-Admin-Key": "adm-mon",
        },
        body: JSON.stringify({ limit: 10 }),
      }),
      env,
      { now: () => now }
    );
    expect(res.status).toBe(200);
    const mon = (await res.json()) as AdminMonitorResponse;
    expect(mon.totalDiscovered).toBe(7);
    expect(mon.totalRecipes).toBe(3);
    expect(mon.totalNullRecipes).toBe(1);
    expect(mon.totalPresetFlavors).toBe(1);
    expect(mon.todayDiscovered).toBe(2);
    expect(mon.todayRecipes).toBe(3);
    expect(mon.todayLlmCalls).toBe(42);
    expect(mon.levelCounts.l1).toBe(7);
    expect(mon.recentDiscoveries.map((d) => d.char)).toEqual(["熔", "汽"]);
    expect(mon.recentDiscoveries[0]?.reason).toBe("烈火熔炼金属");
    expect(mon.recentRecipes[0]?.result).toBeNull();
    expect(mon.dailyUsageHistory[0]?.llmCalls).toBe(42);
  });

  it("uses single-row global_counters without COUNT(*) scans and respects 15s memory cache", async () => {
    resetWorkerRuntimeCache();
    const db = createMockD1();
    db.presetRecipes.set("水|火", {
      pair_key: "水|火",
      char_a: "水",
      char_b: "火",
      result_char: "汽",
      reason: "水遇烈火化汽",
      source: "seed",
    });
    db.enableCounters();

    const env = makeEnv(db, { ADMIN_SECRET: "adm-cnt" });
    let now = Date.UTC(2026, 11, 11, 5, 0, 0);

    // 1. Stats + Admin verify should read global_counters, never COUNT(*) FROM preset_recipes / recipes
    const statsRes = await handleWorkerRequest(
      new Request("https://api.example.com/api/stats", {
        method: "GET",
        headers: { Origin: "https://dveissre.github.io" },
      }),
      env,
      { now: () => now, enableMemoryCache: true }
    );
    expect(statsRes.status).toBe(200);
    const statsBody = (await statsRes.json()) as StatsResponse;
    expect(statsBody.totalDiscovered).toBe(5);
    expect(statsBody.totalRecipes).toBe(0);

    const beforeSecondStats = db.sqlLog.length;
    now += 3000;
    const statsRes2 = await handleWorkerRequest(
      new Request("https://api.example.com/api/stats", {
        method: "GET",
        headers: { Origin: "https://dveissre.github.io" },
      }),
      env,
      { now: () => now, enableMemoryCache: true }
    );
    expect(statsRes2.status).toBe(200);
    const secondStatsSql = db.sqlLog.slice(beforeSecondStats);
    // Only daily_usage should be queried; global_counters & starterFlavors hit 15s cache
    expect(secondStatsSql.some((s) => s.includes("global_counters"))).toBe(false);
    expect(secondStatsSql.some((s) => s.includes("COUNT(*)"))).toBe(false);

    // 2. Admin monitor backfills L1/L2/L3 once, never scans preset_recipes
    db.sqlLog.length = 0;
    const mon1Res = await handleWorkerRequest(
      new Request("https://api.example.com/api/admin/monitor", {
        method: "POST",
        headers: {
          Origin: "https://dveissre.github.io",
          "Content-Type": "application/json",
          "X-Admin-Key": "adm-cnt",
        },
        body: JSON.stringify({ limit: 10 }),
      }),
      env,
      { now: () => now, enableMemoryCache: true }
    );
    expect(mon1Res.status).toBe(200);
    const mon1 = (await mon1Res.json()) as AdminMonitorResponse;
    expect(mon1.totalPresets).toBe(1);
    expect(mon1.levelCounts.l1).toBe(5);
    expect(db.sqlLog.some((s) => s.includes("COUNT(*) AS cnt FROM preset_recipes"))).toBe(false);

    // Second monitor call should NOT even scan discovered_chars for L1/L2/L3
    db.sqlLog.length = 0;
    const mon2Res = await handleWorkerRequest(
      new Request("https://api.example.com/api/admin/monitor", {
        method: "POST",
        headers: {
          Origin: "https://dveissre.github.io",
          "Content-Type": "application/json",
          "X-Admin-Key": "adm-cnt",
        },
        body: JSON.stringify({ limit: 10 }),
      }),
      env,
      { now: () => now, enableMemoryCache: true }
    );
    expect(mon2Res.status).toBe(200);
    expect(db.sqlLog.some((s) => s.trim() === "SELECT char FROM discovered_chars")).toBe(false);

    // 3. Craft promotes preset recipe -> increments global_counters & invalidates cache
    const sessionRes = await handleWorkerRequest(
      new Request("https://api.example.com/api/session", {
        method: "POST",
        headers: { Origin: "https://dveissre.github.io", "Content-Type": "application/json" },
        body: JSON.stringify({ turnstileToken: "ok" }),
      }),
      env,
      { now: () => now, verifyTurnstile: async () => true, enableMemoryCache: true }
    );
    const { token } = (await sessionRes.json()) as SessionResponse;
    const craftRes = await handleWorkerRequest(
      new Request("https://api.example.com/api/craft", {
        method: "POST",
        headers: {
          Origin: "https://dveissre.github.io",
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ a: "水", b: "火" }),
      }),
      env,
      {
        now: () => now,
        enableMemoryCache: true,
        generateFlavor: async () => "蒸云化雨",
      }
    );
    expect(craftRes.status).toBe(200);
    const craftBody = (await craftRes.json()) as CraftResponse;
    expect(craftBody.totalDiscovered).toBe(6);

    const mon3Res = await handleWorkerRequest(
      new Request("https://api.example.com/api/admin/monitor", {
        method: "POST",
        headers: {
          Origin: "https://dveissre.github.io",
          "Content-Type": "application/json",
          "X-Admin-Key": "adm-cnt",
        },
        body: JSON.stringify({ limit: 10 }),
      }),
      env,
      { now: () => now, enableMemoryCache: true }
    );
    const mon3 = (await mon3Res.json()) as AdminMonitorResponse;
    expect(mon3.totalDiscovered).toBe(6);
    expect(mon3.totalRecipes).toBe(1);
    expect(mon3.levelCounts.l1).toBe(6);
    resetWorkerRuntimeCache();
  });

  it("catches D1 quota exceptions at top level and returns CORS-enabled readable 503 JSON", async () => {
    const brokenDb = {
      prepare() {
        return {
          bind() {
            return this;
          },
          async first() {
            throw new Error("D1_ERROR: Exceeded daily limit of 5000000 rows read");
          },
          async all() {
            throw new Error("D1_ERROR: Exceeded daily limit of 5000000 rows read");
          },
          async run() {
            throw new Error("D1_ERROR: Exceeded daily limit of 5000000 rows read");
          },
        };
      },
    } as unknown as D1Database;

    const env = makeEnv(brokenDb);
    const res = await handleWorkerRequest(
      new Request("https://api.example.com/api/stats", {
        method: "GET",
        headers: { Origin: "https://dveissre.github.io" },
      }),
      env
    );
    expect(res.status).toBe(503);
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe("https://dveissre.github.io");
    const body = (await res.json()) as { error: string; code: string };
    expect(body.code).toBe("UPSTREAM_ERROR");
    expect(body.error).toContain("额度");
  });

  it("supports dynamic runtime config overrides via /api/admin/config and enforces updated per-IP limit immediately", async () => {
    resetWorkerRuntimeCache();
    const db = createMockD1();
    db.enableCounters();
    const env = makeEnv(db, {
      ADMIN_SECRET: "adm-cfg",
      DAILY_LLM_CAP: "10000",
      IP_RATE_LIMIT_MAX: "6",
      IP_RATE_LIMIT_WINDOW_SEC: "60",
    });
    const now = Date.UTC(2026, 11, 11, 6, 0, 0);

    // 1. Default read matches wrangler env
    const getRes = await handleWorkerRequest(
      new Request("https://api.example.com/api/admin/config", {
        method: "POST",
        headers: {
          Origin: "https://dveissre.github.io",
          "Content-Type": "application/json",
          "X-Admin-Key": "adm-cfg",
        },
        body: JSON.stringify({}),
      }),
      env,
      { now: () => now, enableMemoryCache: true }
    );
    expect(getRes.status).toBe(200);
    const initialCfg = (await getRes.json()) as AdminRuntimeConfigResponse;
    expect(initialCfg.dailyLlmCap).toBe(10000);
    expect(initialCfg.ipRateLimitMax).toBe(6);
    expect(initialCfg.ipRateLimitMaxOverride).toBeNull();

    // 2. Override ipRateLimitMax -> 1 and dailyLlmCap -> 12000
    const updRes = await handleWorkerRequest(
      new Request("https://api.example.com/api/admin/config", {
        method: "POST",
        headers: {
          Origin: "https://dveissre.github.io",
          "Content-Type": "application/json",
          "X-Admin-Key": "adm-cfg",
        },
        body: JSON.stringify({ ipRateLimitMax: 1, dailyLlmCap: 12000 }),
      }),
      env,
      { now: () => now, enableMemoryCache: true }
    );
    expect(updRes.status).toBe(200);
    const updatedCfg = (await updRes.json()) as AdminRuntimeConfigResponse;
    expect(updatedCfg.ipRateLimitMax).toBe(1);
    expect(updatedCfg.ipRateLimitMaxOverride).toBe(1);
    expect(updatedCfg.dailyLlmCap).toBe(12000);

    // 3. First live craft succeeds, second live craft within 60s hits 429 with updated limit "1 次"
    const sessionRes = await handleWorkerRequest(
      new Request("https://api.example.com/api/session", {
        method: "POST",
        headers: { Origin: "https://dveissre.github.io", "Content-Type": "application/json" },
        body: JSON.stringify({ turnstileToken: "ok" }),
      }),
      env,
      { now: () => now, verifyTurnstile: async () => true, enableMemoryCache: true }
    );
    const { token } = (await sessionRes.json()) as SessionResponse;

    const craft1 = await handleWorkerRequest(
      new Request("https://api.example.com/api/craft", {
        method: "POST",
        headers: {
          Origin: "https://dveissre.github.io",
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ a: "水", b: "火" }),
      }),
      env,
      {
        now: () => now,
        enableMemoryCache: true,
        synthesize: async () => ({
          ok: true,
          synthesis: { result: "汽", reason: "水火相蒸成汽", alternatives: [] },
          usage: { promptTokens: 0, completionTokens: 0, cacheHitTokens: 0 },
          rawContent: "",
        }),
        generateFlavor: async () => "蒸云化雨",
      }
    );
    expect(craft1.status).toBe(200);

    const craft2 = await handleWorkerRequest(
      new Request("https://api.example.com/api/craft", {
        method: "POST",
        headers: {
          Origin: "https://dveissre.github.io",
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ a: "金", b: "火" }),
      }),
      env,
      {
        now: () => now + 1000,
        enableMemoryCache: true,
        synthesize: async () => ({
          ok: true,
          synthesis: { result: "熔", reason: "烈火熔金", alternatives: [] },
          usage: { promptTokens: 0, completionTokens: 0, cacheHitTokens: 0 },
          rawContent: "",
        }),
      }
    );
    expect(craft2.status).toBe(429);
    const errBody = (await craft2.json()) as { error: string; code: string };
    expect(errBody.code).toBe("IP_RATE_LIMITED");
    expect(errBody.error).toContain("每分钟限 1 次");

    // 4. Reset overrides back to null restores wrangler.toml defaults
    const resetRes = await handleWorkerRequest(
      new Request("https://api.example.com/api/admin/config", {
        method: "POST",
        headers: {
          Origin: "https://dveissre.github.io",
          "Content-Type": "application/json",
          "X-Admin-Key": "adm-cfg",
        },
        body: JSON.stringify({ ipRateLimitMax: null, dailyLlmCap: null }),
      }),
      env,
      { now: () => now + 2000, enableMemoryCache: true }
    );
    expect(resetRes.status).toBe(200);
    const resetCfg = (await resetRes.json()) as AdminRuntimeConfigResponse;
    expect(resetCfg.ipRateLimitMax).toBe(6);
    expect(resetCfg.ipRateLimitMaxOverride).toBeNull();
    expect(resetCfg.dailyLlmCap).toBe(10000);
    expect(resetCfg.dailyLlmCapOverride).toBeNull();
    resetWorkerRuntimeCache();
  });

  it("computes full-graph layer distribution, unlocked ratios, and hubs via /api/admin/report", async () => {
    const db = createMockD1();
    const now = Date.UTC(2026, 11, 12, 1, 0, 0);
    // Live discovered: 五行(D0) + 汽(D1)
    db.discovered.set("汽", { char: "汽", first_pair_key: "水|火", flavor: "蒸云化雨", discovered_at: now - 2000 });
    db.recipes.set("水|火", {
      pair_key: "水|火",
      char_a: "水",
      char_b: "火",
      result_char: "汽",
      reason: "水遇烈火化汽",
      model: "deepseek-flash",
      created_at: now - 2000,
    });
    // Undiscovered presets: 斧(D1), 云(D2 via 汽+水), 雨(D3 via 云+水)
    db.presetRecipes.set("木|金", {
      pair_key: "木|金",
      char_a: "木",
      char_b: "金",
      result_char: "斧",
      reason: "金木成斧",
      source: "seed",
    });
    db.presetRecipes.set("水|汽", {
      pair_key: "水|汽",
      char_a: "水",
      char_b: "汽",
      result_char: "云",
      reason: "水汽升腾为云",
      source: "seed",
    });
    db.presetRecipes.set("云|水", {
      pair_key: "云|水",
      char_a: "云",
      char_b: "水",
      result_char: "雨",
      reason: "云水降落为雨",
      source: "seed",
    });

    const env = makeEnv(db, { ADMIN_SECRET: "adm-rep" });
    const res = await handleWorkerRequest(
      new Request("https://api.example.com/api/admin/report", {
        method: "POST",
        headers: {
          Origin: "https://dveissre.github.io",
          "Content-Type": "application/json",
          "X-Admin-Key": "adm-rep",
        },
        body: JSON.stringify({}),
      }),
      env,
      { now: () => now }
    );
    expect(res.status).toBe(200);
    const rep = (await res.json()) as AdminReportResponse;
    expect(rep.discoveredCount).toBe(6);
    expect(rep.reachableCount).toBe(9);
    expect(rep.maxDepth).toBe(3);
    expect(rep.liveValidRecipes).toBe(1);
    expect(rep.presetsTotal).toBe(3);

    const d1 = rep.layers.find((l) => l.depth === 1);
    expect(d1).toMatchObject({ depth: 1, total: 2, discovered: 1, undiscovered: 1 });
    const d2 = rep.layers.find((l) => l.depth === 2);
    expect(d2).toMatchObject({ depth: 2, total: 1, discovered: 0, undiscovered: 1 });

    // 云 is undiscovered and supports 雨 (outDegree = 1) -> appears in undiscoveredHubs
    expect(rep.undiscoveredHubs.some((h) => h.char === "云" && h.outDegree === 1)).toBe(true);
    // charTuples contains all 8,105 chars, including 斧 at depth 1 undiscovered
    const axeTuple = rep.charTuples.find((t) => t[0] === "斧");
    expect(axeTuple).toBeDefined();
    expect(axeTuple?.[3]).toBe(1);
    expect(axeTuple?.[4]).toBe(0);
    expect(axeTuple?.[7]).toBe("木+金");
  });
});
