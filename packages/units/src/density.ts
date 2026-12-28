import type { IngredientKind } from "@ladlelink/types";
import { aliasMatchScore } from "./alias-match.js";
import { GENERATED_DENSITY_TABLE } from "./generated/density.generated.js";
import { expandNameVariants } from "./name-variants.js";

export interface DensityEntry {
  key: string;
  aliases: string[];
  densityGPerMl: number;
  kind: IngredientKind;
}

/** Hand-tuned overrides (prefer these aliases / values over generated). */
const HAND_DENSITY_OVERRIDES: DensityEntry[] = [
  { key: "water", aliases: ["water"], densityGPerMl: 1.0, kind: "wet" },
  {
    key: "flour",
    aliases: ["flour", "all-purpose flour", "plain flour", "ap flour", "white flour"],
    densityGPerMl: 0.5208,
    kind: "dry",
  }, // ~125 g / US cup
  {
    key: "bread flour",
    aliases: ["bread flour", "strong flour"],
    densityGPerMl: 0.54,
    kind: "dry",
  },
  { key: "cake flour", aliases: ["cake flour"], densityGPerMl: 0.46, kind: "dry" },
  {
    key: "sugar",
    aliases: ["sugar", "white sugar", "granulated sugar", "caster sugar"],
    densityGPerMl: 0.8333,
    kind: "dry",
  }, // ~200 g / cup
  {
    key: "brown sugar",
    aliases: ["brown sugar", "light brown sugar", "dark brown sugar", "packed brown sugar"],
    densityGPerMl: 0.9167,
    kind: "dry",
  }, // ~220 g packed / cup
  {
    key: "powdered sugar",
    aliases: ["powdered sugar", "icing sugar", "confectioners sugar", "confectioners' sugar"],
    densityGPerMl: 0.5,
    kind: "dry",
  },
  {
    key: "butter",
    aliases: ["butter", "unsalted butter", "salted butter", "softened butter", "melted butter"],
    densityGPerMl: 0.911,
    kind: "dry",
  }, // solid fat: dry/mass defaults (melted butter stays on this row too)
  {
    key: "oil",
    aliases: [
      "oil",
      "vegetable oil",
      "canola oil",
      "rapeseed oil",
      "sunflower oil",
      "neutral oil",
      "cooking oil",
    ],
    densityGPerMl: 0.92,
    kind: "wet",
  },
  {
    key: "olive oil",
    aliases: ["olive oil", "extra-virgin olive oil", "extra virgin olive oil", "evoo"],
    densityGPerMl: 0.91,
    kind: "wet",
  },
  { key: "honey", aliases: ["honey"], densityGPerMl: 1.42, kind: "wet" },
  {
    key: "milk",
    aliases: ["milk", "whole milk", "2% milk", "skim milk", "skimmed milk", "low-fat milk"],
    densityGPerMl: 1.03,
    kind: "wet",
  },
  {
    key: "cream",
    aliases: ["cream", "heavy cream", "whipping cream", "heavy whipping cream", "double cream"],
    densityGPerMl: 0.994,
    kind: "wet",
  },
  {
    key: "table salt",
    aliases: ["table salt", "salt", "fine salt", "iodized salt"],
    densityGPerMl: 1.217,
    kind: "dry",
  },
  {
    key: "sea salt",
    aliases: ["sea salt", "fine sea salt", "flaky sea salt", "flaky salt"],
    densityGPerMl: 1.1,
    kind: "dry",
  },
  {
    key: "kosher salt",
    aliases: ["kosher salt"],
    densityGPerMl: 0.72,
    kind: "dry",
  },
  {
    // Must beat generated "peppers" (bell pepper) — "black pepper" pluralizes to "black peppers".
    key: "black pepper",
    aliases: [
      "black pepper",
      "freshly ground black pepper",
      "ground black pepper",
      "freshly cracked black pepper",
      "peppercorn",
      "peppercorns",
    ],
    densityGPerMl: 0.48,
    kind: "dry",
  },
  {
    key: "ginger",
    aliases: ["ginger", "fresh ginger", "ginger root"],
    densityGPerMl: 1.0,
    kind: "other",
  },
  {
    key: "vanilla extract",
    aliases: ["vanilla extract", "pure vanilla extract", "vanilla essence"],
    densityGPerMl: 0.88,
    kind: "wet",
  },
  {
    key: "whole wheat flour",
    aliases: ["whole wheat flour", "wholemeal flour", "whole-wheat flour"],
    densityGPerMl: 0.5,
    kind: "dry",
  },
  {
    key: "cornstarch",
    aliases: ["cornstarch", "corn starch", "cornflour"],
    densityGPerMl: 0.54,
    kind: "dry",
  },
  {
    key: "cocoa",
    aliases: [
      "cocoa",
      "cocoa powder",
      "unsweetened cocoa",
      "unsweetened cocoa powder",
      "cacao",
      "cacao powder",
      "drinking chocolate",
      "hot chocolate powder",
      "chocolate powder",
      "milo",
    ],
    densityGPerMl: 0.41,
    kind: "dry",
  },
  {
    key: "baking soda",
    aliases: ["baking soda", "bicarbonate of soda", "bicarb", "bicarb soda", "sodium bicarbonate"],
    densityGPerMl: 1.2, // ~6 g / tsp
    kind: "dry",
  },
  {
    key: "baking powder",
    aliases: ["baking powder"],
    densityGPerMl: 0.8, // ~4 g / tsp
    kind: "dry",
  },
  {
    key: "breadcrumbs",
    aliases: ["breadcrumbs", "bread crumbs", "panko", "panko breadcrumbs"],
    densityGPerMl: 0.45,
    kind: "dry",
  },
  {
    key: "fennel",
    aliases: ["fennel", "fennel bulb", "fennel bulbs"],
    densityGPerMl: 0.59,
    kind: "other",
  },
  {
    key: "dill",
    aliases: ["dill", "fresh dill", "dill weed"],
    densityGPerMl: 0.1,
    kind: "other",
  },
  {
    key: "mint",
    aliases: ["mint", "fresh mint", "spearmint", "peppermint"],
    densityGPerMl: 0.1,
    kind: "other",
  },
  {
    key: "puffed rice cereal",
    aliases: [
      "puffed rice cereal",
      "puffed rice",
      "rice bubbles",
      "rice bubble cereal",
      "rice krispies",
      "rice krispie",
      "rice krispies cereal",
    ],
    densityGPerMl: 0.12,
    kind: "dry",
  }, // ~30 g per Australian cup
  {
    key: "cornflakes",
    aliases: ["cornflakes", "corn flakes", "cornflake cereal", "corn flakes cereal"],
    densityGPerMl: 0.12,
    kind: "dry",
  }, // ~30 g per Australian cup
  {
    key: "rice",
    aliases: ["rice", "white rice", "uncooked rice"],
    densityGPerMl: 0.7708,
    kind: "dry",
  },
  { key: "oats", aliases: ["oats", "rolled oats", "oatmeal"], densityGPerMl: 0.3375, kind: "dry" },
  {
    key: "herb",
    aliases: ["herb", "herbs", "tarragon", "fresh tarragon", "dried tarragon"],
    densityGPerMl: 0.25,
    kind: "dry",
  },
  /**
   * Catch-all for dried herbs & ground spices (~1 g/tsp leafy herbs).
   * Fresh soft herbs (basil, parsley, cilantro) stay on their own rows.
   */
  {
    // Ground/powdered spices are denser than leafy herbs (~2 g per tsp). Same
    // conversion key "spice" so inferred keys and labels stay unchanged.
    key: "spice",
    aliases: [
      "ground spice",
      "ground spices",
      "paprika",
      "smoked paprika",
      "cumin",
      "ground cumin",
      "garlic powder",
      "onion powder",
      "chili powder",
      "chilli powder",
      "cayenne",
      "cayenne pepper",
      "cinnamon",
      "ground cinnamon",
      "turmeric",
      "ground turmeric",
      "nutmeg",
      "ground nutmeg",
      "allspice",
      "ground allspice",
      "cardamom",
      "ground cardamom",
      "cloves",
      "ground cloves",
      "five spice",
      "five-spice",
      "chinese five spice",
      "mixed spice",
      "curry powder",
      "garam masala",
      "garam masala powder",
      "ground ginger",
      "ginger powder",
      "coriander powder",
      "ground coriander",
      "dhania powder",
      "white pepper",
      "ground white pepper",
      "mace",
      "ground mace",
      "mustard powder",
      "celery seeds",
      "caraway seeds",
      "anise seeds",
      "star anise",
      "ground star anise",
      "fennel seeds",
    ],
    densityGPerMl: 0.4,
    kind: "dry",
  },
  {
    key: "spice",
    aliases: [
      "spice",
      "spices",
      "dried spice",
      "dried spices",
      "dried herb",
      "dried herbs",
      "seasoning",
      "seasonings",
      "oregano",
      "dried oregano",
      "thyme",
      "dried thyme",
      "rosemary",
      "dried rosemary",
      "sage",
      "dried sage",
      "marjoram",
      "italian seasoning",
      "herbes de provence",
      "chili flakes",
      "chilli flakes",
      "red pepper flakes",
      "crushed red pepper",
      "bay leaf",
      "bay leaves",
      "dried bay leaf",
      "coriander seeds",
    ],
    densityGPerMl: 0.25,
    kind: "dry",
  },
];

/**
 * Extra aliases for generated (or hand) density rows so Measure as… synonyms
 * resolve (aubergine → eggplant, prawn → shrimp, etc.).
 */
const EXTRA_DENSITY_ALIASES: Record<string, string[]> = {
  chocolate_chips: [
    "melting chocolate",
    "chocolate melts",
    "chocolate melt",
    "chocolate wafers",
    "chocolate wafer",
    "melting chocolate wafers",
    "melting chocolate wafer",
    "chocolate buttons",
    "chocolate button",
    "chopped chocolate",
    "grated chocolate",
    "dark chocolate",
    "milk chocolate",
    "white chocolate",
    "semi-sweet chocolate",
    "semisweet chocolate",
    "semi sweet chocolate",
    "chocolate chunks",
    "chocolate chunk",
    "choc chips",
  ],
  eggplant: ["aubergine", "aubergines"],
  zucchini: ["courgette", "courgettes"],
  beets: ["beet", "beetroot", "beetroots"],
  cabbage: ["bok choy", "bok choys", "bokchoy", "pak choi"],
  peppers: [
    "capsicum",
    "capsicums",
    "chile",
    "chiles",
    "chilli",
    "chillies",
    "jalapeno",
    "jalapenos",
    "habanero",
    "habaneros",
    "serrano",
    "serranos",
  ],
  celery: ["celeriac", "celery root"],
  corn: ["cob", "corn cob"],
  water_chesnut: ["water chestnut", "water chestnuts"],
  honeydew_melon: ["honeydew", "honeydews"],
  kiwi_fruit: ["kiwi", "kiwis", "kiwifruit"],
  shrimp: ["prawn", "prawns"],
  onions: ["scallion", "scallions", "shallot", "shallots"],
  green_peas: ["snap pea", "snap peas", "snow pea", "snow peas"],
  sweet_potato: ["yam", "yams"],
  cheese: ["parmesan", "parmesan cheese", "parm"],
  "vanilla extract": ["vanilla"],
  cilantro: ["coriander", "fresh coriander"],
};

const overrideKeys = new Set(HAND_DENSITY_OVERRIDES.map((e) => e.key));

function withExtraAliases(entries: DensityEntry[]): DensityEntry[] {
  return entries.map((entry) => {
    const extra = EXTRA_DENSITY_ALIASES[entry.key];
    if (!extra?.length) return entry;
    return { ...entry, aliases: [...new Set([...entry.aliases, ...extra])] };
  });
}

/** Approximate bulk densities for recipe ingredients (g/ml). Hand overrides + USDA FNDDS mined. */
export const DENSITY_TABLE: DensityEntry[] = withExtraAliases([
  ...HAND_DENSITY_OVERRIDES,
  ...GENERATED_DENSITY_TABLE.filter((e) => !overrideKeys.has(e.key)),
]);

/** Ground spice blends (~2 g per tsp) that the table has no named row for. */
const GROUND_SPICE_CATCH_ALL: DensityEntry = {
  key: "spice",
  aliases: [],
  densityGPerMl: 0.4,
  kind: "dry",
};

const SPICE_POWDER_WORD =
  /\b(?:masala|spice|spices|seasoning|curry|paprika|cumin|coriander|chilli|chili|cayenne|pepper|turmeric|cinnamon|nutmeg|cardamom|cloves?|allspice|ginger|garlic|onion|mustard|celery|fennel|fenugreek|sumac|za'?atar|harissa|saffron|mace|anise|star\s+anise|asafoetida|hing|tandoori|biryani|ras\s+el\s+hanout|baharat|panch\s+phoron|taco|fajita|cajun|jerk|barbecue|bbq|ranch|poultry|herbs?|oregano|thyme|rosemary|sage|marjoram|bay|dill|mint|parsley|basil|tarragon|kitchen\s+king|old\s+bay|lemon\s+pepper|chaat)\b/i;

/** Name clearly reads as a ground spice or spice blend (not cocoa, baking powder, etc.). */
function isGroundSpiceBlendName(name: string): boolean {
  if (/\b(?:masala|spice\s+(?:blend|mix)|seasoning|curry\s+powder)\b/i.test(name)) return true;
  if (/\bground\b/i.test(name)) return true;
  return /\bpowder\b/i.test(name) && SPICE_POWDER_WORD.test(name);
}

function normalizeName(name: string): string {
  return name
    .toLowerCase()
    .replace(/\(.*?\)/g, "")
    .replace(/,/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** WAN-51: lookup results cached by the raw name; the density table never changes at runtime. */
const lookupCache = new Map<string, DensityEntry | null>();

/** Normalised match targets per table entry, computed once. */
let normalisedTargets: string[][] | null = null;

function targetsFor(index: number): string[] {
  if (!normalisedTargets) {
    normalisedTargets = DENSITY_TABLE.map((item) =>
      [item.key.replace(/_/g, " "), ...item.aliases].map((alias) => normalizeName(alias))
    );
  }
  return normalisedTargets[index]!;
}

export function lookupDensity(name: string): DensityEntry | null {
  const cached = lookupCache.get(name);
  if (cached !== undefined) return cached;
  const result = lookupDensityUncached(name);
  if (lookupCache.size >= 5000) lookupCache.clear();
  lookupCache.set(name, result);
  return result;
}

function lookupDensityUncached(name: string): DensityEntry | null {
  const n = normalizeName(name);
  if (!n) return null;

  const variants = expandNameVariants(n);
  let best: DensityEntry | null = null;
  let bestScore = 0;
  for (let index = 0; index < DENSITY_TABLE.length; index++) {
    const entry = DENSITY_TABLE[index]!;
    const targets = targetsFor(index);
    for (const variant of variants) {
      for (const alias of targets) {
        const score = aliasMatchScore(variant, alias);
        if (score > bestScore) {
          best = entry;
          bestScore = score;
        }
      }
    }
  }
  if (!best && isGroundSpiceBlendName(n)) return GROUND_SPICE_CATCH_ALL;
  return best;
}

export function resolveDensity(
  name: string,
  override?: number
): { densityGPerMl: number; kind: IngredientKind; fromTable: boolean } | null {
  if (override != null && Number.isFinite(override) && override > 0) {
    const entry = lookupDensity(name);
    return {
      densityGPerMl: override,
      kind: entry?.kind ?? "other",
      fromTable: false,
    };
  }
  const entry = lookupDensity(name);
  if (!entry) return null;
  return {
    densityGPerMl: entry.densityGPerMl,
    kind: entry.kind,
    fromTable: true,
  };
}
