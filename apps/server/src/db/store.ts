import Database from "better-sqlite3";
import { mkdirSync, readdirSync, readFileSync, statSync, unlinkSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type {
  ExportPayload,
  MeasurementPrefs,
  MeasurementRegion,
  Recipe,
  RecipeCardTheme,
  RecipeInput,
} from "@ladlelink/types";
import { DEFAULT_MEASUREMENT_PREFS, validateCardThemes } from "@ladlelink/types";
import { photoCoverFields, resolveInputPhotos, resolveStoredPhotos } from "@ladlelink/types";
import {
  defaultRecipeRegionFor,
  displayRegionFor,
  isMeasurementRegion,
  legacyPrefsForRegion,
  needsRegionMigration,
  normaliseMeasurementPrefs,
  normalizeCountryCode,
} from "@ladlelink/units";
import { v4 as uuid } from "uuid";

const __dirname = dirname(fileURLToPath(import.meta.url));

export interface DbPaths {
  dataDir: string;
  dbPath: string;
  photosDir: string;
}

export function resolvePaths(dataDir: string): DbPaths {
  const photosDir = join(dataDir, "photos");
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(photosDir, { recursive: true });
  return {
    dataDir,
    dbPath: join(dataDir, "recipes.db"),
    photosDir,
  };
}

export function openDatabase(dbPath: string): Database.Database {
  const db = new Database(dbPath);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  migrate(db);
  return db;
}

function migrate(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      id TEXT PRIMARY KEY,
      applied_at TEXT NOT NULL
    );
  `);

  const migrationsDir = join(__dirname, "migrations");
  const files = readdirSync(migrationsDir)
    .filter((f) => f.endsWith(".sql"))
    .sort();

  const applied = new Set(
    db
      .prepare("SELECT id FROM schema_migrations")
      .all()
      .map((r) => (r as { id: string }).id)
  );

  let appliedRegionMigration = false;
  for (const file of files) {
    if (applied.has(file)) continue;
    const sql = readFileSync(join(migrationsDir, file), "utf8");
    const run = db.transaction(() => {
      db.exec(sql);
      db.prepare("INSERT INTO schema_migrations (id, applied_at) VALUES (?, ?)").run(
        file,
        new Date().toISOString()
      );
    });
    run();
    if (file === "004_measurement_region.sql") appliedRegionMigration = true;
  }

  // Existing recipes were always read with the display measures, so give them
  // the display group at migration time (their quantities stay untouched).
  if (appliedRegionMigration) {
    const prefsRow = db.prepare("SELECT value FROM settings WHERE key = ?").get("measurement") as
      { value: string } | undefined;
    let stored: unknown = DEFAULT_MEASUREMENT_PREFS;
    if (prefsRow) {
      try {
        stored = JSON.parse(prefsRow.value);
      } catch {
        stored = DEFAULT_MEASUREMENT_PREFS;
      }
    }
    const region = displayRegionFor(
      stored && typeof stored === "object" ? (stored as Partial<MeasurementPrefs>) : undefined
    );
    db.prepare("UPDATE recipes SET measurement_region = ? WHERE measurement_region IS NULL").run(
      region
    );
  }

  // Seed measurement prefs if missing, and add the region fields once for older installs.
  const row = db.prepare("SELECT value FROM settings WHERE key = ?").get("measurement") as
    { value: string } | undefined;
  if (!row) {
    db.prepare("INSERT INTO settings (key, value) VALUES (?, ?)").run(
      "measurement",
      JSON.stringify(normaliseMeasurementPrefs(DEFAULT_MEASUREMENT_PREFS))
    );
  } else {
    let parsed: unknown = null;
    try {
      parsed = JSON.parse(row.value);
    } catch {
      parsed = null;
    }
    if (needsRegionMigration(parsed)) {
      db.prepare("UPDATE settings SET value = ? WHERE key = ?").run(
        JSON.stringify(normaliseMeasurementPrefs(parsed)),
        "measurement"
      );
    }
  }
}

interface RecipeRow {
  id: string;
  title: string;
  servings: number;
  steps: string;
  ingredients: string;
  sections: string | null;
  tags: string;
  notes: string | null;
  photos: string | null;
  photo_path: string | null;
  image_url: string | null;
  source_url: string | null;
  measurement_region: string | null;
  measurement_country: string | null;
  created_at: string;
  updated_at: string;
}

function storedRegion(value: unknown): MeasurementRegion | null {
  return isMeasurementRegion(value) ? value : null;
}

/** Uploaded photos are compared by file name; remote URLs by their exact address. */
function photoReferenceKey(url: string): string {
  const trimmed = url.trim();
  if (trimmed.startsWith("/api/photos/")) return `/api/photos/${basename(trimmed)}`;
  return trimmed;
}

function rowToRecipe(row: RecipeRow): Recipe {
  const photos = resolveStoredPhotos(row.photos, row.photo_path, row.image_url);
  const cover = photoCoverFields(photos);
  return {
    id: row.id,
    title: row.title,
    servings: row.servings,
    steps: JSON.parse(row.steps),
    ingredients: JSON.parse(row.ingredients),
    sections: row.sections ? JSON.parse(row.sections) : undefined,
    tags: JSON.parse(row.tags),
    notes: row.notes,
    photos,
    photoPath: cover.photoPath,
    imageUrl: cover.imageUrl,
    sourceUrl: row.source_url,
    measurementRegion: storedRegion(row.measurement_region),
    measurementCountry: normalizeCountryCode(row.measurement_country),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class RecipeStore {
  constructor(
    private db: Database.Database,
    private photosDir?: string
  ) {}

  /** Uploaded photos live in photosDir; a web address is never a local file. */
  private removePhotoFile(photoPath: string | null | undefined): void {
    if (!this.photosDir || !photoPath?.startsWith("/api/photos/")) return;
    try {
      unlinkSync(join(this.photosDir, basename(photoPath)));
    } catch {
      // Already gone (or never written); nothing to clean up.
    }
  }

  /** True when any stored recipe still lists this uploaded photo. */
  isPhotoReferenced(photo: string, excludingId?: string): boolean {
    const key = photoReferenceKey(photo);
    const statement = this.db.prepare(
      excludingId === undefined
        ? "SELECT photos, photo_path, image_url FROM recipes"
        : "SELECT photos, photo_path, image_url FROM recipes WHERE id <> ?"
    );
    const rows = (
      excludingId === undefined ? statement.all() : statement.all(excludingId)
    ) as Array<{
      photos: string | null;
      photo_path: string | null;
      image_url: string | null;
    }>;
    return rows.some((row) =>
      resolveStoredPhotos(row.photos, row.photo_path, row.image_url).some(
        (other) => photoReferenceKey(other) === key
      )
    );
  }

  private removePhotoFileIfUnreferenced(photo: string, excludingId: string): void {
    if (this.isPhotoReferenced(photo, excludingId)) return;
    this.removePhotoFile(photo);
  }

  list(query?: string, tag?: string): Recipe[] {
    const rows = this.db
      .prepare("SELECT * FROM recipes ORDER BY created_at DESC, id DESC")
      .all() as RecipeRow[];
    let recipes = rows.map(rowToRecipe);
    if (query) {
      const q = query.toLowerCase();
      recipes = recipes.filter(
        (r) =>
          r.title.toLowerCase().includes(q) ||
          r.tags.some((t) => t.toLowerCase().includes(q)) ||
          r.ingredients.some((i) => i.name.toLowerCase().includes(q))
      );
    }
    if (tag) {
      const t = tag.toLowerCase();
      recipes = recipes.filter((r) => r.tags.some((x) => x.toLowerCase() === t));
    }
    return recipes;
  }

  get(id: string): Recipe | null {
    const row = this.db.prepare("SELECT * FROM recipes WHERE id = ?").get(id) as
      RecipeRow | undefined;
    return row ? rowToRecipe(row) : null;
  }

  create(input: RecipeInput): Recipe {
    const now = new Date().toISOString();
    const measurementRegion = isMeasurementRegion(input.measurementRegion)
      ? input.measurementRegion
      : defaultRecipeRegionFor(this.getMeasurementPrefs());
    const photos = resolveInputPhotos(input);
    const cover = photoCoverFields(photos);
    const recipe: Recipe = {
      id: uuid(),
      title: input.title,
      servings: input.servings,
      steps: input.steps,
      ingredients: input.ingredients,
      sections: input.sections?.length ? input.sections : undefined,
      tags: input.tags ?? [],
      notes: input.notes ?? null,
      photos,
      photoPath: cover.photoPath,
      imageUrl: cover.imageUrl,
      sourceUrl: input.sourceUrl ?? null,
      measurementRegion,
      measurementCountry: normalizeCountryCode(input.measurementCountry),
      createdAt: now,
      updatedAt: now,
    };
    this.db
      .prepare(
        `INSERT INTO recipes
        (id, title, servings, steps, ingredients, sections, tags, notes, photos, photo_path, image_url, source_url, measurement_region, measurement_country, created_at, updated_at)
        VALUES (@id, @title, @servings, @steps, @ingredients, @sections, @tags, @notes, @photos, @photo_path, @image_url, @source_url, @measurement_region, @measurement_country, @created_at, @updated_at)`
      )
      .run({
        id: recipe.id,
        title: recipe.title,
        servings: recipe.servings,
        steps: JSON.stringify(recipe.steps),
        ingredients: JSON.stringify(recipe.ingredients),
        sections: JSON.stringify(recipe.sections ?? []),
        tags: JSON.stringify(recipe.tags),
        notes: recipe.notes,
        photos: JSON.stringify(recipe.photos ?? []),
        photo_path: recipe.photoPath,
        image_url: recipe.imageUrl,
        source_url: recipe.sourceUrl,
        measurement_region: recipe.measurementRegion ?? null,
        measurement_country: recipe.measurementCountry ?? null,
        created_at: recipe.createdAt,
        updated_at: recipe.updatedAt,
      });
    return recipe;
  }

  update(id: string, input: RecipeInput): Recipe | null {
    const existing = this.get(id);
    if (!existing) return null;
    const now = new Date().toISOString();
    const measurementRegion =
      input.measurementRegion === undefined
        ? (existing.measurementRegion ?? null)
        : storedRegion(input.measurementRegion);
    const measurementCountry =
      input.measurementCountry === undefined
        ? (existing.measurementCountry ?? null)
        : normalizeCountryCode(input.measurementCountry);
    const existingPhotos = resolveStoredPhotos(
      existing.photos,
      existing.photoPath,
      existing.imageUrl
    );
    const photos = resolveInputPhotos(input, existingPhotos);
    const cover = photoCoverFields(photos);
    const recipe: Recipe = {
      ...existing,
      title: input.title,
      servings: input.servings,
      steps: input.steps,
      ingredients: input.ingredients,
      sections: input.sections ?? existing.sections,
      tags: input.tags ?? [],
      notes: input.notes ?? null,
      photos,
      photoPath: cover.photoPath,
      imageUrl: cover.imageUrl,
      sourceUrl: input.sourceUrl !== undefined ? input.sourceUrl : existing.sourceUrl,
      measurementRegion,
      measurementCountry,
      updatedAt: now,
    };
    this.db
      .prepare(
        `UPDATE recipes SET
          title = @title,
          servings = @servings,
          steps = @steps,
          ingredients = @ingredients,
          sections = @sections,
          tags = @tags,
          notes = @notes,
          photos = @photos,
          photo_path = @photo_path,
          image_url = @image_url,
          source_url = @source_url,
          measurement_region = @measurement_region,
          measurement_country = @measurement_country,
          updated_at = @updated_at
        WHERE id = @id`
      )
      .run({
        id,
        title: recipe.title,
        servings: recipe.servings,
        steps: JSON.stringify(recipe.steps),
        ingredients: JSON.stringify(recipe.ingredients),
        sections: JSON.stringify(recipe.sections ?? []),
        tags: JSON.stringify(recipe.tags),
        notes: recipe.notes,
        photos: JSON.stringify(recipe.photos ?? []),
        photo_path: recipe.photoPath,
        image_url: recipe.imageUrl,
        source_url: recipe.sourceUrl,
        measurement_region: recipe.measurementRegion ?? null,
        measurement_country: recipe.measurementCountry ?? null,
        updated_at: recipe.updatedAt,
      });
    const keptPhotoKeys = new Set(photos.map(photoReferenceKey));
    for (const removed of existingPhotos) {
      if (!keptPhotoKeys.has(photoReferenceKey(removed))) {
        this.removePhotoFileIfUnreferenced(removed, id);
      }
    }
    return recipe;
  }

  delete(id: string): boolean {
    const existing = this.get(id);
    const result = this.db.prepare("DELETE FROM recipes WHERE id = ?").run(id);
    if (result.changes > 0 && existing) {
      const photos = resolveStoredPhotos(existing.photos, existing.photoPath, existing.imageUrl);
      for (const photo of photos) this.removePhotoFileIfUnreferenced(photo, id);
    }
    return result.changes > 0;
  }

  getMeasurementPrefs(): MeasurementPrefs {
    const row = this.db.prepare("SELECT value FROM settings WHERE key = ?").get("measurement") as
      { value: string } | undefined;
    if (!row) return normaliseMeasurementPrefs(DEFAULT_MEASUREMENT_PREFS);
    try {
      return normaliseMeasurementPrefs(JSON.parse(row.value));
    } catch {
      return normaliseMeasurementPrefs(DEFAULT_MEASUREMENT_PREFS);
    }
  }

  setMeasurementPrefs(prefs: MeasurementPrefs): MeasurementPrefs {
    const current = this.getMeasurementPrefs();
    const incoming = (prefs && typeof prefs === "object" ? prefs : {}) as Partial<MeasurementPrefs>;
    const merged: Partial<MeasurementPrefs> = { ...current, ...incoming };
    if (!isMeasurementRegion(incoming.displayRegion)) {
      const legacy = { ...merged, displayRegion: undefined };
      delete legacy.displayRegion;
      merged.displayRegion = displayRegionFor(legacy);
    }
    if (!isMeasurementRegion(incoming.defaultRecipeRegion)) {
      merged.defaultRecipeRegion = isMeasurementRegion(current.defaultRecipeRegion)
        ? current.defaultRecipeRegion
        : merged.displayRegion;
    }
    const normalised = normaliseMeasurementPrefs(merged);
    const region = displayRegionFor(normalised);
    const final: MeasurementPrefs = {
      ...normalised,
      ...legacyPrefsForRegion(region),
      displayRegion: region,
      defaultRecipeRegion: isMeasurementRegion(merged.defaultRecipeRegion)
        ? merged.defaultRecipeRegion
        : region,
    };
    this.db
      .prepare(
        `INSERT INTO settings (key, value) VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`
      )
      .run("measurement", JSON.stringify(final));
    return final;
  }

  getCardThemes(): RecipeCardTheme[] {
    const row = this.db.prepare("SELECT value FROM settings WHERE key = ?").get("cardThemes") as
      { value: string } | undefined;
    if (!row) return [];
    try {
      const result = validateCardThemes(JSON.parse(row.value));
      return result.ok ? result.themes : [];
    } catch {
      return [];
    }
  }

  setCardThemes(themes: RecipeCardTheme[]): RecipeCardTheme[] {
    const result = validateCardThemes(themes);
    if (!result.ok) throw new Error(result.error);
    this.db
      .prepare(
        `INSERT INTO settings (key, value) VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`
      )
      .run("cardThemes", JSON.stringify(result.themes));
    return result.themes;
  }

  exportAll(): ExportPayload {
    const themes = this.getCardThemes();
    return {
      version: 1,
      exportedAt: new Date().toISOString(),
      recipes: this.list(),
      settings: {
        measurement: this.getMeasurementPrefs(),
        ...(themes.length ? { cardThemes: themes } : {}),
      },
    };
  }

  importAll(payload: ExportPayload, mode: "merge" | "replace" = "merge"): { imported: number } {
    const run = this.db.transaction(() => {
      if (mode === "replace") {
        this.db.prepare("DELETE FROM recipes").run();
      }
      let imported = 0;
      for (const recipe of payload.recipes ?? []) {
        const photos = resolveStoredPhotos(recipe.photos, recipe.photoPath, recipe.imageUrl);
        const cover = photoCoverFields(photos);
        const existing = this.get(recipe.id);
        if (!existing) {
          this.db
            .prepare(
              `INSERT INTO recipes
              (id, title, servings, steps, ingredients, sections, tags, notes, photos, photo_path, image_url, source_url, measurement_region, measurement_country, created_at, updated_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
            )
            .run(
              recipe.id,
              recipe.title,
              recipe.servings,
              JSON.stringify(recipe.steps),
              JSON.stringify(recipe.ingredients),
              JSON.stringify(recipe.sections ?? []),
              JSON.stringify(recipe.tags ?? []),
              recipe.notes ?? null,
              JSON.stringify(photos),
              cover.photoPath,
              cover.imageUrl,
              recipe.sourceUrl ?? null,
              storedRegion(recipe.measurementRegion),
              normalizeCountryCode(recipe.measurementCountry),
              recipe.createdAt,
              recipe.updatedAt
            );
          imported++;
        } else if (recipe.updatedAt > existing.updatedAt) {
          this.update(recipe.id, {
            title: recipe.title,
            servings: recipe.servings,
            steps: recipe.steps,
            ingredients: recipe.ingredients,
            sections: recipe.sections,
            tags: recipe.tags,
            notes: recipe.notes,
            photos,
            photoPath: cover.photoPath,
            imageUrl: cover.imageUrl,
            sourceUrl: recipe.sourceUrl,
            measurementRegion:
              recipe.measurementRegion === undefined
                ? undefined
                : storedRegion(recipe.measurementRegion),
            measurementCountry:
              recipe.measurementCountry === undefined
                ? undefined
                : normalizeCountryCode(recipe.measurementCountry),
          });
          // Preserve imported timestamps for LWW fidelity
          this.db
            .prepare("UPDATE recipes SET updated_at = ?, created_at = ? WHERE id = ?")
            .run(recipe.updatedAt, recipe.createdAt, recipe.id);
          imported++;
        }
      }
      if (payload.settings?.measurement) {
        this.setMeasurementPrefs(payload.settings.measurement);
      }
      if (payload.settings?.cardThemes !== undefined) {
        const themes = validateCardThemes(payload.settings.cardThemes);
        if (themes.ok) this.setCardThemes(themes.themes);
      }
      return imported;
    });
    return { imported: run() };
  }
}

/**
 * Delete photos nothing points at — e.g. an upload from the import review that
 * was never saved. Files younger than a day are kept so an upload made just
 * before a restart is not pulled out from under the person using it.
 */
export function sweepOrphanPhotos(db: Database.Database, photosDir: string): number {
  const rows = db.prepare("SELECT photos, photo_path, image_url FROM recipes").all() as Array<{
    photos: string | null;
    photo_path: string | null;
    image_url: string | null;
  }>;
  const referenced = new Set<string>();
  for (const row of rows) {
    for (const value of resolveStoredPhotos(row.photos, row.photo_path, row.image_url)) {
      if (value.startsWith("/api/photos/")) referenced.add(basename(value));
    }
  }

  const cutoff = Date.now() - 24 * 60 * 60 * 1000;
  let removed = 0;
  for (const file of readdirSync(photosDir)) {
    if (referenced.has(file)) continue;
    try {
      const stat = statSync(join(photosDir, file));
      if (!stat.isFile() || stat.mtimeMs > cutoff) continue;
      unlinkSync(join(photosDir, file));
      removed++;
    } catch {
      // A file that vanished mid-sweep is already gone.
    }
  }
  return removed;
}
