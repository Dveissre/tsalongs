import { describe, expect, it } from "vitest";
import { cleanFlavor, resolveReverseCandidates, resolveSynthesisCandidates } from "../worker/src/deepseek";

describe("cleanFlavor", () => {
  it("strips punctuation/whitespace and enforces 4-char cap", () => {
    expect(cleanFlavor("百炼成器。")).toBe("百炼成器");
    expect(cleanFlavor("「润物无声」！")).toBe("润物无声");
    expect(cleanFlavor("藏于山川，百炼成器")).toBe("藏于山川");
  });
});

describe("resolveSynthesisCandidates", () => {
  it("picks the first valid candidate, keeps alternatives, and cleans plain-language rationale", () => {
    const raw = JSON.stringify({
      candidates: [
        { char: "汽", reason: "水遇烈火受热蒸发成水汽。" },
        { char: "灭", reason: "以水浇火使其熄灭！" },
      ],
      impossible: false,
    });
    expect(resolveSynthesisCandidates(raw, "水", "火")).toEqual({
      result: "汽",
      reason: "水遇烈火受热蒸发成水汽",
      alternatives: [{ char: "灭", reason: "以水浇火使其熄灭" }],
    });
  });

  it("skips echoed input chars, duplicates, and multi-char strings to fall back cleanly", () => {
    const raw = JSON.stringify({
      candidates: [
        { char: "水", reason: "原字重复" },
        { char: "蒸汽", reason: "非单字" },
        { char: "氣", reason: "繁体可自动归一为简体气" },
        { char: "气", reason: "去重" },
      ],
      impossible: false,
    });
    expect(resolveSynthesisCandidates(raw, "水", "火")).toEqual({
      result: "气",
      reason: "繁体可自动归一为简体气",
      alternatives: [],
    });
  });

  it("returns deterministic null result when model marks impossible", () => {
    const raw = JSON.stringify({ candidates: [], impossible: true });
    expect(resolveSynthesisCandidates(raw, "金", "木")).toEqual({
      result: null,
      reason: "",
      alternatives: [],
    });
  });

  it("returns null (upstream error) on malformed JSON", () => {
    expect(resolveSynthesisCandidates("not-json", "水", "火")).toBeNull();
  });
});

describe("resolveReverseCandidates", () => {
  it("normalizes pair keys, deduplicates reversed pairs, and skips target self-reference", () => {
    const raw = JSON.stringify({
      candidates: [
        { a: "汽", b: "水", reason: "包含目标字自身应跳过" },
        { a: "火", b: "水", reason: "水遇烈火受热蒸发成水汽。" },
        { a: "水", b: "火", reason: "顺序调换应去重" },
        { a: "气", b: "水", reason: "水化热气即汽！" },
      ],
    });
    expect(resolveReverseCandidates(raw, "汽")).toEqual([
      { pairKey: "水|火", a: "水", b: "火", reason: "水遇烈火受热蒸发成水汽" },
      { pairKey: "气|水", a: "气", b: "水", reason: "水化热气即汽" },
    ]);
  });
});
