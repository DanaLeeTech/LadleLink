import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  CARD_BODY_LINE,
  CARD_BODY_MIN_FACTOR,
  CARD_BODY_SIZE,
  CARD_HEADING_KEEP_ROWS,
  CARD_QR_CAPTION,
  CARD_QR_CAPTION_LINE,
  CARD_QR_SIZE,
  CARD_STEP_NUM_COL,
  layoutRecipeCardPages,
  type CardDrawOp,
  type CardLayoutOptions,
  type CardStepOp,
  type CardTextOp,
  type RecipeCardGroup,
  type RecipeCardStepGroup,
} from "./recipe-card-layout";
import { RECIPE_CARD_SIZES } from "./recipe-card-export";

function measureText(text: string, font: string): number {
  const match = /(\d+(?:\.\d+)?)px/.exec(font);
  const size = match ? Number(match[1]) : 28;
  return text.length * size * 0.55;
}

function ingredients(title: string | null, count: number, prefix: string): RecipeCardGroup {
  return {
    title,
    items: Array.from({ length: count }, (_, i) => `${prefix} ${i + 1}`),
  };
}

function steps(
  title: string | null,
  count: number,
  start: number,
  prefix: string
): RecipeCardStepGroup {
  return {
    title,
    items: Array.from({ length: count }, (_, i) => `${prefix} step ${start + i}`),
    start,
  };
}

function layout(
  size: "portrait" | "square" | "four-five",
  groups: { ingredients: RecipeCardGroup[]; steps: RecipeCardStepGroup[] },
  overrides: Partial<CardLayoutOptions> = {}
) {
  const dims = RECIPE_CARD_SIZES.find((s) => s.id === size)!;
  return layoutRecipeCardPages({
    width: dims.width,
    height: dims.height,
    title: "Test recipe",
    ingredientGroups: groups.ingredients,
    stepGroups: groups.steps,
    hasCoverPhoto: false,
    measureText,
    ...overrides,
  });
}

function bodyFontForTest(op: CardTextOp | CardStepOp): string {
  if (op.kind === "section") return `700 ${op.fontSize}px Fraunces, Georgia, serif`;
  if (op.kind === "subsection") return `700 ${op.fontSize}px Fraunces, Georgia, serif`;
  if (op.kind === "step") return `400 ${op.fontSize}px "Source Sans 3", sans-serif`;
  if (op.kind === "ingredient") return `400 ${op.fontSize}px "Source Sans 3", sans-serif`;
  if (op.kind === "title") return `700 ${op.fontSize}px Fraunces, Georgia, serif`;
  return `600 ${op.fontSize}px "Source Sans 3", sans-serif`;
}

function opsOfKind<K extends CardDrawOp["kind"]>(
  ops: CardDrawOp[],
  kind: K
): Extract<CardDrawOp, { kind: K }>[] {
  return ops.filter((op) => op.kind === kind) as Extract<CardDrawOp, { kind: K }>[];
}

function textOf(op: CardTextOp | CardStepOp): string {
  return op.lines.join(" ");
}

describe("recipe-card pagination", () => {
  it("splits long recipes between items and numbers every image of a set", () => {
    const ingredientList = Array.from({ length: 22 }, (_, i) => `ingredient ${i + 1}`);
    const stepList = Array.from({ length: 12 }, (_, i) => `step ${i + 1}`);
    const result = layout("square", {
      ingredients: [{ title: null, items: ingredientList }],
      steps: [{ title: null, items: stepList, start: 1 }],
    });
    assert.ok(result.pages.length > 1, "square needs several images");

    const seenIngredients: string[] = [];
    const seenSteps: { num: string; text: string }[] = [];
    for (const page of result.pages) {
      for (const op of opsOfKind(page.ops, "ingredient")) seenIngredients.push(textOf(op));
      for (const op of opsOfKind(page.ops, "step")) {
        seenSteps.push({ num: op.numText, text: textOf(op) });
      }
    }
    assert.deepEqual(seenIngredients, ingredientList);
    assert.deepEqual(
      seenSteps.map((s) => s.num),
      ["1", "2", "3", "4", "5", "6", "7", "8", "9", "10", "11", "12"]
    );
    assert.deepEqual(
      seenSteps.map((s) => s.text),
      stepList
    );

    const total = result.pages.length;
    result.pages.forEach((page, index) => {
      const numbers = opsOfKind(page.ops, "pageNumber");
      assert.equal(numbers.length, 1);
      assert.equal(textOf(numbers[0]!), `${index + 1}/${total}`);
      const qrs = opsOfKind(page.ops, "qr");
      assert.equal(qrs.length, 1);
      assert.equal(qrs[0]!.size, CARD_QR_SIZE);
      assert.equal(qrs[0]!.partIndex, index + 1);
      assert.equal(qrs[0]!.x, result.pages[0]!.ops.find((op) => op.kind === "qr")!.x);
      assert.equal(qrs[0]!.y, result.pages[0]!.ops.find((op) => op.kind === "qr")!.y);
      const captions = opsOfKind(page.ops, "caption");
      assert.equal(captions.length, 1);
      assert.equal(textOf(captions[0]!), CARD_QR_CAPTION);
      const titles = opsOfKind(page.ops, "title");
      assert.equal(titles.length, 1);
      assert.equal(textOf(titles[0]!), "Test recipe");
      assert.equal(titles[0]!.fontSize, index === 0 ? 64 : 38);
    });
  });

  it("keeps items beside a single QR on the earlier image instead of rebalancing them away", () => {
    const result = layout("four-five", {
      ingredients: [
        {
          title: null,
          items: Array.from({ length: 12 }, (_, i) => `ingredient ${i + 1}`),
        },
      ],
      steps: [
        {
          title: null,
          items: Array.from({ length: 5 }, (_, i) => `step ${i + 1} text`),
          start: 1,
        },
      ],
    });
    assert.equal(result.pages.length, 2);
    const first = result.pages[0]!;
    const second = result.pages[1]!;
    const qr = opsOfKind(first.ops, "qr")[0]!;
    const firstSteps = opsOfKind(first.ops, "step");
    assert.equal(opsOfKind(first.ops, "ingredient").length, 12);
    assert.equal(firstSteps.length, 4, "steps that fit beside the QR stay on the first image");
    assert.ok(
      firstSteps.some((op) => op.y + op.lines.length * op.lineHeight > qr.y),
      "at least one step really sits beside the QR"
    );
    const secondSteps = opsOfKind(second.ops, "step");
    assert.equal(secondSteps.length, 1);
    assert.equal(textOf(secondSteps[0]!), "step 5 text");
    assert.equal(textOf(firstSteps[3]!), "step 4 text");
  });

  it("hides QR codes and gives their space to recipe text, restoring them when off", () => {
    const fixture = {
      ingredients: [
        {
          title: null,
          items: Array.from({ length: 12 }, (_, i) => `ingredient ${i + 1}`),
        },
      ],
      steps: [
        {
          title: null,
          items: Array.from({ length: 5 }, (_, i) => `step ${i + 1} text`),
          start: 1,
        },
      ],
    };
    const withQr = layout("four-five", fixture);
    assert.equal(withQr.pages.length, 2);
    const hidden = layout("four-five", fixture, { hideQr: true });
    assert.equal(
      hidden.pages.length,
      1,
      "hiding QR codes uses the freed space and needs fewer pages"
    );
    assert.equal(hidden.qrPartCount, 0);
    for (const page of hidden.pages) {
      assert.equal(opsOfKind(page.ops, "qr").length, 0);
      assert.equal(opsOfKind(page.ops, "caption").length, 0);
      const innerBottom = page.cardY + page.cardH - 48;
      const bodies = [...opsOfKind(page.ops, "ingredient"), ...opsOfKind(page.ops, "step")];
      assert.equal(bodies.length, 17, "all ingredients and steps stay on the card");
      for (const body of bodies) {
        assert.ok(
          body.y + body.lines.length * body.lineHeight <= innerBottom + 1e-6,
          "text uses the space down to the card padding"
        );
      }
    }

    const restored = layout("four-five", fixture, { hideQr: false });
    assert.equal(restored.pages.length, 2);
    assert.equal(restored.qrPartCount, 2);
    for (const page of restored.pages) {
      assert.equal(opsOfKind(page.ops, "qr").length, 1);
      assert.equal(opsOfKind(page.ops, "caption").length, 1);
    }
  });

  it("keeps a Banana Spelt portrait 9:16 card as one readable image with two QRs", () => {
    const bananaMeasure = (text: string, font: string) => {
      const match = /(\d+(?:\.\d+)?)px/.exec(font);
      const size = match ? Number(match[1]) : 28;
      return text.length * size * 0.48;
    };
    const result = layout(
      "portrait",
      {
        ingredients: [
          {
            title: null,
            items: [
              "3-4 medium ripe bananas, well mashed",
              "130 g spelt flour",
              "130 g oat flour",
              "75.9 g melted butter or coconut oil",
              "125 ml honey or maple syrup (optional )",
              "1 large egg ( 2 small to medium )",
              "6 g baking soda",
              "5 ml vanilla extract",
              "2 g ground cinnamon",
              "3.04 g salt",
              "117-176 g chocolate chips (plus a few extra to press on top)",
            ],
          },
        ],
        steps: [
          {
            title: null,
            start: 1,
            items: [
              "Preheat and Prep: Preheat your oven to 175°C (350°F) and line a 12-cup muffin tin with paper liners or grease it well.",
              "Mix Wet Ingredients: In a large bowl, whisk together the mashed bananas, melted butter (or coconut oil), maple syrup (or honey), egg, and vanilla extract until smooth.",
              "Add Dry Ingredients: Gently stir in the spelt flour, oat flour, baking soda, cinnamon, and salt just until combined (do not overmix).",
              "Fold in Choc Chips: Gently fold in the chocolate chips.",
              "Bake: Divide the batter evenly among the 12 muffin cups. Sprinkle a few extra chocolate chips on top of each muffin. Bake for 18–22 minutes, or until a toothpick inserted into the center comes out clean.",
              "Cool: Let them cool in the tin for about 5 minutes before transferring them to a wire rack to cool completely.",
            ],
          },
        ],
      },
      {
        title: "Banana Spelt & Oat Choc Chip Muffins",
        qrParts: 2,
        measureText: bananaMeasure,
      }
    );
    assert.equal(result.pages.length, 1, "Banana portrait still fits one image");
    assert.equal(result.qrPartCount, 2);
    const page = result.pages[0]!;
    const qrs = opsOfKind(page.ops, "qr").sort((a, b) => a.x - b.x);
    assert.equal(qrs.length, 2);
    assert.deepEqual(
      qrs.map((qr) => qr.partIndex),
      [1, 2]
    );
    const bodies = [...opsOfKind(page.ops, "ingredient"), ...opsOfKind(page.ops, "step")];
    assert.equal(bodies.length, 17, "all 11 ingredients and 6 steps stay whole");
    for (const body of bodies) {
      assert.ok(
        body.fontSize >= CARD_BODY_SIZE * CARD_BODY_MIN_FACTOR - 1e-6 &&
          body.fontSize <= CARD_BODY_SIZE + 1e-6,
        "body text stays at or above the 0.8 readable floor"
      );
      const bottom = body.y + body.lines.length * body.lineHeight;
      assert.ok(bottom <= qrs[0]!.y - 8 + 1e-6, "2-QR text stays above the footer");
    }
  });

  it("never leaves the last image with only a heading", () => {
    for (const size of ["portrait", "square", "four-five"] as const) {
      const result = layout(size, {
        ingredients: [
          { title: "Dry ingredients", items: Array.from({ length: 9 }, (_, i) => `dry ${i + 1}`) },
          { title: "Wet ingredients", items: Array.from({ length: 7 }, (_, i) => `wet ${i + 1}`) },
        ],
        steps: [
          {
            title: "Make the batter",
            items: Array.from({ length: 8 }, (_, i) => `mix ${i + 1}`),
            start: 1,
          },
          { title: "Bake", items: Array.from({ length: 5 }, (_, i) => `bake ${i + 1}`), start: 9 },
        ],
      });
      const last = result.pages[result.pages.length - 1]!;
      const bodies = [...opsOfKind(last.ops, "ingredient"), ...opsOfKind(last.ops, "step")];
      const headings = [...opsOfKind(last.ops, "section"), ...opsOfKind(last.ops, "subsection")];
      assert.ok(bodies.length >= 1, `${size}: last image has body content`);
      for (const heading of headings) {
        assert.ok(
          bodies.some((body) => body.y > heading.y),
          `${size}: last image never holds only a heading`
        );
      }
      const content = [
        ...opsOfKind(last.ops, "section"),
        ...opsOfKind(last.ops, "subsection"),
        ...opsOfKind(last.ops, "ingredient"),
        ...opsOfKind(last.ops, "step"),
      ].sort((a, b) => a.y - b.y);
      const tail = content[content.length - 1]!;
      assert.ok(
        tail.kind === "ingredient" || tail.kind === "step",
        `${size}: last image ends with an item, not a heading`
      );
    }
  });

  it("keeps the 3-row heading rule beside a single QR", () => {
    const result = layout("four-five", {
      ingredients: [
        {
          title: "Dry",
          items: Array.from({ length: 4 }, (_, i) => `item ${i + 1}`),
        },
      ],
      steps: [
        {
          title: "Bake",
          items: Array.from({ length: 2 }, (_, i) => `step ${i + 1}`),
          start: 1,
        },
      ],
    });
    assert.equal(result.pages.length, 1);
    const page = result.pages[0]!;
    const qr = opsOfKind(page.ops, "qr")[0]!;
    const subsection = opsOfKind(page.ops, "subsection");
    const bake = subsection.find((op) => textOf(op) === "Bake");
    assert.ok(bake, "subsection heading present");
    assert.ok(bake.y >= qr.y, "heading sits beside the QR");
    const headingBottom = bake.y + bake.lines.length * bake.lineHeight;
    const usableBottom = page.cardY + page.cardH - 48 - CARD_QR_CAPTION_LINE - 12;
    assert.ok(
      usableBottom - headingBottom >= CARD_HEADING_KEEP_ROWS * CARD_BODY_LINE - 1e-6,
      "heading keeps 3 body rows beside the QR"
    );
    const step = opsOfKind(page.ops, "step")[0]!;
    assert.ok(step.y >= headingBottom, "the first step follows its heading");
    assert.ok(
      step.textX + measureText(step.lines.join(" "), bodyFontForTest(step)) <= qr.x + 1e-6,
      "the side-flow item fits in the column left of the QR"
    );
  });

  it("never splits or duplicates an item across images", () => {
    for (const size of ["portrait", "square", "four-five"] as const) {
      const ingredientItems = Array.from({ length: 26 }, (_, i) => `ingredient ${i + 1}`);
      const stepItems = Array.from({ length: 10 }, (_, i) => `step ${i + 1}`);
      const result = layout(size, {
        ingredients: [{ title: null, items: ingredientItems }],
        steps: [{ title: null, items: stepItems, start: 1 }],
      });
      const seenIngredients = result.pages.flatMap((page) =>
        opsOfKind(page.ops, "ingredient").map(textOf)
      );
      const seenSteps = result.pages.flatMap((page) =>
        opsOfKind(page.ops, "step").map((op) => `${op.numText}:${textOf(op)}`)
      );
      assert.deepEqual(seenIngredients, ingredientItems, `${size}: ingredients whole once each`);
      assert.deepEqual(
        seenSteps,
        stepItems.map((text, i) => `${i + 1}:${text}`),
        `${size}: steps whole once each`
      );
    }
  });

  it("repeats continued section and group headings, and keeps Ingredients/Steps sensible", () => {
    const result = layout("square", {
      ingredients: [
        { title: "Marinade", items: Array.from({ length: 14 }, (_, i) => `marinade ${i + 1}`) },
        { title: "Sauce", items: ["sauce 1", "sauce 2", "sauce 3", "sauce 4"] },
      ],
      steps: [
        {
          title: "Cook",
          items: Array.from({ length: 10 }, (_, i) => `cook ${i + 1}`),
          start: 1,
        },
        { title: "Serve", items: ["serve 1", "serve 2"], start: 20 },
      ],
    });
    assert.ok(result.pages.length > 2);
    const allTexts = result.pages.flatMap((page) =>
      page.ops
        .filter(
          (
            op
          ): op is Extract<
            (typeof page.ops)[number],
            { kind: "section" | "subsection" | "ingredient" | "step" | "caption" | "pageNumber" }
          > =>
            op.kind === "section" ||
            op.kind === "subsection" ||
            op.kind === "ingredient" ||
            op.kind === "step" ||
            op.kind === "caption" ||
            op.kind === "pageNumber"
        )
        .map((op) => textOf(op))
    );
    assert.ok(allTexts.includes("Ingredients (continued)"));
    assert.ok(allTexts.includes("Marinade (continued)"));
    assert.ok(allTexts.includes("Steps"));
    assert.ok(allTexts.includes("Cook (continued)"));
    assert.ok(allTexts.includes("Sauce"));
    assert.ok(allTexts.includes("Serve"));

    for (const page of result.pages) {
      const hasIngredients = opsOfKind(page.ops, "ingredient").length > 0;
      const hasSteps = opsOfKind(page.ops, "step").length > 0;
      const sections = opsOfKind(page.ops, "section").map(textOf);
      if (hasIngredients) {
        assert.ok(
          sections.some((s) => s === "Ingredients" || s === "Ingredients (continued)"),
          "ingredient page shows an Ingredients label"
        );
      }
      if (hasSteps) {
        assert.ok(
          sections.some((s) => s === "Steps" || s === "Steps (continued)"),
          "step page shows a Steps label"
        );
      }
      if (!hasIngredients) assert.ok(!sections.some((s) => s.startsWith("Ingredients")));
      if (!hasSteps) assert.ok(!sections.some((s) => s.startsWith("Steps")));

      // A heading is never left alone at the bottom of an image.
      const content = page.ops.filter(
        (op) =>
          op.kind === "section" ||
          op.kind === "subsection" ||
          op.kind === "ingredient" ||
          op.kind === "step"
      );
      if (content.length) {
        const last = content[content.length - 1]!;
        assert.notEqual(last.kind, "section");
        assert.notEqual(last.kind, "subsection");
      }
    }
  });

  it("keeps a single-image export unnumbered with no repeated header", () => {
    const result = layout("portrait", {
      ingredients: [ingredients(null, 2, "item")],
      steps: [steps(null, 2, 1, "short")],
    });
    assert.equal(result.pages.length, 1);
    assert.equal(opsOfKind(result.pages[0]!.ops, "pageNumber").length, 0);
    assert.equal(opsOfKind(result.pages[0]!.ops, "qr").length, 1);
    assert.equal(opsOfKind(result.pages[0]!.ops, "title")[0]!.fontSize, 64);
    const titles = opsOfKind(result.pages[0]!.ops, "title");
    assert.equal(titles.length, 1);
  });

  it("fails clearly instead of exporting a partial set when more than 20 images are needed", () => {
    assert.throws(
      () =>
        layout("square", {
          ingredients: [ingredients(null, 320, "item")],
          steps: [],
        }),
      /This recipe is too long for a recipe card set: it needs \d+ images at readable text sizes, but a set can hold at most 20 images\./
    );
  });

  it("places two QR codes side by side on one image when the text fits", () => {
    const result = layout(
      "portrait",
      {
        ingredients: [ingredients(null, 2, "item")],
        steps: [steps(null, 2, 1, "short")],
      },
      { qrParts: 2 }
    );
    assert.equal(result.pages.length, 1);
    assert.equal(result.qrPartCount, 2);
    const page = result.pages[0]!;
    const qrs = opsOfKind(page.ops, "qr").sort((a, b) => a.x - b.x);
    assert.equal(qrs.length, 2);
    assert.deepEqual(
      qrs.map((qr) => qr.partIndex),
      [1, 2]
    );
    for (const qr of qrs) {
      assert.equal(qr.size, CARD_QR_SIZE);
      assert.equal(qr.y, qrs[0]!.y);
    }
    const rightEdge = page.cardX + page.cardW - 52;
    assert.equal(qrs[1]!.x + CARD_QR_SIZE, rightEdge);
    const gap = qrs[1]!.x - (qrs[0]!.x + CARD_QR_SIZE);
    assert.ok(gap >= 36, `QR gap ${gap} is at least 36 px`);
    const captions = opsOfKind(page.ops, "caption");
    assert.equal(captions.length, 1);
    assert.equal(textOf(captions[0]!), CARD_QR_CAPTION);
    assert.equal(captions[0]!.x, qrs[1]!.x - gap / 2);
    assert.equal(opsOfKind(page.ops, "pageNumber").length, 0);
    const blocks = [
      ...opsOfKind(page.ops, "section"),
      ...opsOfKind(page.ops, "subsection"),
      ...opsOfKind(page.ops, "ingredient"),
      ...opsOfKind(page.ops, "step"),
    ];
    for (const block of blocks) {
      const bottom = block.y + block.lines.length * block.lineHeight;
      assert.ok(bottom <= qrs[0]!.y - 8 + 1e-6, "text stays above the 2-QR footer");
      for (const qr of qrs) {
        const right =
          block.kind === "step"
            ? block.x +
              CARD_STEP_NUM_COL +
              Math.max(...block.lines.map((l) => measureText(l, bodyFontForTest(block))))
            : block.x + Math.max(...block.lines.map((l) => measureText(l, bodyFontForTest(block))));
        const overlaps =
          block.x < qr.x + qr.size && right > qr.x && block.y < qr.y + qr.size && bottom > qr.y;
        assert.equal(overlaps, false, "text never overlaps either QR");
      }
    }
  });

  it("lets a single-QR image flow text beside the QR and falls back from a colliding 2-QR footer", () => {
    const fixture = {
      ingredients: [ingredients(null, 29, "item")],
      steps: [],
    };
    const single = layout("portrait", fixture, { qrParts: 1 });
    assert.equal(single.pages.length, 1);
    const page = single.pages[0]!;
    const qr = opsOfKind(page.ops, "qr")[0]!;
    const bodies = opsOfKind(page.ops, "ingredient");
    assert.equal(bodies.length, 29);
    assert.ok(
      bodies.some((op) => op.y + op.lines.length * op.lineHeight > qr.y),
      "single-QR last page uses the space beside the QR"
    );
    for (const op of bodies) {
      const bottom = op.y + op.lines.length * op.lineHeight;
      assert.ok(bottom <= page.cardY + page.cardH - 48 - CARD_QR_CAPTION_LINE - 12 + 1e-6);
    }
    const two = layout("portrait", fixture, { qrParts: 2 });
    assert.equal(two.pages.length, 2);
    assert.equal(two.qrPartCount, 2);
    assert.equal(
      opsOfKind(two.pages[0]!.ops, "ingredient").length,
      29,
      "text stays on the earlier image beside the QR"
    );
    assert.equal(
      opsOfKind(two.pages[1]!.ops, "ingredient").length,
      0,
      "an extra QR image never pulls text that fits earlier"
    );
    for (const [index, pagePlan] of two.pages.entries()) {
      const qrs = opsOfKind(pagePlan.ops, "qr");
      assert.equal(qrs.length, 1);
      assert.equal(qrs[0]!.partIndex, index + 1);
      assert.equal(textOf(opsOfKind(pagePlan.ops, "pageNumber")[0]!), `${index + 1}/2`);
    }
    const allIngredients = two.pages.flatMap((p) => opsOfKind(p.ops, "ingredient").map(textOf));
    assert.deepEqual(allIngredients, fixture.ingredients[0]!.items);
  });

  it("distributes 3+ QR parts across fewer text pages without losing parts", () => {
    const fixture = {
      ingredients: [
        { title: "Dry", items: Array.from({ length: 4 }, (_, i) => `dry ${i + 1}`) },
        { title: "Wet", items: Array.from({ length: 4 }, (_, i) => `wet ${i + 1}`) },
      ],
      steps: [
        { title: "Mix", items: Array.from({ length: 4 }, (_, i) => `mix ${i + 1}`), start: 1 },
        { title: "Bake", items: Array.from({ length: 4 }, (_, i) => `bake ${i + 1}`), start: 5 },
      ],
    };
    const result = layout("portrait", fixture, { qrParts: 5 });
    const textPages = layout("portrait", fixture, { qrParts: 1 }).pages.length;
    assert.ok(result.pages.length >= textPages, "never fewer pages than the text needs");
    assert.equal(result.pages.length, 3, "five parts need three images at two per image");
    assert.equal(result.qrPartCount, 5);
    const parts: number[] = [];
    const seenIngredients: string[] = [];
    const seenSteps: string[] = [];
    for (const page of result.pages) {
      const qrs = opsOfKind(page.ops, "qr");
      assert.ok(qrs.length >= 1 && qrs.length <= 2, "at most two QR codes per row");
      for (const qr of qrs) {
        parts.push(qr.partIndex);
        assert.equal(qr.size, CARD_QR_SIZE);
      }
      seenIngredients.push(...opsOfKind(page.ops, "ingredient").map(textOf));
      seenSteps.push(...opsOfKind(page.ops, "step").map((op) => `${op.numText}:${textOf(op)}`));
    }
    assert.deepEqual(
      parts.sort((a, b) => a - b),
      [1, 2, 3, 4, 5]
    );
    assert.deepEqual(seenIngredients, [
      ...fixture.ingredients[0]!.items,
      ...fixture.ingredients[1]!.items,
    ]);
    assert.deepEqual(
      seenSteps,
      [...fixture.steps[0]!.items, ...fixture.steps[1]!.items].map((text, i) => `${i + 1}:${text}`)
    );
    assert.equal(
      opsOfKind(result.pages[0]!.ops, "ingredient").length +
        opsOfKind(result.pages[0]!.ops, "step").length,
      16,
      "all text fills the first image instead of moving to extra QR images"
    );
    for (const page of result.pages.slice(1)) {
      assert.equal(
        opsOfKind(page.ops, "ingredient").length + opsOfKind(page.ops, "step").length,
        0,
        "trailing QR-only image adds no moved text"
      );
      assert.equal(opsOfKind(page.ops, "qr").length, 2, "extra QR image holds two codes");
    }

    const three = layout("portrait", fixture, { qrParts: 3 });
    assert.equal(three.pages.length, Math.ceil(3 / 2), "3 parts need 2 pages max 2 per row");
    const threeParts = three.pages.flatMap((p) => opsOfKind(p.ops, "qr").map((q) => q.partIndex));
    assert.deepEqual(
      threeParts.sort((a, b) => a - b),
      [1, 2, 3]
    );
    assert.ok(three.pages.some((p) => opsOfKind(p.ops, "qr").length === 2));
    assert.ok(three.pages.some((p) => opsOfKind(p.ops, "qr").length === 1));
    assert.deepEqual(
      three.pages.flatMap((p) => opsOfKind(p.ops, "ingredient").map(textOf)),
      [...fixture.ingredients[0]!.items, ...fixture.ingredients[1]!.items]
    );
    assert.deepEqual(
      three.pages.flatMap((p) =>
        opsOfKind(p.ops, "step").map((op) => `${op.numText}:${textOf(op)}`)
      ),
      [...fixture.steps[0]!.items, ...fixture.steps[1]!.items].map((text, i) => `${i + 1}:${text}`)
    );
  });

  it("shrinks only a single oversized step as a last resort and keeps it whole", () => {
    const longStep = Array.from({ length: 400 }, () => "word").join(" ");
    const result = layout("portrait", {
      ingredients: [ingredients(null, 1, "item")],
      steps: [{ title: null, items: ["short step", longStep], start: 1 }],
    });
    assert.deepEqual(result.shrunkStepNumbers, [2]);
    const stepOps = result.pages.flatMap((page) => opsOfKind(page.ops, "step"));
    assert.equal(stepOps.length, 2);
    assert.equal(stepOps[0]!.fontSize, 28);
    assert.ok(stepOps[1]!.fontSize < 28);
    assert.ok(stepOps[1]!.fontSize >= CARD_BODY_MIN_FACTOR * CARD_BODY_SIZE - 1e-6);
    assert.equal(stepOps[1]!.lines.join(" "), longStep);
  });

  it("moves a whole step to the next image when it does not fit the remaining space", () => {
    const longStep = Array.from({ length: 100 }, () => "word").join(" ");
    const result = layout("square", {
      ingredients: [ingredients(null, 1, "flour")],
      steps: [{ title: null, items: ["short", longStep], start: 1 }],
    });
    assert.equal(result.pages.length, 2);
    const firstPageSteps = opsOfKind(result.pages[0]!.ops, "step").map(textOf);
    assert.deepEqual(firstPageSteps, ["short"]);
    const secondPageSteps = opsOfKind(result.pages[1]!.ops, "step");
    assert.equal(secondPageSteps.length, 1);
    assert.equal(secondPageSteps[0]!.lines.join(" "), longStep);
  });

  it("never splits a very long step at any of the three sizes", () => {
    const longStep = Array.from({ length: 120 }, () => "word").join(" ");
    for (const size of ["portrait", "square", "four-five"] as const) {
      const result = layout(size, {
        ingredients: [ingredients(null, 1, "flour")],
        steps: [{ title: null, items: ["short", longStep], start: 1 }],
      });
      const stepOps = result.pages.flatMap((page) => opsOfKind(page.ops, "step"));
      const longOps = stepOps.filter((op) => textOf(op) === longStep);
      assert.equal(longOps.length, 1, `${size}: long step appears whole once`);
      assert.equal(longOps[0]!.lines.join(" "), longStep, `${size}: all words kept`);
      assert.ok(
        longOps[0]!.fontSize >= CARD_BODY_SIZE * CARD_BODY_MIN_FACTOR - 1e-6,
        `${size}: readable size`
      );
      assert.ok(longOps[0]!.fontSize <= CARD_BODY_SIZE + 1e-6, `${size}: never enlarged`);
    }
  });

  it("shrinks an oversized step only within the readable floor and fails clearly past it", () => {
    const fitsAtFloor = Array.from({ length: 190 }, () => "word").join(" ");
    const result = layout("square", {
      ingredients: [],
      steps: [{ title: null, items: [fitsAtFloor], start: 1 }],
    });
    assert.deepEqual(result.shrunkStepNumbers, [1]);
    const step = opsOfKind(result.pages[0]!.ops, "step")[0]!;
    assert.ok(
      Math.abs(step.fontSize - CARD_BODY_SIZE * CARD_BODY_MIN_FACTOR) < 1e-6,
      "uses the readable minimum, not below"
    );
    assert.equal(step.lines.join(" "), fitsAtFloor);

    const tooLong = Array.from({ length: 220 }, () => "word").join(" ");
    assert.throws(
      () =>
        layout("square", {
          ingredients: [],
          steps: [{ title: null, items: ["first step", tooLong], start: 1 }],
        }),
      /Step 2 is too long to fit on one recipe card image\./
    );
  });

  it("applies the readable minimum to an oversized ingredient and fails clearly", () => {
    const tooLong = Array.from({ length: 4000 }, () => "word").join(" ");
    assert.throws(
      () =>
        layout("square", {
          ingredients: [{ title: null, items: [tooLong] }],
          steps: [],
        }),
      /An ingredient is too long to fit on one recipe card image\./
    );
  });

  it("never leaves a heading in the bottom keep rows or alone at a page end", () => {
    for (const size of ["portrait", "square", "four-five"] as const) {
      const result = layout(size, {
        ingredients: [
          { title: "Dry", items: Array.from({ length: 8 }, (_, i) => `dry ${i + 1}`) },
          { title: "Wet", items: Array.from({ length: 8 }, (_, i) => `wet ${i + 1}`) },
        ],
        steps: [
          { title: "Mix", items: Array.from({ length: 8 }, (_, i) => `mix ${i + 1}`), start: 1 },
          { title: "Bake", items: Array.from({ length: 6 }, (_, i) => `bake ${i + 1}`), start: 9 },
        ],
      });
      for (const page of result.pages) {
        const innerBottom = page.cardY + page.cardH - 48;
        const usableBottom = innerBottom - CARD_QR_CAPTION_LINE - 12;
        const content = [
          ...opsOfKind(page.ops, "section"),
          ...opsOfKind(page.ops, "subsection"),
          ...opsOfKind(page.ops, "ingredient"),
          ...opsOfKind(page.ops, "step"),
        ].sort((a, b) => a.y - b.y);
        if (content.length) {
          const last = content[content.length - 1]!;
          assert.ok(last.kind !== "section" && last.kind !== "subsection", "no orphan heading");
        }
        for (const heading of [
          ...opsOfKind(page.ops, "section"),
          ...opsOfKind(page.ops, "subsection"),
        ]) {
          const bottom = heading.y + heading.lines.length * heading.lineHeight;
          assert.ok(
            usableBottom - bottom >= CARD_HEADING_KEEP_ROWS * CARD_BODY_LINE - 1e-6,
            `${size}: heading keeps ${CARD_HEADING_KEEP_ROWS} rows below it`
          );
        }
      }
    }
  });

  it("flows content beside the QR without overlapping the QR or its caption", () => {
    for (const size of ["portrait", "square", "four-five"] as const) {
      const result = layout(size, {
        ingredients: [ingredients(null, 26, "item")],
        steps: [steps(null, 18, 1, "step")],
      });
      for (const page of result.pages) {
        const qr = opsOfKind(page.ops, "qr")[0]!;
        const caption = opsOfKind(page.ops, "caption")[0]!;
        const blocks = [
          ...opsOfKind(page.ops, "section"),
          ...opsOfKind(page.ops, "subsection"),
          ...opsOfKind(page.ops, "ingredient"),
          ...opsOfKind(page.ops, "step"),
        ];
        for (const block of blocks) {
          const maxWidth = block.kind === "step" ? block.textX - block.x + 1 : 0;
          const linesWidth = Math.max(
            ...block.lines.map((line) => measureText(line, bodyFontForTest(block)))
          );
          const x = block.kind === "step" ? block.textX : block.x;
          const left = block.kind === "step" ? block.x : block.x;
          const right = x + Math.max(linesWidth, block.kind === "step" ? maxWidth - 1 : 0);
          const bottom = block.y + block.lines.length * block.lineHeight;
          const overlapsQrRect =
            left < qr.x + qr.size && right > qr.x && block.y < qr.y + qr.size && bottom > qr.y;
          assert.equal(overlapsQrRect, false, `${size}: text does not overlap QR`);
          const captionRight = caption.x + measureText(caption.lines[0]!, "16px") / 2;
          const captionLeft = caption.x - measureText(caption.lines[0]!, "16px") / 2;
          const overlapsCaption =
            left < captionRight &&
            right > captionLeft &&
            block.y < caption.y + caption.lineHeight &&
            bottom > caption.y;
          assert.equal(overlapsCaption, false, `${size}: text does not overlap caption`);
        }
        const body = blocks.filter((op) => op.kind === "ingredient" || op.kind === "step");
        if (result.pages.length > 1) {
          assert.ok(body.length >= 1, `${size}: no empty images in a set`);
        }
      }
    }
  });

  it("puts the cover banner on the first image only", () => {
    const result = layout(
      "square",
      {
        ingredients: [ingredients(null, 20, "item")],
        steps: [steps(null, 4, 1, "short")],
      },
      { hasCoverPhoto: true }
    );
    assert.ok(result.pages.length > 1);
    assert.equal(opsOfKind(result.pages[0]!.ops, "cover").length, 1);
    for (const page of result.pages.slice(1)) {
      assert.equal(opsOfKind(page.ops, "cover").length, 0);
    }
  });
});
