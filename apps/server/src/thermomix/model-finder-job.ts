import { randomUUID } from "node:crypto";
import type {
  ThermomixModelFinderJob,
  ThermomixModelFinderProgress,
  ThermomixModelFinderResult,
  ThermomixSettings,
} from "@ladlelink/types";
import { modelFinderTotalPairCount, orderModelFinderResult } from "@ladlelink/types";
import type { RecipeStore } from "../db/store.js";
import type { AiFetch } from "./ai/index.js";
import { candidatePairs, loadModelFinderRecipes, runModelFinder } from "./model-finder.js";
import { scrubThermomixSecrets } from "./settings.js";

export type ModelFinderJobRunner = (
  settings: ThermomixSettings,
  apiKey: string,
  reviewerApiKey: string | null,
  fetchImpl: AiFetch,
  onProgress: (progress: ThermomixModelFinderProgress) => void
) => Promise<ThermomixModelFinderResult>;

export interface ModelFinderJobService {
  start(
    settings: ThermomixSettings,
    apiKey: string,
    reviewerApiKey: string | null,
    secretsToScrub: string[],
    fetchImpl: AiFetch
  ): { job: ThermomixModelFinderJob; created: boolean };
  latest(): ThermomixModelFinderJob | null;
  get(id: string): ThermomixModelFinderJob | null;
}

const INTERRUPTED_MESSAGE =
  "Finding best models was interrupted when the server restarted. Run it again.";

function withOrderedResult(job: ThermomixModelFinderJob): ThermomixModelFinderJob {
  return job.result ? { ...job, result: orderModelFinderResult(job.result) } : job;
}

function recoverInterruptedJob(
  store: RecipeStore,
  stored: ThermomixModelFinderJob | null
): ThermomixModelFinderJob | null {
  const ordered = stored ? withOrderedResult(stored) : null;
  if (!ordered || ordered.status !== "running") return ordered;
  const now = new Date().toISOString();
  const interrupted: ThermomixModelFinderJob = {
    ...ordered,
    status: "failed",
    error: INTERRUPTED_MESSAGE,
    interrupted: true,
    finishedAt: now,
    updatedAt: now,
  };
  store.setThermomixModelFinderJob(interrupted);
  return interrupted;
}

export function createModelFinderJobService(
  store: RecipeStore,
  runner: ModelFinderJobRunner = runModelFinder
): ModelFinderJobService {
  let current = recoverInterruptedJob(store, store.getThermomixModelFinderJob());

  return {
    start(settings, apiKey, reviewerApiKey, secretsToScrub, fetchImpl) {
      if (current?.status === "running") return { job: current, created: false };
      const now = new Date().toISOString();
      const total =
        modelFinderTotalPairCount(candidatePairs(settings).length) *
        loadModelFinderRecipes().length;
      const job: ThermomixModelFinderJob = {
        id: `mfj-${randomUUID()}`,
        status: "running",
        progress: { completed: 0, total },
        result: null,
        error: null,
        createdAt: now,
        updatedAt: now,
        finishedAt: null,
      };
      current = job;
      store.setThermomixModelFinderJob(job);
      const jobId = job.id;
      const secrets = secretsToScrub.filter((value) => Boolean(value));
      void Promise.resolve()
        .then(() =>
          runner(settings, apiKey, reviewerApiKey, fetchImpl, (progress) => {
            if (!current || current.id !== jobId || current.status !== "running") return;
            current = { ...current, progress, updatedAt: new Date().toISOString() };
            store.setThermomixModelFinderJob(current);
          })
        )
        .then((result) => {
          if (!current || current.id !== jobId) return;
          const finishedAt = new Date().toISOString();
          current = {
            ...current,
            status: "done",
            progress: { ...current.progress, completed: current.progress.total },
            result: orderModelFinderResult(result),
            error: null,
            finishedAt,
            updatedAt: finishedAt,
          };
          store.setThermomixModelFinderJob(current);
        })
        .catch((err: unknown) => {
          if (!current || current.id !== jobId) return;
          const finishedAt = new Date().toISOString();
          const message =
            err instanceof Error && err.message ? err.message : "Could not compare models.";
          current = {
            ...current,
            status: "failed",
            error: scrubThermomixSecrets(message, secrets),
            finishedAt,
            updatedAt: finishedAt,
          };
          store.setThermomixModelFinderJob(current);
        });
      return { job, created: true };
    },
    latest() {
      return current ? withOrderedResult(current) : null;
    },
    get(id) {
      return current && current.id === id ? withOrderedResult(current) : null;
    },
  };
}
