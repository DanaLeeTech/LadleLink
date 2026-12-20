import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createServer, type ServerResponse } from "node:http";
import { fetchFlareSolverrHtml, fetchImportPage, validateRecipeInput } from "./recipes.js";
import { sanitizeImportedRecipe } from "./util.js";
import { NotARecipeError, parseRecipeHtml } from "@ladlelink/parser";
import { UnsafeUrlError } from "@ladlelink/url-guard";

const base = {
  title: "Cake",
  servings: 4,
  ingredients: [
    { quantity: 1, unit: "cup", name: "flour" },
    { quantity: 1, unit: "cup", name: "sugar" },
  ],
  steps: ["Mix.", "Bake."],
};

describe("validateRecipeInput sections", () => {
  it("accepts a single untitled or titled section", () => {
    const untitled = validateRecipeInput({ ...base, sections: [] });
    assert.ok(!("error" in untitled));
    const titled = validateRecipeInput({
      ...base,
      sections: [{ kind: "ingredients", at: 0, title: "Cake" }],
    });
    assert.ok(!("error" in titled));
    assert.deepEqual(titled.sections, [{ kind: "ingredients", at: 0, title: "Cake" }]);
  });

  it("rejects more than one section when any title is blank", () => {
    const ingredients = validateRecipeInput({
      ...base,
      sections: [
        { kind: "ingredients", at: 0, title: "Wet" },
        { kind: "ingredients", at: 1, title: " " },
      ],
    });
    assert.deepEqual(ingredients, {
      error: "Give each ingredient section a title when there is more than one.",
    });
    const steps = validateRecipeInput({
      ...base,
      sections: [
        { kind: "steps", at: 0, title: "Cake" },
        { kind: "steps", at: 1, title: "" },
      ],
    });
    assert.deepEqual(steps, {
      error: "Give each method section a title when there is more than one.",
    });
  });

  it("keeps combinedFrom, drops import parts and keeps section start", () => {
    const validated = validateRecipeInput({
      ...base,
      ingredients: [
        {
          quantity: 109.6,
          unit: "ml",
          name: "olive oil",
          combinedFrom: " ⅓ cup + 2 tbsp ",
          combinedParts: [
            { quantity: 1 / 3, unit: "cup" },
            { quantity: 2, unit: "tbsp", operator: "+" },
          ],
        },
      ],
      sections: [
        { kind: "steps", at: 0, title: "Oven", start: 9 },
        { kind: "ingredients", at: 0, title: "Base", start: 5 },
      ],
    });
    assert.ok(!("error" in validated));
    const stored = validated.ingredients[0] as unknown as Record<string, unknown>;
    assert.equal(stored.combinedFrom, "⅓ cup + 2 tbsp");
    assert.equal(stored.combinedParts, undefined);
    assert.deepEqual(validated.sections, [
      { kind: "ingredients", at: 0, title: "Base" },
      { kind: "steps", at: 0, title: "Oven", start: 9 },
    ]);

    const imported = sanitizeImportedRecipe({
      ...base,
      id: "r1",
      tags: [],
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      ingredients: validated.ingredients,
      sections: validated.sections,
    });
    assert.ok(imported);
    const importedIng = imported.ingredients[0] as unknown as Record<string, unknown>;
    assert.equal(importedIng.combinedFrom, "⅓ cup + 2 tbsp");
    assert.equal(importedIng.combinedParts, undefined);
    assert.deepEqual(imported.sections, validated.sections);
  });

  it("normalises sections and drops invalid or past-the-end headings", () => {
    const result = validateRecipeInput({
      ...base,
      sections: [
        { kind: "steps", at: 0, title: " Icing " },
        { kind: "ingredients", at: 9, title: "Gone" },
        { kind: "steps", at: 0, title: "Duplicate" },
      ],
    });
    assert.ok(!("error" in result));
    assert.deepEqual(result.sections, [{ kind: "steps", at: 0, title: "Icing" }]);
  });
});

describe("server photo validation and backup sanitising", () => {
  it("validates photo lists and legacy single-photo fields", () => {
    const listed = validateRecipeInput({
      ...base,
      photos: [" https://example.com/a.jpg ", "", 5, "/api/photos/b.jpg"],
    });
    assert.ok(!("error" in listed));
    assert.deepEqual(listed.photos, ["https://example.com/a.jpg", "/api/photos/b.jpg"]);
    assert.equal(listed.imageUrl, "https://example.com/a.jpg");
    assert.equal(listed.photoPath, null);

    const legacy = validateRecipeInput({ ...base, imageUrl: "https://example.com/old.jpg" });
    assert.ok(!("error" in legacy));
    assert.deepEqual(legacy.photos, ["https://example.com/old.jpg"]);
    assert.equal(legacy.imageUrl, "https://example.com/old.jpg");
    assert.equal(legacy.photoPath, null);

    const cleared = validateRecipeInput({ ...base, photos: [], photoPath: "/api/photos/x.jpg" });
    assert.ok(!("error" in cleared));
    assert.deepEqual(cleared.photos, []);
    assert.equal(cleared.photoPath, null);
    assert.equal(cleared.imageUrl, null);

    const omitted = validateRecipeInput(base);
    assert.ok(!("error" in omitted));
    assert.equal(omitted.photos, undefined);
  });

  it("sanitises photos in imported backups and keeps the cover first", () => {
    const baseRecipe = {
      ...base,
      id: "r1",
      tags: [],
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    };
    const withPhotos = sanitizeImportedRecipe({
      ...baseRecipe,
      photos: ["/api/photos/local.jpg", " https://example.com/new.jpg ", 3],
    });
    assert.ok(withPhotos);
    assert.deepEqual(withPhotos.photos, ["/api/photos/local.jpg", "https://example.com/new.jpg"]);
    assert.equal(withPhotos.photoPath, "/api/photos/local.jpg");
    assert.equal(withPhotos.imageUrl, undefined);

    const legacy = sanitizeImportedRecipe({
      ...baseRecipe,
      imageUrl: "https://example.com/legacy.jpg",
    });
    assert.ok(legacy);
    assert.deepEqual(legacy.photos, ["https://example.com/legacy.jpg"]);
    assert.equal(legacy.imageUrl, "https://example.com/legacy.jpg");
    assert.equal(legacy.photoPath, undefined);
  });
});

describe("sanitizeImportedRecipe sections", () => {
  it("repairs odd sections instead of rejecting the recipe", () => {
    const recipe = sanitizeImportedRecipe({
      ...base,
      id: "r1",
      tags: [],
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      sections: [
        { kind: "ingredients", at: 1, title: "Dry" },
        { kind: "steps", at: 0, title: " " },
        { kind: "steps", at: 1, title: "Icing" },
        "junk",
      ],
    });
    assert.ok(recipe);
    assert.deepEqual(recipe.sections, [
      { kind: "ingredients", at: 0, title: "Section 1" },
      { kind: "ingredients", at: 1, title: "Dry" },
      { kind: "steps", at: 0, title: "Section 1" },
      { kind: "steps", at: 1, title: "Icing" },
    ]);
  });

  it("keeps old backups without sections and drops non-array sections", () => {
    const noSections = sanitizeImportedRecipe({
      ...base,
      id: "r1",
      tags: [],
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
    assert.ok(noSections);
    assert.equal(noSections.sections, undefined);
    const bad = sanitizeImportedRecipe({
      ...base,
      id: "r2",
      tags: [],
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      sections: "nope",
    });
    assert.ok(bad);
    assert.equal(bad.sections, undefined);
  });
});

describe("blocked-site fetch fallback chain", () => {
  const url = "https://example.com/soup?secret=1";
  const recipeHtml = `<!doctype html><html><head><title>Soup</title>
    <script type="application/ld+json">{"@context":"https://schema.org","@type":"Recipe","name":"Soup","recipeIngredient":["1 cup water","2 carrots"],"recipeInstructions":["Boil."]}</script>
    </head><body></body></html>`;
  const challenge =
    "<!doctype html><html><head><title>Just a moment...</title></head><body></body></html>";
  const safeGuard = { resolve: async () => ["93.184.216.34"] };
  const blocked403 = new UnsafeUrlError("request-failed", "Failed to fetch recipe page: HTTP 403");

  function fetchers(overrides: Partial<Parameters<typeof fetchImportPage>[1]> = {}) {
    const calls = { direct: 0, browser: 0, flare: 0, reader: 0 };
    const failIfCalled = (name: keyof typeof calls) => async () => {
      calls[name] += 1;
      throw new Error(`${name} should not run`);
    };
    return {
      calls,
      fetchers: {
        fetchDirect: failIfCalled("direct"),
        fetchBrowserHeaders: failIfCalled("browser"),
        fetchFlareSolverr: failIfCalled("flare"),
        fetchReader: failIfCalled("reader"),
        ...overrides,
      },
    };
  }

  it("succeeds on step 1 and calls nothing else", async () => {
    const h = fetchers({
      fetchDirect: async () => {
        h.calls.direct += 1;
        return { html: recipeHtml, finalUrl: url };
      },
    });
    const page = await fetchImportPage(url, h.fetchers, {
      urlGuard: safeGuard,
      flaresolverrUrl: null,
      log: () => undefined,
    });
    assert.equal(page.html, recipeHtml);
    assert.equal(page.parsed.title, "Soup");
    assert.equal(page.parsed.ingredients.length, 2);
    assert.deepEqual(h.calls, { direct: 1, browser: 0, flare: 0, reader: 0 });
  });

  it("falls back to browser-like headers after a direct 403 and logs each step", async () => {
    const lines: string[] = [];
    const h = fetchers({
      fetchDirect: async () => {
        h.calls.direct += 1;
        throw blocked403;
      },
      fetchBrowserHeaders: async () => {
        h.calls.browser += 1;
        return { html: recipeHtml, finalUrl: url };
      },
    });
    const page = await fetchImportPage(url, h.fetchers, {
      urlGuard: safeGuard,
      flaresolverrUrl: null,
      log: (line) => lines.push(line),
    });
    assert.equal(page.html, recipeHtml);
    assert.deepEqual(h.calls, { direct: 1, browser: 1, flare: 0, reader: 0 });
    const parsed = parseRecipeHtml(page.html, page.finalUrl);
    assert.equal(parsed.title, "Soup");
    assert.equal(parsed.ingredients.length, 2);
    assert.ok(lines.some((l) => /step 1 direct example\.com: blocked \(HTTP 403\)/.test(l)));
    assert.ok(lines.some((l) => /step 2 browser-headers example\.com: ok/.test(l)));
    assert.ok(lines.every((l) => !l.includes("secret=1")));
  });

  it("falls back to FlareSolverr when configured after steps 1-2 are blocked", async () => {
    const lines: string[] = [];
    const flareCalls: Array<{ url: string; endpoint: string; maxTimeout: number }> = [];
    const h = fetchers({
      fetchDirect: async () => {
        h.calls.direct += 1;
        throw blocked403;
      },
      fetchBrowserHeaders: async () => {
        h.calls.browser += 1;
        throw blocked403;
      },
      fetchFlareSolverr: async (target, endpoint, maxTimeout) => {
        h.calls.flare += 1;
        flareCalls.push({ url: target, endpoint, maxTimeout });
        return { html: recipeHtml, finalUrl: target };
      },
    });
    const page = await fetchImportPage(url, h.fetchers, {
      urlGuard: safeGuard,
      flaresolverrUrl: "http://172.26.0.1:8191",
      log: (line) => lines.push(line),
    });
    assert.equal(page.html, recipeHtml);
    assert.deepEqual(h.calls, { direct: 1, browser: 1, flare: 1, reader: 0 });
    assert.equal(flareCalls.length, 1);
    assert.equal(flareCalls[0]!.url, url);
    assert.equal(flareCalls[0]!.endpoint, "http://172.26.0.1:8191");
    assert.equal(flareCalls[0]!.maxTimeout, 55000);
    assert.ok(lines.some((l) => /step 3 flaresolverr example\.com: ok in .* s/.test(l)));
  });

  it("skips FlareSolverr when not configured and goes to the reader", async () => {
    const lines: string[] = [];
    const h = fetchers({
      fetchDirect: async () => {
        h.calls.direct += 1;
        throw blocked403;
      },
      fetchBrowserHeaders: async () => {
        h.calls.browser += 1;
        throw blocked403;
      },
      fetchReader: async () => {
        h.calls.reader += 1;
        return { html: recipeHtml, finalUrl: url };
      },
    });
    const page = await fetchImportPage(url, h.fetchers, {
      urlGuard: safeGuard,
      flaresolverrUrl: null,
      log: (line) => lines.push(line),
    });
    assert.equal(page.html, recipeHtml);
    assert.deepEqual(h.calls, { direct: 1, browser: 1, flare: 0, reader: 1 });
    assert.ok(lines.some((l) => /step 3 flaresolverr example\.com: skipped/.test(l)));
  });

  it("returns a clear error naming every tried step when all fail", async () => {
    const h = fetchers({
      fetchDirect: async () => {
        h.calls.direct += 1;
        throw blocked403;
      },
      fetchBrowserHeaders: async () => {
        h.calls.browser += 1;
        throw blocked403;
      },
      fetchFlareSolverr: async () => {
        h.calls.flare += 1;
        throw new Error("FlareSolverr timed out");
      },
      fetchReader: async () => {
        h.calls.reader += 1;
        return { html: challenge, finalUrl: url };
      },
    });
    await assert.rejects(
      fetchImportPage(url, h.fetchers, {
        urlGuard: safeGuard,
        flaresolverrUrl: "http://127.0.0.1:8191",
        log: () => undefined,
      }),
      (err: unknown) =>
        err instanceof UnsafeUrlError &&
        err.code === "request-failed" &&
        /tried the direct fetch, browser-like headers, the browser fetch and the reader/.test(
          err.message
        )
    );
    assert.deepEqual(h.calls, { direct: 1, browser: 1, flare: 1, reader: 1 });
  });

  it("names only the tried steps when FlareSolverr is unset", async () => {
    const h = fetchers({
      fetchDirect: async () => {
        h.calls.direct += 1;
        throw blocked403;
      },
      fetchBrowserHeaders: async () => {
        h.calls.browser += 1;
        throw blocked403;
      },
      fetchReader: async () => {
        h.calls.reader += 1;
        throw new Error("reader down");
      },
    });
    await assert.rejects(
      fetchImportPage(url, h.fetchers, {
        urlGuard: safeGuard,
        flaresolverrUrl: null,
        log: () => undefined,
      }),
      /tried the direct fetch, browser-like headers and the reader/
    );
  });

  it("treats a challenge page at a step as blocked", async () => {
    const h = fetchers({
      fetchDirect: async () => {
        h.calls.direct += 1;
        return { html: challenge, finalUrl: url };
      },
      fetchBrowserHeaders: async () => {
        h.calls.browser += 1;
        return { html: challenge, finalUrl: url };
      },
      fetchReader: async () => {
        h.calls.reader += 1;
        return { html: recipeHtml, finalUrl: url };
      },
    });
    const page = await fetchImportPage(url, h.fetchers, {
      urlGuard: safeGuard,
      flaresolverrUrl: null,
      log: () => undefined,
    });
    assert.equal(page.html, recipeHtml);
    assert.deepEqual(h.calls, { direct: 1, browser: 1, flare: 0, reader: 1 });
  });

  it("rejects an unsafe URL before any fetch and never sends it to FlareSolverr", async () => {
    let calls = 0;
    const failIfCalled = async () => {
      calls += 1;
      throw new Error("fetch should not run");
    };
    const baseFetchers = {
      fetchDirect: failIfCalled,
      fetchBrowserHeaders: failIfCalled,
      fetchFlareSolverr: failIfCalled,
      fetchReader: failIfCalled,
    };
    await assert.rejects(
      fetchImportPage("http://127.0.0.1/admin", baseFetchers, {
        flaresolverrUrl: "http://127.0.0.1:8191",
        log: () => undefined,
      }),
      (err: unknown) => err instanceof UnsafeUrlError && err.code === "blocked-address"
    );
    await assert.rejects(
      fetchImportPage("file:///etc/passwd", baseFetchers, {
        flaresolverrUrl: "http://127.0.0.1:8191",
        log: () => undefined,
      }),
      (err: unknown) => err instanceof UnsafeUrlError && err.code === "unsupported-scheme"
    );
    assert.equal(calls, 0);

    // A hostname that resolves to a private address is refused before step 2.
    const h = fetchers({
      fetchDirect: async () => {
        h.calls.direct += 1;
        throw blocked403;
      },
    });
    await assert.rejects(
      fetchImportPage(url, h.fetchers, {
        urlGuard: { resolve: async () => ["127.0.0.1"] },
        flaresolverrUrl: "http://127.0.0.1:8191",
        log: () => undefined,
      }),
      (err: unknown) => err instanceof UnsafeUrlError && err.code === "blocked-address"
    );
    assert.deepEqual(h.calls, { direct: 1, browser: 0, flare: 0, reader: 0 });
  });

  it("rejects a FlareSolverr final URL pointing at a private target", async () => {
    const h = fetchers({
      fetchDirect: async () => {
        h.calls.direct += 1;
        throw blocked403;
      },
      fetchBrowserHeaders: async () => {
        h.calls.browser += 1;
        throw blocked403;
      },
      fetchFlareSolverr: async () => {
        h.calls.flare += 1;
        return { html: recipeHtml, finalUrl: "http://evil-recipe.com/secret" };
      },
    });
    await assert.rejects(
      fetchImportPage(url, h.fetchers, {
        urlGuard: {
          resolve: async (hostname) =>
            hostname === "evil-recipe.com" ? ["127.0.0.1"] : ["93.184.216.34"],
        },
        flaresolverrUrl: "http://127.0.0.1:8191",
        log: () => undefined,
      }),
      (err: unknown) => err instanceof UnsafeUrlError && err.code === "blocked-address"
    );
    assert.deepEqual(h.calls, { direct: 1, browser: 1, flare: 1, reader: 0 });
  });

  it("falls through to the reader when FlareSolverr times out", async () => {
    const h = fetchers({
      fetchDirect: async () => {
        h.calls.direct += 1;
        throw blocked403;
      },
      fetchBrowserHeaders: async () => {
        h.calls.browser += 1;
        throw blocked403;
      },
      fetchFlareSolverr: async () => {
        h.calls.flare += 1;
        throw new Error("FlareSolverr timed out");
      },
      fetchReader: async () => {
        h.calls.reader += 1;
        return { html: recipeHtml, finalUrl: url };
      },
    });
    const page = await fetchImportPage(url, h.fetchers, {
      urlGuard: safeGuard,
      flaresolverrUrl: "http://127.0.0.1:8191",
      log: () => undefined,
    });
    assert.equal(page.html, recipeHtml);
    assert.deepEqual(h.calls, { direct: 1, browser: 1, flare: 1, reader: 1 });
  });

  it("does not start the chain for non-blocked errors like 404 or too large", async () => {
    for (const code of ["request-failed", "response-too-large", "timed-out"] as const) {
      const original =
        code === "request-failed"
          ? new UnsafeUrlError(code, "Failed to fetch recipe page: HTTP 404")
          : new UnsafeUrlError(code, `Failed: ${code}`);
      const h = fetchers({
        fetchDirect: async () => {
          h.calls.direct += 1;
          throw original;
        },
      });
      await assert.rejects(
        fetchImportPage(url, h.fetchers, {
          urlGuard: safeGuard,
          flaresolverrUrl: "http://127.0.0.1:8191",
          log: () => undefined,
        }),
        (err) => err === original
      );
      assert.deepEqual(h.calls, { direct: 1, browser: 0, flare: 0, reader: 0 });
    }
  });

  for (const status of [402, 451]) {
    it(`starts the chain after a direct HTTP ${status}`, async () => {
      const lines: string[] = [];
      const h = fetchers({
        fetchDirect: async () => {
          h.calls.direct += 1;
          throw new UnsafeUrlError("request-failed", `Failed to fetch recipe page: HTTP ${status}`);
        },
        fetchBrowserHeaders: async () => {
          h.calls.browser += 1;
          return { html: recipeHtml, finalUrl: url };
        },
      });
      const page = await fetchImportPage(url, h.fetchers, {
        urlGuard: safeGuard,
        flaresolverrUrl: null,
        log: (line) => lines.push(line),
      });
      assert.equal(page.html, recipeHtml);
      assert.deepEqual(h.calls, { direct: 1, browser: 1, flare: 0, reader: 0 });
      assert.ok(
        lines.some((l) => l.includes(`step 1 direct example.com: blocked (HTTP ${status})`))
      );
    });
  }

  it("continues past a No Cookies interstitial at step 2 to FlareSolverr", async () => {
    const lines: string[] = [];
    const noCookies =
      "<!doctype html><html><head><title>No Cookies | Herald Sun</title></head><body><h1>No Cookies</h1><p>Please enable cookies to continue.</p></body></html>";
    const h = fetchers({
      fetchDirect: async () => {
        h.calls.direct += 1;
        throw blocked403;
      },
      fetchBrowserHeaders: async () => {
        h.calls.browser += 1;
        return { html: noCookies, finalUrl: "https://www.heraldsun.com.au/nocookies" };
      },
      fetchFlareSolverr: async () => {
        h.calls.flare += 1;
        return { html: recipeHtml, finalUrl: url };
      },
    });
    const page = await fetchImportPage(url, h.fetchers, {
      urlGuard: safeGuard,
      flaresolverrUrl: "http://172.26.0.1:8191",
      log: (line) => lines.push(line),
    });
    assert.equal(page.html, recipeHtml);
    assert.deepEqual(h.calls, { direct: 1, browser: 1, flare: 1, reader: 0 });
    assert.ok(
      lines.some((l) =>
        l.includes("step 2 browser-headers example.com: blocked (interstitial page)")
      )
    );
  });

  it("continues past consent and enable-JavaScript pages to the reader", async () => {
    const lines: string[] = [];
    const consentHtml =
      "<!doctype html><html><head><title>Consent</title></head><body><p>We value your privacy.</p><button>Accept all</button></body></html>";
    const enableJsHtml =
      "<!doctype html><html><head><title>Enable JavaScript</title></head><body><p>Please enable JavaScript to continue.</p></body></html>";
    const h = fetchers({
      fetchDirect: async () => {
        h.calls.direct += 1;
        return { html: consentHtml, finalUrl: url };
      },
      fetchBrowserHeaders: async () => {
        h.calls.browser += 1;
        return { html: enableJsHtml, finalUrl: url };
      },
      fetchReader: async () => {
        h.calls.reader += 1;
        return { html: recipeHtml, finalUrl: url };
      },
    });
    const page = await fetchImportPage(url, h.fetchers, {
      urlGuard: safeGuard,
      flaresolverrUrl: null,
      log: (line) => lines.push(line),
    });
    assert.equal(page.html, recipeHtml);
    assert.deepEqual(h.calls, { direct: 1, browser: 1, flare: 0, reader: 1 });
    assert.equal(lines.filter((l) => l.includes("blocked (interstitial page)")).length, 2);
  });

  it("counts a microdata-only recipe as a recipe at step 1", async () => {
    const microdataHtml = `<!doctype html><html><head><title>Toast</title></head><body>
      <div itemscope itemtype="https://schema.org/Recipe">
        <h1 itemprop="name">Toast</h1>
        <ul><li itemprop="recipeIngredient">2 slices bread</li></ul>
        <ol><li itemprop="recipeInstructions">Toast the bread.</li></ol>
      </div></body></html>`;
    const h = fetchers({
      fetchDirect: async () => {
        h.calls.direct += 1;
        return { html: microdataHtml, finalUrl: url };
      },
    });
    const page = await fetchImportPage(url, h.fetchers, {
      urlGuard: safeGuard,
      flaresolverrUrl: null,
      log: () => undefined,
    });
    assert.equal(page.parsed.title, "Toast");
    assert.equal(page.parsed.ingredients.length, 1);
    assert.deepEqual(h.calls, { direct: 1, browser: 0, flare: 0, reader: 0 });
  });

  it("keeps a real recipe that also has an enable-JavaScript notice at step 1", async () => {
    const withNotice = recipeHtml.replace(
      "</head>",
      "</head><body><noscript>Please enable JavaScript to continue.</noscript></body>"
    );
    const h = fetchers({
      fetchDirect: async () => {
        h.calls.direct += 1;
        return { html: withNotice, finalUrl: url };
      },
    });
    const page = await fetchImportPage(url, h.fetchers, {
      urlGuard: safeGuard,
      flaresolverrUrl: null,
      log: () => undefined,
    });
    assert.equal(page.parsed.title, "Soup");
    assert.deepEqual(h.calls, { direct: 1, browser: 0, flare: 0, reader: 0 });
  });

  it("prefers the Not a recipe message when a step returned a real page without a recipe", async () => {
    const nonRecipeHtml =
      "<!doctype html><html><head><title>All recipes</title></head><body><h1>Browse</h1><p>No recipe here.</p></body></html>";
    const h = fetchers({
      fetchDirect: async () => {
        h.calls.direct += 1;
        return { html: nonRecipeHtml, finalUrl: url };
      },
      fetchBrowserHeaders: async () => {
        h.calls.browser += 1;
        return { html: nonRecipeHtml, finalUrl: url };
      },
      fetchReader: async () => {
        h.calls.reader += 1;
        return { html: nonRecipeHtml, finalUrl: url };
      },
    });
    await assert.rejects(
      fetchImportPage(url, h.fetchers, {
        urlGuard: safeGuard,
        flaresolverrUrl: null,
        log: () => undefined,
      }),
      (err: unknown) =>
        err instanceof NotARecipeError &&
        err.message === "Could not extract a recipe from this page"
    );
    assert.deepEqual(h.calls, { direct: 1, browser: 1, flare: 0, reader: 1 });
  });

  it("keeps the blocked-site error when every step returns challenge or interstitial pages", async () => {
    const interstitial =
      "<!doctype html><html><head><title>Before you continue</title></head><body><p>We value your privacy.</p></body></html>";
    const h = fetchers({
      fetchDirect: async () => {
        h.calls.direct += 1;
        return { html: interstitial, finalUrl: url };
      },
      fetchBrowserHeaders: async () => {
        h.calls.browser += 1;
        return { html: challenge, finalUrl: url };
      },
      fetchReader: async () => {
        h.calls.reader += 1;
        return { html: interstitial, finalUrl: url };
      },
    });
    await assert.rejects(
      fetchImportPage(url, h.fetchers, {
        urlGuard: safeGuard,
        flaresolverrUrl: null,
        log: () => undefined,
      }),
      (err: unknown) =>
        err instanceof UnsafeUrlError &&
        /tried the direct fetch, browser-like headers and the reader/.test(err.message)
    );
  });

  async function flareServer(
    handler: (res: ServerResponse) => void
  ): Promise<{ url: string; close: () => Promise<void> }> {
    const server = createServer((req, res) => {
      req.resume();
      req.on("end", () => handler(res));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    return {
      url: `http://127.0.0.1:${port}`,
      close: () => new Promise<void>((resolve) => server.close(() => resolve())),
    };
  }

  it("moves on to the reader when FlareSolverr returns HTTP 500 with a crash message", async () => {
    const lines: string[] = [];
    const server = await flareServer((res) => {
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          status: "error",
          message: "Error solving the challenge. Message: tab crashed",
        })
      );
    });
    try {
      const h = fetchers({
        fetchDirect: async () => {
          h.calls.direct += 1;
          throw blocked403;
        },
        fetchBrowserHeaders: async () => {
          h.calls.browser += 1;
          throw blocked403;
        },
        fetchFlareSolverr: (target, endpoint, maxTimeout) => {
          h.calls.flare += 1;
          return fetchFlareSolverrHtml(target, endpoint, maxTimeout);
        },
        fetchReader: async () => {
          h.calls.reader += 1;
          return { html: recipeHtml, finalUrl: url };
        },
      });
      const page = await fetchImportPage(url, h.fetchers, {
        urlGuard: safeGuard,
        flaresolverrUrl: server.url,
        log: (line) => lines.push(line),
      });
      assert.equal(page.html, recipeHtml);
      assert.deepEqual(h.calls, { direct: 1, browser: 1, flare: 1, reader: 1 });
      assert.ok(
        lines.some(
          (l) =>
            l.includes("step 3 flaresolverr example.com: failed (FlareSolverr HTTP 500") &&
            l.includes("tab crashed")
        )
      );
      assert.ok(lines.some((l) => l.includes("step 4 reader example.com: ok")));
    } finally {
      await server.close();
    }
  });

  it("moves on to the reader when FlareSolverr returns invalid JSON", async () => {
    const server = await flareServer((res) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end("<html>not json</html>");
    });
    try {
      const lines: string[] = [];
      const h = fetchers({
        fetchDirect: async () => {
          h.calls.direct += 1;
          throw blocked403;
        },
        fetchBrowserHeaders: async () => {
          h.calls.browser += 1;
          throw blocked403;
        },
        fetchFlareSolverr: (target, endpoint, maxTimeout) => {
          h.calls.flare += 1;
          return fetchFlareSolverrHtml(target, endpoint, maxTimeout);
        },
        fetchReader: async () => {
          h.calls.reader += 1;
          return { html: recipeHtml, finalUrl: url };
        },
      });
      const page = await fetchImportPage(url, h.fetchers, {
        urlGuard: safeGuard,
        flaresolverrUrl: server.url,
        log: (line) => lines.push(line),
      });
      assert.equal(page.html, recipeHtml);
      assert.deepEqual(h.calls, { direct: 1, browser: 1, flare: 1, reader: 1 });
      assert.ok(lines.some((l) => l.includes("step 3 flaresolverr example.com: failed")));
    } finally {
      await server.close();
    }
  });

  it("fails fast and moves on to the reader when FlareSolverr refuses the connection", async () => {
    const server = await flareServer(() => undefined);
    const refusedUrl = server.url;
    await server.close();
    const lines: string[] = [];
    const started = Date.now();
    const h = fetchers({
      fetchDirect: async () => {
        h.calls.direct += 1;
        throw blocked403;
      },
      fetchBrowserHeaders: async () => {
        h.calls.browser += 1;
        throw blocked403;
      },
      fetchFlareSolverr: (target, endpoint, maxTimeout) => {
        h.calls.flare += 1;
        return fetchFlareSolverrHtml(target, endpoint, maxTimeout);
      },
      fetchReader: async () => {
        h.calls.reader += 1;
        return { html: recipeHtml, finalUrl: url };
      },
    });
    const page = await fetchImportPage(url, h.fetchers, {
      urlGuard: safeGuard,
      flaresolverrUrl: refusedUrl,
      log: (line) => lines.push(line),
    });
    assert.equal(page.html, recipeHtml);
    assert.deepEqual(h.calls, { direct: 1, browser: 1, flare: 1, reader: 1 });
    assert.ok(Date.now() - started < 5000);
    assert.ok(lines.some((l) => /step 3 flaresolverr example\.com: failed/.test(l)));
    assert.ok(lines.some((l) => /step 4 reader example\.com: ok/.test(l)));
  });
});
