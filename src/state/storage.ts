import {
  STARTER_CHARS,
  isValidTongyongChar,
  normalizePairKey,
} from "../../shared/tongyong-charset.ts";

export const SAVE_STORAGE_KEY = "tsalongs:save:v1";
export const SAVE_SCHEMA_VERSION = 1 as const;

export const STARTER_FLAVORS: Readonly<Record<string, string>> = {
  金: "金曰从革",
  木: "木曰曲直",
  水: "水曰润下",
  火: "火曰炎上",
  土: "土爰稼穑",
};

const LEGACY_STARTER_FLAVORS: Readonly<Record<string, readonly string[]>> = {
  金: ["藏于山川，百炼成器", "百炼成器"],
  木: ["根入厚土，枝向长风", "枝向长风"],
  水: ["至柔无形，润物不争", "润物无声"],
  火: ["薪尽而传，照夜化形", "薪尽火传"],
  土: ["厚德载物，万物所归", "厚德载物"],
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
  bookmarks: string[];
  unreadChars: string[];
  failedPairs: string[];
  flavors: Record<string, string>;
  recipes: Record<string, LocalRecipeRecord>;
  milestones: Record<string, number>;
  unreadMilestones: string[];
  milestonesInitialized: boolean;
  updatedAt: number;
}

export function createInitialSaveState(now = Date.now()): LocalSaveState {
  return {
    version: SAVE_SCHEMA_VERSION,
    discovered: [...STARTER_CHARS],
    firstDiscoveries: [],
    bookmarks: [],
    unreadChars: [],
    failedPairs: [],
    flavors: { ...STARTER_FLAVORS },
    recipes: {},
    milestones: {},
    unreadMilestones: [],
    milestonesInitialized: true,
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
    ...state,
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

export function markAllMilestonesRead(
  state: LocalSaveState,
  now = Date.now()
): LocalSaveState {
  if (state.unreadMilestones.length === 0) return state;
  return {
    ...state,
    unreadMilestones: [],
    updatedAt: now,
  };
}

export function toggleBookmark(
  state: LocalSaveState,
  char: string,
  now = Date.now()
): LocalSaveState {
  if (!state.discovered.includes(char)) return state;
  const exists = state.bookmarks.includes(char);
  const bookmarks = exists
    ? state.bookmarks.filter((c) => c !== char)
    : [...state.bookmarks, char];
  return {
    ...state,
    bookmarks,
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

export function mergeSyncedFlavors(
  state: LocalSaveState,
  serverFlavors: Record<string, string>,
  now = Date.now()
): { state: LocalSaveState; changed: boolean } {
  const discoveredSet = new Set(state.discovered);
  let nextFlavors: Record<string, string> | null = null;
  for (const [ch, raw] of Object.entries(serverFlavors)) {
    if (!discoveredSet.has(ch) || typeof raw !== "string") continue;
    const trimmed = raw.trim().slice(0, 32);
    if (!trimmed || state.flavors[ch] === trimmed) continue;
    if (!nextFlavors) nextFlavors = { ...state.flavors };
    nextFlavors[ch] = trimmed;
  }
  if (!nextFlavors) return { state, changed: false };
  return {
    state: {
      ...state,
      flavors: nextFlavors,
      updatedAt: now,
    },
    changed: true,
  };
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

    const bookmarkSet = new Set<string>();
    if (Array.isArray(parsed.bookmarks)) {
      for (const item of parsed.bookmarks) {
        if (typeof item === "string" && discoveredSet.has(item)) {
          bookmarkSet.add(item);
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
          if (LEGACY_STARTER_FLAVORS[ch]?.includes(trimmed)) {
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

    const milestones: Record<string, number> = {};
    if (parsed.milestones && typeof parsed.milestones === "object") {
      for (const [id, ts] of Object.entries(parsed.milestones)) {
        if (typeof id === "string" && id.trim() && typeof ts === "number" && Number.isFinite(ts)) {
          milestones[id.trim()] = ts;
        }
      }
    }

    const unreadMilestonesSet = new Set<string>();
    if (Array.isArray(parsed.unreadMilestones)) {
      for (const item of parsed.unreadMilestones) {
        if (typeof item === "string" && typeof milestones[item] === "number") {
          unreadMilestonesSet.add(item);
        }
      }
    }

    const milestonesInitialized = parsed.milestonesInitialized === true;

    return {
      version: SAVE_SCHEMA_VERSION,
      discovered: Array.from(discoveredSet),
      firstDiscoveries: Array.from(firstSet),
      bookmarks: Array.from(bookmarkSet),
      unreadChars: Array.from(unreadSet),
      failedPairs: Array.from(failedSet),
      flavors,
      recipes,
      milestones,
      unreadMilestones: Array.from(unreadMilestonesSet),
      milestonesInitialized,
      updatedAt:
        typeof parsed.updatedAt === "number" && Number.isFinite(parsed.updatedAt)
          ? parsed.updatedAt
          : Date.now(),
    };
  } catch {
    return null;
  }
}

const SAVE_CODE_PREFIX = "TSAL1.";
const SAVE_CODE_KEY = new TextEncoder().encode("Tsalongs::Cangjie::JuSong::2026::v1");

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const sub = bytes.subarray(i, i + chunkSize);
    for (let j = 0; j < sub.length; j += 1) {
      binary += String.fromCharCode(sub[j]);
    }
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64UrlToBytes(input: string): Uint8Array | null {
  try {
    const normalized = input.replace(/-/g, "+").replace(/_/g, "/");
    const pad = (4 - (normalized.length % 4)) % 4;
    const binary = atob(normalized + "=".repeat(pad));
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      out[i] = binary.charCodeAt(i);
    }
    return out;
  } catch {
    return null;
  }
}

function computeSaveTag(bytes: Uint8Array): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < SAVE_CODE_KEY.length; i += 1) {
    h1 ^= SAVE_CODE_KEY[i];
    h1 = Math.imul(h1, 0x01000193);
  }
  for (let i = 0; i < bytes.length; i += 1) {
    const b = bytes[i];
    h1 ^= b;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= (b + ((i * 31) & 0xff)) & 0xff;
    h2 = Math.imul(h2, 0x85ebca6b);
    h2 ^= h2 >>> 13;
  }
  const part1 = (h1 >>> 0).toString(16).padStart(8, "0");
  const part2 = (h2 >>> 0).toString(16).padStart(8, "0");
  return `${part1}${part2}`;
}

function applyStreamCipher(data: Uint8Array, nonce: Uint8Array): Uint8Array {
  const out = new Uint8Array(data.length);
  let state =
    ((nonce[0] << 24) | (nonce[1] << 16) | (nonce[2] << 8) | nonce[3]) ^ 0x6d2b79f5;
  for (let i = 0; i < data.length; i += 1) {
    state = (Math.imul(state ^ (state >>> 15), 1 | state) + 0x9e3779b9) | 0;
    const keyByte = SAVE_CODE_KEY[i % SAVE_CODE_KEY.length];
    const mask = ((state >>> 16) ^ (state & 0xff) ^ keyByte ^ ((i * 131) & 0xff)) & 0xff;
    out[i] = data[i] ^ mask;
  }
  return out;
}

/**
 * Exports an obfuscated, integrity-checked save code (`TSAL1.<payload>.<tag>`).
 * Uses a 4-byte nonce + keyed PRNG XOR stream + 64-bit integrity tag so casual
 * text editing is prevented while staying fast and synchronous.
 */
export function exportSaveCode(state: LocalSaveState): string {
  const plainBytes = new TextEncoder().encode(JSON.stringify(state));
  const nonce = new Uint8Array(4);
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    crypto.getRandomValues(nonce);
  } else {
    const seed = (state.updatedAt ^ (plainBytes.length * 2654435761)) >>> 0;
    nonce[0] = (seed >>> 24) & 0xff;
    nonce[1] = (seed >>> 16) & 0xff;
    nonce[2] = (seed >>> 8) & 0xff;
    nonce[3] = seed & 0xff;
  }
  const cipher = applyStreamCipher(plainBytes, nonce);
  const packed = new Uint8Array(4 + cipher.length);
  packed.set(nonce, 0);
  packed.set(cipher, 4);
  const tag = computeSaveTag(packed);
  return `${SAVE_CODE_PREFIX}${bytesToBase64Url(packed)}.${tag}`;
}

/**
 * Parses either the new encrypted `TSAL1.` save code OR legacy plaintext JSON saves,
 * ensuring 100% backward compatibility for existing players.
 */
export function parseSaveInput(raw: string): LocalSaveState | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  if (trimmed.startsWith(SAVE_CODE_PREFIX)) {
    const rest = trimmed.slice(SAVE_CODE_PREFIX.length).replace(/\s+/g, "");
    const dotIdx = rest.lastIndexOf(".");
    if (dotIdx <= 0) return null;
    const payloadStr = rest.slice(0, dotIdx);
    const providedTag = rest.slice(dotIdx + 1).toLowerCase();
    if (!/^[0-9a-f]{16}$/.test(providedTag)) return null;

    const packed = base64UrlToBytes(payloadStr);
    if (!packed || packed.length <= 4) return null;
    if (computeSaveTag(packed) !== providedTag) return null;

    const nonce = packed.subarray(0, 4);
    const cipher = packed.subarray(4);
    const plainBytes = applyStreamCipher(cipher, nonce);
    try {
      const jsonText = new TextDecoder("utf-8", { fatal: true }).decode(plainBytes);
      return parseSaveJson(jsonText);
    } catch {
      return null;
    }
  }

  return parseSaveJson(trimmed);
}

export function loadLocalSave(storage: Pick<Storage, "getItem"> = localStorage): LocalSaveState {
  const raw = storage.getItem(SAVE_STORAGE_KEY);
  if (!raw) return createInitialSaveState();
  return parseSaveInput(raw) ?? createInitialSaveState();
}

export function persistLocalSave(
  state: LocalSaveState,
  storage: Pick<Storage, "setItem"> = localStorage
): void {
  try {
    storage.setItem(SAVE_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage quota or private-mode write failures so crafting flow is uninterrupted
  }
}

export function exportSaveJson(state: LocalSaveState): string {
  return JSON.stringify(state, null, 2);
}
