import type { RecipeSection, SectionGroup } from "@ladlelink/types";
import { mergeSections, splitBySection } from "@ladlelink/types";

/** One editable slice of the step list, with the heading it starts under. */
export interface StepGroup {
  title: string | null;
  steps: string[];
  start?: number;
}

/**
 * Split steps at their "steps" section headings so each group gets its own editor.
 * Steps before the first heading form an untitled first group.
 */
export function splitStepsBySection(steps: string[], sections: RecipeSection[] = []): StepGroup[] {
  return splitBySection("steps", steps, sections).map((group) => ({
    title: group.title,
    steps: group.items,
    ...(group.start != null ? { start: group.start } : {}),
  }));
}

/** Merge edited groups back into one step list plus sections with correct `at`. */
export function mergeStepSections(groups: StepGroup[]): {
  steps: string[];
  sections: RecipeSection[];
} {
  const merged = mergeSections<string>(
    "steps",
    groups.map((group): SectionGroup<string> => ({
      title: group.title,
      items: group.steps,
      ...(group.start != null ? { start: group.start } : {}),
    }))
  );
  return { steps: merged.items, sections: merged.sections };
}

/** One editable slice of the ingredient list, with the heading it starts under. */
export function splitIngredientSections<T>(
  ingredients: T[],
  sections: RecipeSection[] = []
): SectionGroup<T>[] {
  return splitBySection("ingredients", ingredients, sections);
}

export function mergeIngredientSections<T>(groups: SectionGroup<T>[]): {
  ingredients: T[];
  sections: RecipeSection[];
} {
  const merged = mergeSections("ingredients", groups);
  return { ingredients: merged.items, sections: merged.sections };
}
