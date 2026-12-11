import { describe, expect, it } from "vitest";
import {
  STARTER_FLAVORS,
  createInitialSaveState,
  exportSaveJson,
  hasExploredPair,
  markCharRead,
  mergeSyncedFlavors,
  parseSaveJson,
  recordDiscovery,
  recordFailedPair,
} from "../src/state/storage";

describe("local storage state", () => {
  it("initializes with Five-Elements starter characters and empty unread/failed lists", () => {
    const state = createInitialSaveState(1000);
    expect(state.discovered).toEqual(["金", "木", "水", "火", "土"]);
    expect(state.firstDiscoveries).toEqual([]);
    expect(state.unreadChars).toEqual([]);
    expect(state.failedPairs).toEqual([]);
  });

  it("tracks personal unread red dot, clears on markCharRead, and recognizes explored pairs symmetrically", () => {
    const initial = createInitialSaveState(1000);
    expect(hasExploredPair(initial, "火", "水")).toBe(false);

    const next = recordDiscovery(
      initial,
      {
        a: "火",
        b: "水",
        result: "汽",
        reason: "水遇烈火受热蒸发成水汽",
        isFirstDiscovery: true,
      },
      2000
    );

    expect(next.discovered).toContain("汽");
    expect(next.firstDiscoveries).toEqual(["汽"]);
    expect(next.unreadChars).toEqual(["汽"]);
    expect(hasExploredPair(next, "水", "火")).toBe(true);
    expect(hasExploredPair(next, "火", "水")).toBe(true);

    const readState = markCharRead(next, "汽", 3000);
    expect(readState.unreadChars).toEqual([]);

    // Rediscovering an already-known character does not re-add unread dot
    const rediscovered = recordDiscovery(
      readState,
      {
        a: "水",
        b: "火",
        result: "汽",
        reason: "水遇烈火受热蒸发成水汽",
        isFirstDiscovery: false,
      },
      4000
    );
    expect(rediscovered.unreadChars).toEqual([]);

    // Recording a deterministic failed pair also marks pair as explored
    const withFailed = recordFailedPair(rediscovered, "金", "土", 5000);
    expect(hasExploredPair(withFailed, "土", "金")).toBe(true);

    const roundtrip = parseSaveJson(exportSaveJson(withFailed));
    expect(roundtrip).not.toBeNull();
    expect(roundtrip?.discovered).toContain("汽");
    expect(roundtrip?.firstDiscoveries).toEqual(["汽"]);
    expect(roundtrip?.failedPairs).toEqual(["土|金"]);
    expect(Object.keys(roundtrip?.recipes ?? {})).toHaveLength(1);
  });

  it("rejects corrupted or wrong-version save payloads", () => {
    expect(parseSaveJson("{bad")).toBeNull();
    expect(parseSaveJson(JSON.stringify({ version: 99 }))).toBeNull();
  });

  it("upgrades legacy starter flavors and merges server-synced flavors for discovered chars only", () => {
    const legacy = createInitialSaveState(1000);
    legacy.flavors["金"] = "百炼成器";
    const parsed = parseSaveJson(JSON.stringify(legacy));
    expect(parsed?.flavors["金"]).toBe(STARTER_FLAVORS["金"]);

    const synced = mergeSyncedFlavors(parsed!, {
      金: "金曰从革",
      木: "新木风味",
      未: "未解锁不写入",
    });
    expect(synced.changed).toBe(true);
    expect(synced.state.flavors["木"]).toBe("新木风味");
    expect(synced.state.flavors["未"]).toBeUndefined();
  });
});
