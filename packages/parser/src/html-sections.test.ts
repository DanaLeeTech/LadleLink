import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parseRecipeHtml, parseRecipeText } from "./index.js";

const fixtures = join(dirname(fileURLToPath(import.meta.url)), "..", "fixtures");
const read = (name: string) => readFileSync(join(fixtures, name), "utf8");

describe("ingredient and method sections from HTML", () => {
  it("reads WPRM ingredient and instruction groups on the culinaryshades fixture", () => {
    const recipe = parseRecipeHtml(
      read("culinaryshades-vegan-bread-machine-chocolate-cake.html"),
      "https://culinaryshades.com/vegan-bread-machine-chocolate-cake/"
    );
    expect(recipe.ingredients).toHaveLength(12);
    expect(recipe.steps).toHaveLength(18);
    expect(recipe.sections).toEqual([
      { kind: "ingredients", at: 0, title: "Wet ingredients" },
      { kind: "ingredients", at: 4, title: "Dry Ingredients" },
      { kind: "ingredients", at: 10, title: "For chocolate ganache (optional and not vegan)" },
      { kind: "steps", at: 0, title: "How to make chocolate cake in bread machine", start: 1 },
      { kind: "steps", at: 8, title: "How to make vegan chocolate cake in oven", start: 1 },
      { kind: "steps", at: 15, title: "Easy Chocolate ganache (not vegan)", start: 1 },
    ]);
  });

  it("does not read WPRM steps as ingredients when JSON-LD is missing", () => {
    const html = read("culinaryshades-vegan-bread-machine-chocolate-cake.html").replace(
      /<script[^>]*application\/ld\+json[^>]*>[\s\S]*?<\/script>/gi,
      ""
    );
    const recipe = parseRecipeHtml(
      html,
      "https://culinaryshades.com/vegan-bread-machine-chocolate-cake/"
    );
    expect(recipe.ingredients).toHaveLength(12);
    expect(recipe.ingredients.some((i) => /sift the|bread machine pan/i.test(i.name))).toBe(false);
    expect(recipe.steps.length).toBeGreaterThan(0);
  });

  it("maps WPRM groups onto flat JSON-LD lists, ignoring inline step ingredient chips", () => {
    const recipe = parseRecipeHtml(read("wprm-groups.html"), "https://example.com/pancakes");
    expect(recipe.ingredients.map((i) => i.name)).toEqual([
      "flour",
      "baking powder",
      "milk",
      "sugar",
    ]);
    expect(recipe.steps).toEqual([
      "Mix the dry ingredients.",
      "Whisk in the milk and sugar.",
      "Cook until golden.",
    ]);
    expect(recipe.sections).toEqual([
      { kind: "ingredients", at: 0, title: "Dry ingredients" },
      { kind: "ingredients", at: 2, title: "Wet ingredients" },
      { kind: "steps", at: 0, title: "Cook", start: 1 },
      { kind: "steps", at: 2, title: "Serve", start: 1 },
    ]);
  });

  it("adds no ingredient sections when WPRM group counts do not match the JSON-LD list", () => {
    const recipe = parseRecipeHtml(read("wprm-mismatch.html"), "https://example.com/pancakes");
    expect(recipe.ingredients).toHaveLength(4);
    expect(recipe.sections).toBeUndefined();
  });

  it("maps Tasty Recipes ingredient and instruction groups from headings and bold lines", () => {
    const recipe = parseRecipeHtml(read("tasty-groups.html"), "https://example.com/banana-bread");
    expect(recipe.ingredients).toHaveLength(3);
    expect(recipe.steps).toHaveLength(3);
    expect(recipe.sections).toEqual([
      { kind: "ingredients", at: 0, title: "Batter" },
      { kind: "ingredients", at: 2, title: "Topping" },
      { kind: "steps", at: 0, title: "Bake", start: 1 },
      { kind: "steps", at: 2, title: "Finish", start: 1 },
    ]);
  });

  it("creates no section for a page with only one group", () => {
    const html = `
      <script type="application/ld+json">
      {"@context":"https://schema.org","@type":"Recipe","name":"Toast","recipeIngredient":["2 slices bread","1 tbsp butter"],"recipeInstructions":["Toast the bread."]}
      </script>
      <h1>Toast</h1>
      <div class="wprm-recipe-container" data-recipe="1">
        <div class="wprm-recipe">
          <h2 class="wprm-recipe-name">Toast</h2>
          <div class="wprm-recipe-ingredients-container">
            <div class="wprm-recipe-ingredient-group">
              <h4 class="wprm-recipe-ingredient-group-name">For the toast</h4>
              <ul><li class="wprm-recipe-ingredient">2 slices bread</li><li class="wprm-recipe-ingredient">1 tbsp butter</li></ul>
            </div>
          </div>
        </div>
      </div>`;
    const recipe = parseRecipeHtml(html, "https://example.com/toast");
    expect(recipe.sections).toBeUndefined();
  });

  it("gives a leading untitled group a neutral title when more than one section exists", () => {
    const html = `
      <script type="application/ld+json">
      {"@context":"https://schema.org","@type":"Recipe","name":"Toast","recipeIngredient":["2 slices bread","1 tbsp butter","1 tsp jam"],"recipeInstructions":["Toast the bread."]}
      </script>
      <h1>Toast</h1>
      <div class="wprm-recipe-container" data-recipe="1">
        <div class="wprm-recipe">
          <h2 class="wprm-recipe-name">Toast</h2>
          <div class="wprm-recipe-ingredients-container">
            <ul><li class="wprm-recipe-ingredient">2 slices bread</li></ul>
            <div class="wprm-recipe-ingredient-group">
              <h4 class="wprm-recipe-ingredient-group-name">Topping</h4>
              <ul><li class="wprm-recipe-ingredient">1 tbsp butter</li><li class="wprm-recipe-ingredient">1 tsp jam</li></ul>
            </div>
          </div>
        </div>
      </div>`;
    const recipe = parseRecipeHtml(html, "https://example.com/toast");
    expect(recipe.sections).toEqual([
      { kind: "ingredients", at: 0, title: "Ingredients" },
      { kind: "ingredients", at: 1, title: "Topping" },
    ]);
  });

  it("reads plain h4 sub-headings between lists inside a recipe card", () => {
    const html = `
      <script type="application/ld+json">
      {"@context":"https://schema.org","@type":"Recipe","name":"Pie","recipeIngredient":["2 cups flour","1 cup butter","3 apples"],"recipeInstructions":["Mix the base.","Bake.","Slice and serve."]}
      </script>
      <h1>Pie</h1>
      <div class="recipe-card">
        <h2>Ingredients</h2>
        <h4>Base</h4>
        <ul><li>2 cups flour</li><li>1 cup butter</li></ul>
        <h4>Filling</h4>
        <ul><li>3 apples</li></ul>
        <h2>Method</h2>
        <h4>Bake</h4>
        <ol><li>Mix the base.</li><li>Bake.</li></ol>
        <h4>Serve</h4>
        <ol><li>Slice and serve.</li></ol>
      </div>`;
    const recipe = parseRecipeHtml(html, "https://example.com/pie");
    expect(recipe.sections).toEqual([
      { kind: "ingredients", at: 0, title: "Base" },
      { kind: "ingredients", at: 2, title: "Filling" },
      { kind: "steps", at: 0, title: "Bake", start: 1 },
      { kind: "steps", at: 2, title: "Serve", start: 1 },
    ]);
  });

  it("reads WPZOOM ingredient groups from in-list heading items", () => {
    const recipe = parseRecipeHtml(read("bc.html"), "https://amateurprochef.com/butter-chicken/");
    expect(recipe.ingredients).toHaveLength(18);
    expect(recipe.sections).toEqual([
      { kind: "ingredients", at: 0, title: "Ingredients" },
      { kind: "ingredients", at: 5, title: "SPICES FOR CURRY" },
      { kind: "ingredients", at: 12, title: "CHICKEN MARINADE" },
    ]);
  });

  it("tolerates preparation notes and wording differences when aligning WPRM groups", () => {
    const rte = parseRecipeHtml(read("rte.html"), "https://www.recipetineats.com/chop-suey/");
    expect(rte.sections?.filter((s) => s.kind === "ingredients")).toEqual([
      { kind: "ingredients", at: 0, title: "Optional Tenderised Chicken (Note 1):" },
      { kind: "ingredients", at: 2, title: "Sauce (or use Charlie, Note 2):" },
      { kind: "ingredients", at: 9, title: "Stir Fry:" },
    ]);
    const ll1 = parseRecipeHtml(read("ll1.html"), "https://www.loveandlemons.com/lasagna/");
    expect(ll1.sections?.filter((s) => s.kind === "ingredients")).toEqual([
      { kind: "ingredients", at: 0, title: "Ingredients" },
      { kind: "ingredients", at: 12, title: "Ricotta Filling" },
    ]);
    const ll2 = parseRecipeHtml(
      read("ll2.html"),
      "https://www.loveandlemons.com/zucchini-lasagna/"
    );
    expect(ll2.sections?.filter((s) => s.kind === "ingredients")).toEqual([
      { kind: "ingredients", at: 0, title: "Zucchini Tofu Ricotta: (can be made ahead)" },
      { kind: "ingredients", at: 10, title: "For the Lasagna:" },
    ]);
  });

  it("reads BBC Good Food ingredient headings inside the card list", () => {
    const recipe = parseRecipeHtml(
      read("bbc3.html"),
      "https://www.bbcgoodfood.com/recipes/next-level-lasagne"
    );
    expect(recipe.ingredients).toHaveLength(23);
    expect(recipe.sections).toEqual([
      { kind: "ingredients", at: 0, title: "Ingredients" },
      { kind: "ingredients", at: 3, title: "For the meat sauce" },
      { kind: "ingredients", at: 14, title: "For the mushroom & parmesan sauce" },
    ]);
  });

  it("reads Mediavine Create ingredient and instruction group headings", () => {
    const recipe = parseRecipeHtml(read("mediavine-groups.html"), "https://example.com/pasta");
    expect(recipe.ingredients).toHaveLength(6);
    expect(recipe.steps).toHaveLength(3);
    expect(recipe.sections).toEqual([
      { kind: "ingredients", at: 0, title: "For the pasta" },
      { kind: "ingredients", at: 2, title: "For the sauce" },
      { kind: "ingredients", at: 4, title: "To serve" },
      { kind: "steps", at: 0, title: "Cook", start: 1 },
      { kind: "steps", at: 2, title: "Serve", start: 1 },
    ]);
  });

  it("reads WPZOOM style direction groups and keeps BC directions flat", () => {
    const recipe = parseRecipeHtml(read("bc.html"), "https://amateurprochef.com/butter-chicken/");
    expect(recipe.sections?.some((s) => s.kind === "steps")).toBe(false);
    const html = `
      <script type="application/ld+json">
      {"@context":"https://schema.org","@type":"Recipe","name":"Toast","recipeIngredient":["2 slices bread"],"recipeInstructions":["Toast the bread.","Butter it."]}
      </script>
      <div class="recipe-card-ingredients"><ul class="ingredients-list"><li>2 slices bread</li></ul></div>
      <div class="recipe-card-directions"><ol class="directions-list">
        <li class="direction-step"><strong>Toast</strong></li>
        <li class="direction-step">Toast the bread.</li>
        <li class="direction-step"><strong>Finish</strong></li>
        <li class="direction-step">Butter it.</li>
      </ol></div>`;
    const grouped = parseRecipeHtml(html, "https://example.com/toast");
    expect(grouped.sections).toEqual([
      { kind: "steps", at: 0, title: "Toast", start: 1 },
      { kind: "steps", at: 1, title: "Finish", start: 1 },
    ]);
  });

  it("reads bold-only rows as group headings in any generic list", () => {
    const html = `
      <script type="application/ld+json">
      {"@context":"https://schema.org","@type":"Recipe","name":"Toast","recipeIngredient":["2 slices bread","1 tbsp butter","1 tsp jam"],"recipeInstructions":["Toast."]}
      </script>
      <div class="ingredients"><ul>
        <li><b>Bread</b></li><li>2 slices bread</li>
        <li class="group-heading">Spread</li><li>1 tbsp butter</li><li>1 tsp jam</li>
      </ul></div>`;
    const recipe = parseRecipeHtml(html, "https://example.com/toast");
    expect(recipe.ingredients).toHaveLength(3);
    expect(recipe.sections).toEqual([
      { kind: "ingredients", at: 0, title: "Bread" },
      { kind: "ingredients", at: 1, title: "Spread" },
    ]);
  });

  it("rejects a list with the same count when the recipe names clearly differ", () => {
    const html = `
      <script type="application/ld+json">
      {"@context":"https://schema.org","@type":"Recipe","name":"Cake","recipeIngredient":["2 cups flour","1 cup sugar","3 eggs"],"recipeInstructions":["Mix.","Bake."]}
      </script>
      <div class="recipe-card-ingredients"><ul class="ingredients-list">
        <li><strong>Base</strong></li><li>2 cups rice</li><li>1 cup honey</li>
        <li><strong>Topping</strong></li><li>3 bananas</li>
      </ul></div>`;
    const recipe = parseRecipeHtml(html, "https://example.com/cake");
    expect(recipe.ingredients).toHaveLength(3);
    expect(recipe.sections).toBeUndefined();
  });

  it("leaves plain recipes with no section markup without sections", () => {
    for (const name of ["jsonld-recipe.html", "recipetin-style.html"]) {
      const recipe = parseRecipeHtml(read(name), "https://example.com/recipe");
      expect(recipe.sections, name).toBeUndefined();
    }
  });
});

describe("pasted-text section headings", () => {
  it("turns Wet ingredients / Dry Ingredients into sections instead of ingredient rows", () => {
    const recipe = parseRecipeText(
      `Chocolate Cake

Ingredients
Wet ingredients
1 cup water
2 eggs
Dry Ingredients
2 cups flour
1 tsp baking powder
For the frosting:
1 cup icing sugar

Instructions
Mix everything.
Bake at 180C.
Frosting:
Beat the icing sugar.`
    );
    expect(recipe.ingredients.map((i) => i.name)).toEqual([
      "water",
      "egg",
      "flour",
      "baking powder",
      "icing sugar",
    ]);
    expect(recipe.sections).toEqual([
      { kind: "ingredients", at: 0, title: "Wet ingredients" },
      { kind: "ingredients", at: 2, title: "Dry Ingredients" },
      { kind: "ingredients", at: 4, title: "For the frosting" },
      { kind: "steps", at: 0, title: "Method" },
      { kind: "steps", at: 2, title: "Frosting" },
    ]);
  });

  it("keeps a single named pasted heading as the optional single title", () => {
    const recipe = parseRecipeText(
      `Cake

Ingredients
For the cake:
1 cup flour
2 eggs

Method
Mix and bake.`
    );
    expect(recipe.ingredients.map((i) => i.name)).toEqual(["flour", "egg"]);
    expect(recipe.sections).toEqual([{ kind: "ingredients", at: 0, title: "For the cake" }]);
  });

  it("turns pasted method headings into method sections instead of steps", () => {
    const recipe = parseRecipeText(
      `QA Paste Cake
Serves 8
Ingredients
Wet ingredients
250 ml milk
2 eggs
Dry Ingredients
200 g flour
100 g sugar
For the topping
50 g chocolate chips
Method
Make the batter
1. Whisk milk and eggs.
2. Stir in flour and sugar.
Bake
3. Bake at 180C for 30 minutes.
4. Cool.`
    );
    expect(recipe.ingredients).toHaveLength(5);
    expect(recipe.steps).toEqual([
      "Whisk milk and eggs.",
      "Stir in flour and sugar.",
      "Bake at 180C for 30 minutes.",
      "Cool.",
    ]);
    expect(recipe.sections).toEqual([
      { kind: "ingredients", at: 0, title: "Wet ingredients" },
      { kind: "ingredients", at: 2, title: "Dry Ingredients" },
      { kind: "ingredients", at: 4, title: "For the topping" },
      { kind: "steps", at: 0, title: "Make the batter", start: 1 },
      { kind: "steps", at: 2, title: "Bake", start: 3 },
    ]);
  });

  it("keeps a plain pasted method as one untitled section", () => {
    const recipe = parseRecipeText(
      `Plain Cake

Ingredients
1 cup flour
2 eggs

Method
1. Mix everything.
2. Bake for 20 minutes.`
    );
    expect(recipe.steps).toEqual(["Mix everything.", "Bake for 20 minutes."]);
    expect(recipe.sections?.filter((section) => section.kind === "steps") ?? []).toEqual([]);
  });

  it("does not treat short imperative steps as method headings", () => {
    const recipe = parseRecipeText(
      `Toast

Ingredients
1 slice bread

Method
Serve.
Chill.
Cool completely.`
    );
    expect(recipe.steps).toEqual(["Serve.", "Chill.", "Cool completely."]);
    expect(recipe.sections).toBeUndefined();
  });

  it("recognises For the sauce and To serve method headings", () => {
    const recipe = parseRecipeText(
      `Sauce

Ingredients
1 cup milk

Method
For the sauce
1. Heat the milk.
To serve
2. Pour over the pudding.`
    );
    expect(recipe.steps).toEqual(["Heat the milk.", "Pour over the pudding."]);
    expect(recipe.sections).toEqual([
      { kind: "steps", at: 0, title: "For the sauce", start: 1 },
      { kind: "steps", at: 1, title: "To serve", start: 2 },
    ]);
  });
});
