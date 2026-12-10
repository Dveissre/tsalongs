import { getTongyongIndex } from "../../shared/tongyong-charset.ts";
import type { PinyinDict } from "../data/pinyin.ts";

export type CharSortMode = "latest" | "earliest" | "pinyin" | "codepoint" | "tongyong";

export const CHAR_SORT_OPTIONS: ReadonlyArray<{ value: CharSortMode; label: string }> = [
  { value: "latest", label: "最新" },
  { value: "earliest", label: "最早" },
  { value: "pinyin", label: "拼音" },
  { value: "codepoint", label: "码位" },
  { value: "tongyong", label: "通规" },
];

export function isCharSortMode(value: string): value is CharSortMode {
  return (
    value === "latest" ||
    value === "earliest" ||
    value === "pinyin" ||
    value === "codepoint" ||
    value === "tongyong"
  );
}

function getPrimaryPinyin(dict: PinyinDict, char: string): string {
  const entry = dict.get(char);
  if (!entry) return "\uffff";
  return entry.plain.split(" ")[0] || "\uffff";
}

function compareCodePoint(a: string, b: string): number {
  return (a.codePointAt(0) ?? 0) - (b.codePointAt(0) ?? 0);
}

export function sortDiscoveredChars(
  chars: readonly string[],
  mode: CharSortMode,
  pinyinDict: PinyinDict
): string[] {
  if (mode === "earliest") return [...chars];
  if (mode === "latest") return [...chars].reverse();

  const copy = [...chars];
  if (mode === "codepoint") {
    return copy.sort(compareCodePoint);
  }
  if (mode === "tongyong") {
    return copy.sort((a, b) => getTongyongIndex(a) - getTongyongIndex(b));
  }
  // mode === "pinyin"
  return copy.sort((a, b) => {
    const pyA = getPrimaryPinyin(pinyinDict, a);
    const pyB = getPrimaryPinyin(pinyinDict, b);
    if (pyA !== pyB) return pyA < pyB ? -1 : 1;
    const mA = pinyinDict.get(a)?.marked ?? "";
    const mB = pinyinDict.get(b)?.marked ?? "";
    if (mA !== mB) return mA < mB ? -1 : 1;
    return compareCodePoint(a, b);
  });
}
