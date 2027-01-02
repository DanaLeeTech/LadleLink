import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  FINDER_LAST_COMPLETED_KEY,
  FINDER_SEEN_KEY,
  finderDisplayedLastCompleted,
  finderJobCompletedAt,
  formatFinderLastRun,
  readFinderLastCompleted,
  readFinderSeen,
  recordFinderLastCompleted,
  recordFinderSeen,
} from "./model-finder-settings";

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
  };
}

const throwingStorage = {
  getItem: () => {
    throw new Error("blocked");
  },
  setItem: () => {
    throw new Error("blocked");
  },
};

describe("collapsible Find best models settings", () => {
  it("starts expanded on the first view, records seen and collapses on later views", () => {
    const storage = memoryStorage();
    assert.equal(readFinderSeen(storage), false);
    assert.equal(!readFinderSeen(storage), true);
    recordFinderSeen(storage);
    assert.equal(storage.map.get(FINDER_SEEN_KEY), "1");
    assert.equal(readFinderSeen(storage), true);
    assert.equal(!readFinderSeen(storage), false);
  });

  it("still works when localStorage fails", () => {
    assert.equal(readFinderSeen(throwingStorage), false);
    assert.doesNotThrow(() => recordFinderSeen(throwingStorage));
    assert.equal(readFinderLastCompleted(throwingStorage), null);
    assert.doesNotThrow(() =>
      recordFinderLastCompleted("2027-01-02T00:00:00.000Z", throwingStorage)
    );
  });

  it("persists only valid completion times and formats local Australian time", () => {
    const storage = memoryStorage();
    assert.equal(formatFinderLastRun(readFinderLastCompleted(storage)), "Not run yet");
    const local = new Date(2027, 0, 2, 10, 6).toISOString();
    recordFinderLastCompleted(local, storage);
    assert.equal(storage.map.get(FINDER_LAST_COMPLETED_KEY), local);
    assert.equal(readFinderLastCompleted(storage), local);
    assert.equal(formatFinderLastRun(local), "Last run 2 Jan 2027, 10:06 am");
    recordFinderLastCompleted("not-a-date", storage);
    assert.equal(readFinderLastCompleted(storage), local);
    assert.equal(formatFinderLastRun("not-a-date"), "Not run yet");
  });

  it("keeps the previous completed time when a later run fails or is running", () => {
    const previous = "2027-01-02T00:06:00.000Z";
    assert.equal(finderJobCompletedAt({ status: "running", finishedAt: null }), null);
    assert.equal(
      finderJobCompletedAt({ status: "failed", finishedAt: "2027-01-02T01:00:00.000Z" }),
      null
    );
    assert.equal(finderDisplayedLastCompleted(previous, { status: "running" }), previous);
    assert.equal(
      finderDisplayedLastCompleted(previous, {
        status: "failed",
        finishedAt: "2027-01-02T01:00:00.000Z",
      }),
      previous
    );
    const completed = "2027-01-02T02:30:00.000Z";
    assert.equal(finderJobCompletedAt({ status: "done", finishedAt: completed }), completed);
    assert.equal(
      finderDisplayedLastCompleted(previous, { status: "done", finishedAt: completed }),
      completed
    );
  });

  it("renders the collapsed title button with accessible toggle attributes and only hides the panel", () => {
    const source = readFileSyncForTest("../components/ThermomixSettingsSection.tsx");
    assert.match(source, /aria-expanded=\{finderExpanded\}/);
    assert.match(source, /aria-controls="thermomix-finder-panel"/);
    assert.match(source, /className="tm-collapse-toggle"/);
    assert.match(
      source,
      /aria-controls="thermomix-finder-panel"[\s\S]*?onClick=\{\(\) => setFinderExpanded\(\(open\) => !open\)\}/
    );
    assert.match(source, /className="tm-finder-panel"[\s\S]*?hidden=\{!finderExpanded\}/);
    assert.match(source, /formatFinderLastRun\(finderLastRun\)/);
    assert.match(source, /if \(!active \|\| !enabled \|\| finderSeenRef\.current\) return;/);
  });
});

function readFileSyncForTest(relative: string): string {
  const here = dirname(fileURLToPath(import.meta.url));
  return readFileSync(join(here, relative), "utf8");
}
