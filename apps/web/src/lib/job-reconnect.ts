import type { ThermomixModelFinderJob } from "@ladlelink/types";
import { isNativePlatform } from "../data/platform";
import type { ModelFinderJobsApi } from "./thermomix-jobs-api";

export const SERVER_RECONNECT_MESSAGE = "Can't reach your server right now — we'll keep checking";

const NETWORK_ERROR_PATTERN =
  /Unable to resolve host|No address associated with hostname|Failed to fetch|NetworkError|ERR_NAME_NOT_RESOLVED|ERR_INTERNET_DISCONNECTED|ERR_NETWORK_CHANGED|ERR_CONNECTION|ERR_TIMED_OUT|ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|UnknownHostException|SocketException|network is unreachable|Network request failed|Load failed|fetch failed|The request timed out|timed out|Couldn't reach your server|Couldn't reach your synced folder|Couldn't reach Google Drive|Couldn't reach Mock Drive|Couldn't reach your cloud drive|Check your connection and try again/i;

/** True for dropped connections, DNS failures and timeouts; false for server rejections. */
export function isNetworkError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  return NETWORK_ERROR_PATTERN.test(message);
}

function documentHidden(): boolean {
  return typeof document !== "undefined" && document.visibilityState === "hidden";
}

function browserOffline(): boolean {
  return typeof navigator !== "undefined" && navigator.onLine === false;
}

/** Visible tab and online. Used to pause polling and defer background sync errors. */
export function isAppForeground(): boolean {
  return !documentHidden() && !browserOffline();
}

export interface AppLifecycleHandlers {
  onResume: () => void;
  onHide?: () => void;
}

/** Runs onResume when the app returns to the foreground or online; onHide when it leaves. */
export function subscribeAppResume(handlers: AppLifecycleHandlers): () => void {
  let disposed = false;
  let capHandle: { remove: () => Promise<void> | void } | null = null;
  const doc = typeof document !== "undefined" ? document : null;
  const win = typeof window !== "undefined" ? window : null;

  const checkVisibility = () => {
    if (disposed) return;
    if (documentHidden()) handlers.onHide?.();
    else handlers.onResume();
  };
  const onOnline = () => {
    if (!disposed) handlers.onResume();
  };
  const onOffline = () => {
    if (!disposed) handlers.onHide?.();
  };

  doc?.addEventListener("visibilitychange", checkVisibility);
  win?.addEventListener("online", onOnline);
  win?.addEventListener("offline", onOffline);
  win?.addEventListener("pageshow", onOnline);

  if (isNativePlatform()) {
    void import("@capacitor/app")
      .then(({ App }) =>
        App.addListener("appStateChange", (state) => {
          if (disposed) return;
          if (state.isActive) handlers.onResume();
          else handlers.onHide?.();
        })
      )
      .then((listener) => {
        if (disposed) void listener.remove();
        else capHandle = listener;
      })
      .catch(() => undefined);
  }

  return () => {
    disposed = true;
    doc?.removeEventListener("visibilitychange", checkVisibility);
    win?.removeEventListener("online", onOnline);
    win?.removeEventListener("offline", onOffline);
    win?.removeEventListener("pageshow", onOnline);
    void capHandle?.remove();
  };
}

/** Run handler once at the next foreground resume or online event. */
export function retryOnceOnResume(handler: () => void): () => void {
  let finished = false;
  let unsubscribe: () => void = () => undefined;
  unsubscribe = subscribeAppResume({
    onResume() {
      if (finished) return;
      finished = true;
      unsubscribe();
      handler();
    },
  });
  return () => {
    if (finished) return;
    finished = true;
    unsubscribe();
  };
}

/** Exponential retry delay after consecutive polling failures, capped at 30 seconds. */
export function serverRetryDelayMs(failures: number, pollIntervalMs: number): number {
  const step = Math.max(1, Math.floor(failures));
  return Math.min(30_000, Math.max(1, pollIntervalMs) * 2 ** Math.min(step, 6));
}

/** Time a visible outage must last before the gentle reconnecting message appears. */
export function reconnectNoticeDelayMs(pollIntervalMs: number): number {
  return Math.max(40, Math.max(1, pollIntervalMs) * 4);
}

export function friendlySyncMessage(
  error: unknown,
  scope: "server" | "folder" | "cloud" | "unknown" = "unknown"
): string {
  const raw = error instanceof Error && error.message ? error.message : "Sync failed";
  if (!isNetworkError(error)) return raw;
  if (/^Couldn't reach /i.test(raw)) return raw;
  if (scope === "server") return "Couldn't reach your server. Check your connection and try again.";
  if (scope === "folder")
    return "Couldn't reach your synced folder. Check your connection and try again.";
  if (scope === "cloud")
    return "Couldn't reach your cloud drive. Check your connection and try again.";
  return "Couldn't reach your server. Check your connection and try again.";
}

export function shouldDeferSyncFailure(
  error: unknown,
  foreground: boolean = isAppForeground()
): boolean {
  return !foreground && isNetworkError(error);
}

const recheckHandlers = new Set<() => void>();

/** Register the job store callback that re-checks the latest server job. */
export function registerJobRecheck(handler: () => void): () => void {
  recheckHandlers.add(handler);
  return () => {
    recheckHandlers.delete(handler);
  };
}

/** Called when Settings opens so it reattaches to the latest server job. */
export function requestJobRecheck(): void {
  for (const handler of [...recheckHandlers]) handler();
}

let deferredSyncRetry: { cancel: () => void } | null = null;

/**
 * A background sync failed with a transient network error while hidden.
 * Schedule one retry on resume/online; the job manager can claim it instead.
 */
export function noteDeferredSyncFailure(): void {
  if (deferredSyncRetry) return;
  let cancel = () => undefined as void;
  cancel = retryOnceOnResume(() => {
    deferredSyncRetry = null;
    void import("../data/sync/engine").then(({ runSync }) => runSync()).catch(() => undefined);
  });
  deferredSyncRetry = {
    cancel: () => {
      deferredSyncRetry = null;
      cancel();
    },
  };
}

/** Takes over a deferred background retry so the same failure is retried only once. */
export function claimDeferredSyncFailure(): boolean {
  if (!deferredSyncRetry) return false;
  const entry = deferredSyncRetry;
  deferredSyncRetry = null;
  entry.cancel();
  return true;
}

export class JobWaitCancelled extends Error {
  constructor() {
    super("Job wait cancelled");
    this.name = "JobWaitCancelled";
  }
}

export interface ServerJobConnectionOptions {
  baseApi: ModelFinderJobsApi;
  pollIntervalMs: number;
  getFinderState(): { status: string; jobId: string | null };
  onReconnectingChange(reconnecting: boolean): void;
  onResumeCheck(): void;
  onHide(): void;
}

/**
 * Wraps the server Find best models endpoints so dropped networks never fail the job:
 * polling pauses while hidden, retries with backoff, and falls back to the latest job
 * when the start response is lost.
 */
export function createServerJobConnection(options: ServerJobConnectionOptions) {
  const base = options.baseApi;
  const pollMs = Math.max(1, options.pollIntervalMs);
  const noticeDelayMs = reconnectNoticeDelayMs(pollMs);
  let closed = false;
  let hidden = !isAppForeground();
  let failures = 0;
  let reconnecting = false;
  let outageVisible = false;
  let noticeTimer: ReturnType<typeof setTimeout> | null = null;
  const wakeups = new Set<() => void>();
  let latestFlight: Promise<ThermomixModelFinderJob | null> | null = null;
  const jobFlights = new Map<string, Promise<ThermomixModelFinderJob>>();

  function wakeAll() {
    for (const waiter of [...wakeups]) waiter();
    wakeups.clear();
  }

  function setReconnecting(next: boolean) {
    if (reconnecting === next) return;
    reconnecting = next;
    options.onReconnectingChange(next);
  }

  function clearNoticeTimer() {
    if (noticeTimer !== null) {
      clearTimeout(noticeTimer);
      noticeTimer = null;
    }
  }

  function clearOutage() {
    failures = 0;
    outageVisible = false;
    clearNoticeTimer();
    setReconnecting(false);
  }

  function resetOutage() {
    failures = 0;
    outageVisible = false;
    clearNoticeTimer();
    setReconnecting(false);
  }

  function noteFailure() {
    failures += 1;
    if (hidden || closed) return;
    if (outageVisible) return;
    outageVisible = true;
    clearNoticeTimer();
    noticeTimer = setTimeout(() => {
      noticeTimer = null;
      if (!closed && !hidden && outageVisible && failures > 0) setReconnecting(true);
    }, noticeDelayMs);
  }

  function awaitWake(): Promise<void> {
    return new Promise((resolve) => {
      wakeups.add(resolve);
    });
  }

  async function waitUntilActive(): Promise<void> {
    while (!closed && hidden) {
      await awaitWake();
    }
    if (closed) throw new JobWaitCancelled();
  }

  function waitDelay(delayMs: number): Promise<void> {
    if (closed) return Promise.reject(new JobWaitCancelled());
    if (hidden) return waitUntilActive();
    return new Promise((resolve, reject) => {
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | null = null;
      const finish = () => {
        if (settled) return;
        settled = true;
        if (timer !== null) clearTimeout(timer);
        wakeups.delete(waiter);
        if (closed) reject(new JobWaitCancelled());
        else resolve();
      };
      const waiter = () => finish();
      wakeups.add(waiter);
      timer = setTimeout(finish, delayMs);
    });
  }

  function handleHide() {
    if (closed) return;
    hidden = true;
    resetOutage();
    options.onHide();
    wakeAll();
  }

  function handleResume() {
    if (closed) return;
    hidden = false;
    resetOutage();
    wakeAll();
    options.onResumeCheck();
  }

  const unsubscribeLifecycle = subscribeAppResume({
    onResume: handleResume,
    onHide: handleHide,
  });

  async function confirmStartedJob(): Promise<ThermomixModelFinderJob> {
    for (;;) {
      if (closed) throw new JobWaitCancelled();
      if (hidden) {
        await waitUntilActive();
        continue;
      }
      let job: ThermomixModelFinderJob | null;
      try {
        job = await base.fetchLatestModelFinderJob();
      } catch (err) {
        if (closed) throw new JobWaitCancelled();
        if (!isNetworkError(err)) throw err;
        noteFailure();
        await waitDelay(serverRetryDelayMs(failures, pollMs));
        continue;
      }
      clearOutage();
      if (job) return job;
      throw new Error("Find best models didn't start. Check Settings and try again.");
    }
  }

  function fetchLatest(): Promise<ThermomixModelFinderJob | null> {
    if (latestFlight) return latestFlight;
    const loop = (async () => {
      for (;;) {
        if (closed) throw new JobWaitCancelled();
        if (hidden) {
          await waitUntilActive();
          continue;
        }
        try {
          const job = await base.fetchLatestModelFinderJob();
          clearOutage();
          return job;
        } catch (err) {
          if (closed) throw new JobWaitCancelled();
          if (!isNetworkError(err)) throw err;
          noteFailure();
          await waitDelay(serverRetryDelayMs(failures, pollMs));
        }
      }
    })();
    const holder: { promise?: Promise<ThermomixModelFinderJob | null> } = {};
    const wrapped = loop.finally(() => {
      if (latestFlight === holder.promise) latestFlight = null;
    });
    holder.promise = wrapped;
    latestFlight = wrapped;
    return wrapped;
  }

  function fetchJob(id: string): Promise<ThermomixModelFinderJob> {
    const existing = jobFlights.get(id);
    if (existing) return existing;
    const isStale = () => {
      const finder = options.getFinderState();
      return finder.status !== "running" || finder.jobId !== id;
    };
    const loop = (async () => {
      for (;;) {
        if (closed || isStale()) throw new JobWaitCancelled();
        if (hidden) {
          await waitUntilActive();
          continue;
        }
        try {
          const job = await base.fetchModelFinderJob(id);
          if (isStale()) throw new JobWaitCancelled();
          clearOutage();
          return job;
        } catch (err) {
          if (err instanceof JobWaitCancelled) throw err;
          if (closed || isStale()) throw new JobWaitCancelled();
          noteFailure();
          await waitDelay(serverRetryDelayMs(failures, pollMs));
        }
      }
    })();
    const holder: { promise?: Promise<ThermomixModelFinderJob> } = {};
    const wrapped = loop.finally(() => {
      if (jobFlights.get(id) === holder.promise) jobFlights.delete(id);
    });
    holder.promise = wrapped;
    jobFlights.set(id, wrapped);
    return wrapped;
  }

  const api: ModelFinderJobsApi = {
    async startModelFinderJob() {
      try {
        const job = await base.startModelFinderJob();
        clearOutage();
        return job;
      } catch (err) {
        if (!isNetworkError(err)) throw err;
        return await confirmStartedJob();
      }
    },
    fetchLatestModelFinderJob: fetchLatest,
    fetchModelFinderJob: fetchJob,
  };

  function close() {
    if (closed) return;
    closed = true;
    clearNoticeTimer();
    setReconnecting(false);
    unsubscribeLifecycle();
    wakeAll();
  }

  return {
    api,
    close,
    isReconnecting: () => reconnecting,
  };
}
