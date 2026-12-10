import { describe, expect, it } from "vitest";
import {
  buildTier1Pairs,
  buildTier2Pairs,
  compileSeedSql,
  validateSeedEntries,
  type SeedReviewEntry,
} from "../shared/seed-compiler";

describe("seed-compiler", () => {
  it("builds exactly 15 unordered Five-Elements Tier 1 pairs including self-pairs", () => {
    const pairs = buildTier1Pairs();
    expect(pairs).toHaveLength(15);
    const keys = new Set(pairs.map((p) => p.pairKey));
    expect(keys.size).toBe(15);
    expect(keys.has("木|木")).toBe(true);
    expect(keys.has("火|水") || keys.has("水|火")).toBe(true);
  });

  it("builds Tier 2 pairs with balanced round-robin coverage across all 5 starters without duplicates", () => {
    const tier1 = buildTier1Pairs();
    const existing = new Set(tier1.map((p) => p.pairKey));
    const tier2 = buildTier2Pairs(["林", "炎", "泥", "汽", "炭", "木"], existing, 15);
    expect(tier2).toHaveLength(15);
    for (const p of tier2) {
      expect(existing.has(p.pairKey)).toBe(false);
    }
    expect(tier2[0].pairKey).toBe("林|林");
    expect(tier2[1].pairKey).toBe("炎|炎");
    const startersSeen = new Set(
      tier2.slice(5).flatMap((p) => [p.a, p.b]).filter((ch) => "金木水火土".includes(ch))
    );
    expect(startersSeen.size).toBe(5);
  });

  it("validates topological reachability and compiles idempotent D1 SQL", () => {
    const entries: SeedReviewEntry[] = [
      {
        tier: 1,
        pairKey: "木|木",
        a: "木",
        b: "木",
        result: "林",
        reason: "双木成林",
        approved: true,
      },
      {
        tier: 2,
        pairKey: "林|木",
        a: "林",
        b: "木",
        result: "森",
        reason: "三木成森",
        approved: true,
      },
      {
        tier: 2,
        pairKey: "林|金",
        a: "林",
        b: "金",
        result: null,
        reason: "",
        approved: true,
      },
    ];

    const { sql, validation } = compileSeedSql(entries, {
      createdAt: 0,
      modelTag: "seed",
      flavors: { 林: "万木归幽", 森: "众木参天" },
    });
    expect(validation.valid).toBe(true);
    expect(validation.firstDiscoveries).toEqual([
      { char: "林", firstPairKey: "木|木" },
      { char: "森", firstPairKey: "木|林" },
    ]);
    expect(sql).toContain("INSERT OR IGNORE INTO recipes");
    expect(sql).toContain("INSERT OR IGNORE INTO discovered_chars (char, first_pair_key, flavor, discovered_at)");
    expect(sql).toContain("'万木归幽'");
    expect(sql).toContain("NULL");
  });

  it("rejects unreachable Tier 2 recipes and echoed input characters", () => {
    const badEntries: SeedReviewEntry[] = [
      {
        tier: 2,
        pairKey: "人|木",
        a: "人",
        b: "木",
        result: "休",
        reason: "人倚木而休",
        approved: true,
      },
      {
        tier: 1,
        pairKey: "水|火",
        a: "水",
        b: "火",
        result: "水",
        reason: "非法原字",
        approved: true,
      },
    ];
    const result = validateSeedEntries(badEntries);
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => e.includes("不可从初始五行逐步可达"))).toBe(true);
    expect(result.errors.some((e) => e.includes("禁止原样返回输入字"))).toBe(true);
  });
});
