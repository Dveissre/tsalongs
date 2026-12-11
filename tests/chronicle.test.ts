import { describe, expect, it } from "vitest";
import { TONGYONG_LEVEL_3, isValidTongyongChar } from "../shared/tongyong-charset";
import {
  CHRONICLE_MILESTONES,
  PERIODIC_ELEMENTS,
  TONGYONG_ELEMENT_CHARS,
  evaluateChronicle,
  syncMilestones,
} from "../src/state/chronicle";
import { computePlayerStats } from "../src/ui/stats-modal";
import {
  createInitialSaveState,
  markAllMilestonesRead,
  parseSaveJson,
  recordDiscovery,
  recordFailedPair,
} from "../src/state/storage";

describe("chronicle (纪略) milestones", () => {
  it("defines 22 milestones across 4 volumes and 113 valid Tongyong periodic elements", () => {
    expect(CHRONICLE_MILESTONES).toHaveLength(22);
    expect(PERIODIC_ELEMENTS).toHaveLength(118);
    expect(TONGYONG_ELEMENT_CHARS).toHaveLength(113);

    for (const ch of TONGYONG_ELEMENT_CHARS) {
      expect(isValidTongyongChar(ch)).toBe(true);
    }
    const missing = PERIODIC_ELEMENTS.filter((e) => e.missing);
    expect(missing.map((e) => e.atomicNumber)).toEqual([112, 113, 116, 117, 118]);
    for (const el of missing) {
      expect(isValidTongyongChar(el.char)).toBe(false);
    }
  });

  it("starts at 0/22 unlocked on a fresh Five-Elements save", () => {
    const fresh = createInitialSaveState(1000);
    const statuses = evaluateChronicle(fresh);
    expect(statuses.filter((s) => s.unlocked)).toHaveLength(0);

    const elements = statuses.find((s) => s.def.id === "bowu_elements");
    expect(elements?.current).toBe(1); // 金 is in starters
    expect(elements?.total).toBe(113);

    const ret = statuses.find((s) => s.def.id === "yw_return");
    expect(ret?.unlocked).toBe(false);
  });

  it("retroactively syncs legacy v1 saves into unreadMilestones without breaking schema compatibility", () => {
    const legacyJson = JSON.stringify({
      version: 1,
      discovered: ["金", "木", "水", "火", "土", "家", "春", "夏", "秋", "冬"],
      firstDiscoveries: [],
      unreadChars: [],
      failedPairs: [],
      flavors: {},
      recipes: {},
      updatedAt: 500,
    });
    const loaded = parseSaveJson(legacyJson);
    expect(loaded).not.toBeNull();
    expect(loaded!.milestonesInitialized).toBe(false);

    const synced = syncMilestones(loaded!, 2000);
    expect(synced.changed).toBe(true);
    expect(synced.state.milestonesInitialized).toBe(true);
    expect(synced.newlyUnlocked.map((m) => m.id)).toEqual(["benji_home", "bowu_seasons"]);
    expect(synced.state.unreadMilestones).toEqual(["benji_home", "bowu_seasons"]);

    // Second sync produces no duplicates
    const second = syncMilestones(synced.state, 3000);
    expect(second.changed).toBe(false);
    expect(second.newlyUnlocked).toEqual([]);

    // Opening Chronicle clears unread dots while keeping milestones unlocked
    const read = markAllMilestonesRead(synced.state, 4000);
    expect(read.unreadMilestones).toEqual([]);
    expect(read.milestones["benji_home"]).toBe(2000);
  });

  it("evaluates all 6 逸闻 easter eggs and 洞见 level-3 threshold accurately", () => {
    let state = createInitialSaveState(1000);

    // 1. 中和: 酸+碱->盐
    state = recordDiscovery(state, { a: "酸", b: "碱", result: "盐", reason: "", isFirstDiscovery: false }, 1001);
    // 2. 辨谜: requires ALL 4 recipes
    state = recordDiscovery(state, { a: "黄", b: "绢", result: "绝", reason: "", isFirstDiscovery: false }, 1002);
    state = recordDiscovery(state, { a: "幼", b: "妇", result: "妙", reason: "", isFirstDiscovery: false }, 1003);
    state = recordDiscovery(state, { a: "外", b: "孙", result: "好", reason: "", isFirstDiscovery: false }, 1004);
    expect(evaluateChronicle(state).find((s) => s.def.id === "yw_riddle")?.unlocked).toBe(false);
    state = recordDiscovery(state, { a: "齑", b: "臼", result: "辞", reason: "", isFirstDiscovery: false }, 1005);
    // 3. 多舛: 10 failed pairs
    const pairs: [string, string][] = [
      ["金", "一"], ["金", "二"], ["金", "三"], ["金", "四"], ["金", "五"],
      ["金", "六"], ["金", "七"], ["金", "八"], ["金", "九"], ["金", "十"],
    ];
    for (const [a, b] of pairs) state = recordFailedPair(state, a, b, 1010);
    // 4. 归真: re-craft any Five-Element starter
    state = recordDiscovery(state, { a: "矿", b: "炼", result: "金", reason: "", isFirstDiscovery: false }, 1020);
    // 5. 你我: 仓颉沮诵
    for (const ch of ["仓", "颉", "沮", "诵"]) {
      state = recordDiscovery(state, { a: "金", b: "木", result: ch, reason: "", isFirstDiscovery: false }, 1030);
    }
    // 6. 问好: 复+令->嗨
    state = recordDiscovery(state, { a: "复", b: "令", result: "嗨", reason: "", isFirstDiscovery: false }, 1040);

    // 洞见 · 索隐: 400 level-3 chars
    const l3Chars = Array.from(TONGYONG_LEVEL_3).slice(0, 400);
    state = { ...state, discovered: Array.from(new Set([...state.discovered, ...l3Chars])) };

    const statuses = evaluateChronicle(state);
    for (const id of [
      "yw_neutralize",
      "yw_riddle",
      "yw_mishap",
      "yw_return",
      "yw_us",
      "yw_hello",
      "dj_l3_400",
    ]) {
      expect(statuses.find((s) => s.def.id === id)?.unlocked).toBe(true);
    }

    // Every 逸闻 entry carries an unlockHint shown after unlock
    const yiwen = CHRONICLE_MILESTONES.filter((m) => m.volume === "yiwen");
    expect(yiwen.every((m) => Boolean(m.unlockHint && m.unlockHint.length > 0))).toBe(true);

    // Stats engine computes L1/L2/L3, depth, hubs & 81-bin heatmap cleanly
    const stats = computePlayerStats(state);
    expect(stats.levelCounts.l3).toBeGreaterThanOrEqual(400);
    expect(stats.heatmapBins).toHaveLength(81);
    expect(stats.topHubs.length).toBeGreaterThan(0);
  });
});
