import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  convertForThermomix,
  deleteThermomixCustomTechnique,
  deleteThermomixOverride,
  fetchThermomixConversion,
  fetchThermomixProfiles,
  pushThermomixCookidoo,
  regenerateThermomixVersion,
  saveThermomixConversion,
  saveThermomixCustomTechnique,
  saveThermomixOverride,
  testThermomixCookidoo,
  thermomixTimeFields,
  thermomixTimeSeconds,
  validateThermomixStepSettings,
} from "./thermomix";
import { ThermomixRegenerateControl } from "../components/ThermomixRegenerateControl";
import {
  ThermomixOriginalSteps,
  ThermomixStepBadges,
  ThermomixStepChips,
} from "../components/ThermomixStepChips";

const store = new Map<string, string>();
const g = globalThis as typeof globalThis & { localStorage?: Storage };

function stubLocalStorage() {
  if (!g.localStorage) {
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => void store.set(key, value),
        removeItem: (key: string) => void store.delete(key),
      },
    });
  }
}

async function withFetch<T>(
  responses: Array<{ body: unknown; status?: number }>,
  run: (calls: Array<{ url: string; method: string; body: unknown }>) => Promise<T>
): Promise<T> {
  stubLocalStorage();
  store.clear();
  const realFetch = globalThis.fetch;
  const queue = [...responses];
  const calls: Array<{ url: string; method: string; body: unknown }> = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({
      url: String(input),
      method: init?.method ?? "GET",
      body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
    });
    const next = queue.shift();
    if (!next) throw new Error("Unexpected fetch");
    return new Response(JSON.stringify(next.body), { status: next.status ?? 200 });
  }) as typeof fetch;
  try {
    return await run(calls);
  } finally {
    globalThis.fetch = realFetch;
  }
}

const setting = {
  stepIndex: 0,
  techniqueId: "chop_coarse",
  timeSec: 5,
  speed: "5",
  reverse: false,
  flags: [],
};

describe("thermomix client", () => {
  it("loads profiles with learned techniques and reads/writes conversions", async () => {
    const profilePayload = {
      profileVersion: "2026-12-18.1",
      libraryVersion: "2026-12-18.1",
      profiles: { TM6: { modes: { value: ["dough"] } } },
      techniques: [
        { id: "chop_coarse", label: "Chop coarsely", models: ["TM6"], status: "typical" },
      ],
      techniqueSettings: { chop_coarse: { TM6: { timeSec: 5, speed: "5" } } },
      overrides: [],
      customTechniques: [],
    };
    const conversion = {
      recipeId: "rec-1",
      model: "TM6",
      steps: [setting],
      recipeHash: "hash",
      promptVersion: "p",
      profileVersion: "2026-12-18.1",
      libraryVersion: "2026-12-18.1",
      aiProvider: "openai",
      aiModel: "gpt-4o-mini",
      createdAt: "now",
      updatedAt: "now",
      editedByUser: true,
    };
    await withFetch(
      [
        { body: profilePayload },
        {
          body: {
            conversion: null,
            outdated: false,
          },
        },
        { body: { model: "TM6", steps: [setting], flags: [], cached: false } },
        {
          body: { conversion, outdated: true, message: "Conversion was made with older settings." },
        },
        { body: conversion },
        { body: { steps: [setting], flags: [] } },
      ],
      async (calls) => {
        const profiles = await fetchThermomixProfiles();
        assert.equal(profiles.libraryVersion, "2026-12-18.1");
        assert.deepEqual(profiles.techniqueSettings.chop_coarse!.TM6, { timeSec: 5, speed: "5" });

        const lookup = await fetchThermomixConversion("rec-1", "TM6");
        assert.equal(lookup.conversion, null);
        assert.equal(lookup.outdated, false);

        const draft = await convertForThermomix({ recipeId: "rec-1", model: "TM6", force: true });
        assert.equal(draft.model, "TM6");

        const stale = await fetchThermomixConversion("rec 2", "TM7");
        assert.equal(stale.outdated, true);
        assert.match(stale.message ?? "", /older settings/);

        const saved = await saveThermomixConversion("rec-1", {
          model: "TM6",
          steps: [setting],
          editedByUser: true,
        });
        assert.equal(saved.editedByUser, true);

        const validated = await validateThermomixStepSettings("TM6", [setting as never]);
        assert.equal(validated.flags.length, 0);

        assert.equal(calls[1]!.url, "/api/thermomix/conversions/rec-1?model=TM6");
        assert.equal(calls[2]!.method, "POST");
        assert.deepEqual(calls[2]!.body, { recipeId: "rec-1", model: "TM6", force: true });
        assert.equal(calls[3]!.url, "/api/thermomix/conversions/rec%202?model=TM7");
        assert.equal(calls[4]!.method, "PUT");
        assert.equal(calls[4]!.url, "/api/thermomix/conversions/rec-1");
        assert.deepEqual(calls[4]!.body, {
          model: "TM6",
          steps: [setting],
          editedByUser: true,
        });
        assert.equal(calls[5]!.url, "/api/thermomix/validate");
      }
    );
  });

  it("forces a fresh conversion when regenerating and surfaces a failed attempt", async () => {
    await withFetch(
      [
        { body: { model: "TM7", steps: [setting], flags: [], cached: false } },
        { body: { error: "AI request failed" }, status: 502 },
      ],
      async (calls) => {
        const regenerated = await regenerateThermomixVersion({ recipeId: "rec-1", model: "TM7" });
        assert.equal(regenerated.model, "TM7");
        assert.equal(calls[0]!.url, "/api/thermomix/convert");
        assert.equal(calls[0]!.method, "POST");
        assert.deepEqual(calls[0]!.body, { recipeId: "rec-1", model: "TM7", force: true });

        await assert.rejects(
          regenerateThermomixVersion({ recipeId: "rec-1", model: "TM7" }),
          /AI request failed/
        );
        assert.deepEqual(calls[1]!.body, { recipeId: "rec-1", model: "TM7", force: true });
      }
    );
  });

  it("renders the regenerate confirmation, loading and error states", () => {
    const base = {
      model: "TM6" as const,
      confirmOpen: false,
      busy: false,
      error: null,
      onRequest: () => undefined,
      onConfirm: () => undefined,
      onCancel: () => undefined,
    };
    const idle = renderToStaticMarkup(createElement(ThermomixRegenerateControl, base));
    assert.match(idle, />Regenerate</);
    assert.doesNotMatch(idle, /Replace the saved Thermomix version/);

    const confirm = renderToStaticMarkup(
      createElement(ThermomixRegenerateControl, { ...base, confirmOpen: true })
    );
    assert.match(confirm, /role="alertdialog"/);
    assert.match(confirm, /Replace the saved Thermomix version for TM6\?/);
    assert.match(confirm, /The original recipe will not change\./);
    assert.match(confirm, />Replace Thermomix version</);
    assert.match(confirm, />Cancel</);

    const busy = renderToStaticMarkup(
      createElement(ThermomixRegenerateControl, { ...base, busy: true })
    );
    assert.match(busy, /Regenerating Thermomix version…/);
    assert.doesNotMatch(busy, />Regenerate</);

    const failed = renderToStaticMarkup(
      createElement(ThermomixRegenerateControl, {
        ...base,
        error: "The AI reply could not be used.",
      })
    );
    assert.match(failed, /role="alert"/);
    assert.match(failed, /The AI reply could not be used\./);
    assert.match(failed, />Regenerate</);
  });

  it("manages learned overrides/custom techniques and Cookidoo push routes", async () => {
    await withFetch(
      [
        {
          body: {
            override: { techniqueId: "chop_coarse", model: "TM6", settings: { speed: "4" } },
            libraryVersion: "v2",
          },
        },
        { body: { removed: true, libraryVersion: "v1" } },
        {
          body: {
            technique: { id: "custom-fold-1", label: "Fold", models: ["TM6"], settings: {} },
            libraryVersion: "v3",
          },
        },
        { body: { removed: true, libraryVersion: "v1" } },
        { body: { ok: true, message: "Cookidoo login works." } },
        {
          body: {
            ok: true,
            message: "Sent to Cookidoo.",
            id: "push-1",
            url: "https://cookidoo.com.au/x",
          },
        },
      ],
      async (calls) => {
        const saved = await saveThermomixOverride({
          techniqueId: "chop_coarse",
          model: "TM6",
          settings: { speed: "4" },
        });
        assert.equal(saved.libraryVersion, "v2");
        const removed = await deleteThermomixOverride("chop_coarse", "TM6");
        assert.equal(removed.removed, true);
        const custom = await saveThermomixCustomTechnique({
          label: "Fold",
          model: "TM6",
          settings: {},
        });
        assert.equal(custom.technique.id, "custom-fold-1");
        const removedCustom = await deleteThermomixCustomTechnique("custom-fold-1");
        assert.equal(removedCustom.libraryVersion, "v1");
        assert.deepEqual(await testThermomixCookidoo(), {
          ok: true,
          message: "Cookidoo login works.",
        });
        const pushed = await pushThermomixCookidoo({ recipeId: "rec-1", model: "TM6" });
        assert.equal(pushed.id, "push-1");

        assert.equal(calls[0]!.url, "/api/thermomix/overrides");
        assert.equal(calls[0]!.method, "POST");
        assert.equal(calls[1]!.url, "/api/thermomix/overrides/chop_coarse?model=TM6");
        assert.equal(calls[1]!.method, "DELETE");
        assert.equal(calls[2]!.url, "/api/thermomix/custom-techniques");
        assert.equal(calls[3]!.url, "/api/thermomix/custom-techniques/custom-fold-1");
        assert.equal(calls[4]!.url, "/api/thermomix/cookidoo/test");
        assert.equal(calls[5]!.url, "/api/thermomix/cookidoo/push");
        assert.deepEqual(calls[5]!.body, { recipeId: "rec-1", model: "TM6" });
      }
    );
  });

  it("shows sub-steps in the Thermomix step chips", () => {
    const html = renderToStaticMarkup(
      createElement(ThermomixStepChips, {
        setting: {
          stepIndex: 0,
          techniqueId: "saute",
          timeSec: 180,
          temperature: 120,
          speed: "1",
          reverse: true,
          flags: [],
          subSteps: [
            {
              techniqueId: "chop_coarse",
              text: "Chop the onion first.",
              timeSec: 5,
              speed: "5",
              reverse: false,
              flags: [],
            },
          ],
        },
      })
    );
    assert.match(html, /3 min/);
    assert.match(html, /Chop the onion first\./);
    assert.match(html, /5 sec/);
    assert.match(html, /tm-chip-label">Speed<\/span><span class="tm-chip-value">5</);
    assert.match(html, /Additional Thermomix actions/);
  });

  it("shows final settings and safety warnings without reviewer details", () => {
    const html = renderToStaticMarkup(
      createElement(ThermomixStepChips, {
        setting: {
          stepIndex: 0,
          techniqueId: "simmer",
          timeSec: 420,
          temperature: 100,
          speed: "1",
          reverse: true,
          flags: [
            {
              code: "bowl_capacity",
              severity: "warning",
              message: "Estimated volume exceeds the bowl capacity.",
            },
            {
              code: "reviewer_check",
              severity: "info",
              message: "Check duplicate addition of onion.",
            },
          ],
        },
      })
    );
    assert.match(html, /7 min/);
    assert.match(html, /100°C/);
    assert.match(html, /tm-chip-label">Speed<\/span><span class="tm-chip-value">1</);
    assert.match(html, /Reverse/);
    assert.match(
      html,
      /tm-flag-label">Warning: <\/strong>Estimated volume exceeds the bowl capacity\./
    );
    assert.doesNotMatch(html, /Reviewed|Undo|Check duplicate addition/i);
  });

  it("shows prep and combined badges with a readable original step reference", () => {
    const html = renderToStaticMarkup(
      createElement(
        "div",
        null,
        createElement(ThermomixStepBadges, {
          setting: { sourceStepIndexes: [0, 1], reordered: true },
        }),
        createElement(ThermomixOriginalSteps, {
          recipeSteps: ["Add the stock and bring to the boil.", "Simmer for 10 minutes."],
          setting: { stepIndex: 1, sourceStepIndexes: [0, 1] },
        })
      )
    );
    assert.match(html, /Prep first/);
    assert.match(html, /Original steps 1-2/);
    assert.match(html, /Original step[s]? 1-2/);
    assert.match(html, /Add the stock and bring to the boil\./);
    assert.match(html, /Simmer for 10 minutes\./);
    assert.match(html, /class="tm-original-ref"/);
  });

  it("splits editor times into minutes and seconds without losing precision", () => {
    assert.deepEqual(thermomixTimeFields(5), { minutes: "0", seconds: "5" });
    assert.deepEqual(thermomixTimeFields(30), { minutes: "0", seconds: "30" });
    assert.deepEqual(thermomixTimeFields(90), { minutes: "1", seconds: "30" });
    assert.deepEqual(thermomixTimeFields(420), { minutes: "7", seconds: "0" });
    assert.deepEqual(thermomixTimeFields(undefined), { minutes: "", seconds: "" });
    assert.equal(thermomixTimeSeconds("0", "5"), 5);
    assert.equal(thermomixTimeSeconds("1", "30"), 90);
    assert.equal(thermomixTimeSeconds("7", "0"), 420);
    assert.equal(thermomixTimeSeconds("7", ""), 420);
    assert.equal(thermomixTimeSeconds("", "5"), 5);
    assert.equal(thermomixTimeSeconds("", ""), undefined);
    assert.equal(thermomixTimeSeconds("-1", "5"), undefined);
    for (const seconds of [0, 1, 5, 30, 59, 60, 90, 300, 420, 5400]) {
      const fields = thermomixTimeFields(seconds);
      assert.equal(thermomixTimeSeconds(fields.minutes, fields.seconds), seconds);
    }
  });

  it("keeps reviewer badges, notes and undo out of the editor and Settings copy", () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const page = readFileSync(join(here, "../pages/ThermomixReviewPage.tsx"), "utf8");
    const settings = readFileSync(join(here, "../components/ThermomixSettingsSection.tsx"), "utf8");
    for (const hidden of [
      "tm-reviewed-badge",
      "tm-reviewer-change",
      "tm-reviewer-reason",
      "tm-reviewer-note",
      "undoReviewChange",
      "reviewerChanges",
      "reviewerOutcome",
      ">Undo<",
      "Reviewed",
    ]) {
      assert.equal(page.includes(hidden), false, `editor must not contain ${hidden}`);
    }
    assert.match(page, /<ThermomixStepChips setting=\{previewSetting\} \/>/);
    assert.match(page, /const flags = validationFlags\[step.stepIndex\] \?\? step.flags;/);
    assert.equal(settings.includes("Each change can be undone in review."), false);
    assert.ok(
      settings
        .replace(/\s+/g, " ")
        .includes("suggests corrections. The final settings are shown in review.")
    );
  });
});
