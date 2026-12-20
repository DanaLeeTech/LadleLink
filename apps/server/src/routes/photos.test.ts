import { describe, it, after } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import type { Server } from "node:http";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase, RecipeStore, resolvePaths } from "../db/store.js";
import { photosRouter } from "./photos.js";

const tempDirs: string[] = [];
after(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

const baseInput = {
  title: "Photo test",
  servings: 2,
  steps: ["Mix."],
  ingredients: [{ quantity: 1, unit: "cup", name: "flour" }],
};

interface PhotosServer {
  store: RecipeStore;
  photosDir: string;
  baseUrl: string;
  close: () => Promise<void>;
}

async function withPhotosServer(
  run: (ctx: PhotosServer) => Promise<void>,
  before?: (ctx: Omit<PhotosServer, "baseUrl" | "close">) => void
): Promise<void> {
  const dataDir = mkdtempSync(join(tmpdir(), "ladlelink-photos-test-"));
  tempDirs.push(dataDir);
  const paths = resolvePaths(dataDir);
  const db = openDatabase(paths.dbPath);
  const store = new RecipeStore(db, paths.photosDir);
  before?.({ store, photosDir: paths.photosDir });
  const app = express();
  app.use("/api/photos", photosRouter(paths.photosDir, store));
  const server: Server = await new Promise((resolve) => {
    const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No test server address");
  try {
    await run({
      store,
      photosDir: paths.photosDir,
      baseUrl: `http://127.0.0.1:${address.port}`,
      close: () => new Promise<void>((resolve) => server.close(() => resolve())),
    });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
  }
}

describe("DELETE /api/photos/:name", () => {
  it("refuses a photo referenced by a saved recipe, including non-cover and legacy photos", async () => {
    await withPhotosServer(
      async ({ baseUrl, photosDir }) => {
        const listed = await fetch(`${baseUrl}/api/photos/listed.jpg`, { method: "DELETE" });
        assert.equal(listed.status, 409);
        assert.match(((await listed.json()) as { error: string }).error, /still used/);
        assert.equal(existsSync(join(photosDir, "listed.jpg")), true);

        const legacy = await fetch(`${baseUrl}/api/photos/legacy.jpg`, { method: "DELETE" });
        assert.equal(legacy.status, 409);
        assert.equal(existsSync(join(photosDir, "legacy.jpg")), true);
      },
      ({ store, photosDir }) => {
        for (const file of ["listed.jpg", "legacy.jpg", "other.jpg"]) {
          writeFileSync(join(photosDir, file), file);
        }
        store.create({
          ...baseInput,
          photos: ["https://example.com/cover.jpg", "/api/photos/listed.jpg"],
        });
        store.create({ ...baseInput, photoPath: "/api/photos/legacy.jpg" });
      }
    );
  });

  it("deletes only an unreferenced upload", async () => {
    await withPhotosServer(
      async ({ baseUrl, photosDir }) => {
        const res = await fetch(`${baseUrl}/api/photos/unused.jpg`, { method: "DELETE" });
        assert.equal(res.status, 204);
        assert.equal(existsSync(join(photosDir, "unused.jpg")), false);
        assert.equal(existsSync(join(photosDir, "kept.jpg")), true);

        const missing = await fetch(`${baseUrl}/api/photos/missing.jpg`, { method: "DELETE" });
        assert.equal(missing.status, 404);
      },
      ({ store, photosDir }) => {
        for (const file of ["unused.jpg", "kept.jpg"]) {
          writeFileSync(join(photosDir, file), file);
        }
        store.create({ ...baseInput, photos: ["/api/photos/kept.jpg"] });
      }
    );
  });

  it("rejects invalid photo names without touching files", async () => {
    await withPhotosServer(
      async ({ baseUrl, photosDir }) => {
        for (const name of ["notes.txt", "..%2Fkept.jpg", "bad%20name.jpg"]) {
          const res = await fetch(`${baseUrl}/api/photos/${name}`, { method: "DELETE" });
          assert.ok(res.status === 400 || res.status === 404, name);
        }
        assert.equal(existsSync(join(photosDir, "kept.jpg")), true);
      },
      ({ photosDir }) => {
        writeFileSync(join(photosDir, "kept.jpg"), "kept");
      }
    );
  });
});
