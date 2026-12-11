export type ApiErrorCode =
  | "INVALID_REQUEST"
  | "INVALID_CHAR"
  | "CHAR_NOT_UNLOCKED"
  | "UNAUTHORIZED"
  | "TURNSTILE_FAILED"
  | "IP_RATE_LIMITED"
  | "DAILY_CAP_REACHED"
  | "UPSTREAM_ERROR"
  | "ORIGIN_FORBIDDEN"
  | "SERVER_MISCONFIGURED";

export interface ApiErrorResponse {
  error: string;
  code: ApiErrorCode;
}

export interface SessionRequest {
  turnstileToken?: string;
}

export interface SessionResponse {
  token: string;
  expiresAt: number;
}

export interface CraftRequest {
  a: string;
  b: string;
}

export interface CraftResponse {
  pairKey: string;
  a: string;
  b: string;
  result: string | null;
  reason: string;
  flavor: string;
  cached: boolean;
  isFirstDiscovery: boolean;
  totalDiscovered: number;
}

export interface StatsResponse {
  starterChars: readonly string[];
  starterFlavors?: Record<string, string>;
  totalPool: number;
  totalDiscovered: number;
  totalRecipes: number;
  dailyCapReached: boolean;
}

export interface FlavorsRequest {
  chars: string[];
}

export interface FlavorsResponse {
  flavors: Record<string, string>;
}

export interface AdminLookupResponse {
  pairKey: string;
  a: string;
  b: string;
  exists: boolean;
  result: string | null;
  reason: string;
  model: string;
  flavor: string;
  createdAt: number | null;
}

export interface AdminRankedCandidate {
  rank: number;
  char: string;
  reason: string;
  existingFlavor: string;
}

export interface AdminRerollResponse {
  pairKey: string;
  a: string;
  b: string;
  impossible: boolean;
  candidates: AdminRankedCandidate[];
}

export interface AdminDraftResponse {
  pairKey: string;
  a: string;
  b: string;
  result: string;
  reason: string;
  flavor: string;
  existingFlavor: string;
}

export interface AdminOverrideRequest {
  a: string;
  b: string;
  result: string | null;
  reason: string;
  flavor?: string;
  overwriteFlavor?: boolean;
  deleteRecipe?: boolean;
}

export interface AdminOverrideResponse {
  ok: true;
  deleted?: boolean;
  hidden?: boolean;
  pairKey: string;
  a: string;
  b: string;
  result: string | null;
  reason: string;
  flavor: string;
  totalDiscovered: number;
}

export interface AdminVerifyResponse {
  ok: true;
  totalDiscovered: number;
  totalRecipes: number;
  totalPresets: number;
  model: string;
}

export interface AdminCharRecipeItem {
  pairKey: string;
  a: string;
  b: string;
  result: string;
  reason: string;
  source: string;
  fromLive: boolean;
  aDepth: number | null;
  bDepth: number | null;
  depth: number | null;
}

export interface AdminSynthesisStep {
  depth: number;
  pairKey: string;
  a: string;
  b: string;
  result: string;
  reason: string;
  source: string;
  fromLive: boolean;
}

export interface AdminSynthesisTreeNode {
  char: string;
  depth: number;
  isStarter: boolean;
  refOnly?: boolean;
  pairKey?: string;
  reason?: string;
  source?: string;
  fromLive?: boolean;
  children?: [AdminSynthesisTreeNode, AdminSynthesisTreeNode];
}

export interface AdminCharInfoResponse {
  char: string;
  level: 1 | 2 | 3 | null;
  isStarter: boolean;
  discovered: boolean;
  flavor: string;
  flavorIsPreset?: boolean;
  firstPairKey: string | null;
  discoveredAt: number | null;
  reachable: boolean;
  depth: number | null;
  tree: AdminSynthesisTreeNode | null;
  steps: AdminSynthesisStep[];
  incomingRecipes: AdminCharRecipeItem[];
  outgoingCount: number;
  outgoingSamples: AdminCharRecipeItem[];
}

export interface AdminFlavorUpdateRequest {
  char: string;
  flavor?: string;
  regenerate?: boolean;
}

export interface AdminFlavorUpdateResponse {
  ok: true;
  char: string;
  flavor: string;
  discovered: boolean;
  preset?: boolean;
}

export interface AdminReverseCandidate {
  rank: number;
  pairKey: string;
  a: string;
  b: string;
  reason: string;
  aDepth: number;
  bDepth: number;
  newDepth: number;
}

export interface AdminReverseRerollResponse {
  char: string;
  currentDepth: number | null;
  candidates: AdminReverseCandidate[];
  filteredCount: number;
  existingPairKeys: string[];
}

export interface AdminMonitorDiscoveryItem {
  char: string;
  level: 1 | 2 | 3 | null;
  tongyongIndex: number | null;
  firstPairKey: string | null;
  flavor: string;
  reason: string;
  model: string;
  discoveredAt: number;
}

export interface AdminMonitorRecipeItem {
  pairKey: string;
  a: string;
  b: string;
  result: string | null;
  reason: string;
  model: string;
  createdAt: number;
}

export interface AdminMonitorDailyUsageItem {
  day: string;
  llmCalls: number;
  updatedAt: number;
}

export interface AdminRuntimeConfigResponse {
  ok: boolean;
  dailyLlmCap: number;
  dailyLlmCapOverride: number | null;
  dailyLlmCapDefault: number;
  ipRateLimitMax: number;
  ipRateLimitMaxOverride: number | null;
  ipRateLimitMaxDefault: number;
  ipRateLimitWindowSec: number;
  updatedAt: number;
}

export interface AdminRuntimeConfigUpdateRequest {
  /** Positive integer to override daily cap, or null to restore wrangler.toml default */
  dailyLlmCap?: number | null;
  /** Positive integer to override per-IP rate limit per window, or null to restore default */
  ipRateLimitMax?: number | null;
}

export interface AdminMonitorResponse {
  serverTime: number;
  todayKey: string;
  totalPool: number;
  totalDiscovered: number;
  totalRecipes: number;
  totalNullRecipes: number;
  totalPresets: number;
  totalPresetFlavors: number;
  todayDiscovered: number;
  todayRecipes: number;
  todayLlmCalls: number;
  dailyLlmCap: number;
  runtimeConfig?: AdminRuntimeConfigResponse;
  levelCounts: {
    l1: number;
    l2: number;
    l3: number;
  };
  recentDiscoveries: AdminMonitorDiscoveryItem[];
  recentRecipes: AdminMonitorRecipeItem[];
  dailyUsageHistory: AdminMonitorDailyUsageItem[];
}
