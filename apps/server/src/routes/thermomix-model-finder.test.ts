import { describe, it, after } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import type { Server } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_THERMOMIX_SETTINGS } from "@ladlelink/types";
import { openDatabase, RecipeStore, resolvePaths } from "../db/store.js";
import { thermomixRouter } from "./thermomix.js";

const tempDirs: string[] = [];
after(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

async function withServer(
  run: (baseUrl: string, store: RecipeStore) => Promise<void>
): Promise<void> {
  const dataDir = mkdtempSync(join(tmpdir(), "ladlelink-model-finder-"));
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
  store.setThermomixSecret("aiApiKey", "test-secret-key-value");
  const fetchImpl = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/models")) {
      return new Response(
        JSON.stringify({
          data: [
            { id: "gpt-4.1-mini", input_token_rate: "0.0000004", output_token_rate: "0.0000016" },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }
    throw new Error("Unexpected AI request");
  }) as typeof fetch;
  const app = express();
  app.use(express.json());
  app.use("/api/thermomix", thermomixRouter(store, { fetchImpl }));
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

describe("Find best models routes", () => {
  it("estimates cost without exposing the saved key", async () => {
    await withServer(async (baseUrl) => {
      const res = await fetch(`${baseUrl}/api/thermomix/models/estimate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      assert.equal(res.status, 200);
      const text = await res.text();
      assert.doesNotMatch(text, /test-secret-key-value/);
      const data = JSON.parse(text) as { recipes: number; calls: number; pairs: unknown[] };
      assert.equal(data.recipes, 3);
      assert.ok(data.calls > 0);
      assert.ok(data.pairs.length > 0);
    });
  });

  it("refuses to run until the cost is confirmed", async () => {
    await withServer(async (baseUrl) => {
      const res = await fetch(`${baseUrl}/api/thermomix/models/find`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ confirm: false }),
      });
      assert.equal(res.status, 400);
      const data = (await res.json()) as { error: string };
      assert.match(data.error, /Confirm/);
    });
  });
});
