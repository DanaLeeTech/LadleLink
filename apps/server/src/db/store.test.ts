import { describe, it, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import type { ExportPayload, MeasurementPrefs, Recipe } from "@ladlelink/types";
import { DEFAULT_MEASUREMENT_PREFS } from "@ladlelink/types";
import { normaliseMeasurementPrefs } from "@ladlelink/units";
import { openDatabase, RecipeStore, resolvePaths } from "./store.js";
import { validateRecipeInput } from "../routes/recipes.js";
import { nextMeasurementPrefs, sanitizeImportedRecipe } from "../routes/util.js";

const here = dirname(fileURLToPath(import.meta.url));
const migrationsDir = join(here, "migrations");

const tempDirs: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "ladlelink-test-"));
  tempDirs.push(dir);
  return dir;
}

after(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

const OLD_PREFS_METRIC_AU = {
  cupStandard: "metric",
  dryPreferredUnit: "g",
  wetPreferredUnit: "ml",
  massSystem: "metric",
  volumeSystem: "metric",
};

const OLD_PREFS_US = {
  ...OLD_PREFS_METRIC_AU,
  cupStandard: "us",
  australianMeasures: false,
};

const OLD_PREFS_METRIC_OFF = {
  ...OLD_PREFS_METRIC_AU,
  australianMeasures: false,
};

function makeOldDatabase(prefs: object): string {
  const dataDir = tempDir();
  const dbPath = join(dataDir, "recipes.db");
  const db = new Database(dbPath);
  db.exec(
    "CREATE TABLE IF NOT EXISTS schema_migrations (id TEXT PRIMARY KEY, applied_at TEXT NOT NULL);"
  );
  for (const file of ["001_init.sql", "002_sections.sql", "003_image_url.sql"]) {
    db.exec(readFileSync(join(migrationsDir, file), "utf8"));
    db.prepare("INSERT INTO schema_migrations (id, applied_at) VALUES (?, ?)").run(
      file,
      "2026-01-01T00:00:00.000Z"
    );
  }
  db.prepare("INSERT INTO settings (key, value) VALUES (?, ?)").run(
    "measurement",
    JSON.stringify(prefs)
  );
  const ingredients = JSON.stringify([
    { quantity: 2, unit: "cup", name: "flour" },
    { quantity: 2, unit: "", name: "eggs" },
  ]);
  db.prepare(
    `INSERT INTO recipes (id, title, servings, steps, ingredients, sections, tags, notes, photo_path, image_url, source_url, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    "old-recipe",
    "Old Cake",
    8,
    JSON.stringify(["Mix and bake."]),
    ingredients,
    "[]",
    "[]",
    null,
    null,
    null,
    null,
    "2026-01-01T00:00:00.000Z",
    "2026-01-02T00:00:00.000Z"
  );
  db.close();
  return dbPath;
}

function makeNewStore(): { store: RecipeStore; dbPath: string; photosDir: string } {
  const dataDir = tempDir();
  const paths = resolvePaths(dataDir);
  const db = openDatabase(paths.dbPath);
  return {
    store: new RecipeStore(db, paths.photosDir),
    dbPath: paths.dbPath,
    photosDir: paths.photosDir,
  };
}

const baseInput = {
  title: "Test Recipe",
  servings: 4,
  steps: ["Mix and bake."],
  ingredients: [{ quantity: 1, unit: "cup", name: "flour" }],
};

describe("004 measurement region migration", () => {
  it("backfills an old Australian-preferred DB without touching quantities", () => {
    const dbPath = makeOldDatabase(OLD_PREFS_METRIC_AU);
    const db = openDatabase(dbPath);
    try {
      const row = db
        .prepare(
          "SELECT measurement_region, measurement_country, ingredients FROM recipes WHERE id = ?"
        )
        .get("old-recipe") as {
        measurement_region: string | null;
        measurement_country: string | null;
        ingredients: string;
      };
      assert.equal(row.measurement_region, "au");
      assert.equal(row.measurement_country, null);
      assert.deepEqual(JSON.parse(row.ingredients), [
        { quantity: 2, unit: "cup", name: "flour" },
        { quantity: 2, unit: "", name: "eggs" },
      ]);
      const stored = db.prepare("SELECT value FROM settings WHERE key = 'measurement'").get() as {
        value: string;
      };
      const prefs = JSON.parse(stored.value) as MeasurementPrefs;
      assert.equal(prefs.displayRegion, "au");
      assert.equal(prefs.defaultRecipeRegion, "au");
      const migration = db
        .prepare("SELECT id FROM schema_migrations WHERE id = '004_measurement_region.sql'")
        .get();
      assert.ok(migration);
    } finally {
      db.close();
    }
  });

  it("backfills US and Metric from their old prefs", () => {
    for (const [prefs, expected] of [
      [OLD_PREFS_US, "us"],
      [OLD_PREFS_METRIC_OFF, "metric"],
    ] as const) {
      const dbPath = makeOldDatabase(prefs);
      const db = openDatabase(dbPath);
      try {
        const row = db
          .prepare("SELECT measurement_region FROM recipes WHERE id = ?")
          .get("old-recipe") as { measurement_region: string };
        assert.equal(row.measurement_region, expected);
        const stored = db.prepare("SELECT value FROM settings WHERE key = 'measurement'").get() as {
          value: string;
        };
        assert.equal((JSON.parse(stored.value) as MeasurementPrefs).displayRegion, expected);
      } finally {
        db.close();
      }
    }
  });

  it("running it again is safe and does not overwrite later changes", () => {
    const dbPath = makeOldDatabase(OLD_PREFS_METRIC_AU);
    let db = openDatabase(dbPath);
    try {
      db.prepare("UPDATE recipes SET measurement_region = 'uk' WHERE id = ?").run("old-recipe");
      db.prepare("UPDATE settings SET value = ? WHERE key = 'measurement'").run(
        JSON.stringify({ ...OLD_PREFS_METRIC_AU, displayRegion: "us", defaultRecipeRegion: "jp" })
      );
    } finally {
      db.close();
    }
    db = openDatabase(dbPath);
    try {
      const row = db
        .prepare("SELECT measurement_region FROM recipes WHERE id = ?")
        .get("old-recipe") as { measurement_region: string };
      assert.equal(row.measurement_region, "uk");
      const stored = db.prepare("SELECT value FROM settings WHERE key = 'measurement'").get() as {
        value: string;
      };
      const prefs = JSON.parse(stored.value) as MeasurementPrefs;
      assert.equal(prefs.displayRegion, "us");
      assert.equal(prefs.defaultRecipeRegion, "jp");
    } finally {
      db.close();
    }
  });
});

describe("005 photos migration and multi-photo storage", () => {
  it("applies 005 cleanly on an old database and keeps legacy photo columns", () => {
    const dbPath = makeOldDatabase(OLD_PREFS_METRIC_AU);
    const db = openDatabase(dbPath);
    try {
      const migration = db
        .prepare("SELECT id FROM schema_migrations WHERE id = '005_photos.sql'")
        .get();
      assert.ok(migration);
      const columns = db.prepare("PRAGMA table_info(recipes)").all() as Array<{ name: string }>;
      assert.ok(columns.some((col) => col.name === "photos"));
      const oldRow = db
        .prepare("SELECT photos, photo_path, image_url FROM recipes WHERE id = 'old-recipe'")
        .get() as { photos: string; photo_path: string | null; image_url: string | null };
      assert.equal(oldRow.photos, "[]");
      assert.equal(oldRow.photo_path, null);
      assert.equal(oldRow.image_url, null);

      const insert = db.prepare(
        `INSERT INTO recipes (id, title, servings, steps, ingredients, sections, tags, notes, photo_path, image_url, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, '[]', '[]', NULL, ?, ?, ?, ?)`
      );
      const ingredients = JSON.stringify([{ quantity: 1, unit: "cup", name: "flour" }]);
      const steps = JSON.stringify(["Mix."]);
      insert.run(
        "legacy-path",
        "Legacy local",
        2,
        steps,
        ingredients,
        "/api/photos/old.jpg",
        null,
        "2026-01-01T00:00:00.000Z",
        "2026-01-01T00:00:00.000Z"
      );
      insert.run(
        "legacy-url",
        "Legacy remote",
        2,
        steps,
        ingredients,
        null,
        "https://example.com/old.jpg",
        "2026-01-01T00:00:00.000Z",
        "2026-01-01T00:00:00.000Z"
      );
      const store = new RecipeStore(db, resolvePaths(tempDir()).photosDir);
      const fromPath = store.get("legacy-path");
      assert.deepEqual(fromPath?.photos, ["/api/photos/old.jpg"]);
      assert.equal(fromPath?.photoPath, "/api/photos/old.jpg");
      assert.equal(fromPath?.imageUrl, null);
      const fromUrl = store.get("legacy-url");
      assert.deepEqual(fromUrl?.photos, ["https://example.com/old.jpg"]);
      assert.equal(fromUrl?.photoPath, null);
      assert.equal(fromUrl?.imageUrl, "https://example.com/old.jpg");
    } finally {
      db.close();
    }
  });

  it("persists an ordered photo list and keeps cover fields synced", () => {
    const { store, dbPath } = makeNewStore();
    const created = store.create({
      ...baseInput,
      photos: ["https://example.com/cover.jpg", "/api/photos/second.jpg"],
    });
    assert.deepEqual(created.photos, ["https://example.com/cover.jpg", "/api/photos/second.jpg"]);
    assert.equal(created.imageUrl, "https://example.com/cover.jpg");
    assert.equal(created.photoPath, null);

    const db = openDatabase(dbPath);
    try {
      const store2 = new RecipeStore(db, resolvePaths(tempDir()).photosDir);
      const reloaded = store2.get(created.id);
      assert.deepEqual(reloaded?.photos, created.photos);
      assert.equal(reloaded?.imageUrl, "https://example.com/cover.jpg");
      assert.equal(reloaded?.photoPath, null);
      const reordered = store2.update(created.id, {
        ...baseInput,
        photos: ["/api/photos/second.jpg", "https://example.com/cover.jpg"],
      });
      assert.deepEqual(reordered?.photos, [
        "/api/photos/second.jpg",
        "https://example.com/cover.jpg",
      ]);
      assert.equal(reordered?.photoPath, "/api/photos/second.jpg");
      assert.equal(reordered?.imageUrl, null);
    } finally {
      db.close();
    }
  });

  it("exports and imports photos in order, including legacy single-photo backups", () => {
    const source = makeNewStore().store;
    const created = source.create({
      ...baseInput,
      photos: ["https://example.com/a.jpg", "/api/photos/b.jpg"],
    });
    const exported = source.exportAll();
    assert.deepEqual(exported.recipes[0]?.photos, created.photos);

    const target = makeNewStore().store;
    const legacy: Recipe = {
      id: "legacy-1",
      ...baseInput,
      tags: [],
      notes: null,
      photoPath: "/api/photos/old-cover.jpg",
      imageUrl: null,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-02T00:00:00.000Z",
    };
    target.importAll({ ...exported, recipes: [...exported.recipes, legacy] });
    const imported = target.get(created.id);
    assert.deepEqual(imported?.photos, created.photos);
    assert.equal(imported?.imageUrl, "https://example.com/a.jpg");
    const legacyImported = target.get("legacy-1");
    assert.deepEqual(legacyImported?.photos, ["/api/photos/old-cover.jpg"]);
    assert.equal(legacyImported?.photoPath, "/api/photos/old-cover.jpg");
  });

  it("resolves photos from only one legacy column and updates when legacy clients send fields", () => {
    const { store } = makeNewStore();
    const local = store.create({ ...baseInput, photoPath: "/api/photos/one.jpg" });
    assert.deepEqual(local.photos, ["/api/photos/one.jpg"]);
    const remote = store.create({ ...baseInput, imageUrl: "https://example.com/two.jpg" });
    assert.deepEqual(remote.photos, ["https://example.com/two.jpg"]);
    const updated = store.update(local.id, {
      ...baseInput,
      photoPath: null,
      imageUrl: "https://example.com/replacement.jpg",
    });
    assert.deepEqual(updated?.photos, ["https://example.com/replacement.jpg"]);
    assert.equal(updated?.imageUrl, "https://example.com/replacement.jpg");
    assert.equal(updated?.photoPath, null);
  });
});

describe("uploaded photo cleanup", () => {
  it("deletes a recipe's unreferenced uploaded photo files", () => {
    const { store, photosDir } = makeNewStore();
    const files = ["cover.jpg", "extra.png"];
    for (const file of files) writeFileSync(join(photosDir, file), file);
    const recipe = store.create({
      ...baseInput,
      photos: ["/api/photos/cover.jpg", "/api/photos/extra.png", "https://example.com/remote.jpg"],
    });
    assert.equal(store.delete(recipe.id), true);
    assert.equal(existsSync(join(photosDir, "cover.jpg")), false);
    assert.equal(existsSync(join(photosDir, "extra.png")), false);
  });

  it("removes a dropped photo on save unless another recipe still uses it", () => {
    const { store, photosDir } = makeNewStore();
    for (const file of ["shared.jpg", "only-a.jpg", "only-b.jpg"]) {
      writeFileSync(join(photosDir, file), file);
    }
    const a = store.create({
      ...baseInput,
      photos: ["/api/photos/shared.jpg", "/api/photos/only-a.jpg"],
    });
    const b = store.create({ ...baseInput, photos: ["/api/photos/shared.jpg"] });

    const saved = store.update(a.id, {
      ...baseInput,
      photos: ["https://example.com/replacement.jpg"],
    });
    assert.deepEqual(saved?.photos, ["https://example.com/replacement.jpg"]);
    // Shared by b: kept. A's own private upload: removed on save.
    assert.equal(existsSync(join(photosDir, "shared.jpg")), true);
    assert.equal(existsSync(join(photosDir, "only-a.jpg")), false);

    writeFileSync(join(photosDir, "only-b.jpg"), "b");
    const bUpdated = store.update(b.id, { ...baseInput, photos: ["/api/photos/only-b.jpg"] });
    assert.deepEqual(bUpdated?.photos, ["/api/photos/only-b.jpg"]);
    assert.equal(existsSync(join(photosDir, "shared.jpg")), false);
    assert.equal(existsSync(join(photosDir, "only-b.jpg")), true);
  });

  it("keeps a shared photo when one recipe is deleted and removes it after the last is gone", () => {
    const { store, photosDir } = makeNewStore();
    for (const file of ["shared.jpg", "own.jpg"]) {
      writeFileSync(join(photosDir, file), file);
    }
    const a = store.create({
      ...baseInput,
      photos: ["/api/photos/shared.jpg", "/api/photos/own.jpg"],
    });
    const b = store.create({ ...baseInput, photos: ["/api/photos/shared.jpg"] });

    assert.equal(store.delete(a.id), true);
    assert.equal(existsSync(join(photosDir, "shared.jpg")), true);
    assert.equal(existsSync(join(photosDir, "own.jpg")), false);

    assert.equal(store.delete(b.id), true);
    assert.equal(existsSync(join(photosDir, "shared.jpg")), false);
  });

  it("also cleans legacy single-photo uploaded covers on delete", () => {
    const { store, photosDir } = makeNewStore();
    writeFileSync(join(photosDir, "legacy.jpg"), "legacy");
    const created = store.create({ ...baseInput, photoPath: "/api/photos/legacy.jpg" });
    assert.equal(store.delete(created.id), true);
    assert.equal(existsSync(join(photosDir, "legacy.jpg")), false);
  });
});

describe("saved recipe-card colour themes", () => {
  const nightTheme = {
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

  it("starts empty, stores themes trimmed and lowercased, and leaves measurement prefs alone", () => {
    const { store } = makeNewStore();
    assert.deepEqual(store.getCardThemes(), []);
    store.setMeasurementPrefs({ ...DEFAULT_MEASUREMENT_PREFS, displayRegion: "au" });
    const saved = store.setCardThemes([
      {
        ...nightTheme,
        name: "  Night  ",
        colors: { ...nightTheme.colors, background: "#ABCDEF" },
      },
    ]);
    assert.equal(saved[0]?.name, "Night");
    assert.equal(saved[0]?.colors.background, "#abcdef");
    assert.deepEqual(store.getCardThemes(), saved);
    assert.equal(store.getMeasurementPrefs().displayRegion, "au");
  });

  it("rejects invalid themes and clears corrupt stored values safely", () => {
    const { store, dbPath } = makeNewStore();
    assert.throws(() => store.setCardThemes([{ ...nightTheme, name: "default" }]), /built in/);
    assert.throws(
      () =>
        store.setCardThemes([{ ...nightTheme, colors: { ...nightTheme.colors, card: "white" } }]),
      /#rrggbb/
    );
    assert.deepEqual(store.getCardThemes(), []);
    const db = new Database(dbPath);
    try {
      db.prepare("INSERT INTO settings (key, value) VALUES (?, ?)").run("cardThemes", "{not json");
    } finally {
      db.close();
    }
    assert.deepEqual(store.getCardThemes(), []);
    const validDb = new Database(dbPath);
    try {
      validDb
        .prepare("UPDATE settings SET value = ? WHERE key = ?")
        .run(JSON.stringify([{ ...nightTheme, name: "" }]), "cardThemes");
    } finally {
      validDb.close();
    }
    assert.deepEqual(store.getCardThemes(), []);
  });

  it("round-trips themes through backups and leaves old backups valid", () => {
    const source = makeNewStore().store;
    source.setCardThemes([nightTheme]);
    const exported = source.exportAll();
    assert.deepEqual(exported.settings?.cardThemes, [nightTheme]);
    const target = makeNewStore().store;
    target.importAll(exported);
    assert.deepEqual(target.getCardThemes(), [nightTheme]);
    // An older backup with no themes keeps the target's saved themes.
    const legacy: ExportPayload = {
      version: 1,
      exportedAt: exported.exportedAt,
      recipes: [],
      settings: { measurement: DEFAULT_MEASUREMENT_PREFS },
    };
    target.importAll(legacy);
    assert.deepEqual(target.getCardThemes(), [nightTheme]);
    // A backup with invalid themes still restores recipes and keeps existing themes.
    target.importAll({
      ...legacy,
      settings: { cardThemes: [{ ...nightTheme, name: "" }] },
    });
    assert.deepEqual(target.getCardThemes(), [nightTheme]);
  });
});

describe("RecipeStore measurement region", () => {
  it("stores the default recipe region on create and keeps country/dates", () => {
    const { store } = makeNewStore();
    store.setMeasurementPrefs({
      ...DEFAULT_MEASUREMENT_PREFS,
      displayRegion: "au",
      defaultRecipeRegion: "us",
    });
    const defaulted = store.create(baseInput);
    assert.equal(defaulted.measurementRegion, "us");
    assert.equal(defaulted.measurementCountry, null);

    const explicit = store.create({
      ...baseInput,
      measurementRegion: "jp",
      measurementCountry: "jp",
    });
    assert.equal(explicit.measurementRegion, "jp");
    assert.equal(explicit.measurementCountry, "JP");
    const stored = store.get(explicit.id);
    assert.equal(stored?.title, explicit.title);
    assert.equal(stored?.measurementRegion, "jp");
    assert.equal(stored?.measurementCountry, "JP");
    assert.deepEqual(stored?.ingredients, explicit.ingredients);
    assert.equal(store.list().length, 2);
  });

  it("updates region and country, drops invalid values to null, and preserves omitted ones", () => {
    const { store } = makeNewStore();
    const created = store.create({
      ...baseInput,
      measurementRegion: "us",
      measurementCountry: "US",
    });
    const untouched = store.update(created.id, baseInput);
    assert.equal(untouched?.measurementRegion, "us");
    assert.equal(untouched?.measurementCountry, "US");

    const changed = store.update(created.id, {
      ...baseInput,
      measurementRegion: "uk",
      measurementCountry: "gb",
    });
    assert.equal(changed?.measurementRegion, "uk");
    assert.equal(changed?.measurementCountry, "GB");

    const invalid = store.update(created.id, {
      ...baseInput,
      measurementRegion: "mars" as never,
      measurementCountry: "not-a-code",
    });
    assert.equal(invalid?.measurementRegion, null);
    assert.equal(invalid?.measurementCountry, null);
  });

  it("round-trips region and country through export and backup import", () => {
    const { store } = makeNewStore();
    store.setMeasurementPrefs({
      ...DEFAULT_MEASUREMENT_PREFS,
      displayRegion: "uk",
      defaultRecipeRegion: "uk",
    });
    const created = store.create({
      ...baseInput,
      measurementRegion: "us",
      measurementCountry: "US",
    });
    const exported = store.exportAll();
    assert.equal(exported.recipes[0]?.measurementRegion, "us");
    assert.equal(exported.recipes[0]?.measurementCountry, "US");
    assert.equal(exported.settings?.measurement?.displayRegion, "uk");

    const target = makeNewStore().store;
    // An older backup recipe without the new fields is still accepted.
    const legacyRecipe: Recipe = {
      id: "legacy-1",
      ...baseInput,
      tags: [],
      notes: null,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-02T00:00:00.000Z",
    };
    const payload: ExportPayload = {
      ...exported,
      recipes: [...exported.recipes, legacyRecipe],
    };
    const result = target.importAll(payload);
    assert.equal(result.imported, 2);
    const imported = target.get(created.id);
    assert.equal(imported?.measurementRegion, "us");
    assert.equal(imported?.measurementCountry, "US");
    const legacy = target.get("legacy-1");
    assert.ok(legacy);
    assert.equal(legacy.measurementRegion, null);
  });

  it("normalises old-format measurement prefs and keeps defaultRecipeRegion", () => {
    const { store } = makeNewStore();
    store.setMeasurementPrefs({
      ...DEFAULT_MEASUREMENT_PREFS,
      displayRegion: "au",
      defaultRecipeRegion: "jp",
    });
    // Old client sends only the old first-run fields.
    const saved = store.setMeasurementPrefs({
      ...OLD_PREFS_US,
    } as MeasurementPrefs);
    assert.equal(saved.displayRegion, "us");
    assert.equal(saved.defaultRecipeRegion, "jp");
    assert.equal(saved.cupStandard, "us");
    assert.equal(saved.australianMeasures, false);

    const loaded = store.getMeasurementPrefs();
    assert.equal(loaded.displayRegion, "us");
    assert.equal(loaded.defaultRecipeRegion, "jp");
  });
});

describe("server route validation and old-format prefs", () => {
  it("validates recipe input region/country and drops invalid values to null", () => {
    const ok = validateRecipeInput({
      ...baseInput,
      measurementRegion: "au",
      measurementCountry: "au",
    });
    assert.ok(!("error" in ok));
    assert.equal(ok.measurementRegion, "au");
    assert.equal(ok.measurementCountry, "AU");

    const invalid = validateRecipeInput({
      ...baseInput,
      measurementRegion: "mars",
      measurementCountry: "nope",
    });
    assert.ok(!("error" in invalid));
    assert.equal(invalid.measurementRegion, null);
    assert.equal(invalid.measurementCountry, null);

    const omitted = validateRecipeInput(baseInput);
    assert.ok(!("error" in omitted));
    assert.equal(omitted.measurementRegion, undefined);
    assert.equal(omitted.measurementCountry, undefined);
  });

  it("sanitises imported backup region fields", () => {
    const value = {
      id: "r1",
      title: "Cake",
      servings: 4,
      steps: ["Mix"],
      ingredients: [{ quantity: 1, unit: "cup", name: "flour" }],
      tags: [],
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      measurementRegion: "mars",
      measurementCountry: "nope",
    };
    const recipe = sanitizeImportedRecipe(value);
    assert.ok(recipe);
    assert.equal(recipe.measurementRegion, undefined);
    assert.equal(recipe.measurementCountry, undefined);
    const good = sanitizeImportedRecipe({
      ...value,
      measurementRegion: "jp",
      measurementCountry: "jp",
    });
    assert.equal(good?.measurementRegion, "jp");
    assert.equal(good?.measurementCountry, "JP");
  });

  it("maps old-format PUT prefs and preserves defaultRecipeRegion", () => {
    const current = normaliseMeasurementPrefs({
      ...OLD_PREFS_METRIC_AU,
      displayRegion: "uk",
      defaultRecipeRegion: "jp",
    });
    const fromAuOld = nextMeasurementPrefs(
      { cupStandard: "metric", australianMeasures: true },
      current
    );
    assert.equal(fromAuOld.displayRegion, "au");
    assert.equal(fromAuOld.defaultRecipeRegion, "jp");
    assert.equal(fromAuOld.cupStandard, "metric");
    assert.equal(fromAuOld.australianMeasures, true);

    const fromMetricOld = nextMeasurementPrefs(
      { cupStandard: "metric", australianMeasures: false },
      current
    );
    assert.equal(fromMetricOld.displayRegion, "metric");
    assert.equal(fromMetricOld.defaultRecipeRegion, "jp");

    const fromUsOld = nextMeasurementPrefs({ cupStandard: "us" }, current);
    assert.equal(fromUsOld.displayRegion, "us");
    assert.equal(fromUsOld.defaultRecipeRegion, "jp");

    const newClient = nextMeasurementPrefs(
      { displayRegion: "us", volumeSystem: "metric" },
      current
    );
    assert.equal(newClient.displayRegion, "us");
    assert.equal(newClient.defaultRecipeRegion, "jp");
    assert.equal(newClient.cupStandard, "us");
    assert.equal(newClient.australianMeasures, false);

    const explicitBoth = nextMeasurementPrefs(
      { displayRegion: "jp", defaultRecipeRegion: "us" },
      current
    );
    assert.equal(explicitBoth.displayRegion, "jp");
    assert.equal(explicitBoth.defaultRecipeRegion, "us");

    const invalidDisplay = nextMeasurementPrefs(
      {
        displayRegion: "mars" as never,
        cupStandard: "metric",
        australianMeasures: false,
      },
      current
    );
    assert.equal(invalidDisplay.displayRegion, "metric");
    assert.equal(invalidDisplay.defaultRecipeRegion, "jp");
  });
});

describe("recipe list order by date added", () => {
  it("keeps the order after editing, reimporting and changing photos on the oldest recipe", async () => {
    const { store } = makeNewStore();
    const first = store.create({ ...baseInput, title: "First" });
    await new Promise((resolve) => setTimeout(resolve, 5));
    const second = store.create({ ...baseInput, title: "Second" });
    await new Promise((resolve) => setTimeout(resolve, 5));
    const third = store.create({ ...baseInput, title: "Third" });
    assert.deepEqual(
      store.list().map((r) => r.id),
      [third.id, second.id, first.id]
    );
    assert.deepEqual(
      store.list(undefined, undefined).map((r) => r.title),
      ["Third", "Second", "First"]
    );

    const updated = store.update(first.id, {
      ...baseInput,
      title: "First edited",
      photos: ["https://example.com/new-cover.jpg"],
    });
    assert.equal(updated?.createdAt, first.createdAt);
    assert.notEqual(updated?.updatedAt, first.updatedAt);
    assert.deepEqual(
      store.list().map((r) => r.id),
      [third.id, second.id, first.id]
    );

    // Search and tag filters keep the same order.
    store.update(first.id, { ...baseInput, title: "First edited", tags: ["keep"] });
    assert.deepEqual(
      store.list("", "keep").map((r) => r.id),
      [first.id]
    );
    store.update(second.id, { ...baseInput, title: "Second keep", tags: ["keep"] });
    assert.deepEqual(
      store.list(undefined, "keep").map((r) => r.id),
      [second.id, first.id]
    );
  });

  it("uses id as a deterministic tie-break when createdAt matches", () => {
    const { store, dbPath } = makeNewStore();
    const db = openDatabase(dbPath);
    try {
      const insert = db.prepare(
        `INSERT INTO recipes (id, title, servings, steps, ingredients, sections, tags, notes, photos, photo_path, image_url, source_url, measurement_region, measurement_country, created_at, updated_at)
         VALUES (?, ?, 2, ?, ?, '[]', '[]', NULL, '[]', NULL, NULL, NULL, 'au', NULL, ?, ?)`
      );
      const steps = JSON.stringify(["Mix."]);
      const ingredients = JSON.stringify([{ quantity: 1, unit: "cup", name: "flour" }]);
      const same = "2026-01-01T00:00:00.000Z";
      insert.run("id-a", "A", steps, ingredients, same, "2026-02-01T00:00:00.000Z");
      insert.run("id-b", "B", steps, ingredients, same, "2026-01-02T00:00:00.000Z");
      insert.run("id-c", "C", steps, ingredients, "2026-01-02T00:00:00.000Z", same);
      assert.deepEqual(
        store.list().map((r) => r.id),
        ["id-c", "id-b", "id-a"]
      );
    } finally {
      db.close();
    }
  });
});

describe("None (as entered) measurement defaults", () => {
  it("defaults a fresh database to none for dry and wet and keeps it after a restart", () => {
    const dataDir = tempDir();
    const paths = resolvePaths(dataDir);
    const firstDb = openDatabase(paths.dbPath);
    const first = new RecipeStore(firstDb, paths.photosDir);
    assert.deepEqual(
      [first.getMeasurementPrefs().dryPreferredUnit, first.getMeasurementPrefs().wetPreferredUnit],
      ["none", "none"]
    );
    firstDb.close();

    const secondDb = openDatabase(paths.dbPath);
    const second = new RecipeStore(secondDb, paths.photosDir);
    assert.deepEqual(
      [
        second.getMeasurementPrefs().dryPreferredUnit,
        second.getMeasurementPrefs().wetPreferredUnit,
      ],
      ["none", "none"]
    );
    secondDb.close();
  });

  it("keeps existing saved g/ml settings across a restart and every existing option", () => {
    const dataDir = tempDir();
    const paths = resolvePaths(dataDir);
    const firstDb = openDatabase(paths.dbPath);
    const first = new RecipeStore(firstDb, paths.photosDir);
    first.setMeasurementPrefs({
      ...DEFAULT_MEASUREMENT_PREFS,
      dryPreferredUnit: "oz",
      wetPreferredUnit: "cup",
    });
    firstDb.close();

    const secondDb = openDatabase(paths.dbPath);
    const second = new RecipeStore(secondDb, paths.photosDir);
    assert.equal(second.getMeasurementPrefs().dryPreferredUnit, "oz");
    assert.equal(second.getMeasurementPrefs().wetPreferredUnit, "cup");
    secondDb.close();
  });

  it("loads old stored settings without dry/wet fields as g/ml, not none", () => {
    const dataDir = tempDir();
    const paths = resolvePaths(dataDir);
    const db = openDatabase(paths.dbPath);
    db.prepare("UPDATE settings SET value = ? WHERE key = 'measurement'").run(
      JSON.stringify({
        cupStandard: "metric",
        australianMeasures: true,
        massSystem: "metric",
        volumeSystem: "metric",
        displayRegion: "au",
        defaultRecipeRegion: "au",
      })
    );
    db.close();

    const reopened = openDatabase(paths.dbPath);
    const store = new RecipeStore(reopened, paths.photosDir);
    assert.equal(store.getMeasurementPrefs().dryPreferredUnit, "g");
    assert.equal(store.getMeasurementPrefs().wetPreferredUnit, "ml");
    reopened.close();
  });

  it("keeps old backup settings without dry/wet fields as g/ml, not fresh none", () => {
    const { store } = makeNewStore();
    assert.equal(store.getMeasurementPrefs().dryPreferredUnit, "none");
    store.importAll({
      version: 1,
      exportedAt: "2026-01-01T00:00:00.000Z",
      recipes: [],
      settings: { measurement: { cupStandard: "metric", massSystem: "metric" } as never },
    });
    assert.equal(store.getMeasurementPrefs().dryPreferredUnit, "g");
    assert.equal(store.getMeasurementPrefs().wetPreferredUnit, "ml");
    const saved = store.setMeasurementPrefs({
      ...DEFAULT_MEASUREMENT_PREFS,
      dryPreferredUnit: "none",
      wetPreferredUnit: "none",
    });
    assert.deepEqual([saved.dryPreferredUnit, saved.wetPreferredUnit], ["none", "none"]);
    assert.deepEqual(
      [store.getMeasurementPrefs().dryPreferredUnit, store.getMeasurementPrefs().wetPreferredUnit],
      ["none", "none"]
    );
  });
});
