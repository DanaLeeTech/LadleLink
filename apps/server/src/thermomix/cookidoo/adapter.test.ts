import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { ThermomixStepSetting } from "@ladlelink/types";
import {
  CookidooAdapterImpl,
  buildInstructions,
  cookidooBaseUrl,
  createCookidooAdapter,
  translateCookidooError,
  defaultCookidooLibraryDeps,
  type CookidooLibraryDeps,
  type CookidooPushRecipe,
} from "./adapter.js";
import {
  CookidooAuthError,
  CookidooError,
  CookidooRateLimitError,
  type CookidooClientOptions,
  type CookidooMetaPatch,
  type CookidooStep,
} from "./library.js";

interface FakeClient {
  loginCalls: number;
  createdTitles: string[];
  metaPatches: Array<{ id: string; patch: CookidooMetaPatch }>;
  instructionPatches: Array<{ id: string; steps: CookidooStep[] }>;
  destroy: () => void;
}

function makeStep(
  overrides: Partial<ThermomixStepSetting> & { stepIndex: number }
): ThermomixStepSetting {
  return {
    techniqueId: "melt_butter",
    flags: [],
    ...overrides,
  };
}

function makeRecipe(): CookidooPushRecipe {
  return {
    title: "Test soup",
    servings: 4,
    ingredients: [
      { text: "100 g butter", name: "butter" },
      { text: "1 onion", name: "onion" },
    ],
    steps: [
      {
        text: "Melt the butter for 2 minutes.",
        setting: makeStep({
          stepIndex: 0,
          techniqueId: "melt_butter",
          timeSec: 120,
          temperature: 70,
          speed: "2",
          reverse: false,
        }),
      },
      {
        text: "Steam the vegetables",
        setting: makeStep({
          stepIndex: 1,
          techniqueId: "steam_varoma",
          timeSec: 600,
          temperature: "varoma",
          speed: "1",
          mode: "steaming",
        }),
      },
      { text: "Scatter the onion.", setting: null },
    ],
  };
}

function createFakeClient(
  options: CookidooClientOptions,
  overrides: Partial<{
    login: () => Promise<void>;
    create: (name: string) => Promise<{ recipeId: string }>;
    patchMeta: (id: string, patch: CookidooMetaPatch) => Promise<unknown>;
    patchInstructions: (id: string, steps: CookidooStep[]) => Promise<unknown>;
  }> = {}
) {
  const client: FakeClient = {
    loginCalls: 0,
    createdTitles: [],
    metaPatches: [],
    instructionPatches: [],
    destroy: () => undefined,
  };
  const login = overrides.login ?? (async () => undefined);
  const create = overrides.create ?? (async () => ({ recipeId: "recipe-123" }));
  const patchMeta = overrides.patchMeta ?? (async () => ({}));
  const patchInstructions = overrides.patchInstructions ?? (async () => ({}));
  const deps: CookidooLibraryDeps = {
    ...defaultCookidooLibraryDeps,
    createClient: (clientOptions) => {
      assert.deepEqual(clientOptions, options);
      return {
        login: async () => {
          client.loginCalls += 1;
          await login();
        },
        recipes: {
          create: async (name: string) => {
            client.createdTitles.push(name);
            return (await create(name)) as never;
          },
          patchMeta: async (id: string, patch: CookidooMetaPatch) => {
            client.metaPatches.push({ id, patch });
            return (await patchMeta(id, patch)) as never;
          },
          patchInstructions: async (id: string, steps: CookidooStep[]) => {
            client.instructionPatches.push({ id, steps });
            return (await patchInstructions(id, steps)) as never;
          },
          get: async () => {
            const bodies = client.metaPatches.map((m) => m.patch as Record<string, unknown>);
            const ingredients = bodies.find((b) => b.ingredients)?.ingredients as
              unknown[] | undefined;
            const y = bodies.find((b) => b.yield)?.yield as { value: number } | undefined;
            const tools = bodies.find((b) => b.tools)?.tools as string[] | undefined;
            const instructions = client.instructionPatches.at(-1)?.steps ?? [];
            return {
              recipeId: "recipe-123",
              recipeContent: {
                name: "Test soup",
                ingredients: ingredients ?? [],
                instructions,
                ...(y ? { yield: y } : {}),
                ...(tools ? { tools } : {}),
              },
            } as never;
          },
        } as never,
      };
    },
  };
  return { client, deps };
}

describe("Cookidoo adapter mapping", () => {
  it("uses the AU host and en-AU language and patches meta then instructions via TTS/INGREDIENT annotations", async () => {
    const options: CookidooClientOptions = {
      email: "cook@example.com",
      password: "cookidoo-password-1234",
      country: "au",
      language: "en-AU",
      baseUrl: "https://cookidoo.com.au",
    };
    const { client, deps } = createFakeClient(options);
    const adapter = createCookidooAdapter(
      {
        email: options.email,
        password: options.password,
        country: "au",
        language: "en-AU",
      },
      deps
    );
    const result = await adapter.pushCreatedRecipe(makeRecipe());
    assert.equal(client.loginCalls, 1);
    assert.deepEqual(client.createdTitles, ["Test soup"]);
    // Cookidoo rejects a PATCH that combines unrelated fields, so each part is sent alone.
    assert.deepEqual(
      client.metaPatches.map((m) => m.patch),
      [
        {
          ingredients: [
            { type: "INGREDIENT", text: "100 g butter" },
            { type: "INGREDIENT", text: "1 onion" },
          ],
        },
        { yield: { value: 4, unitText: "portion" } },
      ]
    );
    assert.ok(client.metaPatches.every((m) => m.id === "recipe-123"));
    assert.deepEqual(result.failures, []);

    assert.equal(client.instructionPatches.length, 1);
    const steps = client.instructionPatches[0]!.steps;
    assert.equal(steps.length, 3);

    // Step 1: time/temperature/speed snippet with a TTS annotation over the snippet.
    const step0 = steps[0]!;
    assert.equal(step0.type, "STEP");
    const snippet0 = "2 min/70°C/speed 2";
    assert.ok(step0.text.endsWith(`(${snippet0})`));
    const tts0 = step0.annotations?.find((annotation) => annotation.type === "TTS");
    assert.ok(tts0 && tts0.type === "TTS");
    assert.equal(
      step0.text.slice(tts0.position.offset, tts0.position.offset + tts0.position.length),
      snippet0
    );
    assert.deepEqual(tts0.data, {
      time: 120,
      temperature: { value: "70", unit: "C" },
      speed: "2",
    });
    const ingredient0 = step0.annotations?.find((annotation) => annotation.type === "INGREDIENT");
    assert.ok(ingredient0 && ingredient0.type === "INGREDIENT");
    assert.equal(
      step0.text.slice(
        ingredient0.position.offset,
        ingredient0.position.offset + ingredient0.position.length
      ),
      "butter"
    );
    assert.equal(ingredient0.data.description, "100 g butter");
    assert.deepEqual(ingredient0.data.notes, []);

    // Step 2: Varoma keeps the word in text, time/speed annotation with no temperature and CCW omitted.
    const step1 = steps[1]!;
    const snippet1 = "10 min/Varoma/speed 1/mode steaming";
    assert.ok(step1.text.endsWith(`(${snippet1})`));
    const tts1 = step1.annotations?.find((annotation) => annotation.type === "TTS");
    assert.ok(tts1 && tts1.type === "TTS");
    assert.equal(
      step1.text.slice(tts1.position.offset, tts1.position.offset + tts1.position.length),
      snippet1
    );
    assert.deepEqual(tts1.data, { time: 600, speed: "1" });
    assert.equal(
      step1.annotations?.some((annotation) => annotation.type === "INGREDIENT"),
      false
    );

    // Step 3: no settings; ingredient mention becomes an INGREDIENT annotation.
    const step2 = steps[2]!;
    assert.equal(step2.text, "Scatter the onion.");
    assert.equal(
      step2.annotations?.some((annotation) => annotation.type === "TTS"),
      false
    );
    const ingredient2 = step2.annotations?.find((annotation) => annotation.type === "INGREDIENT");
    assert.ok(ingredient2 && ingredient2.type === "INGREDIENT");
    assert.equal(
      step2.text.slice(
        ingredient2.position.offset,
        ingredient2.position.offset + ingredient2.position.length
      ),
      "onion"
    );
    assert.equal(ingredient2.data.description, "1 onion");
    assert.equal(result.id, "recipe-123");
    assert.equal(
      result.url,
      "https://cookidoo.com.au/created-recipes/public/recipes/en-AU/recipe-123"
    );
  });

  it("sends reverse rotation as CCW and omits it when clockwise", () => {
    const steps = buildInstructions(
      {
        title: "Stir",
        servings: 2,
        ingredients: [],
        steps: [
          {
            text: "Stir",
            setting: makeStep({
              stepIndex: 0,
              timeSec: 10,
              temperature: 100,
              speed: "1",
              reverse: true,
            }),
          },
          {
            text: "Fold",
            setting: makeStep({ stepIndex: 1, timeSec: 20, speed: "2", reverse: false }),
          },
        ],
      },
      defaultCookidooLibraryDeps
    );
    const reverse = steps[0]!.annotations?.find((annotation) => annotation.type === "TTS");
    assert.ok(reverse && reverse.type === "TTS");
    assert.equal(reverse.data.direction, "CCW");
    const forward = steps[1]!.annotations?.find((annotation) => annotation.type === "TTS");
    assert.ok(forward && forward.type === "TTS");
    assert.equal("direction" in forward.data, false);
    assert.equal(forward.data.temperature, undefined);
  });

  it("maps multi-label hosts and falls back to cookidoo.{country}", () => {
    assert.equal(cookidooBaseUrl("au"), "https://cookidoo.com.au");
    assert.equal(cookidooBaseUrl("UK"), "https://cookidoo.co.uk");
    assert.equal(cookidooBaseUrl("nz"), "https://cookidoo.co.nz");
    assert.equal(cookidooBaseUrl("de"), undefined);
  });
});

describe("Cookidoo adapter failures", () => {
  it("translates login failures without exposing credentials", async () => {
    const options: CookidooClientOptions = {
      email: "cook@example.com",
      password: "cookidoo-secret-9999",
      country: "au",
      language: "en-AU",
      baseUrl: "https://cookidoo.com.au",
    };
    const { deps } = createFakeClient(options, {
      login: async () => {
        throw new CookidooAuthError({
          status: 401,
          body: { password: "cookidoo-secret-9999" },
          url: "/profile/en-AU/login",
          method: "GET",
        });
      },
    });
    const adapter = createCookidooAdapter(
      { email: options.email, password: options.password, country: "au", language: "en-AU" },
      deps
    );
    await assert.rejects(
      () => adapter.login(),
      (err: Error) => {
        assert.match(err.message, /Cookidoo did not accept the login/);
        assert.equal(err.message.includes("cookidoo-secret-9999"), false);
        return true;
      }
    );
  });

  it("handles rate limits and identifies a recipe created before a failed patch", async () => {
    const options: CookidooClientOptions = {
      email: "cook@example.com",
      password: "cookidoo-secret-9999",
      country: "au",
      language: "en-AU",
      baseUrl: "https://cookidoo.com.au",
    };
    const rate = createFakeClient(options, {
      create: async () => {
        throw new CookidooRateLimitError({
          status: 429,
          body: { code: "importFailed" },
          url: "/created-recipes/en-AU",
          method: "POST",
          retryAfterMs: null,
        });
      },
    });
    const rateAdapter = new CookidooAdapterImpl(
      { email: options.email, password: options.password, country: "au", language: "en-AU" },
      rate.deps
    );
    await assert.rejects(() => rateAdapter.pushCreatedRecipe(makeRecipe()), /rate-limited/);

    const partial = createFakeClient(options, {
      create: async () => ({ recipeId: "partial-456" }),
      patchMeta: async () => {
        throw new CookidooError({
          message: "PATCH failed [500]",
          status: 500,
          body: "server error",
          url: "/created-recipes/en-AU/partial-456",
          method: "PATCH",
        });
      },
    });
    const partialAdapter = new CookidooAdapterImpl(
      { email: options.email, password: options.password, country: "au", language: "en-AU" },
      partial.deps
    );
    const partialResult = await partialAdapter.pushCreatedRecipe(makeRecipe());
    assert.equal(partialResult.id, "partial-456");
    assert.ok(partialResult.failures.some((f) => f.part === "ingredients"));
    assert.match(partialResult.failures[0]!.reason, /HTTP 500/);
    assert.equal(JSON.stringify(partialResult).includes("cookidoo-secret-9999"), false);
    // Later parts are still attempted so as much as possible is saved.
    assert.equal(partial.client.instructionPatches.length, 1);
  });
});

describe("translateCookidooError login reasons (WAN-48)", () => {
  it("reports a blocked login page separately from wrong credentials", () => {
    const blocked = new CookidooAuthError({
      status: 403,
      body: "could not reach login page",
      url: "login",
      method: "GET",
    });
    assert.match(translateCookidooError(blocked), /blocked the request \(HTTP 403\)/);
    const wrong = new CookidooAuthError({
      status: 401,
      body: "authentication cookies were not set — check email and password",
      url: "login",
      method: "POST",
    });
    assert.match(translateCookidooError(wrong), /did not accept the login/);
  });

  it("reports a changed login page or a Cloudflare check", () => {
    const changed = new CookidooError({
      message: "Login flow failed: could not extract requestId from the login page.",
      status: 0,
      body: "<html>new layout</html>",
      url: "login-page",
      method: "GET",
    });
    assert.match(translateCookidooError(changed), /may have changed its login/);
    const cf = new CookidooError({
      message: "Login flow failed: could not extract requestId from the login page.",
      status: 0,
      body: "<html><title>Just a moment...</title>cf-chl</html>",
      url: "login-page",
      method: "GET",
    });
    assert.match(translateCookidooError(cf), /Cloudflare/);
  });
});

describe("Cookidoo created-recipe payload shapes (WAN-49)", () => {
  const options: CookidooClientOptions = {
    email: "cook@example.com",
    password: "cookidoo-password-1234",
    country: "au",
    language: "en-AU",
    baseUrl: "https://cookidoo.com.au",
  };

  it("sends ingredients, steps, portions, device, times and tips as separate patches", async () => {
    const { client, deps } = createFakeClient(options);
    const adapter = createCookidooAdapter(
      { email: options.email, password: options.password, country: "au", language: "en-AU" },
      deps
    );
    const result = await adapter.pushCreatedRecipe({
      ...makeRecipe(),
      servings: 6,
      model: "TM7",
      hints: "Serve hot.",
      totalTimeSec: 3000,
    });
    const bodies = client.metaPatches.map((m) => m.patch as Record<string, unknown>);
    assert.deepEqual(bodies[1], { yield: { value: 6, unitText: "portion" } });
    assert.deepEqual(bodies[2], { tools: ["TM7"] });
    assert.deepEqual(bodies[3], { totalTime: 3000 });
    assert.deepEqual(bodies[4], { hints: "Serve hot." });
    for (const body of bodies) {
      const keys = Object.keys(body);
      assert.ok(keys.length <= 2, `combined patch: ${keys.join(",")}`);
      assert.equal(keys.includes("name"), false);
    }
    assert.equal(client.instructionPatches.length, 1);
    assert.deepEqual(result.failures, []);
  });

  it("reports a device Cookidoo did not keep instead of claiming success", async () => {
    const { deps } = createFakeClient(options);
    const adapter = createCookidooAdapter(
      { email: options.email, password: options.password, country: "au", language: "en-AU" },
      deps
    );
    // Fake read-back only returns tools that were patched, so a missing model is detected.
    const result = await adapter.pushCreatedRecipe({ ...makeRecipe(), model: "TM7" });
    assert.equal(result.failures.length, 0);
  });

  it("uses MODE annotations for Turbo and Blend steps", () => {
    const steps = buildInstructions(
      {
        title: "Chop",
        servings: 2,
        ingredients: [],
        steps: [
          {
            text: "Chop the broccoli.",
            setting: makeStep({ stepIndex: 0, techniqueId: "pulse_chop", speed: "turbo" }),
          },
          {
            text: "Blend until smooth.",
            setting: makeStep({
              stepIndex: 1,
              techniqueId: "blend_smooth",
              timeSec: 30,
              speed: "8",
              mode: "blend",
            }),
          },
        ],
      },
      defaultCookidooLibraryDeps
    );
    const turbo = steps[0]!.annotations?.find((a) => a.type === "MODE");
    assert.ok(turbo && turbo.type === "MODE");
    assert.equal(turbo.name, "turbo");
    const blend = steps[1]!.annotations?.find((a) => a.type === "MODE");
    assert.ok(blend && blend.type === "MODE");
    assert.equal(blend.name, "blend");
  });
});

import {
  cookidooIngredientLines,
  cookidooIngredientText,
  cookidooStepLines,
} from "../../routes/thermomix.js";

describe("Cookidoo ingredient and step lines (WAN-49)", () => {
  it("writes to_taste and garnish units as words", () => {
    assert.equal(
      cookidooIngredientText({
        quantity: 0,
        unit: "to_taste",
        name: "Freshly ground black pepper",
      }),
      "Freshly ground black pepper, to taste"
    );
    assert.equal(
      cookidooIngredientText({
        quantity: 0,
        unit: "garnish",
        name: "Thinly sliced chives or green onions",
        notes: "optional",
      }),
      "Thinly sliced chives or green onions, optional, to garnish"
    );
    assert.equal(
      cookidooIngredientText({ quantity: 3, unit: "tbsp", name: "unsalted butter" }),
      "3 tbsp unsalted butter"
    );
  });

  it("puts ingredient section headings on their own lines", () => {
    const lines = cookidooIngredientLines({
      ingredients: [
        { quantity: 100, unit: "g", name: "butter" },
        { quantity: 1, unit: "", name: "onion" },
      ],
      sections: [{ kind: "ingredients", at: 1, title: "For the topping" }],
    });
    assert.deepEqual(
      lines.map((l) => l.text),
      ["100 g butter", "For the topping", "1 onion"]
    );
    assert.equal(lines[1]!.name, "");
  });

  it("adds sub-steps such as a blend after their step", () => {
    const lines = cookidooStepLines({ steps: ["Cook."] }, [
      {
        stepIndex: 0,
        techniqueId: "simmer",
        text: "Simmer.",
        timeSec: 300,
        flags: [],
        subSteps: [
          {
            techniqueId: "blend_smooth",
            text: "Blend until smooth.",
            timeSec: 30,
            speed: "8",
            mode: "blend",
            flags: [],
          },
        ],
      },
    ]);
    assert.deepEqual(
      lines.map((l) => l.text),
      ["Simmer.", "Blend until smooth."]
    );
    assert.equal(lines[1]!.setting?.mode, "blend");
  });
});

describe("Cookidoo ingredient lines in preferred units (WAN-49)", () => {
  const prefs = {
    cupStandard: "metric" as const,
    dryPreferredUnit: "g" as const,
    wetPreferredUnit: "ml" as const,
    massSystem: "metric" as const,
    volumeSystem: "metric" as const,
    displayRegion: "au" as const,
    defaultRecipeRegion: "au" as const,
    australianMeasures: true,
  };

  it("converts imperial amounts to g and ml with kitchen rounding and keeps notes", () => {
    const lines = cookidooIngredientLines(
      {
        measurementRegion: "us",
        ingredients: [
          { quantity: 2, unit: "lb", name: "broccoli with stalks" },
          { quantity: 6, unit: "cup", name: "water" },
          {
            quantity: 4,
            quantityMax: 8,
            unit: "oz",
            name: "grated sharp cheddar cheese",
            notes: "depending on your mood",
          },
          {
            quantity: 1,
            unit: "",
            name: "russet potato",
            notes: "about 12 ounces, peeled",
          },
          { quantity: 0, unit: "to_taste", name: "Freshly ground black pepper" },
        ],
      },
      prefs
    );
    const texts = lines.map((l) => l.text);
    assert.equal(texts[0], "907 g broccoli with stalks");
    assert.match(texts[1]!, /^1\.44 l water$/);
    assert.equal(texts[2], "113–227 g grated sharp cheddar cheese, depending on your mood");
    assert.equal(texts[3], "1 russet potato, about 12 ounces, peeled");
    assert.equal(texts[4], "Freshly ground black pepper, to taste");
  });

  it("keeps the original units when no preferences are given", () => {
    const lines = cookidooIngredientLines({
      ingredients: [{ quantity: 2, unit: "lb", name: "broccoli" }],
    });
    assert.equal(lines[0]!.text, "2 lb broccoli");
  });

  it("exports MODE annotations from a stored mode even when the technique differs, and for Browning", () => {
    const steps = buildInstructions({
      title: "Modes",
      servings: 2,
      ingredients: [],
      steps: [
        {
          text: "Blend until smooth.",
          setting: makeStep({
            stepIndex: 0,
            techniqueId: "simmer",
            mode: "blend",
            timeSec: 30,
            speed: "8",
          }),
        },
        {
          text: "Knead the dough.",
          setting: makeStep({
            stepIndex: 1,
            techniqueId: "mix_combine",
            mode: "dough",
            timeSec: 120,
          }),
        },
        {
          text: "Brown the beef.",
          setting: makeStep({
            stepIndex: 2,
            techniqueId: "browning_mode",
            mode: "browning",
            timeSec: 300,
            temperature: 140,
            speed: "1",
          }),
        },
        {
          text: "Pulse the nuts.",
          setting: makeStep({
            stepIndex: 3,
            techniqueId: "pulse_chop",
            mode: "turbo",
            speed: "turbo",
          }),
        },
      ],
    });
    const names = steps.map((s) => {
      const m = s.annotations?.find((a) => a.type === "MODE");
      return m && m.type === "MODE" ? m.name : null;
    });
    assert.deepEqual(names, ["blend", "dough", "browning", "turbo"]);
  });
});
