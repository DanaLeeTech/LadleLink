import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readdirSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  THERMOMIX_ACCESSORIES,
  defaultThermomixAccessories,
  DEFAULT_THERMOMIX_SETTINGS,
} from "@ladlelink/types";
import { normaliseStoredThermomixSettings, validateThermomixSettingsUpdate } from "./settings.js";
import { openDatabase, RecipeStore, resolvePaths } from "../db/store.js";

describe("Thermomix owned accessories settings", () => {
  it("defaults standard accessories on and optional extras off for the selected model", () => {
    const tm6 = defaultThermomixAccessories("TM6");
    assert.equal(tm6.butterfly, true);
    assert.equal(tm6.measuring_cup, true);
    assert.equal(tm6.dough_blade, false);
    assert.equal(tm6.cutter_tm6, false);
    const tm31 = defaultThermomixAccessories("TM31");
    assert.equal(tm31.dough_blade, false);
    assert.equal(tm31.varoma, true);
    const tm7 = defaultThermomixAccessories("TM7");
    assert.equal(tm7.lid_cap, true);
    assert.equal(tm7.extra_mixing_bowl_tm7, false);
  });

  it("lists only real verified accessories with compatible models", () => {
    const ids = THERMOMIX_ACCESSORIES.map((item) => item.id);
    assert.ok(ids.includes("dough_blade"));
    assert.ok(ids.includes("cutter_tm6"));
    assert.ok(ids.includes("sensor"));
    assert.equal(new Set(ids).size, ids.length);
    const doughBlade = THERMOMIX_ACCESSORIES.find((item) => item.id === "dough_blade")!;
    assert.deepEqual([...doughBlade.models], ["TM5", "TM6", "TM7"]);
  });

  it("validates updates, rejects incompatible accessories, and keeps the rest untouched", () => {
    const current = {
      ...DEFAULT_THERMOMIX_SETTINGS,
      enabled: true,
      defaultModel: "TM6" as const,
      accessories: defaultThermomixAccessories("TM6"),
    };
    const ok = validateThermomixSettingsUpdate(
      { accessories: { butterfly: false, dough_blade: true } },
      current
    );
    assert.equal(ok.ok, true);
    if (!ok.ok) return;
    assert.equal(ok.settings.accessories.butterfly, false);
    assert.equal(ok.settings.accessories.dough_blade, true);
    assert.equal(ok.settings.accessories.measuring_cup, true);
    assert.equal(ok.settings.enabled, true);
    const badCompatibility = validateThermomixSettingsUpdate(
      { accessories: { cutter_plus_tm6: true } },
      { ...current, defaultModel: "TM7" }
    );
    assert.equal(badCompatibility.ok, false);
    const badType = validateThermomixSettingsUpdate({ accessories: { butterfly: "no" } }, current);
    assert.equal(badType.ok, false);
  });

  it("normalises stored settings for older JSON without accessories", () => {
    const old = {
      enabled: true,
      defaultModel: "TM7",
      aiProvider: "openai",
      aiModel: "gpt-4o-mini",
      cookidooEnabled: false,
      cookidooCountry: "au",
      cookidooLanguage: "en-AU",
    };
    const normalised = normaliseStoredThermomixSettings(old);
    assert.equal(normalised.accessories.varoma, true);
    assert.equal(normalised.accessories.dough_blade, false);
    assert.equal(normalised.enabled, true);
  });

  it("008 migration is additive, backs up the DB, and preserves existing settings", () => {
    const dir = mkdtempSync(join(tmpdir(), "ladlelink-acc-"));
    try {
      const paths = resolvePaths(dir);
      // First open creates the current database; simulate a pre-008 DB by dropping the row marker.
      let db = openDatabase(paths.dbPath);
      const store = new RecipeStore(db, paths.photosDir);
      const existing = {
        ...DEFAULT_THERMOMIX_SETTINGS,
        enabled: true,
        aiModel: "gpt-4.1-mini",
      };
      store.setThermomixSettings(existing);
      db.prepare("DELETE FROM schema_migrations WHERE id = '008_thermomix_accessories.sql'").run();
      db.prepare("DELETE FROM settings WHERE key = 'thermomix.accessories'").run();
      db.close();
      db = openDatabase(paths.dbPath);
      const reloaded = new RecipeStore(db, paths.photosDir).getThermomixSettings();
      assert.equal(reloaded.enabled, true);
      assert.equal(reloaded.aiModel, "gpt-4.1-mini");
      assert.equal(reloaded.accessories.varoma, true);
      const migration = db
        .prepare("SELECT id FROM schema_migrations WHERE id = '008_thermomix_accessories.sql'")
        .get();
      assert.ok(migration);
      const backupDir = join(dir, "backups");
      assert.ok(existsSync(backupDir));
      assert.ok(readdirSync(backupDir).some((file) => file.startsWith("recipes-before-008-")));
      db.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("WAN-51 shared AI provider migration", () => {
  it("uses the converter provider when the stored reviewer provider differs and keeps valid models", () => {
    const stored = {
      ...DEFAULT_THERMOMIX_SETTINGS,
      enabled: true,
      aiProvider: "abacus",
      aiModel: "gpt-4.1-mini",
      aiBaseUrl: "https://routellm.abacus.ai/v1",
      accessories: { varoma: false, dough_blade: true },
      reviewer: {
        enabled: true,
        provider: "openai-compatible",
        model: "review-model-a",
        baseUrl: "http://reviewer-a.test/v1",
      },
    };
    const migrated = normaliseStoredThermomixSettings(stored);
    assert.equal(migrated.reviewer.provider, "abacus");
    assert.equal(migrated.reviewer.baseUrl, "https://routellm.abacus.ai/v1");
    assert.equal(migrated.reviewer.model, "review-model-a");
    assert.equal(migrated.aiModel, "gpt-4.1-mini");
    assert.equal("useMainKey" in migrated.reviewer, false);
    assert.equal(migrated.accessories.varoma, false);
    assert.equal(migrated.accessories.dough_blade, true);
  });

  it("replaces a reviewer model that is not valid for the shared provider", () => {
    const migrated = normaliseStoredThermomixSettings({
      ...DEFAULT_THERMOMIX_SETTINGS,
      aiProvider: "abacus",
      aiModel: "gpt-4.1-mini",
      reviewer: { enabled: true, provider: "openai", model: "route-llm" },
    });
    assert.equal(migrated.reviewer.provider, "abacus");
    assert.equal(migrated.reviewer.model, "gpt-4o-mini");
  });

  it("drops an old saved reviewer key choice and never accepts a separate key option", () => {
    const legacy = {
      ...DEFAULT_THERMOMIX_SETTINGS,
      enabled: true,
      aiProvider: "abacus",
      aiModel: "gpt-4.1-mini",
      aiBaseUrl: "https://routellm.abacus.ai/v1",
      reviewer: {
        enabled: true,
        provider: "abacus",
        model: "gpt-4.1-mini",
        baseUrl: "https://routellm.abacus.ai/v1",
        useMainKey: false,
      },
    };
    const migrated = normaliseStoredThermomixSettings(legacy);
    assert.equal("useMainKey" in migrated.reviewer, false);
    const updated = validateThermomixSettingsUpdate(
      { reviewer: { enabled: true, model: "gpt-4o-mini", useMainKey: false } },
      migrated
    );
    assert.equal(updated.ok, true);
    if (updated.ok) assert.equal("useMainKey" in updated.settings.reviewer, false);
  });

  it("leaves the live Abacus configuration unchanged", () => {
    const live = {
      enabled: true,
      defaultModel: "TM7",
      aiProvider: "abacus",
      aiModel: "gpt-4.1-mini",
      aiBaseUrl: "https://routellm.abacus.ai/v1",
      cookidooEnabled: true,
      cookidooCountry: "au",
      cookidooLanguage: "en-AU",
      reviewer: {
        enabled: true,
        provider: "abacus",
        model: "gpt-4.1-mini",
        baseUrl: "https://routellm.abacus.ai/v1",
      },
    };
    const normalised = normaliseStoredThermomixSettings(live);
    assert.equal(normalised.aiProvider, "abacus");
    assert.equal(normalised.aiModel, "gpt-4.1-mini");
    assert.equal(normalised.aiBaseUrl, "https://routellm.abacus.ai/v1");
    assert.deepEqual(normalised.reviewer, live.reviewer);
    assert.equal(normalised.cookidooEnabled, true);
  });

  it("keeps old saved settings working and accepts the new provider choices for both roles", () => {
    const oldSaved = {
      enabled: true,
      defaultModel: "TM6",
      aiProvider: "openrouter",
      aiModel: "openai/gpt-4o-mini",
      cookidooEnabled: false,
      cookidooCountry: "au",
      cookidooLanguage: "en-AU",
      reviewer: {
        enabled: true,
        provider: "openrouter",
        model: "openai/gpt-4o-mini",
      },
    };
    const oldNormalised = normaliseStoredThermomixSettings(oldSaved);
    assert.equal(oldNormalised.aiProvider, "openrouter");
    assert.equal(oldNormalised.aiModel, "openai/gpt-4o-mini");
    assert.equal(oldNormalised.reviewer.provider, "openrouter");
    assert.equal(oldNormalised.reviewer.model, "openai/gpt-4o-mini");
    assert.equal(oldNormalised.reviewer.baseUrl, "");

    const oldModelIds = normaliseStoredThermomixSettings({
      ...oldSaved,
      aiProvider: "fireworks",
      aiModel: "accounts/fireworks/models/deepseek-v4p1-flash-1214",
      reviewer: {
        ...oldSaved.reviewer,
        provider: "fireworks",
        model: "accounts/fireworks/models/deepseek-v4p1-flash-1214",
      },
    });
    assert.equal(oldModelIds.aiModel, "accounts/fireworks/models/deepseek-v4p1-flash-1214");
    assert.equal(oldModelIds.reviewer.model, "accounts/fireworks/models/deepseek-v4p1-flash-1214");

    for (const provider of [
      "gemini",
      "xai",
      "deepseek",
      "mistral",
      "groq",
      "together",
      "fireworks",
    ] as const) {
      const stored = normaliseStoredThermomixSettings({
        ...DEFAULT_THERMOMIX_SETTINGS,
        aiProvider: provider,
        aiModel: " ",
        reviewer: {
          enabled: true,
          provider,
          model: "",
        },
      });
      assert.equal(stored.aiProvider, provider);
      assert.ok(stored.aiModel.length > 0);
      assert.equal(stored.reviewer.provider, provider);
      assert.ok(stored.reviewer.model.length > 0);
      assert.equal(stored.reviewer.baseUrl, "");

      const updated = validateThermomixSettingsUpdate(
        {
          aiProvider: provider,
          reviewer: { enabled: true, provider, model: `${provider}-review-model` },
        },
        { ...DEFAULT_THERMOMIX_SETTINGS, enabled: true }
      );
      assert.equal(updated.ok, true, provider);
      if (updated.ok) {
        assert.equal(updated.settings.aiProvider, provider);
        assert.ok(updated.settings.aiModel.length > 0);
        assert.equal(updated.settings.reviewer.provider, provider);
        assert.equal(updated.settings.reviewer.model, `${provider}-review-model`);
        assert.equal(updated.settings.aiBaseUrl, "");
        assert.equal(updated.settings.reviewer.baseUrl, "");
      }
    }
  });
});
