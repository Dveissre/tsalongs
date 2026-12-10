export interface CharPinyinEntry {
  marked: string;
  plain: string;
  level: 1 | 2 | 3;
}

export type PinyinDict = ReadonlyMap<string, CharPinyinEntry>;

interface RawPinyinJson {
  v: number;
  count: number;
  chars: Record<string, [string, string, 1 | 2 | 3]>;
}

let cachedPromise: Promise<PinyinDict> | null = null;

export function loadPinyinDict(): Promise<PinyinDict> {
  if (!cachedPromise) {
    cachedPromise = fetch("./data/char-pinyin.json")
      .then((res) => (res.ok ? (res.json() as Promise<RawPinyinJson>) : null))
      .then((json) => {
        const map = new Map<string, CharPinyinEntry>();
        if (json?.chars) {
          for (const [ch, tuple] of Object.entries(json.chars)) {
            map.set(ch, {
              marked: tuple[0],
              plain: tuple[1],
              level: tuple[2],
            });
          }
        }
        return map;
      })
      .catch(() => new Map<string, CharPinyinEntry>());
  }
  return cachedPromise;
}

export function matchesCharQuery(
  dict: PinyinDict,
  char: string,
  rawQuery: string
): boolean {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return true;
  if (char.includes(q)) return true;
  const entry = dict.get(char);
  if (!entry) return false;
  const parts = entry.plain.split(" ");
  return parts.some((p) => p.startsWith(q)) || entry.marked.toLowerCase().includes(q);
}
