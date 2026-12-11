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

export interface AdminReportLayerItem {
  depth: number;
  total: number;
  discovered: number;
  undiscovered: number;
  l1: number;
  l2: number;
  l3: number;
  l1Discovered: number;
  l2Discovered: number;
  l3Discovered: number;
  liveShortestCount: number;
}

export interface AdminReportLevelStat {
  total: number;
  discovered: number;
  meanDepthAll: number;
  meanDepthDiscovered: number;
}

export interface AdminReportHubItem {
  char: string;
  level: 1 | 2 | 3 | null;
  tongyongIndex: number | null;
  depth: number | null;
  discovered: boolean;
  outDegree: number;
  liveOutDegree: number;
  inDegree: number;
  liveInDegree: number;
  shortestPair: string;
  fromLive: boolean;
}

/**
 * Compact per-character tuple for instant client-side drill-down without extra D1 queries:
 * [char, tongyongIndex, level(1|2|3), depth(-1 if unreachable), discovered(0|1), outDegree, inDegree, shortestPair, fromLive(0|1)]
 */
export type AdminReportCharTuple = [
  string,
  number,
  1 | 2 | 3,
  number,
  0 | 1,
  number,
  number,
  string,
  0 | 1,
];

export interface AdminReportResponse {
  generatedAt: number;
  totalPool: number;
  discoveredCount: number;
  undiscoveredCount: number;
  reachableCount: number;
  unreachableChars: string[];
  mergedActiveEdges: number;
  liveRecipesTotal: number;
  liveValidRecipes: number;
  liveNullRecipes: number;
  liveAiRecipes: number;
  livePresetPromoted: number;
  liveSeedRecipes: number;
  liveAdminRecipes: number;
  presetsTotal: number;
  presetsRemainingHidden: number;
  maxDepth: number;
  meanDepthAll: number;
  meanDepthDiscovered: number;
  shortcutCharsCount: number;
  layers: AdminReportLayerItem[];
  levelSummary: {
    l1: AdminReportLevelStat;
    l2: AdminReportLevelStat;
    l3: AdminReportLevelStat;
  };
  charTuples: AdminReportCharTuple[];
  undiscoveredHubs: AdminReportHubItem[];
  globalHubs: AdminReportHubItem[];
  liveHubs: AdminReportHubItem[];
  topConvergent: AdminReportHubItem[];
  deepUndiscoveredL1: AdminReportHubItem[];
  shallowL3: AdminReportHubItem[];
}
