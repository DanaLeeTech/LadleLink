import { describe, expect, it } from "vitest";
import { detectRecipeRegion, parseRecipeHtml, parseRecipeText } from "./index.js";

function page(jsonLd: object, head = ""): string {
  return `<!doctype html>
<html><head>${head}
<script type="application/ld+json">${JSON.stringify(jsonLd)}</script>
</head><body></body></html>`;
}

const recipe = (ingredients: string[], steps: string | object = "Mix and bake.") => ({
  "@context": "https://schema.org",
  "@type": "Recipe",
  name: "Test Recipe",
  recipeYield: "4 servings",
  recipeIngredient: ingredients,
  recipeInstructions: typeof steps === "string" ? [{ "@type": "HowToStep", text: steps }] : steps,
});

describe("detectRecipeRegion", () => {
  it("detects a .com.au site from its country TLD", () => {
    const html = page(recipe(["1 cup flour", "2 eggs"]));
    const parsed = parseRecipeHtml(html, "https://www.taste.com.au/recipes/cake");
    expect(parsed.regionDetection).toMatchObject({
      region: "au",
      country: "AU",
      confidence: "medium",
    });
    expect(parsed.regionDetection?.reasons).toContain("Site ends in .com.au");
  });

  it("detects a US page from sticks of butter and °F with no °C", () => {
    const html = page(recipe(["1 stick butter", "2 cups flour"], "Bake at 350F for 30 min."));
    const parsed = parseRecipeHtml(html, "https://example.com/cake");
    expect(parsed.regionDetection?.region).toBe("us");
    expect(parsed.regionDetection?.confidence).toBe("high");
    expect(parsed.regionDetection?.reasons).toEqual(
      expect.arrayContaining(["Uses sticks of butter", "Uses °F oven temperatures"])
    );
  });

  it("detects a UK page from en-GB", () => {
    const html = page(recipe(["1 cup flour", "2 eggs"]));
    const withLang = html.replace("<html>", '<html lang="en-GB">');
    const parsed = parseRecipeHtml(withLang, "https://example.com/cake");
    expect(parsed.regionDetection?.region).toBe("uk");
    expect(parsed.regionDetection?.confidence).toBe("medium");
    expect(parsed.regionDetection?.reasons).toContain("Locale en-GB");
  });

  it("detects Japanese spoon measures", () => {
    const html = page(recipe(["大さじ1 醤油", "小さじ1 みりん"]));
    const parsed = parseRecipeHtml(html, "https://example.com/recipe");
    expect(parsed.regionDetection?.region).toBe("jp");
    expect(parsed.regionDetection?.reasons).toContain("Uses Japanese spoon measures");
  });

  it("detects a generic site from en-US", () => {
    const html = page(recipe(["1 cup flour", "2 eggs"])).replace("<html>", '<html lang="en-US">');
    const parsed = parseRecipeHtml(html, "https://example.com/cake");
    expect(parsed.regionDetection?.region).toBe("us");
    expect(parsed.regionDetection?.confidence).toBe("medium");
  });

  it("reads JSON-LD inLanguage and og:locale", () => {
    const html = page({
      ...recipe(["1 cup flour"]),
      inLanguage: { "@type": "Language", name: "English", alternateName: "en-AU" },
    });
    expect(detectRecipeRegion({ html, sourceUrl: "https://example.com/x" }).region).toBe("au");

    const og = page(recipe(["1 cup flour"]), '<meta property="og:locale" content="ja_JP">');
    expect(detectRecipeRegion({ html: og, sourceUrl: "https://example.com/x" }).region).toBe("jp");
  });

  it("detects known sites on generic TLDs", () => {
    const html = page(recipe(["1 cup flour", "2 eggs"]));
    const parsed = parseRecipeHtml(html, "https://www.allrecipes.com/recipe/123/cake");
    expect(parsed.regionDetection?.region).toBe("us");
    expect(parsed.regionDetection?.reasons).toContain("Known recipe site (allrecipes.com)");

    const uk = parseRecipeHtml(html, "https://www.bbcgoodfood.com/recipes/cake");
    expect(uk.regionDetection?.region).toBe("uk");
    const jp = parseRecipeHtml(html, "https://www.justonecookbook.com/cake");
    expect(jp.regionDetection?.region).toBe("jp");
  });

  it("uses the locale when conflicting signals have agreeing unit evidence", () => {
    const detection = detectRecipeRegion({
      sourceUrl: "https://www.taste.com.au/cake",
      html: '<html lang="en-US"></html>',
      ingredients: ["1 stick butter", "2 cups flour"],
      steps: ["Bake at 350F."],
    });
    expect(detection.region).toBe("us");
    expect(detection.confidence).toBe("medium");
    expect(detection.reasons).toContain("Locale en-US");
    expect(detection.reasons).toContain("Uses sticks of butter");
  });

  it("returns low/no region when strong signals conflict without a matching locale", () => {
    const detection = detectRecipeRegion({
      sourceUrl: "https://example.com/cake",
      html: '<html lang="en-GB"></html>',
      ingredients: ["2 sticks butter", "1 cup milk"],
      steps: ["Bake at 350F."],
    });
    expect(detection.region).toBeNull();
    expect(detection.confidence).toBe("low");
    expect(detection.reasons.length).toBeGreaterThan(0);
  });

  it("returns null region and no reasons when there are no signals", () => {
    const detection = detectRecipeRegion({
      sourceUrl: "https://example.com/recipe",
      html: page(recipe(["2 eggs", "1 cup flour"])),
      ingredients: ["2 eggs", "1 cup flour"],
      steps: ["Mix well."],
    });
    expect(detection).toEqual({
      region: null,
      country: null,
      confidence: "none",
      reasons: [],
    });
  });

  it("treats weak words alone as low confidence with no region", () => {
    const detection = detectRecipeRegion({
      sourceUrl: "https://example.com/recipe",
      ingredients: ["1 cup cilantro", "1 zucchini"],
      steps: ["Chop."],
    });
    expect(detection.region).toBeNull();
    expect(detection.confidence).toBe("low");
    expect(detection.reasons).toEqual(expect.arrayContaining(["Uses cilantro", "Uses zucchini"]));
  });

  it("detects pasted text from units and words only", () => {
    const pasted = parseRecipeText(`Butter cake

Ingredients
2 sticks butter
1 cup flour
2 eggs

Instructions
Mix and bake at 350F for 30 minutes.
`);
    expect(pasted.regionDetection?.region).toBe("us");
    expect(pasted.regionDetection?.confidence).toBe("high");
  });

  it("never fails an import when detection input is odd", () => {
    const html = page(recipe(["2 eggs", "1 cup flour"]));
    const parsed = parseRecipeHtml(html, "not a url");
    expect(parsed.title).toBe("Test Recipe");
    expect(parsed.regionDetection).toBeDefined();
  });

  it("detects RecipeTin Eats as Australian even with an en-US locale", () => {
    const html = page(recipe(["1 cup flour", "2 eggs"])).replace("<html>", '<html lang="en-US">');
    const parsed = parseRecipeHtml(html, "https://www.recipetineats.com/butter-chicken/");
    expect(parsed.regionDetection?.region).toBe("au");
    expect(parsed.regionDetection?.country).toBe("AU");
    expect(parsed.regionDetection?.reasons).toContain("Known recipe site (recipetineats.com)");
  });

  it("keeps a known US site US with an en-US locale", () => {
    const html = page(recipe(["1 cup flour", "2 eggs"])).replace("<html>", '<html lang="en-US">');
    const parsed = parseRecipeHtml(html, "https://www.allrecipes.com/recipe/123/cake");
    expect(parsed.regionDetection?.region).toBe("us");
  });

  it("never gives high confidence to a locale on its own, even from several locale fields", () => {
    const html = page(
      recipe(["1 cup flour", "2 eggs"]),
      '<meta property="og:locale" content="en_US">'
    ).replace("<html>", '<html lang="en-US">');
    const detection = detectRecipeRegion({
      sourceUrl: "https://example.com/cake",
      html,
      ingredients: ["1 cup flour", "2 eggs"],
      steps: ["Mix and bake."],
    });
    expect(detection.region).toBe("us");
    expect(detection.confidence).toBe("medium");
  });

  it("lets UK/AU words and spellings override a lone en-US locale", () => {
    for (const ingredient of [
      "1 cup caster sugar",
      "1 courgette",
      "1 tsp bicarb",
      "1 red capsicum",
      "1 cup plain flour",
      "1 cup plain flour, 50 g flavour",
    ]) {
      const detection = detectRecipeRegion({
        sourceUrl: "https://example.com/cake",
        html: '<html lang="en-US"></html>',
        ingredients: [ingredient],
        steps: ["Mix."],
      });
      expect(detection.region, ingredient).toBe("uk");
      expect(detection.region, ingredient).not.toBe("us");
    }
  });

  it("lets metric-only measures override a lone en-US locale", () => {
    const detection = detectRecipeRegion({
      sourceUrl: "https://example.com/cake",
      html: '<html lang="en-US"></html>',
      ingredients: ["200 g flour", "250 ml milk"],
      steps: ["Bake at 180°C."],
    });
    expect(detection.region).toBe("metric");
    expect(detection.region).not.toBe("us");
  });

  it("treats metric measures as agreeing with a non-US locale", () => {
    const au = detectRecipeRegion({
      sourceUrl: "https://example.com/cake",
      html: '<html lang="en-AU"></html>',
      ingredients: ["200 g flour", "250 ml milk"],
    });
    expect(au.region).toBe("au");
    expect(au.confidence).toBe("high");
  });

  it("keeps weak coriander from overriding a lone locale on its own", () => {
    const detection = detectRecipeRegion({
      sourceUrl: "https://example.com/cake",
      html: '<html lang="en-US"></html>',
      ingredients: ["1 cup fresh coriander"],
    });
    expect(detection.region).toBe("us");
    expect(detection.confidence).toBe("medium");
  });

  it("detects UK and New Zealand known sites on generic domains", () => {
    const html = page(recipe(["1 cup flour"]));
    expect(
      parseRecipeHtml(html, "https://www.jamieoliver.com/recipes/cake").regionDetection?.region
    ).toBe("uk");
    expect(
      parseRecipeHtml(html, "https://www.nadialim.com/recipes/cake").regionDetection
    ).toMatchObject({ region: "metric", country: "NZ" });
  });

  it("treats metric measures as agreeing with a known AU site", () => {
    const html = page(recipe(["200 g flour", "250 ml milk"], "Bake at 180°C."));
    const parsed = parseRecipeHtml(html, "https://www.recipetineats.com/butter-chicken/");
    expect(parsed.regionDetection?.region).toBe("au");
    expect(parsed.regionDetection?.confidence).toBe("high");
    expect(parsed.regionDetection?.reasons).toEqual(
      expect.arrayContaining(["Known recipe site (recipetineats.com)", "Uses metric measures"])
    );
  });

  it("treats metric measures as agreeing with a known UK site and .co.uk TLD", () => {
    const html = page(recipe(["200 g flour", "250 ml milk"], "Bake at 180°C."));
    const bbc = parseRecipeHtml(html, "https://www.bbcgoodfood.com/recipes/cake");
    expect(bbc.regionDetection).toMatchObject({ region: "uk", confidence: "high" });
    expect(bbc.regionDetection?.reasons).toEqual(
      expect.arrayContaining(["Known recipe site (bbcgoodfood.com)", "Uses metric measures"])
    );

    const coUk = parseRecipeHtml(html, "https://www.example.co.uk/recipes/cake");
    expect(coUk.regionDetection).toMatchObject({ region: "uk", confidence: "high" });
    expect(coUk.regionDetection?.reasons).toEqual(
      expect.arrayContaining(["Site ends in .co.uk", "Uses metric measures"])
    );
  });

  it("keeps a known AU site Australian with an en-US locale, metric measures and shared spelling", () => {
    const html = page(
      recipe(["200 g flour", "250 ml milk", "1 cup plain yoghurt"], "Bake at 180°C.")
    ).replace("<html>", '<html lang="en-US">');
    const parsed = parseRecipeHtml(html, "https://www.recipetineats.com/butter-chicken/");
    expect(parsed.regionDetection?.region).toBe("au");
    expect(parsed.regionDetection?.country).toBe("AU");
  });
});
