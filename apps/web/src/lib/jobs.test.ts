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
import {
  claimDeferredSyncFailure,
  friendlySyncMessage,
  isNetworkError,
  noteDeferredSyncFailure,
  requestJobRecheck,
  retryOnceOnResume,
  SERVER_RECONNECT_MESSAGE,
  serverRetryDelayMs,
  shouldDeferSyncFailure,
} from "./job-reconnect";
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

  it("orders restored finder results and makes the first row the recommendation", async () => {
    const unsorted: ThermomixModelFinderResult = {
      rows: [
        {
          converter: "unknown",
          reviewer: "unknown",
          qualityScore: 90,
          costUsd: null,
          seconds: 1,
          failures: 0,
          recipes: 3,
        },
        {
          converter: "slow",
          reviewer: "slow",
          qualityScore: 100,
          costUsd: 0.01,
          seconds: 3,
          failures: 2,
          recipes: 3,
        },
        {
          converter: "cheap",
          reviewer: "cheap",
          qualityScore: 90,
          costUsd: 0,
          seconds: 4,
          failures: 0,
          recipes: 3,
        },
        {
          converter: "fast",
          reviewer: "fast",
          qualityScore: 90,
          costUsd: 0.01,
          seconds: 2,
          failures: 0,
          recipes: 3,
        },
      ],
      recommended: { converter: "cheap", reviewer: "cheap" },
      recipes: 3,
    };
    const transport = api({
      fetchLatestModelFinderJob: async () =>
        job({
          status: "done",
          progress: { completed: 18, total: 18 },
          result: unsorted,
        }),
    });
    const store = createJobStore({
      api: transport,
      serverAvailable: true,
      storage: memoryStorage(),
    });
    try {
      await store.reattachModelFinder();
      const restored = store.getState().finder.result;
      assert.deepEqual(
        restored?.rows.map((row) => row.converter),
        ["slow", "cheap", "fast", "unknown"]
      );
      assert.deepEqual(restored?.recommended, { converter: "slow", reviewer: "slow" });
    } finally {
      store.close();
    }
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

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function installFakeBrowser(initial: { hidden?: boolean; online?: boolean } = {}) {
  const previous = new Map<string, PropertyDescriptor | undefined>();
  const doc = new EventTarget() as EventTarget & { visibilityState: string; hidden: boolean };
  doc.visibilityState = initial.hidden ? "hidden" : "visible";
  doc.hidden = Boolean(initial.hidden);
  const win = new EventTarget();
  const nav = { onLine: initial.online !== false };
  for (const [key, value] of [
    ["document", doc],
    ["window", win],
    ["navigator", nav],
  ] as const) {
    previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }
  return {
    doc,
    win,
    nav,
    setVisibility(state: "visible" | "hidden") {
      doc.visibilityState = state;
      doc.hidden = state === "hidden";
      doc.dispatchEvent(new Event("visibilitychange"));
    },
    setOnline(value: boolean) {
      nav.onLine = value;
      win.dispatchEvent(new Event(value ? "online" : "offline"));
    },
    restore() {
      for (const [key, desc] of previous) {
        if (desc) Object.defineProperty(globalThis, key, desc);
        else delete (globalThis as { [key: string]: unknown })[key];
      }
    },
  };
}

const DNS_ERROR =
  'Unable to resolve host "ladlelink.deelai.xyz": No address associated with hostname';

describe("server job reconnecting", () => {
  it("classifies network failures separately from server rejections", () => {
    assert.equal(isNetworkError(new Error(DNS_ERROR)), true);
    assert.equal(isNetworkError(new Error("Failed to fetch")), true);
    assert.equal(isNetworkError(new Error("Load failed")), true);
    assert.equal(isNetworkError(new Error("No AI API key is saved. Add one in Settings.")), false);
    assert.equal(isNetworkError(new Error("HTTP 400 Bad Request")), false);
    assert.equal(serverRetryDelayMs(1, 600), 1200);
    assert.equal(serverRetryDelayMs(2, 600), 2400);
    assert.equal(serverRetryDelayMs(5, 600), 19200);
    assert.equal(serverRetryDelayMs(9, 600), 30000);
  });

  it("keeps polling through DNS failures and never marks the job failed", async () => {
    const browser = installFakeBrowser();
    let attempts = 0;
    const statuses: string[] = [];
    const transport = api({
      fetchModelFinderJob: async () => {
        transport.polls += 1;
        attempts += 1;
        if (attempts <= 2) throw new Error(DNS_ERROR);
        return job({ status: "done", progress: { completed: 18, total: 18 }, result });
      },
    });
    const store = createJobStore({
      api: transport,
      pollIntervalMs: 5,
      serverAvailable: true,
      storage: memoryStorage(),
    });
    try {
      const unsubscribe = store.subscribe(() => statuses.push(store.getState().finder.status));
      await store.startModelFinder();
      assert.equal(store.getState().finder.status, "running");
      await waitFor(() => store.getState().finder.status === "done");
      assert.deepEqual(store.getState().finder.result, result);
      assert.equal(store.getState().finder.error, null);
      assert.equal(statuses.includes("failed"), false);
      assert.ok(attempts >= 3);
      unsubscribe();
    } finally {
      store.close();
      browser.restore();
    }
  });

  it("pauses polling while hidden and re-checks immediately on resume", async () => {
    const browser = installFakeBrowser();
    let polls = 0;
    const transport = api({
      fetchModelFinderJob: async () => {
        polls += 1;
        return job({ status: "done", progress: { completed: 18, total: 18 }, result });
      },
    });
    const store = createJobStore({
      api: transport,
      pollIntervalMs: 1000,
      serverAvailable: true,
      storage: memoryStorage(),
    });
    try {
      await store.startModelFinder();
      browser.setVisibility("hidden");
      await sleep(30);
      assert.equal(polls, 0);
      browser.setVisibility("visible");
      await waitFor(() => store.getState().finder.status === "done", 300);
      assert.equal(polls, 1);
      assert.deepEqual(store.getState().finder.result, result);
    } finally {
      store.close();
      browser.restore();
    }
  });

  it("retries with backoff and shows the gentle reconnecting notice after a visible outage", async () => {
    const browser = installFakeBrowser();
    const attemptsAt: number[] = [];
    const transport = api({
      fetchModelFinderJob: async () => {
        attemptsAt.push(Date.now());
        throw new Error(DNS_ERROR);
      },
    });
    const store = createJobStore({
      api: transport,
      pollIntervalMs: 10,
      serverAvailable: true,
      storage: memoryStorage(),
    });
    try {
      await store.startModelFinder();
      await waitFor(() => store.getState().finderConnection?.reconnecting === true, 800);
      await waitFor(() => attemptsAt.length >= 3, 800);
      assert.equal(store.getState().finder.status, "running");
      assert.equal(store.getState().finder.error, null);
      assert.equal(store.getState().sync.status, "idle");
      const gaps = attemptsAt.slice(1).map((at, i) => at - attemptsAt[i]!);
      assert.ok(gaps.length >= 2);
      assert.ok(gaps[gaps.length - 1]! >= gaps[0]! - 5);
      const markup = renderToStaticMarkup(
        createElement(JobsProvider, { store }, createElement(GlobalJobIndicator))
      );
      assert.equal(
        SERVER_RECONNECT_MESSAGE,
        "Can't reach your server right now — we'll keep checking"
      );
      assert.match(markup, /Can&#x27;t reach your server right now — we&#x27;ll keep checking/);
      assert.doesNotMatch(markup, /Unable to resolve host|No address associated/);
      assert.equal(jobNotices(store.getState())[0]?.status, "running");
    } finally {
      store.close();
      assert.equal(store.getState().finderConnection?.reconnecting, false);
      browser.restore();
    }
  });

  it("still shows a real server failure", async () => {
    const browser = installFakeBrowser();
    const transport = api({
      fetchModelFinderJob: async () =>
        job({
          status: "failed",
          error: "Provider rejected the saved API key.",
          finishedAt: "2027-01-02T00:01:00.000Z",
        }),
    });
    const store = createJobStore({
      api: transport,
      pollIntervalMs: 5,
      serverAvailable: true,
      storage: memoryStorage(),
    });
    try {
      await store.startModelFinder();
      await waitFor(() => store.getState().finder.status === "failed");
      assert.match(store.getState().finder.error ?? "", /Provider rejected/);
      const markup = renderToStaticMarkup(
        createElement(JobsProvider, { store }, createElement(GlobalJobIndicator))
      );
      assert.match(markup, /Find best models failed: Provider rejected the saved API key\./);
    } finally {
      store.close();
      browser.restore();
    }
  });

  it("opening Settings reattaches a finished latest job after a stale failure", async () => {
    const browser = installFakeBrowser();
    const storage = memoryStorage();
    const transport = api({
      startModelFinderJob: async () => {
        transport.starts += 1;
        throw new Error("No AI API key is saved. Add one in Settings.");
      },
      fetchLatestModelFinderJob: async () =>
        job({ id: "mfj-done", status: "done", progress: { completed: 18, total: 18 }, result }),
    });
    const store = createJobStore({ api: transport, serverAvailable: true, storage });
    try {
      await store.startModelFinder();
      assert.equal(store.getState().finder.status, "failed");
      assert.equal(store.getState().finder.jobId, null);
      requestJobRecheck();
      await waitFor(() => store.getState().finder.status === "done");
      assert.equal(store.getState().finder.jobId, "mfj-done");
      assert.deepEqual(store.getState().finder.result, result);
      assert.equal(transport.starts, 1);
    } finally {
      store.close();
      browser.restore();
    }
  });

  it("respects a dismissed notice while keeping the finished result", async () => {
    const browser = installFakeBrowser();
    const storage = memoryStorage();
    storage.setItem("ladlelink.jobs.dismissedFinder", "mfj-done");
    const transport = api({
      fetchLatestModelFinderJob: async () =>
        job({ id: "mfj-done", status: "done", progress: { completed: 18, total: 18 }, result }),
    });
    const store = createJobStore({ api: transport, serverAvailable: true, storage });
    try {
      requestJobRecheck();
      await waitFor(() => store.getState().finder.status === "done");
      assert.equal(store.getState().finder.dismissed, true);
      assert.deepEqual(store.getState().finder.result, result);
      assert.equal(jobNotices(store.getState()).length, 0);
    } finally {
      store.close();
      browser.restore();
    }
  });

  it("does not replace a finished unsaved result with an older or other latest job", async () => {
    const browser = installFakeBrowser();
    let latest = job({
      id: "mfj-a",
      status: "done",
      progress: { completed: 18, total: 18 },
      result,
    });
    const transport = api({
      fetchLatestModelFinderJob: async () => latest,
    });
    const store = createJobStore({
      api: transport,
      serverAvailable: true,
      storage: memoryStorage(),
    });
    try {
      await store.reattachModelFinder();
      assert.equal(store.getState().finder.jobId, "mfj-a");
      latest = job({
        id: "mfj-b",
        status: "done",
        progress: { completed: 18, total: 18 },
        result: { ...result, recipes: 99 },
      });
      requestJobRecheck();
      await sleep(20);
      assert.equal(store.getState().finder.jobId, "mfj-a");
      assert.equal(store.getState().finder.result?.recipes, 3);
    } finally {
      store.close();
      browser.restore();
    }
  });

  it("initial reattach retries after a network error", async () => {
    const browser = installFakeBrowser({ hidden: true });
    let calls = 0;
    const transport = api({
      fetchLatestModelFinderJob: async () => {
        calls += 1;
        if (calls === 1) throw new Error(DNS_ERROR);
        return job({ status: "done", progress: { completed: 18, total: 18 }, result });
      },
    });
    const store = createJobStore({
      api: transport,
      pollIntervalMs: 5,
      serverAvailable: true,
      storage: memoryStorage(),
    });
    try {
      const pending = store.reattachModelFinder();
      await sleep(20);
      assert.equal(calls, 0);
      browser.setVisibility("visible");
      await pending;
      assert.equal(store.getState().finder.status, "done");
      assert.deepEqual(store.getState().finder.result, result);
      assert.ok(calls >= 2);
    } finally {
      store.close();
      browser.restore();
    }
  });

  it("checks the latest job when the start response is lost and never starts a duplicate", async () => {
    const browser = installFakeBrowser();
    let latestCalls = 0;
    const transport = api({
      startModelFinderJob: async () => {
        transport.starts += 1;
        throw new Error(DNS_ERROR);
      },
      fetchLatestModelFinderJob: async () => {
        latestCalls += 1;
        if (latestCalls === 1) throw new Error(DNS_ERROR);
        return job({ id: "mfj-running", status: "running", progress: { completed: 3, total: 18 } });
      },
      fetchModelFinderJob: async () =>
        job({ id: "mfj-running", status: "done", progress: { completed: 18, total: 18 }, result }),
    });
    const store = createJobStore({
      api: transport,
      pollIntervalMs: 5,
      serverAvailable: true,
      storage: memoryStorage(),
    });
    try {
      await store.startModelFinder();
      await waitFor(() => store.getState().finder.status === "done", 800);
      assert.equal(transport.starts, 1);
      assert.equal(store.getState().finder.jobId, "mfj-running");
      assert.deepEqual(store.getState().finder.result, result);
      assert.equal(store.getState().finder.error, null);
      assert.ok(latestCalls >= 2);
    } finally {
      store.close();
      browser.restore();
    }
  });
});

describe("sync reconnect", () => {
  it("defers a hidden sync network error and retries once on resume", async () => {
    const browser = installFakeBrowser({ hidden: true });
    let attempts = 0;
    const store = createJobStore({ serverAvailable: false, storage: memoryStorage() });
    try {
      const pending = store.startSync(async () => {
        attempts += 1;
        if (attempts === 1) throw new Error(DNS_ERROR);
        return { conflicts: [], pushed: 2, pulled: 1 };
      });
      await waitFor(() => attempts === 1);
      await sleep(10);
      assert.equal(store.getState().sync.status, "running");
      assert.equal(store.getState().sync.error, null);
      assert.equal(store.getState().syncConnection?.reconnecting, true);
      assert.match(jobNotices(store.getState())[0]?.message ?? "", /Syncing/);
      browser.setVisibility("visible");
      const result = await pending;
      assert.equal(attempts, 2);
      assert.deepEqual(result, { conflicts: [], pushed: 2, pulled: 1 });
      assert.equal(store.getState().sync.status, "done");
      assert.equal(store.getState().syncConnection?.reconnecting, false);
    } finally {
      store.close();
      browser.restore();
    }
  });

  it("retries only once and then shows a friendly network error when still offline in view", async () => {
    const browser = installFakeBrowser({ hidden: true });
    let attempts = 0;
    const store = createJobStore({ serverAvailable: false, storage: memoryStorage() });
    try {
      const pending = store.startSync(async () => {
        attempts += 1;
        throw new Error("Failed to fetch");
      });
      await waitFor(() => attempts === 1);
      await sleep(10);
      browser.setVisibility("visible");
      await assert.rejects(pending, /Couldn't reach your server/);
      assert.equal(attempts, 2);
      assert.equal(store.getState().sync.status, "failed");
      assert.equal(/Failed to fetch/.test(store.getState().sync.error ?? ""), false);
    } finally {
      store.close();
      browser.restore();
    }
  });

  it("keeps real provider errors visible and scopes helpers", async () => {
    const browser = installFakeBrowser();
    const store = createJobStore({ serverAvailable: false, storage: memoryStorage() });
    try {
      await assert.rejects(
        store.startSync(async () => {
          throw new Error("HTTP 401: server password rejected");
        }),
        /HTTP 401: server password rejected/
      );
      assert.equal(store.getState().sync.status, "failed");
      assert.match(store.getState().sync.error ?? "", /HTTP 401/);
      assert.equal(shouldDeferSyncFailure(new Error(DNS_ERROR), false), true);
      assert.equal(shouldDeferSyncFailure(new Error(DNS_ERROR), true), false);
      assert.equal(shouldDeferSyncFailure(new Error("HTTP 401"), false), false);
      assert.equal(
        friendlySyncMessage(new Error(DNS_ERROR), "server"),
        "Couldn't reach your server. Check your connection and try again."
      );
      assert.equal(
        friendlySyncMessage(new Error(DNS_ERROR), "folder"),
        "Couldn't reach your synced folder. Check your connection and try again."
      );
      assert.equal(friendlySyncMessage(new Error("HTTP 401"), "server"), "HTTP 401");
    } finally {
      store.close();
      browser.restore();
    }
  });

  it("runs a resume retry once and lets the job manager claim a deferred background retry", async () => {
    const browser = installFakeBrowser({ hidden: true });
    let runs = 0;
    const cancel = retryOnceOnResume(() => {
      runs += 1;
    });
    try {
      await sleep(10);
      assert.equal(runs, 0);
      browser.setVisibility("visible");
      assert.equal(runs, 1);
      browser.setVisibility("hidden");
      browser.setVisibility("visible");
      assert.equal(runs, 1);
      cancel();
      noteDeferredSyncFailure();
      assert.equal(claimDeferredSyncFailure(), true);
      assert.equal(claimDeferredSyncFailure(), false);
    } finally {
      browser.restore();
    }
  });

  it("keeps server jobs off the phone foreground service and re-checks when Settings opens", () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const reconnectSource = readFileSync(join(here, "./job-reconnect.ts"), "utf8");
    const jobsSource = readFileSync(join(here, "./jobs.ts"), "utf8");
    const tabsSource = readFileSync(join(here, "../components/SettingsTabs.tsx"), "utf8");
    const startAt = jobsSource.indexOf("function startModelFinder(");
    const deviceAt = jobsSource.indexOf("function startDeviceExecution(");
    const reattachAt = jobsSource.indexOf("async function reattachModelFinder(");
    const serverFinder = jobsSource.slice(startAt, deviceAt >= 0 ? deviceAt : reattachAt);
    assert.doesNotMatch(reconnectSource, /foreground-service|startForeground/);
    assert.ok(serverFinder.length > 0);
    assert.doesNotMatch(serverFinder, /foreground-service|startForeground|acquireForeground/);
    assert.match(tabsSource, /requestJobRecheck\(\)/);
  });
});
