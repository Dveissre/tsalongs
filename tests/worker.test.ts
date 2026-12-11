import type { D1Database } from "@cloudflare/workers-types";
import { describe, expect, it, vi } from "vitest";
import type {
  AdminCharInfoResponse,
  AdminDraftResponse,
  AdminFlavorUpdateResponse,
  AdminLookupResponse,
  AdminOverrideResponse,
  AdminRerollResponse,
  AdminReverseRerollResponse,
  AdminVerifyResponse,
  CraftResponse,
  FlavorsResponse,
  SessionResponse,
  StatsResponse,
} from "../shared/protocol";
import { handleWorkerRequest, type Env } from "../worker/src/index";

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

  const db = {
    recipes,
    presetRecipes,
    discovered,
    dailyUsage,
    ipLimits,
    prepare(sql: string) {
      let bound: unknown[] = [];
      const stmt = {
        bind(...args: unknown[]) {
          bound = args;
          return stmt;
        },
        async first<T>() {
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
          if (sql.includes("COUNT(*) AS cnt FROM discovered_chars")) {
            return { cnt: discovered.size } as T;
          }
          if (sql.includes("COUNT(*) AS cnt FROM recipes")) {
            return { cnt: recipes.size } as T;
          }
          if (sql.includes("COUNT(*) AS cnt FROM preset_recipes")) {
            return { cnt: presetRecipes.size } as T;
          }
          if (sql.includes("FROM daily_usage WHERE day = ?")) {
            const row = dailyUsage.get(String(bound[0]));
            return (row ? { llm_calls: row.llm_calls } : null) as T;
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
          throw new Error(`Unhandled mock D1 run SQL: ${sql}`);
        },
      };
      return stmt;
    },
  };

  return db as unknown as D1Database & {
    recipes: typeof recipes;
    presetRecipes: typeof presetRecipes;
    discovered: typeof discovered;
    dailyUsage: typeof dailyUsage;
    ipLimits: typeof ipLimits;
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

    // Manual write on undiscovered char is rejected to preserve First Discovery integrity
    const blockRes = await handleWorkerRequest(
      new Request("https://api.example.com/api/admin/flavor", {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({ char: "人", flavor: "万物之灵" }),
      }),
      env
    );
    expect(blockRes.status).toBe(400);
    expect(db.discovered.has("人")).toBe(false);

    // AI preview on undiscovered char succeeds without inserting into discovered_chars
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
    expect(db.discovered.has("人")).toBe(false);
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
});
