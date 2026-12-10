import { describe, expect, it } from "vitest";
import type { LocalRecipeRecord } from "../src/state/storage";
import {
  buildSynthesisTree,
  computeDefaultTreeZoom,
  computePlayerLineage,
} from "../src/ui/synthesis-tree";

describe("synthesis-tree lineage & duplicate expansion", () => {
  const recipes: Record<string, LocalRecipeRecord> = {
    "土|木": { pairKey: "土|木", a: "土", b: "木", result: "筑", reason: "土木营造", discoveredAt: 1 },
    "筑|筑": { pairKey: "筑|筑", a: "筑", b: "筑", result: "建", reason: "两筑叠建", discoveredAt: 2 },
    "建|木": { pairKey: "建|木", a: "建", b: "木", result: "栋", reason: "建木成栋", discoveredAt: 3 },
  };

  it("computes shortest player lineage from Five Elements", () => {
    const res = computePlayerLineage("栋", recipes);
    expect(res.reachable).toBe(true);
    expect(res.depth).toBe(3);
    expect(res.stepsCount).toBe(3);
    expect(res.edgeMap.get("建")?.pairKey).toBe("筑|筑");
  });

  it("folds duplicate subtrees by default and expands all duplicates when enabled", () => {
    const lineage = computePlayerLineage("建", recipes);

    const folded = buildSynthesisTree("建", lineage.edgeMap, false);
    expect(folded.hasDuplicates).toBe(true);
    const [leftF, rightF] = folded.root.children ?? [];
    expect(leftF?.char).toBe("筑");
    expect(leftF?.children?.length).toBe(2);
    expect(rightF?.char).toBe("筑");
    expect(rightF?.refOnly).toBe(true);
    expect(rightF?.children).toBeUndefined();

    const expanded = buildSynthesisTree("建", lineage.edgeMap, true);
    const [leftE, rightE] = expanded.root.children ?? [];
    expect(leftE?.children?.length).toBe(2);
    expect(rightE?.refOnly).toBeUndefined();
    expect(rightE?.children?.length).toBe(2);
  });

  it("fits width by default for moderate trees and floors deeper trees at 60%", () => {
    expect(computeDefaultTreeZoom(420, 600)).toBe(1);
    expect(computeDefaultTreeZoom(800, 600)).toBe(0.75);
    expect(computeDefaultTreeZoom(1500, 600)).toBe(0.6);
  });
});
