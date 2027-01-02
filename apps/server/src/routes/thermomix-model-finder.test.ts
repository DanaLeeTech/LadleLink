import { describe, it, after } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import type { Server } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  ThermomixModelFinderJob,
  ThermomixModelFinderProgress,
  ThermomixModelFinderResult,
} from "@ladlelink/types";
import { DEFAULT_THERMOMIX_SETTINGS } from "@ladlelink/types";
import { openDatabase, RecipeStore, resolvePaths } from "../db/store.js";
import type { ModelFinderJobRunner } from "../thermomix/model-finder-job.js";
import { thermomixRouter } from "./thermomix.js";

const tempDirs: string[] = [];
after(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

const SECRET = "test-secret-key-value";

const sampleResult: ThermomixModelFinderResult = {
  rows: [
    {
      converter: "gpt-4o-mini",
      reviewer: "gpt-4o-mini",
      qualityScore: 92,
      costUsd: 0.0123,
      seconds: 1.2,
      failures: 0,
      recipes: 3,
    },
  ],
  recommended: { converter: "gpt-4o-mini", reviewer: "gpt-4o-mini" },
  recipes: 3,
};

const unsortedResult: ThermomixModelFinderResult = {
  rows: [
    {
      converter: "slow-cheap",
      reviewer: "slow-cheap",
      qualityScore: 95,
      costUsd: 0.01,
      seconds: 3.2,
      failures: 1,
      recipes: 3,
    },
    {
      converter: "unknown-cost",
      reviewer: "unknown-cost",
      qualityScore: 95,
      costUsd: null,
      seconds: 0.5,
      failures: 0,
      recipes: 3,
    },
    {
      converter: "best",
      reviewer: "best",
      qualityScore: 100,
      costUsd: 0.02,
      seconds: 2.4,
      failures: 0,
      recipes: 3,
    },
    {
      converter: "fast-cheap",
      reviewer: "fast-cheap",
      qualityScore: 95,
      costUsd: 0.01,
      seconds: 1.1,
      failures: 0,
      recipes: 3,
    },
    {
      converter: "free",
      reviewer: "free",
      qualityScore: 95,
      costUsd: 0,
      seconds: 9.9,
      failures: 0,
      recipes: 3,
    },
  ],
  recommended: { converter: "slow-cheap", reviewer: "slow-cheap" },
  recipes: 3,
};

const unsortedExpected = {
  rows: ["best", "free", "fast-cheap", "slow-cheap", "unknown-cost"],
  recommended: { converter: "best", reviewer: "best" },
};

async function withServer(
  options: {
    runner?: ModelFinderJobRunner;
    dataDir?: string;
  },
  run: (baseUrl: string, store: RecipeStore) => Promise<void>
): Promise<void> {
  const dataDir = options.dataDir ?? mkdtempSync(join(tmpdir(), "ladlelink-model-finder-"));
  tempDirs.push(dataDir);
  const paths = resolvePaths(dataDir);
  const db = openDatabase(paths.dbPath);
  const store = new RecipeStore(db, paths.photosDir);
  store.setThermomixSettings({
    ...DEFAULT_THERMOMIX_SETTINGS,
    enabled: true,
    aiProvider: "abacus",
    aiModel: "gpt-4.1-mini",
  });
  store.setThermomixProviderKey("ai", "abacus", SECRET);
  const fetchImpl = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/models")) {
      return new Response(
        JSON.stringify({
          data: [
            { id: "gpt-4.1-mini", input_token_rate: "0.0000004", output_token_rate: "0.0000016" },
            { id: "gpt-4o-mini", input_token_rate: "0.0000001", output_token_rate: "0.0000002" },
            { id: "gpt-5.4-nano", input_token_rate: "0.0000002", output_token_rate: "0.0000012" },
            {
              id: "gemini-3.1-flash-lite",
              input_token_rate: "0.0000003",
              output_token_rate: "0.0000015",
            },
            {
              id: "zai-org/GLM-5.3-Flash",
              input_token_rate: "0.0000001",
              output_token_rate: "0.0000005",
            },
            {
              id: "openai/gpt-4o-mini",
              input_token_rate: "0.0000001",
              output_token_rate: "0.0000002",
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }
    throw new Error("Unexpected AI request");
  }) as typeof fetch;
  const app = express();
  app.use(express.json());
  app.use(
    "/api/thermomix",
    thermomixRouter(store, {
      fetchImpl,
      ...(options.runner ? { modelFinderRunner: options.runner } : {}),
    })
  );
  const server: Server = await new Promise((resolve) => {
    const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No address");
  try {
    await run(`http://127.0.0.1:${address.port}`, store);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
  }
}

async function postJson(url: string, body: unknown): Promise<Response> {
  return fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function waitForJob(
  baseUrl: string,
  id: string,
  status: ThermomixModelFinderJob["status"]
): Promise<ThermomixModelFinderJob> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const res = await fetch(`${baseUrl}/api/thermomix/models/find/jobs/${id}`);
    assert.equal(res.status, 200);
    const job = (await res.json()) as ThermomixModelFinderJob;
    if (job.status === status) return job;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`Job ${id} did not reach ${status}`);
}

function deferredRunner() {
  let calls = 0;
  let progressFn: ((progress: ThermomixModelFinderProgress) => void) | null = null;
  let resolveJob: ((result: ThermomixModelFinderResult) => void) | null = null;
  let rejectJob: ((error: Error) => void) | null = null;
  const runner: ModelFinderJobRunner = (_settings, _apiKey, _reviewer, _fetch, onProgress) => {
    calls += 1;
    progressFn = onProgress;
    return new Promise<ThermomixModelFinderResult>((resolve, reject) => {
      resolveJob = resolve;
      rejectJob = reject;
    });
  };
  return {
    runner,
    calls: () => calls,
    progress: (progress: ThermomixModelFinderProgress) => progressFn?.(progress),
    resolve: (result: ThermomixModelFinderResult) => resolveJob?.(result),
    reject: (error: Error) => rejectJob?.(error),
  };
}

describe("Find best models routes", () => {
  it("estimates cost without exposing the saved key", async () => {
    await withServer({}, async (baseUrl) => {
      const res = await fetch(`${baseUrl}/api/thermomix/models/estimate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      assert.equal(res.status, 200);
      const text = await res.text();
      assert.doesNotMatch(text, /test-secret-key-value/);
      const data = JSON.parse(text) as {
        recipes: number;
        calls: number;
        pairs: Array<{ converter: string; reviewer: string }>;
      };
      assert.equal(data.recipes, 3);
      assert.equal(data.calls, 72);
      assert.equal(data.pairs.length, 12);
      assert.equal(data.pairs.filter((pair) => pair.converter !== pair.reviewer).length, 6);
      assert.ok(data.pairs.every((pair) => pair.converter !== pair.reviewer || pair.converter));
    });
  });

  it("refuses to run until the cost is confirmed on the old and job routes", async () => {
    await withServer({}, async (baseUrl) => {
      for (const path of ["/api/thermomix/models/find", "/api/thermomix/models/find/jobs"]) {
        const res = await postJson(`${baseUrl}${path}`, { confirm: false });
        assert.equal(res.status, 400);
        const data = (await res.json()) as { error: string };
        assert.match(data.error, /Confirm/);
      }
    });
  });

  it("starts one background job, reports progress, dedupes starts and does not save settings", async () => {
    const control = deferredRunner();
    await withServer({ runner: control.runner }, async (baseUrl, store) => {
      const settingsBefore = JSON.stringify(store.getThermomixSettings());
      const startRes = await postJson(`${baseUrl}/api/thermomix/models/find/jobs`, {
        confirm: true,
      });
      assert.equal(startRes.status, 202);
      const startText = await startRes.text();
      assert.doesNotMatch(startText, /test-secret-key-value/);
      const started = JSON.parse(startText) as ThermomixModelFinderJob;
      assert.equal(started.status, "running");
      assert.deepEqual(started.progress, { completed: 0, total: 36 });
      assert.equal(control.calls(), 1);

      const secondRes = await postJson(`${baseUrl}/api/thermomix/models/find/jobs`, {
        confirm: true,
      });
      assert.equal(secondRes.status, 200);
      const second = (await secondRes.json()) as ThermomixModelFinderJob;
      assert.equal(second.id, started.id);
      assert.equal(control.calls(), 1);

      control.progress({ completed: 1, total: 2 });
      const progressRes = await fetch(`${baseUrl}/api/thermomix/models/find/jobs/${started.id}`);
      assert.equal(progressRes.status, 200);
      const progressText = await progressRes.text();
      assert.doesNotMatch(progressText, /test-secret-key-value/);
      const progressed = JSON.parse(progressText) as ThermomixModelFinderJob;
      assert.equal(progressed.status, "running");
      assert.deepEqual(progressed.progress, { completed: 1, total: 2 });

      control.resolve(sampleResult);
      const done = await waitForJob(baseUrl, started.id, "done");
      assert.deepEqual(done.result, sampleResult);
      assert.equal(done.progress.completed, done.progress.total);
      assert.equal(done.error, null);

      const latestRes = await fetch(`${baseUrl}/api/thermomix/models/find/jobs/latest`);
      assert.equal(latestRes.status, 200);
      const latestText = await latestRes.text();
      assert.doesNotMatch(latestText, /test-secret-key-value/);
      const latest = JSON.parse(latestText) as { job: ThermomixModelFinderJob };
      assert.equal(latest.job.id, started.id);
      assert.deepEqual(latest.job.result, sampleResult);

      const persisted = store.getThermomixModelFinderJob();
      assert.equal(persisted?.id, started.id);
      assert.equal(persisted?.status, "done");
      assert.doesNotMatch(JSON.stringify(persisted), /test-secret-key-value/);
      assert.equal(JSON.stringify(store.getThermomixSettings()), settingsBefore);
    });
  });

  it("scrubs keys from a failed job error and keeps no key in the job record", async () => {
    const control = deferredRunner();
    await withServer({ runner: control.runner }, async (baseUrl, store) => {
      const startRes = await postJson(`${baseUrl}/api/thermomix/models/find/jobs`, {
        confirm: true,
      });
      assert.equal(startRes.status, 202);
      const started = (await startRes.json()) as ThermomixModelFinderJob;
      control.reject(new Error(`Provider failed with ${SECRET} in the request`));
      const failed = await waitForJob(baseUrl, started.id, "failed");
      assert.equal(failed.status, "failed");
      assert.ok(failed.error);
      assert.match(failed.error, /Provider failed/);
      assert.doesNotMatch(failed.error, /test-secret-key-value/);
      assert.doesNotMatch(JSON.stringify(failed), /test-secret-key-value/);
      const persisted = store.getThermomixModelFinderJob();
      assert.doesNotMatch(JSON.stringify(persisted), /test-secret-key-value/);
    });
  });

  it("marks a persisted running job interrupted after restart and never reruns it", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "ladlelink-model-finder-restart-"));
    tempDirs.push(dataDir);
    const paths = resolvePaths(dataDir);
    const db = openDatabase(paths.dbPath);
    const store = new RecipeStore(db, paths.photosDir);
    const running: ThermomixModelFinderJob = {
      id: "mfj-before-restart",
      status: "running",
      progress: { completed: 1, total: 18 },
      result: null,
      error: null,
      createdAt: "2027-01-02T00:00:00.000Z",
      updatedAt: "2027-01-02T00:00:01.000Z",
      finishedAt: null,
    };
    store.setThermomixModelFinderJob(running);
    db.close();

    let calls = 0;
    const runner: ModelFinderJobRunner = async () => {
      calls += 1;
      return sampleResult;
    };
    await withServer({ runner, dataDir }, async (baseUrl) => {
      const latestRes = await fetch(`${baseUrl}/api/thermomix/models/find/jobs/latest`);
      assert.equal(latestRes.status, 200);
      const { job } = (await latestRes.json()) as { job: ThermomixModelFinderJob };
      assert.equal(job.id, running.id);
      assert.equal(job.status, "failed");
      assert.equal(job.interrupted, true);
      assert.match(job.error ?? "", /interrupted/i);
      assert.equal(calls, 0);
    });
  });

  it("keeps the old synchronous find route working with the runner seam", async () => {
    const runner: ModelFinderJobRunner = async () => sampleResult;
    await withServer({ runner }, async (baseUrl) => {
      const res = await postJson(`${baseUrl}/api/thermomix/models/find`, { confirm: true });
      assert.equal(res.status, 200);
      assert.deepEqual(await res.json(), sampleResult);
    });
  });

  it("orders new job results everywhere, including a mocked runner and the legacy route", async () => {
    const control = deferredRunner();
    await withServer({ runner: control.runner }, async (baseUrl, store) => {
      const startRes = await postJson(`${baseUrl}/api/thermomix/models/find/jobs`, {
        confirm: true,
      });
      const started = (await startRes.json()) as ThermomixModelFinderJob;
      control.resolve(unsortedResult);
      const done = await waitForJob(baseUrl, started.id, "done");
      assert.deepEqual(
        done.result?.rows.map((item) => item.converter),
        unsortedExpected.rows
      );
      assert.deepEqual(done.result?.recommended, unsortedExpected.recommended);
      assert.equal(done.result?.recipes, 3);

      const byId = (await (
        await fetch(`${baseUrl}/api/thermomix/models/find/jobs/${started.id}`)
      ).json()) as ThermomixModelFinderJob;
      const latest = (await (
        await fetch(`${baseUrl}/api/thermomix/models/find/jobs/latest`)
      ).json()) as { job: ThermomixModelFinderJob };
      const persisted = store.getThermomixModelFinderJob();
      for (const result of [byId.result, latest.job.result, persisted?.result]) {
        assert.deepEqual(
          result?.rows.map((item) => item.converter),
          unsortedExpected.rows
        );
        assert.deepEqual(result?.recommended, unsortedExpected.recommended);
      }
    });

    const runner: ModelFinderJobRunner = async () => unsortedResult;
    await withServer({ runner }, async (baseUrl) => {
      const legacy = await postJson(`${baseUrl}/api/thermomix/models/find`, { confirm: true });
      assert.equal(legacy.status, 200);
      const legacyResult = (await legacy.json()) as ThermomixModelFinderResult;
      assert.deepEqual(
        legacyResult.rows.map((item) => item.converter),
        unsortedExpected.rows
      );
      assert.deepEqual(legacyResult.recommended, unsortedExpected.recommended);
    });
  });

  it("sorts an older persisted unsorted result without AI calls or settings changes", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "ladlelink-model-finder-old-"));
    tempDirs.push(dataDir);
    const paths = resolvePaths(dataDir);
    const db = openDatabase(paths.dbPath);
    const store = new RecipeStore(db, paths.photosDir);
    const oldJob: ThermomixModelFinderJob = {
      id: "mfj-old-unsorted",
      status: "done",
      progress: { completed: 3, total: 3 },
      result: unsortedResult,
      error: null,
      createdAt: "2027-01-02T00:00:00.000Z",
      updatedAt: "2027-01-02T00:01:00.000Z",
      finishedAt: "2027-01-02T00:01:00.000Z",
    };
    store.setThermomixModelFinderJob(oldJob);
    db.prepare("UPDATE settings SET value = ? WHERE key = ?").run(
      JSON.stringify(oldJob),
      "thermomix.modelFinderJob"
    );
    db.close();

    let calls = 0;
    const runner: ModelFinderJobRunner = async () => {
      calls += 1;
      throw new Error("must not rerun AI");
    };
    await withServer({ runner, dataDir }, async (baseUrl, reopenedStore) => {
      const settingsBefore = JSON.stringify(reopenedStore.getThermomixSettings());
      const latest = (await (
        await fetch(`${baseUrl}/api/thermomix/models/find/jobs/latest`)
      ).json()) as { job: ThermomixModelFinderJob };
      const byId = (await (
        await fetch(`${baseUrl}/api/thermomix/models/find/jobs/${oldJob.id}`)
      ).json()) as ThermomixModelFinderJob;
      for (const job of [latest.job, byId]) {
        assert.equal(job.id, oldJob.id);
        assert.equal(job.status, "done");
        assert.equal(job.finishedAt, oldJob.finishedAt);
        assert.deepEqual(
          job.result?.rows.map((item) => item.converter),
          unsortedExpected.rows
        );
        assert.deepEqual(job.result?.recommended, unsortedExpected.recommended);
      }
      assert.equal(calls, 0);
      assert.equal(JSON.stringify(reopenedStore.getThermomixSettings()), settingsBefore);
    });
  });
});
