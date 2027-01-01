import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ThermomixModelFinderJob, ThermomixModelFinderResult } from "@ladlelink/types";
import { GlobalJobIndicator } from "../components/GlobalJobIndicator";
import { computeJobNoticeLayout } from "./job-notice-layout";
import { createJobStore, jobNotices } from "./jobs";
import { JobsProvider } from "./jobs-context";
import type { ModelFinderJobsApi } from "./thermomix-jobs-api";

const result: ThermomixModelFinderResult = {
  rows: [
    {
      converter: "gpt-4o-mini",
      reviewer: "gpt-4o-mini",
      qualityScore: 91,
      costUsd: 0.01,
      seconds: 1.5,
      failures: 0,
      recipes: 3,
    },
  ],
  recommended: { converter: "gpt-4o-mini", reviewer: "gpt-4o-mini" },
  recipes: 3,
};

function job(overrides: Partial<ThermomixModelFinderJob> = {}): ThermomixModelFinderJob {
  return {
    id: "mfj-1",
    status: "running",
    progress: { completed: 0, total: 18 },
    result: null,
    error: null,
    createdAt: "2027-01-02T00:00:00.000Z",
    updatedAt: "2027-01-02T00:00:00.000Z",
    finishedAt: null,
    ...overrides,
  };
}

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
  };
}

function api(overrides: Partial<ModelFinderJobsApi> = {}): ModelFinderJobsApi & {
  starts: number;
  polls: number;
} {
  const state = {
    starts: 0,
    polls: 0,
    startModelFinderJob: async () => job(),
    fetchLatestModelFinderJob: async () => null,
    fetchModelFinderJob: async () => job(),
    ...overrides,
  };
  return state as ModelFinderJobsApi & { starts: number; polls: number };
}

async function waitFor(check: () => boolean, timeoutMs = 500): Promise<void> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeoutMs) throw new Error("Timed out waiting for state");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

describe("app job manager", () => {
  it("starts Find best models once, polls progress and keeps the result outside components", async () => {
    let releaseStart: ((value: ThermomixModelFinderJob) => void) | null = null;
    let poll = 0;
    const transport = api({
      startModelFinderJob: () => {
        transport.starts += 1;
        return new Promise((resolve) => {
          releaseStart = resolve;
        });
      },
      fetchModelFinderJob: async () => {
        transport.polls += 1;
        poll += 1;
        return poll === 1
          ? job({ progress: { completed: 6, total: 18 } })
          : job({ status: "done", progress: { completed: 18, total: 18 }, result });
      },
    });
    const store = createJobStore({
      api: transport,
      pollIntervalMs: 5,
      serverAvailable: true,
      storage: memoryStorage(),
    });
    try {
      const first = store.startModelFinder();
      const second = store.startModelFinder();
      assert.equal(first, second);
      assert.equal(store.getState().finder.status, "running");
      assert.equal(transport.starts, 1);
      releaseStart?.(job());
      await first;
      assert.equal(store.getState().finder.jobId, "mfj-1");
      await waitFor(() => store.getState().finder.status === "done");
      assert.deepEqual(store.getState().finder.result, result);
      assert.equal(transport.starts, 1);
      assert.ok(transport.polls >= 2);
    } finally {
      store.close();
    }
  });

  it("reattaches to the running server job on reload without starting another", async () => {
    let poll = 0;
    const transport = api({
      startModelFinderJob: async () => {
        transport.starts += 1;
        throw new Error("must not start a new job");
      },
      fetchLatestModelFinderJob: async () => job({ progress: { completed: 2, total: 18 } }),
      fetchModelFinderJob: async () => {
        transport.polls += 1;
        poll += 1;
        return job({
          status: "done",
          progress: { completed: 18, total: 18 },
          result,
        });
      },
    });
    const store = createJobStore({
      api: transport,
      pollIntervalMs: 5,
      serverAvailable: true,
      storage: memoryStorage(),
    });
    try {
      await store.reattachModelFinder();
      assert.equal(store.getState().finder.jobId, "mfj-1");
      assert.equal(store.getState().finder.status, "running");
      await waitFor(() => store.getState().finder.status === "done");
      assert.deepEqual(store.getState().finder.result, result);
      assert.equal(transport.starts, 0);
      assert.ok(poll >= 1);
    } finally {
      store.close();
    }
  });

  it("dismisses the global notice but keeps the result for Settings", async () => {
    const storage = memoryStorage();
    const transport = api({
      fetchLatestModelFinderJob: async () =>
        job({ status: "done", progress: { completed: 18, total: 18 }, result }),
    });
    const store = createJobStore({ api: transport, serverAvailable: true, storage });
    try {
      await store.reattachModelFinder();
      assert.equal(jobNotices(store.getState()).length, 1);
      store.dismissFinder();
      assert.equal(store.getState().finder.dismissed, true);
      assert.deepEqual(store.getState().finder.result, result);
      assert.equal(jobNotices(store.getState()).length, 0);
    } finally {
      store.close();
    }
    const reloaded = createJobStore({ api: transport, serverAvailable: true, storage });
    try {
      await reloaded.reattachModelFinder();
      assert.equal(reloaded.getState().finder.dismissed, true);
      assert.deepEqual(reloaded.getState().finder.result, result);
      assert.equal(jobNotices(reloaded.getState()).length, 0);
    } finally {
      reloaded.close();
    }
  });

  it("runs sync through the app-level manager and dedupes taps", async () => {
    let releaseSync: ((value: { conflicts: []; pushed: number; pulled: number }) => void) | null =
      null;
    let runs = 0;
    const store = createJobStore({
      serverAvailable: false,
      storage: memoryStorage(),
    });
    try {
      const run = () => {
        runs += 1;
        return new Promise<{ conflicts: []; pushed: number; pulled: number }>((resolve) => {
          releaseSync = resolve;
        });
      };
      const first = store.startSync(run);
      const second = store.startSync(run);
      assert.equal(first, second);
      assert.equal(runs, 1);
      assert.equal(store.getState().sync.status, "running");
      assert.match(jobNotices(store.getState())[0]?.message ?? "", /Syncing/);
      releaseSync?.({ conflicts: [], pushed: 2, pulled: 1 });
      const resultValue = await first;
      assert.deepEqual(resultValue, { conflicts: [], pushed: 2, pulled: 1 });
      assert.equal(store.getState().sync.status, "done");
      assert.match(jobNotices(store.getState())[0]?.message ?? "", /pushed 2, pulled 1/);
      store.dismissSync();
      assert.equal(jobNotices(store.getState()).length, 0);
    } finally {
      store.close();
    }
  });

  it("renders the global indicator with a dismiss button for finished jobs", async () => {
    const transport = api({
      fetchLatestModelFinderJob: async () =>
        job({ status: "done", progress: { completed: 18, total: 18 }, result }),
    });
    const store = createJobStore({
      api: transport,
      serverAvailable: true,
      storage: memoryStorage(),
    });
    try {
      await store.reattachModelFinder();
      const markup = renderToStaticMarkup(
        createElement(JobsProvider, { store }, createElement(GlobalJobIndicator))
      );
      assert.match(markup, /Find best models finished\./);
      assert.match(markup, /Dismiss Find best models notification/);
    } finally {
      store.close();
    }
  });

  it("reserves bottom space for the notice and stacks it above bottom bars", () => {
    assert.deepEqual(
      computeJobNoticeLayout({
        viewportHeight: 844,
        noticeHeight: 60,
        baseBottom: 12,
        bars: [],
      }),
      { bottomOffset: 12, lift: 0, space: 80 }
    );

    const aboveNav = computeJobNoticeLayout({
      viewportHeight: 844,
      noticeHeight: 60,
      baseBottom: 12,
      bars: [{ top: 784, bottom: 844 }],
    });
    assert.equal(aboveNav.lift, 56);
    assert.equal(aboveNav.bottomOffset, 68);
    assert.equal(aboveNav.space, 136);

    const clearStickyBar = computeJobNoticeLayout({
      viewportHeight: 844,
      noticeHeight: 60,
      baseBottom: 12,
      bars: [{ top: 620, bottom: 680 }],
    });
    assert.equal(clearStickyBar.lift, 0);
    assert.equal(clearStickyBar.space, 80);

    const twoBars = computeJobNoticeLayout({
      viewportHeight: 844,
      noticeHeight: 60,
      baseBottom: 12,
      bars: [
        { top: 780, bottom: 844 },
        { top: 706, bottom: 764 },
      ],
    });
    assert.equal(twoBars.bottomOffset, 146);
    assert.equal(twoBars.space, 214);

    const tallNotice = computeJobNoticeLayout({
      viewportHeight: 844,
      noticeHeight: 180,
      baseBottom: 48,
      bars: [],
    });
    assert.equal(tallNotice.lift, 0);
    assert.equal(tallNotice.space, 236);
  });

  it("wires notice space to the page, scroll padding and shared bottom bars", () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const css = readFileSync(join(here, "../styles.css"), "utf8");
    const indicator = readFileSync(join(here, "../components/GlobalJobIndicator.tsx"), "utf8");
    assert.match(css, /body\s*\{[^}]*padding-bottom:\s*var\(--job-notice-space, 0px\);/);
    assert.match(css, /scroll-padding-bottom:\s*calc\(6rem \+ var\(--job-notice-space, 0px\)\);/);
    assert.match(css, /scroll-margin-bottom:\s*var\(--job-notice-space, 0px\);/);
    assert.match(
      css,
      /\.global-jobs\s*\{[^}]*var\(--job-notice-base\)[^}]*var\(--job-notice-lift, 0px\)[^}]*env\(safe-area-inset-bottom, 0px\)/
    );
    assert.match(css, /\.global-jobs\s*\{[^}]*z-index:\s*35;/);
    assert.match(
      css,
      /\.job-notice-safe-probe\s*\{[^}]*height:\s*env\(safe-area-inset-bottom, 0px\);/
    );
    assert.match(indicator, /ResizeObserver/);
    assert.match(indicator, /observer\.observe\(probe\)/);
    assert.match(indicator, /MutationObserver/);
    assert.match(indicator, /cooking-nav/);
    assert.match(indicator, /editor-save-bar/);
    assert.match(indicator, /tm-action-bar/);
    assert.match(indicator, /ad-banner-slot/);
  });

  it("keeps Find best models results out of saved settings until Save is pressed", () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const source = readFileSync(join(here, "../components/ThermomixSettingsSection.tsx"), "utf8");
    const resultBlock = source.slice(
      source.indexOf("finderResult.rows.map"),
      source.indexOf("Best result:", source.indexOf("finderResult.rows.map"))
    );
    assert.match(resultBlock, /patch\(\{/);
    assert.doesNotMatch(resultBlock, /onSave|saveThermomixSettings|fetch\(/);
  });
});
