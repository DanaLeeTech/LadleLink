import { describe, expect, it } from "vitest";
import { parseRecipeText } from "./plaintext.js";

describe("markdown servings and emphasis (WAN-50)", () => {
  it("reads bold Serves lines and takes the lower bound of a range", () => {
    const parsed = parseRecipeText(
      "### Tomato Soup\n\n**Serves:** about 4–6\n\n#### Ingredients\n- 50 g garlic\n\n#### Method\n1. **Prepare the vegetables.** Peel the garlic."
    );
    expect(parsed.servings).toBe(4);
    expect(parsed.servingsFromSource).toBe(true);
    expect(parsed.steps[0]).toBe("Prepare the vegetables. Peel the garlic.");
  });

  it("reads Makes, Yield and Servings forms", () => {
    for (const [line, want] of [
      ["Makes 12", 12],
      ["Yield: 6 servings", 6],
      ["__Servings:__ 8", 8],
      ["Serves 4-6", 4],
    ] as const) {
      const parsed = parseRecipeText(`${line}\nIngredients\n- 1 cup flour\nMethod\n1. Mix.`);
      expect(parsed.servings, line).toBe(want);
    }
  });
});
