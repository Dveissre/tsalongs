import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildTier1Pairs,
  buildTier2Pairs,
  renderSeedReviewMarkdown,
  validateSeedEntries,
  type CharPair,
  type SeedReviewDocument,
  type SeedReviewEntry,
} from "../shared/seed-compiler.ts";
import { normalizePairKey } from "../shared/tongyong-charset.ts";
import {
  callDeepSeekSynthesis,
  generateCharFlavor,
  type DeepSeekUsage,
  type ReasoningMode,
  type ResolvedSynthesis,
} from "../worker/src/deepseek.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const projectRoot = resolve(__dirname, "..");
const docDir = resolve(projectRoot, "../tsalongs-doc");
const devVarsPath = resolve(projectRoot, "worker/.dev.vars");
const rawCachePath = resolve(docDir, "seed-probe-raw.json");
const reviewJsonPath = resolve(docDir, "seed-review.json");
const reviewMdPath = resolve(docDir, "SEED_REVIEW.md");

interface ProbeRecord {
  pairKey: string;
  a: string;
  b: string;
  synthesis: ResolvedSynthesis;
  usage: DeepSeekUsage;
  latencyMs: number;
  probedAt: string;
}

interface RawCacheFile {
  updatedAt?: string;
  model?: string;
  reasoningMode?: ReasoningMode;
  records?: Record<string, ProbeRecord>;
  flavors?: Record<string, string>;
}

interface OverrideSpec {
  pairKey: string;
  a: string;
  b: string;
  result: string;
  reason: string;
}

function parseArgs(argv: string[]) {
  const opts = {
    model: process.env.DEEPSEEK_MODEL || "deepseek-flash",
    reasoning: (process.env.DEEPSEEK_REASONING_MODE || "low") as ReasoningMode,
    tier2Limit: Number.MAX_SAFE_INTEGER,
    concurrency: 6,
    fresh: false,
    dryRun: false,
    skipFlavors: false,
    overrides: new Map<string, OverrideSpec>(),
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--fresh") opts.fresh = true;
    else if (arg === "--dry-run") opts.dryRun = true;
    else if (arg === "--skip-flavors") opts.skipFlavors = true;
    else if (arg === "--model" && argv[i + 1]) opts.model = argv[++i];
    else if (arg === "--reasoning" && argv[i + 1]) {
      const val = argv[++i];
      if (val === "off" || val === "low" || val === "default") opts.reasoning = val;
    } else if (arg === "--tier2-limit" && argv[i + 1]) {
      const raw = argv[++i];
      opts.tier2Limit =
        raw.toLowerCase() === "all"
          ? Number.MAX_SAFE_INTEGER
          : Math.max(0, Number.parseInt(raw, 10) || 0);
    } else if (arg === "--concurrency" && argv[i + 1]) {
      opts.concurrency = Math.max(1, Math.min(12, Number.parseInt(argv[++i], 10) || 6));
    } else if (arg === "--override" && argv[i + 1]) {
      // Format: "水+火=汽:水遇烈火受热蒸发成水汽"
      const spec = argv[++i];
      const eq = spec.indexOf("=");
      if (eq > 0) {
        const left = spec.slice(0, eq).trim();
        const right = spec.slice(eq + 1).trim();
        const parts = left.split(/[+|]/).map((s) => s.trim()).filter(Boolean);
        const colon = right.indexOf(":");
        const result = (colon >= 0 ? right.slice(0, colon) : right).trim();
        const reason = (colon >= 0 ? right.slice(colon + 1) : "").trim();
        if (parts.length === 2 && result) {
          const norm = normalizePairKey(parts[0], parts[1]);
          opts.overrides.set(norm.pairKey, {
            pairKey: norm.pairKey,
            a: norm.charA,
            b: norm.charB,
            result,
            reason,
          });
        }
      }
    }
  }
  return opts;
}

function loadDevVars(): Record<string, string> {
  if (!existsSync(devVarsPath)) return {};
  const map: Record<string, string> = {};
  const lines = readFileSync(devVarsPath, "utf8").split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    const val = trimmed.slice(eq + 1).trim().replace(/^["']|["']$/g, "");
    map[key] = val;
  }
  return map;
}

function loadApiKey(): string {
  const fromEnv = (process.env.DEEPSEEK_API_KEY || "").trim();
  if (fromEnv) return fromEnv;
  const vars = loadDevVars();
  return (vars.DEEPSEEK_API_KEY || "").trim();
}

function loadRawCache(fresh: boolean): {
  records: Record<string, ProbeRecord>;
  flavors: Record<string, string>;
} {
  if (fresh || !existsSync(rawCachePath)) return { records: {}, flavors: {} };
  try {
    const parsed = JSON.parse(readFileSync(rawCachePath, "utf8")) as RawCacheFile;
    return {
      records: parsed?.records ?? {},
      flavors: parsed?.flavors ?? {},
    };
  } catch {
    return { records: {}, flavors: {} };
  }
}

function saveRawCache(
  records: Record<string, ProbeRecord>,
  flavors: Record<string, string>,
  model: string,
  reasoning: ReasoningMode
) {
  mkdirSync(docDir, { recursive: true });
  writeFileSync(
    rawCachePath,
    JSON.stringify(
      {
        updatedAt: new Date().toISOString(),
        model,
        reasoningMode: reasoning,
        records,
        flavors,
      },
      null,
      2
    ),
    "utf8"
  );
}

async function probePairWithRetry(
  pair: CharPair,
  apiKey: string,
  model: string,
  reasoningMode: ReasoningMode
): Promise<ProbeRecord> {
  let lastError = "未知错误";
  for (let attempt = 1; attempt <= 4; attempt += 1) {
    const start = Date.now();
    const res = await callDeepSeekSynthesis({
      apiKey,
      model,
      charA: pair.a,
      charB: pair.b,
      reasoningMode,
    });
    const latencyMs = Date.now() - start;

    if (res.ok) {
      return {
        pairKey: pair.pairKey,
        a: pair.a,
        b: pair.b,
        synthesis: res.synthesis,
        usage: res.usage,
        latencyMs,
        probedAt: new Date().toISOString(),
      };
    }

    lastError = res.detail;
    if (attempt < 4) {
      await new Promise((r) => setTimeout(r, 1000 * attempt));
    }
  }
  throw new Error(`批测失败 (${pair.a} + ${pair.b}): ${lastError}`);
}

async function runBatch(
  label: string,
  pairs: CharPair[],
  cache: Record<string, ProbeRecord>,
  flavors: Record<string, string>,
  opts: { apiKey: string; model: string; reasoning: ReasoningMode; concurrency: number }
): Promise<ProbeRecord[]> {
  const results = new Array<ProbeRecord>(pairs.length);
  let cursor = 0;
  let doneCount = 0;

  const worker = async () => {
    while (cursor < pairs.length) {
      const idx = cursor++;
      const pair = pairs[idx];
      if (cache[pair.pairKey]) {
        results[idx] = cache[pair.pairKey];
        doneCount += 1;
        continue;
      }
      const record = await probePairWithRetry(pair, opts.apiKey, opts.model, opts.reasoning);
      cache[pair.pairKey] = record;
      results[idx] = record;
      doneCount += 1;
      saveRawCache(cache, flavors, opts.model, opts.reasoning);
      const outChar = record.synthesis.result ?? "（无结果）";
      console.log(
        `[${label} ${doneCount}/${pairs.length}] ${pair.a} + ${pair.b} -> ${outChar} (${record.synthesis.reason || "—"}) [${record.latencyMs}ms]`
      );
    }
  };

  await Promise.all(
    Array.from({ length: Math.min(opts.concurrency, Math.max(1, pairs.length)) }, () => worker())
  );
  return results;
}

async function runFlavorBatch(
  chars: string[],
  cache: Record<string, ProbeRecord>,
  flavors: Record<string, string>,
  opts: { apiKey: string; model: string; reasoning: ReasoningMode; concurrency: number }
): Promise<void> {
  const pending = chars.filter((ch) => !flavors[ch]);
  if (pending.length === 0) return;

  console.log(`开始为 ${pending.length} 个新解锁种子字生成 4 字风味...`);
  let cursor = 0;
  let doneCount = 0;

  const worker = async () => {
    while (cursor < pending.length) {
      const ch = pending[cursor++];
      let text = "";
      for (let attempt = 1; attempt <= 3 && !text; attempt += 1) {
        text = await generateCharFlavor({
          apiKey: opts.apiKey,
          model: opts.model,
          char: ch,
        });
        if (!text && attempt < 3) {
          await new Promise((r) => setTimeout(r, 600 * attempt));
        }
      }
      if (text) {
        flavors[ch] = text;
        saveRawCache(cache, flavors, opts.model, opts.reasoning);
      }
      doneCount += 1;
      if (doneCount % 20 === 0 || doneCount === pending.length) {
        console.log(`[风味 ${doneCount}/${pending.length}] 最新：${ch} -> ${text || "—"}`);
      }
    }
  };

  await Promise.all(
    Array.from({ length: Math.min(opts.concurrency, pending.length) }, () => worker())
  );
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const tier1Pairs = buildTier1Pairs();

  if (opts.dryRun) {
    const limitLabel =
      opts.tier2Limit === Number.MAX_SAFE_INTEGER ? "all" : String(opts.tier2Limit);
    console.log(
      `Dry run: model=${opts.model}, reasoning=${opts.reasoning}, tier2Limit=${limitLabel}, concurrency=${opts.concurrency}`
    );
    console.log(`Tier 1 (${tier1Pairs.length} pairs):`);
    for (const p of tier1Pairs) {
      console.log(`  - ${p.a} + ${p.b} (${p.pairKey})`);
    }
    return;
  }

  const apiKey = loadApiKey();
  if (!apiKey || apiKey === "sk-your-deepseek-subkey") {
    console.error(
      "未检测到有效的 DEEPSEEK_API_KEY。请先设置环境变量 DEEPSEEK_API_KEY 或在 worker/.dev.vars 中填写后重试。"
    );
    process.exit(1);
  }

  const { records: cache, flavors } = loadRawCache(opts.fresh);
  for (const ov of opts.overrides.values()) {
    const prev = cache[ov.pairKey];
    const prevAlts = prev?.synthesis
      ? [
          ...(prev.synthesis.result && prev.synthesis.result !== ov.result
            ? [{ char: prev.synthesis.result, reason: prev.synthesis.reason }]
            : []),
          ...prev.synthesis.alternatives.filter((a) => a.char !== ov.result),
        ]
      : [];
    cache[ov.pairKey] = {
      pairKey: ov.pairKey,
      a: ov.a,
      b: ov.b,
      synthesis: {
        result: ov.result,
        reason: ov.reason,
        alternatives: prevAlts,
      },
      usage: prev?.usage ?? { promptTokens: 0, completionTokens: 0, cacheHitTokens: 0 },
      latencyMs: 0,
      probedAt: new Date().toISOString(),
    };
    console.log(`[覆写] ${ov.a} + ${ov.b} -> ${ov.result} (${ov.reason})`);
  }
  saveRawCache(cache, flavors, opts.model, opts.reasoning);

  console.log(
    `开始批测一阶五行 ${tier1Pairs.length} 组（model=${opts.model}, reasoning=${opts.reasoning}, concurrency=${opts.concurrency}）...`
  );
  const tier1Records = await runBatch("一阶", tier1Pairs, cache, flavors, {
    apiKey,
    model: opts.model,
    reasoning: opts.reasoning,
    concurrency: opts.concurrency,
  });

  const tier1Outputs = tier1Records
    .map((r) => r.synthesis.result)
    .filter((ch): ch is string => typeof ch === "string" && ch.length > 0);
  const tier1KeySet = new Set(tier1Pairs.map((p) => p.pairKey));
  const tier2Pairs = buildTier2Pairs(tier1Outputs, tier1KeySet, opts.tier2Limit);

  console.log(`开始批测二阶全量衍生 ${tier2Pairs.length} 组...`);
  const tier2Records = await runBatch("二阶", tier2Pairs, cache, flavors, {
    apiKey,
    model: opts.model,
    reasoning: opts.reasoning,
    concurrency: opts.concurrency,
  });

  const toEntry = (tier: 1 | 2, r: ProbeRecord): SeedReviewEntry => ({
    tier,
    pairKey: r.pairKey,
    a: r.a,
    b: r.b,
    result: r.synthesis.result,
    reason: r.synthesis.reason,
    alternatives: r.synthesis.alternatives,
    approved: true,
    note: "",
  });

  const allRecords = [...tier1Records, ...tier2Records];
  const entries: SeedReviewEntry[] = [
    ...tier1Records.map((r) => toEntry(1, r)),
    ...tier2Records.map((r) => toEntry(2, r)),
  ];

  const validation = validateSeedEntries(entries);
  if (!opts.skipFlavors) {
    const newChars = validation.firstDiscoveries.map((d) => d.char);
    await runFlavorBatch(newChars, cache, flavors, {
      apiKey,
      model: opts.model,
      reasoning: opts.reasoning,
      concurrency: opts.concurrency,
    });
  }

  const sumUsage = (getter: (u: DeepSeekUsage) => number | null) =>
    allRecords.reduce((acc, r) => acc + (getter(r.usage) ?? 0), 0);

  const usedFlavors: Record<string, string> = {};
  for (const d of validation.firstDiscoveries) {
    if (flavors[d.char]) usedFlavors[d.char] = flavors[d.char];
  }

  const reviewDoc: SeedReviewDocument = {
    version: 1,
    meta: {
      generatedAt: new Date().toISOString(),
      model: opts.model,
      reasoningMode: opts.reasoning,
      tier1Count: tier1Records.length,
      tier2Count: tier2Records.length,
      totalPromptTokens: sumUsage((u) => u.promptTokens),
      totalCompletionTokens: sumUsage((u) => u.completionTokens),
      totalCacheHitTokens: sumUsage((u) => u.cacheHitTokens),
    },
    flavors: usedFlavors,
    entries,
  };

  mkdirSync(docDir, { recursive: true });
  writeFileSync(reviewJsonPath, JSON.stringify(reviewDoc, null, 2), "utf8");
  writeFileSync(reviewMdPath, renderSeedReviewMarkdown(reviewDoc), "utf8");

  console.log("");
  console.log(
    `批测完成：共 ${entries.length} 组，全服已解锁 ${validation.unlockedChars.length} 字（4 字风味已补齐 ${Object.keys(usedFlavors).length}/${validation.firstDiscoveries.length} 字）。`
  );
  console.log(`审校文件已输出：\n  - ${reviewJsonPath}\n  - ${reviewMdPath}`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
