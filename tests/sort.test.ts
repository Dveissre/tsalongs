import { describe, expect, it } from "vitest";
import { getTongyongIndex } from "../shared/tongyong-charset";
import type { CharPinyinEntry } from "../src/data/pinyin";
import { sortDiscoveredChars } from "../src/state/sort";

describe("sortDiscoveredChars", () => {
  const sample = ["金", "木", "水", "火", "土"];
  const dict = new Map<string, CharPinyinEntry>([
    ["金", { marked: "jīn", plain: "jin", level: 1 }],
    ["木", { marked: "mù", plain: "mu", level: 1 }],
    ["水", { marked: "shuǐ", plain: "shui", level: 1 }],
    ["火", { marked: "huǒ", plain: "huo", level: 1 }],
    ["土", { marked: "tǔ", plain: "tu", level: 1 }],
  ]);

  it("sorts by latest and earliest discovery order", () => {
    expect(sortDiscoveredChars(sample, "earliest", dict)).toEqual(["金", "木", "水", "火", "土"]);
    expect(sortDiscoveredChars(sample, "latest", dict)).toEqual(["土", "火", "水", "木", "金"]);
  });

  it("sorts by pinyin alphabetically", () => {
    expect(sortDiscoveredChars(sample, "pinyin", dict)).toEqual(["火", "金", "木", "水", "土"]);
  });

  it("sorts by Unicode code point ascending", () => {
    expect(sortDiscoveredChars(sample, "codepoint", dict)).toEqual(["土", "木", "水", "火", "金"]);
  });

  it("sorts by official Tongyong table order (1..8105)", () => {
    expect(getTongyongIndex("一")).toBe(1);
    const ordered = sortDiscoveredChars(["鑫", "土", "一", "淼"], "tongyong", dict);
    expect(ordered).toEqual(["一", "土", "鑫", "淼"]);
  });
});
