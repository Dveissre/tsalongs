import {
  STARTER_CHARS,
  isValidTongyongChar,
  normalizePairKey,
} from "../../shared/tongyong-charset.ts";

export const SAVE_STORAGE_KEY = "tsalongs:save:v1";
export const SAVE_SCHEMA_VERSION = 1 as const;

export const STARTER_FLAVORS: Readonly<Record<string, string>> = {
  金: "百炼成器",
  木: "枝向长风",
  水: "润物无声",
  火: "薪尽火传",
  土: "厚德载物",
};

const LEGACY_STARTER_FLAVORS: Readonly<Record<string, string>> = {
  金: "藏于山川，百炼成器",
  木: "根入厚土，枝向长风",
  水: "至柔无形，润物不争",
  火: "薪尽而传，照夜化形",
  土: "厚德载物，万物所归",
};

export interface LocalRecipeRecord {
  pairKey: string;
  a: string;
  b: string;
  result: string;
  reason: string;
  discoveredAt: number;
}

export interface LocalSaveState {
  version: typeof SAVE_SCHEMA_VERSION;
  discovered: string[];
  firstDiscoveries: string[];
  unreadChars: string[];
  failedPairs: string[];
  flavors: Record<string, string>;
  recipes: Record<string, LocalRecipeRecord>;
  updatedAt: number;
}

export function createInitialSaveState(now = Date.now()): LocalSaveState {
  return {
    version: SAVE_SCHEMA_VERSION,
    discovered: [...STARTER_CHARS],
    firstDiscoveries: [],
    unreadChars: [],
    failedPairs: [],
    flavors: { ...STARTER_FLAVORS },
    recipes: {},
    updatedAt: now,
  };
}

export function recordDiscovery(
  state: LocalSaveState,
  input: {
    a: string;
    b: string;
    result: string;
    reason: string;
    flavor?: string;
    isFirstDiscovery: boolean;
  },
  now = Date.now()
): LocalSaveState {
  if (!isValidTongyongChar(input.result)) return state;
  const { pairKey, charA, charB } = normalizePairKey(input.a, input.b);
  const isNewPersonal = !state.discovered.includes(input.result);
  const discovered = isNewPersonal
    ? [...state.discovered, input.result]
    : state.discovered;
  const firstDiscoveries =
    input.isFirstDiscovery && !state.firstDiscoveries.includes(input.result)
      ? [...state.firstDiscoveries, input.result]
      : state.firstDiscoveries;
  const unreadChars =
    isNewPersonal && !state.unreadChars.includes(input.result)
      ? [...state.unreadChars, input.result]
      : state.unreadChars;
  const failedPairs = state.failedPairs.includes(pairKey)
    ? state.failedPairs.filter((k) => k !== pairKey)
    : state.failedPairs;

  const flavors =
    input.flavor && input.flavor.trim()
      ? { ...state.flavors, [input.result]: input.flavor.trim() }
      : state.flavors;

  const recipes: Record<string, LocalRecipeRecord> = {
    ...state.recipes,
    [pairKey]: {
      pairKey,
      a: charA,
      b: charB,
      result: input.result,
      reason: input.reason,
      discoveredAt: state.recipes[pairKey]?.discoveredAt ?? now,
    },
  };

  return {
    version: SAVE_SCHEMA_VERSION,
    discovered,
    firstDiscoveries,
    unreadChars,
    failedPairs,
    flavors,
    recipes,
    updatedAt: now,
  };
}

export function recordFailedPair(
  state: LocalSaveState,
  a: string,
  b: string,
  now = Date.now()
): LocalSaveState {
  if (!isValidTongyongChar(a) || !isValidTongyongChar(b)) return state;
  const { pairKey } = normalizePairKey(a, b);
  if (state.failedPairs.includes(pairKey)) return state;
  return {
    ...state,
    failedPairs: [...state.failedPairs, pairKey],
    updatedAt: now,
  };
}

export function markCharRead(
  state: LocalSaveState,
  char: string,
  now = Date.now()
): LocalSaveState {
  if (!state.unreadChars.includes(char)) return state;
  return {
    ...state,
    unreadChars: state.unreadChars.filter((c) => c !== char),
    updatedAt: now,
  };
}

export function hasExploredPair(
  state: LocalSaveState,
  a: string,
  b: string
): boolean {
  if (!isValidTongyongChar(a) || !isValidTongyongChar(b)) return false;
  const { pairKey } = normalizePairKey(a, b);
  return Boolean(state.recipes[pairKey]) || state.failedPairs.includes(pairKey);
}

export function getRecipesForChar(
  state: LocalSaveState,
  char: string
): LocalRecipeRecord[] {
  return Object.values(state.recipes)
    .filter((r) => r.result === char)
    .sort((a, b) => a.discoveredAt - b.discoveredAt);
}

export function parseSaveJson(raw: string): LocalSaveState | null {
  try {
    const parsed = JSON.parse(raw) as Partial<LocalSaveState> | null;
    if (!parsed || typeof parsed !== "object") return null;
    if (parsed.version !== SAVE_SCHEMA_VERSION) return null;

    const discoveredSet = new Set<string>(STARTER_CHARS);
    if (Array.isArray(parsed.discovered)) {
      for (const item of parsed.discovered) {
        if (typeof item === "string" && isValidTongyongChar(item)) {
          discoveredSet.add(item);
        }
      }
    }

    const firstSet = new Set<string>();
    if (Array.isArray(parsed.firstDiscoveries)) {
      for (const item of parsed.firstDiscoveries) {
        if (typeof item === "string" && discoveredSet.has(item)) {
          firstSet.add(item);
        }
      }
    }

    const unreadSet = new Set<string>();
    if (Array.isArray(parsed.unreadChars)) {
      for (const item of parsed.unreadChars) {
        if (typeof item === "string" && discoveredSet.has(item)) {
          unreadSet.add(item);
        }
      }
    }

    const failedSet = new Set<string>();
    if (Array.isArray(parsed.failedPairs)) {
      for (const item of parsed.failedPairs) {
        if (typeof item === "string" && item.includes("|")) {
          const [x, y] = item.split("|");
          if (x && y && isValidTongyongChar(x) && isValidTongyongChar(y)) {
            failedSet.add(normalizePairKey(x, y).pairKey);
          }
        }
      }
    }

    const flavors: Record<string, string> = { ...STARTER_FLAVORS };
    if (parsed.flavors && typeof parsed.flavors === "object") {
      for (const [ch, text] of Object.entries(parsed.flavors)) {
        if (isValidTongyongChar(ch) && typeof text === "string" && text.trim()) {
          const trimmed = text.trim();
          if (LEGACY_STARTER_FLAVORS[ch] === trimmed) {
            flavors[ch] = STARTER_FLAVORS[ch];
          } else {
            flavors[ch] = trimmed.slice(0, 32);
          }
        }
      }
    }

    const recipes: Record<string, LocalRecipeRecord> = {};
    if (parsed.recipes && typeof parsed.recipes === "object") {
      for (const value of Object.values(parsed.recipes)) {
        if (!value || typeof value !== "object") continue;
        const { a, b, result, reason, discoveredAt } = value;
        if (
          typeof a !== "string" ||
          typeof b !== "string" ||
          typeof result !== "string" ||
          !isValidTongyongChar(a) ||
          !isValidTongyongChar(b) ||
          !isValidTongyongChar(result)
        ) {
          continue;
        }
        const normalized = normalizePairKey(a, b);
        recipes[normalized.pairKey] = {
          pairKey: normalized.pairKey,
          a: normalized.charA,
          b: normalized.charB,
          result,
          reason: typeof reason === "string" ? reason.slice(0, 32) : "",
          discoveredAt:
            typeof discoveredAt === "number" && Number.isFinite(discoveredAt)
              ? discoveredAt
              : Date.now(),
        };
        discoveredSet.add(result);
        failedSet.delete(normalized.pairKey);
      }
    }

    return {
      version: SAVE_SCHEMA_VERSION,
      discovered: Array.from(discoveredSet),
      firstDiscoveries: Array.from(firstSet),
      unreadChars: Array.from(unreadSet),
      failedPairs: Array.from(failedSet),
      flavors,
      recipes,
      updatedAt:
        typeof parsed.updatedAt === "number" && Number.isFinite(parsed.updatedAt)
          ? parsed.updatedAt
          : Date.now(),
    };
  } catch {
    return null;
  }
}

export function loadLocalSave(storage: Pick<Storage, "getItem"> = localStorage): LocalSaveState {
  const raw = storage.getItem(SAVE_STORAGE_KEY);
  if (!raw) return createInitialSaveState();
  return parseSaveJson(raw) ?? createInitialSaveState();
}

export function persistLocalSave(
  state: LocalSaveState,
  storage: Pick<Storage, "setItem"> = localStorage
): void {
  storage.setItem(SAVE_STORAGE_KEY, JSON.stringify(state));
}

export function exportSaveJson(state: LocalSaveState): string {
  return JSON.stringify(state, null, 2);
}
