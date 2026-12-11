import { describe, expect, it } from "vitest";
import { buildAdaptiveDepthBins } from "../src/ui/stats-modal";

describe("stats-modal adaptive depth binning", () => {
  it("keeps individual D0..D15 bars for shallow progress", () => {
    const map = new Map<number, string[]>([
      [0, ["金", "木", "水", "火", "土"]],
      [1, ["汽", "斧"]],
      [10, ["人"]],
    ]);
    const bins = buildAdaptiveDepthBins(map, 10);
    expect(bins.length).toBe(11);
    expect(bins[0]).toMatchObject({ label: "D0", count: 5 });
    expect(bins[1]).toMatchObject({ label: "D1", count: 2 });
    expect(bins[10]).toMatchObject({ label: "D10", count: 1, chars: ["人"] });
  });

  it("groups 61-layer deep progress into clean 5-depth intervals with preserved example chars", () => {
    const map = new Map<number, string[]>([
      [0, ["金", "木", "水", "火", "土"]],
      [1, ["汽"]],
      [5, ["家"]],
      [6, ["人"]],
      [60, ["龙"]],
      [61, ["蠼"]],
    ]);
    const bins = buildAdaptiveDepthBins(map, 61);
    // D0 + 1..5, 6..10, ..., 56..60, D61 => 14 bars total
    expect(bins.length).toBe(14);
    expect(bins[0].label).toBe("D0");
    expect(bins[1]).toMatchObject({ label: "1–5", count: 2, chars: ["汽", "家"] });
    expect(bins[2]).toMatchObject({ label: "6–10", count: 1, chars: ["人"] });
    expect(bins[12]).toMatchObject({ label: "56–60", count: 1, chars: ["龙"] });
    expect(bins[13]).toMatchObject({ label: "D61", count: 1, chars: ["蠼"] });
  });
});
