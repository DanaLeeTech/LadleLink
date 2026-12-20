export type SectionKind = "ingredients" | "steps";

/** A heading row ("For the icing") that appears before a list row. */
export interface RecipeSection {
  kind: SectionKind;
  /** Index in that list of the row the heading appears before. */
  at: number;
  title: string;
  /** Method only: first step number shown for this section (positive integer). */
  start?: number;
}

/** One editable slice of an ingredient or step list, with the heading it starts under. */
export interface SectionGroup<T = unknown> {
  title: string | null;
  items: T[];
  /** Method only: stored first step number for this section. */
  start?: number;
}

export const SECTION_TITLE_ERRORS: Record<SectionKind, string> = {
  ingredients: "Give each ingredient section a title when there is more than one.",
  steps: "Give each method section a title when there is more than one.",
};

export interface SectionTitleError {
  kind: SectionKind;
  /** Index of the untitled group (empty groups are ignored). */
  index: number;
  message: string;
}

function isSectionKind(value: unknown): value is SectionKind {
  return value === "ingredients" || value === "steps";
}

function countFor(count: number): number {
  return Number.isFinite(count) && count > 0 ? Math.floor(count) : 0;
}

function dummyItems(count: number): null[] {
  return Array.from({ length: countFor(count) }, () => null);
}

/**
 * Clean up stored/imported sections for lists of the given lengths: keep valid
 * kinds and indexes, drop headings past the end, trim titles, sort by position and
 * merge duplicate headings at the same position (keeping the first). Invalid rows
 * are dropped, never thrown on.
 */
function validStepStart(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : undefined;
}

export function normaliseSections(
  sections: unknown,
  ingredientCount: number,
  stepCount: number
): RecipeSection[] {
  if (!Array.isArray(sections)) return [];
  const limits: Record<SectionKind, number> = {
    ingredients: countFor(ingredientCount),
    steps: countFor(stepCount),
  };
  const seen = new Set<string>();
  const byKind: Record<SectionKind, RecipeSection[]> = { ingredients: [], steps: [] };
  for (const raw of sections) {
    if (!raw || typeof raw !== "object") continue;
    const value = raw as Record<string, unknown>;
    if (!isSectionKind(value.kind)) continue;
    const kind = value.kind;
    if (typeof value.at !== "number" || !Number.isInteger(value.at) || value.at < 0) continue;
    if (value.at >= limits[kind]) continue;
    if (typeof value.title !== "string") continue;
    const key = `${kind}:${value.at}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const section: RecipeSection = { kind, at: value.at, title: value.title.trim() };
    if (kind === "steps") {
      const start = validStepStart(value.start);
      if (start != null) section.start = start;
    }
    byKind[kind].push(section);
  }
  byKind.ingredients.sort((a, b) => a.at - b.at);
  byKind.steps.sort((a, b) => a.at - b.at);
  return [...byKind.ingredients, ...byKind.steps];
}

/**
 * Split a list at its section headings of one kind. Items before the first heading
 * form an untitled leading group; a heading past the end is dropped.
 */
export function splitBySection<T>(
  kind: SectionKind,
  items: T[],
  sections: RecipeSection[] = []
): SectionGroup<T>[] {
  const valid = sections
    .filter(
      (section) =>
        section.kind === kind &&
        Number.isInteger(section.at) &&
        section.at >= 0 &&
        section.at < items.length
    )
    .slice()
    .sort((a, b) => a.at - b.at);
  const marks: RecipeSection[] = [];
  let lastAt = -1;
  for (const section of valid) {
    if (section.at === lastAt) continue;
    marks.push(section);
    lastAt = section.at;
  }
  if (!marks.length) return [{ title: null, items: [...items] }];

  const groups: SectionGroup<T>[] = [];
  let start = 0;
  let title: string | null = null;
  let groupStart: number | undefined;
  for (const mark of marks) {
    const at = Math.max(mark.at, start);
    if (at > start) {
      groups.push(
        groupStart != null
          ? { title, items: items.slice(start, at), start: groupStart }
          : { title, items: items.slice(start, at) }
      );
    }
    title = mark.title.trim() || null;
    groupStart = mark.kind === "steps" ? validStepStart(mark.start) : undefined;
    start = at;
  }
  groups.push(
    groupStart != null
      ? { title, items: items.slice(start), start: groupStart }
      : { title, items: items.slice(start) }
  );
  return groups;
}

/** Merge edited groups back into one list plus index-based sections. Empty groups are dropped. */
export function mergeSections<T>(
  kind: SectionKind,
  groups: SectionGroup<T>[]
): { items: T[]; sections: RecipeSection[] } {
  const items: T[] = [];
  const sections: RecipeSection[] = [];
  for (const group of groups) {
    if (!group.items.length) continue;
    const title = (group.title ?? "").trim();
    const start = kind === "steps" ? validStepStart(group.start) : undefined;
    if (title || (start != null && start !== 1)) {
      const section: RecipeSection = { kind, at: items.length, title };
      if (start != null) section.start = start;
      sections.push(section);
    }
    items.push(...group.items);
  }
  return { items, sections };
}

/** Step groups with the number each section starts at (declared start, else continuation). */
export function withStepGroupStarts<T>(
  groups: SectionGroup<T>[]
): Array<SectionGroup<T> & { start: number }> {
  let next = 1;
  return groups.map((group) => {
    const declared = validStepStart(group.start);
    const start = declared ?? next;
    if (group.items.length) next = start + group.items.length;
    return { ...group, items: group.items, start };
  });
}

export function validateSectionGroups(
  kind: SectionKind,
  groups: SectionGroup<unknown>[]
): SectionTitleError | null {
  const nonEmpty = groups
    .map((group, index) => ({ group, index }))
    .filter(({ group }) => group.items.length > 0);
  if (nonEmpty.length <= 1) return null;
  const untitled = nonEmpty.find(({ group }) => !(group.title ?? "").trim());
  if (!untitled) return null;
  return { kind, index: untitled.index, message: SECTION_TITLE_ERRORS[kind] };
}

/** Heading that applies to row `index` of one kind (latest heading at or before it). */
export function sectionTitleAt(
  sections: RecipeSection[] | undefined,
  kind: SectionKind,
  index: number
): string | null {
  if (!sections) return null;
  let title: string | null = null;
  const marks = sections
    .filter((section) => section.kind === kind && section.at <= index)
    .slice()
    .sort((a, b) => a.at - b.at);
  for (const mark of marks) {
    const trimmed = mark.title.trim();
    if (trimmed) title = trimmed;
  }
  return title;
}

/** The title rule: one section may be untitled; more than one needs every title. */
export function validateSections(
  sections: RecipeSection[],
  ingredientCount: number,
  stepCount: number
): SectionTitleError | null {
  const clean = normaliseSections(sections, ingredientCount, stepCount);
  const ingredients = splitBySection("ingredients", dummyItems(ingredientCount), clean);
  const ingredientError = validateSectionGroups("ingredients", ingredients);
  if (ingredientError) return ingredientError;
  const steps = splitBySection("steps", dummyItems(stepCount), clean);
  return validateSectionGroups("steps", steps);
}

/**
 * For backups and old stored data: normalise and, if the title rule is still broken,
 * fill missing titles with "Section N" (numbered by position) instead of rejecting.
 */
export function repairSections(
  sections: unknown,
  ingredientCount: number,
  stepCount: number
): RecipeSection[] {
  const clean = normaliseSections(sections, ingredientCount, stepCount);
  const result: RecipeSection[] = [];
  for (const kind of ["ingredients", "steps"] as const) {
    const count = kind === "ingredients" ? ingredientCount : stepCount;
    const groups = splitBySection(kind, dummyItems(count), clean);
    const nonEmpty = groups.filter((group) => group.items.length > 0);
    if (nonEmpty.length > 1) {
      groups.forEach((group, index) => {
        if (group.items.length && !(group.title ?? "").trim()) group.title = `Section ${index + 1}`;
      });
    }
    result.push(...mergeSections(kind, groups).sections);
  }
  return result;
}

/** Add an empty section at the end, or split a group at an item position. */
export function addSection<T>(
  groups: SectionGroup<T>[],
  split?: { groupIndex: number; itemIndex: number }
): SectionGroup<T>[] {
  if (!split)
    return [...groups.map((g) => ({ ...g, items: [...g.items] })), { title: null, items: [] }];
  const { groupIndex, itemIndex } = split;
  const group = groups[groupIndex];
  if (!group) return groups;
  const at = Math.max(0, Math.min(itemIndex, group.items.length));
  const before = group.items.slice(0, at);
  const after = group.items.slice(at);
  return [
    ...groups.slice(0, groupIndex).map((g) => ({ ...g, items: [...g.items] })),
    { title: group.title, items: before },
    { title: null, items: after },
    ...groups.slice(groupIndex + 1).map((g) => ({ ...g, items: [...g.items] })),
  ];
}

/** Remove a section without losing its items: they join the previous or next section. */
export function removeSection<T>(groups: SectionGroup<T>[], index: number): SectionGroup<T>[] {
  const group = groups[index];
  if (!group) return groups;
  if (groups.length <= 1) {
    return [{ title: null, items: [...group.items] }];
  }
  if (index > 0) {
    return groups
      .map((g, i) =>
        i === index - 1
          ? { ...g, items: [...g.items, ...group.items] }
          : { ...g, items: [...g.items] }
      )
      .filter((_, i) => i !== index);
  }
  return groups
    .map((g, i) =>
      i === 1 ? { ...g, items: [...group.items, ...g.items] } : { ...g, items: [...g.items] }
    )
    .filter((_, i) => i !== 0);
}

export function renameSection<T>(
  groups: SectionGroup<T>[],
  index: number,
  title: string
): SectionGroup<T>[] {
  return groups.map((group, i) => (i === index ? { ...group, title } : group));
}

export function moveSection<T>(
  groups: SectionGroup<T>[],
  index: number,
  delta: -1 | 1
): SectionGroup<T>[] {
  const target = index + delta;
  if (!groups[index] || !groups[target]) return groups;
  const next = groups.map((group) => ({ ...group, items: [...group.items] }));
  [next[index], next[target]] = [next[target]!, next[index]!];
  return next;
}

/** Move an item up or down, crossing into the neighbouring section at a boundary. */
export function moveItem<T>(
  groups: SectionGroup<T>[],
  groupIndex: number,
  itemIndex: number,
  direction: -1 | 1
): SectionGroup<T>[] {
  const group = groups[groupIndex];
  if (!group || itemIndex < 0 || itemIndex >= group.items.length) return groups;
  const next = groups.map((g) => ({ ...g, title: g.title, items: [...g.items] }));
  const target = next[groupIndex]!;
  const item = target.items[itemIndex]!;
  const within = itemIndex + direction;
  if (within >= 0 && within < target.items.length) {
    target.items[itemIndex] = target.items[within]!;
    target.items[within] = item;
    return next;
  }
  const neighbourIndex = groupIndex + direction;
  const neighbour = next[neighbourIndex];
  if (!neighbour) return groups;
  target.items.splice(itemIndex, 1);
  if (direction === -1) neighbour.items.push(item);
  else neighbour.items.unshift(item);
  return next;
}

/** Remove one row; a section whose last row went away disappears with its heading. */
export function removeItem<T>(
  groups: SectionGroup<T>[],
  groupIndex: number,
  itemIndex: number
): SectionGroup<T>[] {
  const group = groups[groupIndex];
  if (!group || itemIndex < 0 || itemIndex >= group.items.length) return groups;
  if (groups.length === 1) {
    return [{ ...group, items: group.items.filter((_, i) => i !== itemIndex) }];
  }
  if (group.items.length === 1) return groups.filter((_, i) => i !== groupIndex);
  return groups.map((g, i) =>
    i === groupIndex ? { ...g, items: g.items.filter((_, j) => j !== itemIndex) } : g
  );
}

export function moveItemToSection<T>(
  groups: SectionGroup<T>[],
  fromGroup: number,
  itemIndex: number,
  toGroup: number
): SectionGroup<T>[] {
  if (fromGroup === toGroup) return groups;
  const source = groups[fromGroup];
  const destination = groups[toGroup];
  if (!source || !destination || itemIndex < 0 || itemIndex >= source.items.length) return groups;
  const next = groups.map((g) => ({ ...g, items: [...g.items] }));
  const [item] = next[fromGroup]!.items.splice(itemIndex, 1);
  next[toGroup]!.items.push(item!);
  return next;
}
