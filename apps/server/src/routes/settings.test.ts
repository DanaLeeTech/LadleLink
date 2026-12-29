import { describe, it, after } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import type { Server } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_MEASUREMENT_PREFS } from "@ladlelink/types";
import { openDatabase, RecipeStore, resolvePaths } from "../db/store.js";
import { authMiddleware } from "../middleware/auth.js";
import { utilRouter } from "./util.js";

const tempDirs: string[] = [];
after(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

const theme = {
  id: "night-1",
  name: "Night",
  colors: {
    background: "#111111",
    card: "#ffffff",
    title: "#222222",
    body: "#333333",
    section: "#444444",
  },
};

interface SettingsServer {
  store: RecipeStore;
  baseUrl: string;
}

async function withSettingsServer(
  authToken: string | undefined,
  run: (ctx: SettingsServer) => Promise<void>
): Promise<void> {
  const dataDir = mkdtempSync(join(tmpdir(), "ladlelink-settings-test-"));
  tempDirs.push(dataDir);
  const paths = resolvePaths(dataDir);
  const db = openDatabase(paths.dbPath);
  const store = new RecipeStore(db, paths.photosDir);
  const app = express();
  app.use(express.json());
  app.use("/api", authMiddleware(authToken));
  app.use("/api", utilRouter(store));
  const server: Server = await new Promise((resolve) => {
    const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No test server address");
  try {
    await run({ store, baseUrl: `http://127.0.0.1:${address.port}` });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
  }
}

describe("GET/PUT /api/settings/card-themes", () => {
  it("returns an empty list, saves, normalises and reads back without changing measurement prefs", async () => {
    await withSettingsServer(undefined, async ({ baseUrl, store }) => {
      store.setMeasurementPrefs({ ...DEFAULT_MEASUREMENT_PREFS, displayRegion: "uk" });
      const initial = await fetch(`${baseUrl}/api/settings/card-themes`);
      assert.equal(initial.status, 200);
      assert.deepEqual(await initial.json(), []);

      const put = await fetch(`${baseUrl}/api/settings/card-themes`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify([
          { ...theme, name: "  Night  ", colors: { ...theme.colors, card: "#ABCDEF" } },
        ]),
      });
      assert.equal(put.status, 200);
      assert.deepEqual(await put.json(), [
        { ...theme, colors: { ...theme.colors, card: "#abcdef" } },
      ]);

      const listed = await fetch(`${baseUrl}/api/settings/card-themes`);
      assert.deepEqual(await listed.json(), [
        { ...theme, colors: { ...theme.colors, card: "#abcdef" } },
      ]);
      assert.equal(store.getMeasurementPrefs().displayRegion, "uk");

      const cleared = await fetch(`${baseUrl}/api/settings/card-themes`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: "[]",
      });
      assert.equal(cleared.status, 200);
      assert.deepEqual(await cleared.json(), []);
    });
  });

  it("uses the API auth token when set", async () => {
    await withSettingsServer("secret-token", async ({ baseUrl }) => {
      const denied = await fetch(`${baseUrl}/api/settings/card-themes`);
      assert.equal(denied.status, 401);
      const wrong = await fetch(`${baseUrl}/api/settings/card-themes`, {
        headers: { Authorization: "Bearer wrong" },
      });
      assert.equal(wrong.status, 401);
      const allowed = await fetch(`${baseUrl}/api/settings/card-themes`, {
        headers: { Authorization: "Bearer secret-token" },
      });
      assert.equal(allowed.status, 200);
      assert.deepEqual(await allowed.json(), []);
      const saved = await fetch(`${baseUrl}/api/settings/card-themes`, {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer secret-token",
        },
        body: JSON.stringify([theme]),
      });
      assert.equal(saved.status, 200);
    });
  });

  it("returns clear 400 errors for invalid input", async () => {
    await withSettingsServer(undefined, async ({ baseUrl, store }) => {
      async function put(body: unknown) {
        const res = await fetch(`${baseUrl}/api/settings/card-themes`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
        return { status: res.status, body: (await res.json()) as { error?: string } };
      }

      const notList = await put({ themes: [theme] });
      assert.equal(notList.status, 400);
      assert.match(notList.body.error ?? "", /list/);

      const tooMany = await put(
        Array.from({ length: 31 }, (_, index) => ({
          ...theme,
          id: `theme-${index}`,
          name: `T${index}`,
        }))
      );
      assert.equal(tooMany.status, 400);
      assert.match(tooMany.body.error ?? "", /at most 30/);

      const duplicate = await put([theme, { ...theme, id: "night-2", name: "night" }]);
      assert.equal(duplicate.status, 400);
      assert.match(duplicate.body.error ?? "", /unique/);

      const reserved = await put([{ ...theme, name: " Default " }]);
      assert.equal(reserved.status, 400);
      assert.match(reserved.body.error ?? "", /built in/);

      const longName = await put([{ ...theme, name: "x".repeat(41) }]);
      assert.equal(longName.status, 400);
      assert.match(longName.body.error ?? "", /40 characters/);

      const blank = await put([{ ...theme, name: "   " }]);
      assert.equal(blank.status, 400);
      assert.match(blank.body.error ?? "", /name/);

      const badColor = await put([{ ...theme, colors: { ...theme.colors, body: "#12345" } }]);
      assert.equal(badColor.status, 400);
      assert.match(badColor.body.error ?? "", /#rrggbb/);

      const missingColor = await put([
        { ...theme, colors: { ...theme.colors, section: undefined } },
      ]);
      assert.equal(missingColor.status, 400);

      const badId = await put([{ ...theme, id: "Bad Id!" }]);
      assert.equal(badId.status, 400);
      assert.match(badId.body.error ?? "", /id/);

      const reservedId = await put([{ ...theme, id: "default" }]);
      assert.equal(reservedId.status, 400);

      const duplicateId = await put([theme, { ...theme, name: "Other" }]);
      assert.equal(duplicateId.status, 400);

      assert.deepEqual(store.getCardThemes(), []);
    });
  });
});

describe("GET/PUT /api/settings/measurement", () => {
  it("defaults fresh settings to none and saves/loads grams, none and every existing wet option", async () => {
    await withSettingsServer(undefined, async ({ baseUrl }) => {
      const initial = await fetch(`${baseUrl}/api/settings/measurement`);
      assert.equal(initial.status, 200);
      const fresh = (await initial.json()) as {
        dryPreferredUnit: string;
        wetPreferredUnit: string;
      };
      assert.equal(fresh.dryPreferredUnit, "none");
      assert.equal(fresh.wetPreferredUnit, "none");

      for (const wet of ["none", "g", "ml", "l", "cup", "fl_oz", "tbsp", "tsp"]) {
        const put = await fetch(`${baseUrl}/api/settings/measurement`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ wetPreferredUnit: wet }),
        });
        assert.equal(put.status, 200, wet);
        assert.equal(
          ((await put.json()) as { wetPreferredUnit: string }).wetPreferredUnit,
          wet,
          wet
        );
        const loaded = await fetch(`${baseUrl}/api/settings/measurement`);
        assert.equal(
          ((await loaded.json()) as { wetPreferredUnit: string }).wetPreferredUnit,
          wet,
          wet
        );
      }
    });
  });

  it("loads old settings JSON without a wet unit as ml and keeps the other values", async () => {
    await withSettingsServer(undefined, async ({ baseUrl }) => {
      const put = await fetch(`${baseUrl}/api/settings/measurement`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          cupStandard: "us",
          australianMeasures: false,
          dryPreferredUnit: "oz",
          massSystem: "imperial",
          volumeSystem: "customary",
        }),
      });
      assert.equal(put.status, 200);
      const saved = (await put.json()) as Record<string, unknown>;
      assert.equal(saved.wetPreferredUnit, "ml");
      assert.equal(saved.dryPreferredUnit, "oz");
      assert.equal(saved.massSystem, "imperial");
      assert.equal(saved.volumeSystem, "customary");
      assert.equal(saved.displayRegion, "us");
    });
  });

  it("normalises an invalid wet unit to ml instead of storing it", async () => {
    await withSettingsServer(undefined, async ({ baseUrl, store }) => {
      const put = await fetch(`${baseUrl}/api/settings/measurement`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ wetPreferredUnit: "banana" }),
      });
      assert.equal(put.status, 200);
      assert.equal(((await put.json()) as { wetPreferredUnit: string }).wetPreferredUnit, "ml");
      assert.equal(store.getMeasurementPrefs().wetPreferredUnit, "ml");
      assert.equal(store.getMeasurementPrefs().dryPreferredUnit, "g");
    });
  });

  it("saves and loads None (as entered) for both units", async () => {
    await withSettingsServer(undefined, async ({ baseUrl }) => {
      const put = await fetch(`${baseUrl}/api/settings/measurement`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ dryPreferredUnit: "none", wetPreferredUnit: "none" }),
      });
      assert.equal(put.status, 200);
      const saved = (await put.json()) as {
        dryPreferredUnit: string;
        wetPreferredUnit: string;
      };
      assert.deepEqual([saved.dryPreferredUnit, saved.wetPreferredUnit], ["none", "none"]);
      const loaded = await fetch(`${baseUrl}/api/settings/measurement`);
      const again = (await loaded.json()) as {
        dryPreferredUnit: string;
        wetPreferredUnit: string;
      };
      assert.deepEqual([again.dryPreferredUnit, again.wetPreferredUnit], ["none", "none"]);
    });
  });
});
