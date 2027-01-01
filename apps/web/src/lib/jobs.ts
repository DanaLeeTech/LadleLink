import type {
  ThermomixModelFinderJob,
  ThermomixModelFinderProgress,
  ThermomixModelFinderResult,
} from "@ladlelink/types";
import type { SyncResult } from "../data/repository";
import { modelFinderJobsApi, type ModelFinderJobsApi } from "../lib/thermomix-jobs-api";

export interface ModelFinderClientState {
  status: "idle" | "running" | "done" | "failed";
  jobId: string | null;
  progress: ThermomixModelFinderProgress | null;
  result: ThermomixModelFinderResult | null;
  error: string | null;
  interrupted: boolean;
  dismissed: boolean;
}

export interface SyncJobState {
  status: "idle" | "running" | "done" | "failed";
  result: SyncResult | null;
  error: string | null;
  dismissed: boolean;
}

export interface JobsState {
  finder: ModelFinderClientState;
  sync: SyncJobState;
}

export interface JobNotice {
  key: "finder" | "sync";
  status: "running" | "done" | "failed";
  message: string;
  progress: ThermomixModelFinderProgress | null;
}

const DISMISSED_FINDER_KEY = "ladlelink.jobs.dismissedFinder";

function emptyFinder(): ModelFinderClientState {
  return {
    status: "idle",
    jobId: null,
    progress: null,
    result: null,
    error: null,
    interrupted: false,
    dismissed: false,
  };
}

function emptySync(): SyncJobState {
  return { status: "idle", result: null, error: null, dismissed: false };
}

export function syncResultMessage(result: SyncResult): string {
  if (result.conflicts.length > 0) {
    return `Sync done with ${result.conflicts.length} conflict(s). Open Resolve conflicts.`;
  }
  return `Synced (pushed ${result.pushed}, pulled ${result.pulled}).`;
}

/** Plain indicator notices derived from the job state. */
export function jobNotices(state: JobsState): JobNotice[] {
  const notices: JobNotice[] = [];
  const finder = state.finder;
  if (finder.status !== "idle" && !finder.dismissed) {
    const message =
      finder.status === "running"
        ? "Finding best models…"
        : finder.status === "done"
          ? "Find best models finished."
          : `Find best models failed${finder.error ? `: ${finder.error}` : "."}`;
    notices.push({
      key: "finder",
      status: finder.status,
      message,
      progress: finder.status === "running" ? finder.progress : null,
    });
  }
  const sync = state.sync;
  if (sync.status !== "idle" && !sync.dismissed) {
    const message =
      sync.status === "running"
        ? "Syncing…"
        : sync.status === "done" && sync.result
          ? syncResultMessage(sync.result)
          : `Sync failed${sync.error ? `: ${sync.error}` : "."}`;
    notices.push({ key: "sync", status: sync.status, message, progress: null });
  }
  return notices;
}

export interface JobStoreOptions {
  api?: ModelFinderJobsApi;
  pollIntervalMs?: number;
  serverAvailable?: boolean;
  storage?: Pick<Storage, "getItem" | "setItem"> | null;
}

export function createJobStore(options: JobStoreOptions = {}) {
  const api = options.api ?? modelFinderJobsApi;
  const pollIntervalMs = options.pollIntervalMs ?? 600;
  const serverAvailable = options.serverAvailable ?? false;
  const storage =
    options.storage === undefined
      ? typeof localStorage !== "undefined"
        ? localStorage
        : null
      : options.storage;

  let state: JobsState = { finder: emptyFinder(), sync: emptySync() };
  const listeners = new Set<() => void>();
  let pollTimer: ReturnType<typeof setTimeout> | null = null;
  let startPromise: Promise<void> | null = null;
  let syncPromise: Promise<SyncResult> | null = null;
  let reattached = false;

  function emit() {
    for (const listener of listeners) listener();
  }

  function setState(next: Partial<JobsState>) {
    state = { ...state, ...next };
    emit();
  }

  function readDismissedFinderId(): string | null {
    try {
      return storage?.getItem(DISMISSED_FINDER_KEY) ?? null;
    } catch {
      return null;
    }
  }

  function saveDismissedFinderId(id: string) {
    try {
      storage?.setItem(DISMISSED_FINDER_KEY, id);
    } catch {
      // Storage can be unavailable; dismissal still lasts for this page.
    }
  }

  function clearPollTimer() {
    if (pollTimer !== null) {
      clearTimeout(pollTimer);
      pollTimer = null;
    }
  }

  function finderFromJob(job: ThermomixModelFinderJob): ModelFinderClientState {
    const dismissed = job.status !== "running" && readDismissedFinderId() === job.id;
    return {
      status: job.status,
      jobId: job.id,
      progress: job.progress,
      result: job.result,
      error: job.error,
      interrupted: Boolean(job.interrupted),
      dismissed,
    };
  }

  function schedulePoll(jobId: string) {
    clearPollTimer();
    pollTimer = setTimeout(() => {
      pollTimer = null;
      void pollFinder(jobId);
    }, pollIntervalMs);
  }

  function applyFinderJob(job: ThermomixModelFinderJob) {
    clearPollTimer();
    setState({ finder: finderFromJob(job) });
    if (job.status === "running") schedulePoll(job.id);
  }

  async function pollFinder(jobId: string) {
    if (state.finder.jobId !== jobId || state.finder.status !== "running") return;
    try {
      const job = await api.fetchModelFinderJob(jobId);
      if (state.finder.jobId !== jobId) return;
      applyFinderJob(job);
    } catch (err) {
      if (state.finder.jobId !== jobId) return;
      clearPollTimer();
      setState({
        finder: {
          ...state.finder,
          status: "failed",
          error: err instanceof Error ? err.message : "Could not check the model comparison job.",
        },
      });
    }
  }

  function startModelFinder(): Promise<void> {
    if (state.finder.status === "running" && startPromise) return startPromise;
    if (state.finder.status === "running" && state.finder.jobId) return Promise.resolve();
    const p = (async () => {
      clearPollTimer();
      setState({
        finder: {
          status: "running",
          jobId: null,
          progress: { completed: 0, total: 0 },
          result: null,
          error: null,
          interrupted: false,
          dismissed: false,
        },
      });
      try {
        const job = await api.startModelFinderJob();
        applyFinderJob(job);
      } catch (err) {
        clearPollTimer();
        const message =
          err instanceof Error && err.message ? err.message : "Could not compare models.";
        setState({
          finder: {
            status: "failed",
            jobId: null,
            progress: null,
            result: null,
            error: message,
            interrupted: false,
            dismissed: false,
          },
        });
      } finally {
        startPromise = null;
      }
    })();
    startPromise = p;
    return p;
  }

  async function reattachModelFinder(): Promise<void> {
    if (reattached) return;
    reattached = true;
    if (!serverAvailable) return;
    try {
      const job = await api.fetchLatestModelFinderJob();
      if (!job || state.finder.status !== "idle") return;
      applyFinderJob(job);
    } catch {
      // No saved job or server unreachable; stay idle.
    }
  }

  function dismissFinder() {
    const id = state.finder.jobId;
    if (id) saveDismissedFinderId(id);
    setState({ finder: { ...state.finder, dismissed: true } });
  }

  function dismissSync() {
    setState({ sync: { ...state.sync, dismissed: true } });
  }

  function startSync(run: () => Promise<SyncResult>): Promise<SyncResult> {
    if (syncPromise) return syncPromise;
    setState({ sync: { status: "running", result: null, error: null, dismissed: false } });
    let started: Promise<SyncResult>;
    try {
      started = Promise.resolve(run());
    } catch (err) {
      started = Promise.reject(err);
    }
    const p = started
      .then(
        (result) => {
          setState({ sync: { status: "done", result, error: null, dismissed: false } });
          return result;
        },
        (err: unknown) => {
          setState({
            sync: {
              status: "failed",
              result: null,
              error: err instanceof Error ? err.message : "Sync failed",
              dismissed: false,
            },
          });
          throw err;
        }
      )
      .finally(() => {
        syncPromise = null;
      });
    syncPromise = p;
    return p;
  }

  return {
    getState: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    startModelFinder,
    reattachModelFinder,
    dismissFinder,
    startSync,
    dismissSync,
    close: clearPollTimer,
  };
}

export type JobStore = ReturnType<typeof createJobStore>;
