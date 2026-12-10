import { describe, expect, it } from "vitest";
import {
  STARTER_CHARS,
  TONGYONG_LEVEL_1,
  TONGYONG_LEVEL_2,
  TONGYONG_LEVEL_3,
  TONGYONG_TOTAL_COUNT,
  getCharLevel,
  isSingleCodePoint,
  isValidTongyongChar,
  normalizeCandidateChar,
  normalizePairKey,
} from "../shared/tongyong-charset";

describe("tongyong-charset", () => {
  it("contains exact 8,105 unique Tongyong characters across levels 1-3", () => {
    const l1 = Array.from(TONGYONG_LEVEL_1);
    const l2 = Array.from(TONGYONG_LEVEL_2);
    const l3 = Array.from(TONGYONG_LEVEL_3);
    expect(l1.length).toBe(3500);
    expect(l2.length).toBe(3000);
    expect(l3.length).toBe(1605);
    const all = new Set([...l1, ...l2, ...l3]);
    expect(all.size).toBe(TONGYONG_TOTAL_COUNT);
  });

  it("includes Five-Elements starter characters in level 1", () => {
    expect(STARTER_CHARS).toEqual(["金", "木", "水", "火", "土"]);
    for (const ch of STARTER_CHARS) {
      expect(getCharLevel(ch)).toBe(1);
      expect(isValidTongyongChar(ch)).toBe(true);
    }
  });

  it("handles astral-plane level-3 characters by Unicode code point", () => {
    expect(isSingleCodePoint("𤩽")).toBe(true);
    expect("𤩽".length).toBe(2);
    expect(getCharLevel("𤩽")).toBe(3);
    expect(isValidTongyongChar("𤩽")).toBe(true);
    expect(isSingleCodePoint("水火")).toBe(false);
  });

  it("normalizes unambiguous traditional forms to simplified", () => {
    expect(normalizeCandidateChar("氣")).toBe("气");
    expect(normalizeCandidateChar("萬")).toBe("万");
    expect(normalizeCandidateChar("水")).toBe("水");
    expect(normalizeCandidateChar("蒸汽")).toBeNull();
    expect(normalizeCandidateChar("A")).toBeNull();
  });

  it("produces order-independent symmetric pair keys", () => {
    const ab = normalizePairKey("水", "火");
    const ba = normalizePairKey("火", "水");
    expect(ab.pairKey).toBe(ba.pairKey);
    expect(ab.charA).toBe(ba.charA);
    expect(ab.charB).toBe(ba.charB);
  });
});
