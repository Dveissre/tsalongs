import {
  STARTER_CHARS,
  isValidTongyongChar,
  normalizePairKey,
} from "./tongyong-charset.ts";

export interface SeedCandidateOption {
  char: string;
  reason: string;
}

export interface SeedReviewEntry {
  tier: 1 | 2;
  pairKey: string;
  a: string;
  b: string;
  result: string | null;
  reason: string;
  alternatives?: SeedCandidateOption[];
  approved: boolean;
  note?: string;
}

export interface SeedReviewMeta {
  generatedAt: string;
  model: string;
  reasoningMode: string;
  tier1Count: number;
  tier2Count: number;
  totalPromptTokens?: number;
  totalCompletionTokens?: number;
  totalCacheHitTokens?: number;
}

export interface SeedReviewDocument {
  version: 1;
  meta: SeedReviewMeta;
  flavors?: Record<string, string>;
  entries: SeedReviewEntry[];
}

export interface ValidatedSeedRecipe {
  tier: 1 | 2;
  pairKey: string;
  charA: string;
  charB: string;
  result: string | null;
  reason: string;
}

export interface SeedValidationResult {
  valid: boolean;
  errors: string[];
  warnings: string[];
  recipes: ValidatedSeedRecipe[];
  firstDiscoveries: Array<{ char: string; firstPairKey: string }>;
  unlockedChars: string[];
  branchCoverage: {
    targets: readonly string[];
    hit: string[];
    missing: string[];
  };
}

export const CORE_BRANCH_TARGETS = [
  "林",
  "炎",
  "汽",
  "泥",
  "炭",
  "灰",
  "树",
  "生",
  "人",
  "日",
  "月",
  "山",
  "云",
  "雨",
  "铁",
  "刀",
  "斧",
  "砖",
] as const;

export interface CharPair {
  pairKey: string;
  a: string;
  b: string;
}

/**
 * Build all 15 unordered starter pairs from 五行 (金 木 水 火 土), including self-pairs.
 */
export function buildTier1Pairs(): CharPair[] {
  const pairs: CharPair[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < STARTER_CHARS.length; i += 1) {
    for (let j = i; j < STARTER_CHARS.length; j += 1) {
      const normalized = normalizePairKey(STARTER_CHARS[i], STARTER_CHARS[j]);
      if (seen.has(normalized.pairKey)) continue;
      seen.add(normalized.pairKey);
      pairs.push({
        pairKey: normalized.pairKey,
        a: normalized.charA,
        b: normalized.charB,
      });
    }
  }
  return pairs;
}

/**
 * Build high-value Tier 2 pairs from newly unlocked Tier 1 characters:
 * 1) Self-combinations of Tier 1 outputs (e.g. 林+林, 炎+炎)
 * 2) Cross-combinations of Tier 1 outputs with starter 五行 chars
 * 3) Pairwise combinations among Tier 1 outputs
 */
export function buildTier2Pairs(
  tier1Chars: readonly string[],
  existingPairKeys: ReadonlySet<string>,
  limit = 35
): CharPair[] {
  const starterSet = new Set<string>(STARTER_CHARS);
  const newChars: string[] = [];
  for (const ch of tier1Chars) {
    if (!isValidTongyongChar(ch)) continue;
    if (starterSet.has(ch) || newChars.includes(ch)) continue;
    newChars.push(ch);
  }

  const pairs: CharPair[] = [];
  const seen = new Set<string>(existingPairKeys);

  const pushPair = (x: string, y: string): boolean => {
    if (pairs.length >= limit) return false;
    const normalized = normalizePairKey(x, y);
    if (seen.has(normalized.pairKey)) return true;
    seen.add(normalized.pairKey);
    pairs.push({
      pairKey: normalized.pairKey,
      a: normalized.charA,
      b: normalized.charB,
    });
    return pairs.length < limit;
  };

  // Priority 1: up to 5 self-combinations of new Tier 1 chars (e.g. 林+林→森, 炎+炎→焱)
  const selfCap = Math.min(5, newChars.length);
  for (let i = 0; i < selfCap; i += 1) {
    if (!pushPair(newChars[i], newChars[i])) return pairs;
  }

  // Priority 2: diagonal round-robin across all 5 starter 五行 chars for even coverage
  for (let offset = 0; offset < STARTER_CHARS.length; offset += 1) {
    for (let i = 0; i < newChars.length; i += 1) {
      const starter = STARTER_CHARS[(i + offset) % STARTER_CHARS.length];
      if (!pushPair(newChars[i], starter)) return pairs;
    }
  }

  // Priority 3: remaining self-combinations
  for (let i = selfCap; i < newChars.length; i += 1) {
    if (!pushPair(newChars[i], newChars[i])) return pairs;
  }

  // Priority 4: cross-combinations among Tier 1 chars
  for (let i = 0; i < newChars.length; i += 1) {
    for (let j = i + 1; j < newChars.length; j += 1) {
      if (!pushPair(newChars[i], newChars[j])) return pairs;
    }
  }

  return pairs;
}

/**
 * Validate approved seed entries for charset membership, symmetry, no-echo rule,
 * and topological reachability from the Five-Elements starter set.
 */
export function validateSeedEntries(
  entries: readonly SeedReviewEntry[]
): SeedValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const approvedEntries = entries.filter((e) => e.approved !== false);
  const seenKeys = new Set<string>();
  const recipes: ValidatedSeedRecipe[] = [];

  for (const entry of approvedEntries) {
    if (!isValidTongyongChar(entry.a) || !isValidTongyongChar(entry.b)) {
      errors.push(`非法输入字：${entry.a} + ${entry.b}`);
      continue;
    }
    const normalized = normalizePairKey(entry.a, entry.b);
    if (seenKeys.has(normalized.pairKey)) {
      errors.push(`重复配方键：${normalized.pairKey}`);
      continue;
    }
    seenKeys.add(normalized.pairKey);

    let result: string | null = null;
    if (entry.result !== null && entry.result !== "") {
      if (!isValidTongyongChar(entry.result)) {
        errors.push(`结果不在 8,105 通规字表内：${normalized.pairKey} -> ${entry.result}`);
        continue;
      }
      if (entry.result === normalized.charA || entry.result === normalized.charB) {
        errors.push(`结果禁止原样返回输入字：${normalized.pairKey} -> ${entry.result}`);
        continue;
      }
      result = entry.result;
    }

    const reason = String(entry.reason ?? "")
      .replace(/[\r\n\t]/g, "")
      .replace(/[。！？.!?]+$/g, "")
      .trim();
    if (result && Array.from(reason).length > 20) {
      warnings.push(`备注超过 20 字（${normalized.pairKey} -> ${result}）：${reason}`);
    }

    recipes.push({
      tier: entry.tier,
      pairKey: normalized.pairKey,
      charA: normalized.charA,
      charB: normalized.charB,
      result,
      reason: Array.from(reason).slice(0, 20).join(""),
    });
  }

  // Topological reachability fixpoint starting from starter 五行 chars
  const unlocked = new Set<string>(STARTER_CHARS);
  const firstDiscoveries: Array<{ char: string; firstPairKey: string }> = [];
  const remaining = new Set<ValidatedSeedRecipe>(recipes);
  let progressed = true;

  while (progressed) {
    progressed = false;
    for (const recipe of Array.from(remaining)) {
      if (unlocked.has(recipe.charA) && unlocked.has(recipe.charB)) {
        remaining.delete(recipe);
        progressed = true;
        if (recipe.result && !unlocked.has(recipe.result)) {
          unlocked.add(recipe.result);
          firstDiscoveries.push({
            char: recipe.result,
            firstPairKey: recipe.pairKey,
          });
        }
      }
    }
  }

  for (const unreachable of remaining) {
    errors.push(
      `配方不可从初始五行逐步可达：${unreachable.charA} + ${unreachable.charB} (${unreachable.pairKey})`
    );
  }

  const hit = CORE_BRANCH_TARGETS.filter((ch) => unlocked.has(ch));
  const missing = CORE_BRANCH_TARGETS.filter((ch) => !unlocked.has(ch));

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    recipes,
    firstDiscoveries,
    unlockedChars: Array.from(unlocked),
    branchCoverage: {
      targets: CORE_BRANCH_TARGETS,
      hit,
      missing,
    },
  };
}

function sqlString(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

/**
 * Compile validated seed recipes into an idempotent Cloudflare D1 SQLite migration.
 */
export function compileSeedSql(
  entries: readonly SeedReviewEntry[],
  options: { createdAt?: number; modelTag?: string; flavors?: Readonly<Record<string, string>> } = {}
): { sql: string; validation: SeedValidationResult } {
  const validation = validateSeedEntries(entries);
  if (!validation.valid) {
    throw new Error(`种子配方校验失败：\n- ${validation.errors.join("\n- ")}`);
  }

  const createdAt = options.createdAt ?? 0;
  const modelTag = options.modelTag ?? "seed";
  const flavors = options.flavors ?? {};

  const lines: string[] = [
    "-- Auto-generated by scripts/compile-seed-sql.ts from reviewed seed recipes.",
    `-- Seeded recipes: ${validation.recipes.length}, newly unlocked chars: ${validation.firstDiscoveries.length}`,
    "",
  ];

  if (validation.recipes.length > 0) {
    lines.push(
      "INSERT OR IGNORE INTO recipes (pair_key, char_a, char_b, result_char, reason, model, created_at) VALUES"
    );
    const rows = validation.recipes.map((r) => {
      const resultSql = r.result === null ? "NULL" : sqlString(r.result);
      return `  (${sqlString(r.pairKey)}, ${sqlString(r.charA)}, ${sqlString(r.charB)}, ${resultSql}, ${sqlString(r.reason)}, ${sqlString(modelTag)}, ${createdAt})`;
    });
    lines.push(`${rows.join(",\n")};`);
    lines.push("");
  }

  if (validation.firstDiscoveries.length > 0) {
    lines.push(
      "INSERT OR IGNORE INTO discovered_chars (char, first_pair_key, flavor, discovered_at) VALUES"
    );
    const rows = validation.firstDiscoveries.map((d) => {
      const flavor = String(flavors[d.char] ?? "").trim();
      return `  (${sqlString(d.char)}, ${sqlString(d.firstPairKey)}, ${sqlString(flavor)}, ${createdAt})`;
    });
    lines.push(`${rows.join(",\n")};`);
    lines.push("");
  }

  return {
    sql: lines.join("\n"),
    validation,
  };
}

export function renderSeedReviewMarkdown(doc: SeedReviewDocument): string {
  const validation = validateSeedEntries(doc.entries);
  const tier1 = doc.entries.filter((e) => e.tier === 1);
  const tier2 = doc.entries.filter((e) => e.tier === 2);

  const flavors = doc.flavors ?? {};
  const renderTable = (items: SeedReviewEntry[]) => {
    const header = [
      "| # | 组合 | 结果 | 字笺 | 思路备注 | 备选候选 | 审校状态 |",
      "| :-: | :-: | :-: | :-: | --- | --- | :-: |",
    ];
    const body = items.map((item, idx) => {
      const resText = item.result ?? "（无结果）";
      const flavorText = item.result && flavors[item.result] ? flavors[item.result] : "—";
      const altText =
        item.alternatives && item.alternatives.length > 0
          ? item.alternatives.map((a) => `${a.char}(${a.reason})`).join(" / ")
          : "—";
      const status = item.approved ? "已通过" : "待调整";
      return `| ${idx + 1} | ${item.a} + ${item.b} | **${resText}** | ${flavorText} | ${item.reason || "—"} | ${altText} | ${status} |`;
    });
    return [...header, ...body].join("\n");
  };

  const lines = [
    "# 沮诵（TSALONGS）五行开局种子审校报告",
    "",
    `- **生成时间**：${doc.meta.generatedAt}`,
    `- **模型配置**：\`${doc.meta.model}\`（reasoning: \`${doc.meta.reasoningMode}\`）`,
    `- **配方规模**：一阶 ${tier1.length} 组 + 二阶 ${tier2.length} 组 = 共 ${doc.entries.length} 组`,
    `- **全服解锁总字数**：${validation.unlockedChars.length} 字（含初始五行 5 字 + 新增 ${validation.firstDiscoveries.length} 字）`,
    `- **校验状态**：${validation.valid ? "通过（拓扑可达、字表合规）" : `存在 ${validation.errors.length} 项错误`}`,
    `- **核心枝干命中**（${validation.branchCoverage.hit.length} / ${validation.branchCoverage.targets.length}）：${validation.branchCoverage.hit.join(" ") || "无"}`,
    `- **尚未衍生参考枝干**：${validation.branchCoverage.missing.join(" ") || "无"}`,
  ];

  if (doc.meta.totalPromptTokens !== undefined) {
    lines.push(
      `- **Token 消耗**：Prompt ${doc.meta.totalPromptTokens}（Cache Hit ${doc.meta.totalCacheHitTokens ?? 0}）+ Completion ${doc.meta.totalCompletionTokens ?? 0}`
    );
  }

  lines.push(
    "",
    "> **审校方法**：直接编辑同目录下的 `seed-review.json`（修改 `result` / `reason`，或将不满意条目的 `approved` 设为 `false`），确认后在 `tsalongs` 目录下执行 `npm run seed:compile` 生成 `worker/migrations/0002_seed_recipes.sql`。",
    "",
    "## 一阶：五行基础碰撞（15 组）",
    "",
    renderTable(tier1),
    ""
  );

  if (tier2.length > 0) {
    lines.push("## 二阶：衍生扩展碰撞", "", renderTable(tier2), "");
  }

  if (validation.errors.length > 0) {
    lines.push("## 校验错误", "", ...validation.errors.map((e) => `- ${e}`), "");
  }

  if (validation.warnings.length > 0) {
    lines.push("## 校验提醒", "", ...validation.warnings.map((w) => `- ${w}`), "");
  }

  return lines.join("\n");
}
