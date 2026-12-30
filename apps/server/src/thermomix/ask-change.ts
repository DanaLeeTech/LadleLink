import type {
  Ingredient,
  ThermomixAskChange,
  ThermomixAskChangeErrorCode,
  ThermomixAskChangeField,
  ThermomixAskChangeKind,
  ThermomixAskChangeResult,
  ThermomixAskChangeStep,
  ThermomixFlag,
  ThermomixModel,
  ThermomixSettings,
  ThermomixStepSetting,
} from "@ladlelink/types";
import { thermomixSourceStepIndexes } from "@ladlelink/types";
import { AiCallError, callAi, type AiFetch } from "./ai/index.js";
import { parseAiJson } from "./json.js";
import { modelLimitsRulesForPrompt } from "./prompt.js";
import type { TechniqueLibrary } from "./library.js";
import {
  parseThermomixStepsInput,
  validateThermomixSteps,
  type ThermomixStepInput,
} from "./validate.js";

export class AskChangeError extends Error {
  readonly code: ThermomixAskChangeErrorCode;

  constructor(code: ThermomixAskChangeErrorCode, message: string) {
    super(message);
    this.name = "AskChangeError";
    this.code = code;
  }
}

export interface AskChangeInputStep {
  id: string;
  step: ThermomixStepSetting;
}

export interface AskChangeRecipe {
  title: string;
  servings: number;
  ingredients: Ingredient[];
  steps: string[];
}

export interface AskThermomixChangeOptions {
  recipe: AskChangeRecipe;
  model: ThermomixModel;
  request: string;
  steps: AskChangeInputStep[];
  settings: ThermomixSettings;
  apiKey: string | null;
  library: TechniqueLibrary;
  fetchImpl?: AiFetch;
  fallbackState?: Set<string>;
  fixtureMode?: boolean;
  fixture?: string | null;
}

export const ASK_CHANGE_FIXTURES = [
  "split-garlic-onion",
  "split-step",
  "move-stock",
  "speed-4",
  "remove-step",
  "unrelated-step",
  "unrelated-only",
  "whole-recipe",
  "malformed",
  "provider-error",
  "out-of-credits",
  "timeout",
  "no-changes",
  "slow-speed-4",
] as const;

export type AskChangeFixture = (typeof ASK_CHANGE_FIXTURES)[number];

const ASK_CHANGE_SCHEMA: Record<string, unknown> = {
  type: "object",
  additionalProperties: false,
  required: ["summary", "changes"],
  properties: {
    summary: { type: "string" },
    changes: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["id", "kind", "stepIds", "title", "placeAfterStepId", "afterSteps"],
        properties: {
          id: { type: "string" },
          kind: {
            type: "string",
            enum: ["changed", "inserted", "removed", "moved", "split"],
          },
          stepIds: { type: "array", items: { type: "string" } },
          title: { type: "string" },
          placeAfterStepId: { type: ["string", "null"] },
          afterSteps: {
            type: "array",
            items: {
              type: "object",
              additionalProperties: false,
              required: [
                "text",
                "techniqueId",
                "timeSec",
                "temperature",
                "speed",
                "reverse",
                "mode",
                "accessory",
                "turboPulseSec",
                "ingredientRefs",
                "sourceStepIndexes",
                "reordered",
                "note",
                "varomaSuggestion",
                "cleaningNote",
                "subSteps",
              ],
              properties: {
                text: { type: "string" },
                techniqueId: { type: ["string", "null"] },
                timeSec: { type: ["integer", "null"], minimum: 0 },
                temperature: { type: ["number", "string", "null"] },
                speed: { type: ["string", "null"] },
                reverse: { type: "boolean" },
                mode: { type: ["string", "null"] },
                accessory: { type: ["string", "null"] },
                turboPulseSec: { type: ["number", "null"] },
                ingredientRefs: { type: "array", items: { type: "integer", minimum: 0 } },
                sourceStepIndexes: { type: "array", items: { type: "integer", minimum: 0 } },
                reordered: { type: "boolean" },
                note: { type: ["string", "null"] },
                varomaSuggestion: { type: ["string", "null"] },
                cleaningNote: { type: ["string", "null"] },
                subSteps: {
                  type: "array",
                  items: {
                    type: "object",
                    additionalProperties: false,
                    required: [
                      "techniqueId",
                      "text",
                      "timeSec",
                      "temperature",
                      "speed",
                      "reverse",
                      "mode",
                      "accessory",
                      "turboPulseSec",
                      "note",
                    ],
                    properties: {
                      techniqueId: { type: "string" },
                      text: { type: ["string", "null"] },
                      timeSec: { type: ["integer", "null"], minimum: 0 },
                      temperature: { type: ["number", "string", "null"] },
                      speed: { type: ["string", "null"] },
                      reverse: { type: "boolean" },
                      mode: { type: ["string", "null"] },
                      accessory: { type: ["string", "null"] },
                      turboPulseSec: { type: ["number", "null"] },
                      note: { type: ["string", "null"] },
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
  },
};

const STEP_FIELDS = [
  "text",
  "techniqueId",
  "timeSec",
  "temperature",
  "speed",
  "reverse",
  "mode",
  "accessory",
  "turboPulseSec",
  "ingredientRefs",
  "sourceStepIndexes",
  "reordered",
  "note",
  "varomaSuggestion",
  "cleaningNote",
  "subSteps",
] as const;

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => a.localeCompare(b));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${stableStringify(item)}`).join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

function withoutStepIndex(step: ThermomixStepSetting): Record<string, unknown> {
  const copy: Record<string, unknown> = { ...step };
  delete copy.stepIndex;
  return copy;
}

function withoutStepIndexOrFlags(step: ThermomixStepSetting): Record<string, unknown> {
  const copy = withoutStepIndex(step);
  delete copy.flags;
  return copy;
}

function flagListFromRaw(raw: unknown): ThermomixFlag[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter(
      (item): item is ThermomixFlag =>
        Boolean(item) &&
        typeof item === "object" &&
        typeof (item as ThermomixFlag).code === "string" &&
        typeof (item as ThermomixFlag).message === "string" &&
        ((item as ThermomixFlag).severity === "info" ||
          (item as ThermomixFlag).severity === "warning" ||
          (item as ThermomixFlag).severity === "error")
    )
    .map((flag) => ({ ...flag }));
}

/** Read current edit-mode steps (including unsaved edits) preserving stable ids and flags. */
export function normaliseAskChangeSteps(
  rawSteps: unknown
): { ok: true; steps: AskChangeInputStep[] } | { ok: false; error: string } {
  if (!Array.isArray(rawSteps) || rawSteps.length === 0) {
    return { ok: false, error: "Add at least one Thermomix step first." };
  }
  const parsed = parseThermomixStepsInput(rawSteps);
  if (!parsed.ok) return { ok: false, error: parsed.error };
  const rawByIndex = new Map<number, Record<string, unknown>>();
  for (const item of rawSteps) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const raw = item as Record<string, unknown>;
    if (Number.isInteger(raw.stepIndex)) rawByIndex.set(raw.stepIndex as number, raw);
  }
  const steps: AskChangeInputStep[] = [];
  const usedIds = new Set<string>();
  for (const parsedStep of parsed.steps) {
    const raw = rawByIndex.get(parsedStep.stepIndex);
    let id = `step-${parsedStep.stepIndex}`;
    if (raw && raw.id !== undefined && raw.id !== null) {
      if (typeof raw.id !== "string" || !raw.id.trim() || raw.id.trim().length > 80) {
        return { ok: false, error: "Each step id must be short text." };
      }
      id = raw.id.trim();
    }
    if (usedIds.has(id)) return { ok: false, error: "Each step needs a unique id." };
    usedIds.add(id);
    const flags = flagListFromRaw(raw?.flags);
    steps.push({
      id,
      step: {
        ...(parsedStep as Omit<ThermomixStepSetting, "flags">),
        flags,
      } as ThermomixStepSetting,
    });
  }
  return { ok: true, steps };
}

function stepForPrompt(step: ThermomixStepSetting): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const field of STEP_FIELDS) {
    const value = step[field];
    if (value !== undefined) out[field] = value;
  }
  return out;
}

function afterStepForAi(step: ThermomixStepSetting, patch: Partial<ThermomixStepSetting> = {}) {
  const merged = { ...step, ...patch };
  const out: Record<string, unknown> = {};
  for (const field of STEP_FIELDS) {
    const value = merged[field];
    if (field === "ingredientRefs" || field === "sourceStepIndexes" || field === "subSteps") {
      if (Array.isArray(value)) out[field] = value;
      continue;
    }
    if (field === "reordered") {
      out[field] = Boolean(value);
      continue;
    }
    if (field === "text") {
      out[field] = typeof value === "string" ? value : "";
      continue;
    }
    if (field === "techniqueId") {
      out[field] = typeof value === "string" ? value : null;
      continue;
    }
    if (field === "reverse") {
      out[field] = Boolean(value);
      continue;
    }
    out[field] = value ?? null;
  }
  return out;
}

function buildAskChangePrompt(
  recipe: AskChangeRecipe,
  model: ThermomixModel,
  request: string,
  steps: AskChangeInputStep[],
  library: TechniqueLibrary
): { system: string; user: string } {
  const techniques = library.techniques
    .filter((technique) => technique.models.includes(model))
    .map((technique) => `${technique.id}: ${technique.label}`)
    .join("\n");
  const system = [
    "You update an existing Thermomix recipe conversion after a plain-English request.",
    "Return only a minimal step-level diff as JSON matching the schema.",
    "Only touch the step(s) the request is about. Leave unrelated steps out of the changes list.",
    "Never rewrite the whole recipe.",
    "Use the existing step IDs from the input. For changed, removed, split and moved, stepIds has exactly one existing step id. For inserted, stepIds is [] and placeAfterStepId is an existing step id or null to add at the start.",
    "Each change has a short plain-English title that uses words from the request, a kind, and afterSteps containing complete replacement or new step objects.",
    "Kinds: changed = one after step; split = two or more after steps replacing one source step; removed = no after steps; moved = one after step placed after placeAfterStepId (never itself, null = start); inserted = one or more after steps placed after placeAfterStepId.",
    "Copy every step field from the existing step and change only what the request asks for. Do not output partial patches, flags or stepIndex.",
    "When a step is split, give each new step settings that suit its action, and reassign ingredientRefs so each new step lists only the ingredients it uses.",
    "Keep valid Thermomix settings for the selected model and use technique ids from the library.",
    "If the request needs no change, return changes: [] and a short summary saying no changes are needed.",
    ...(techniques ? [`Available technique ids for ${model}:\n${techniques}`] : []),
    ...modelLimitsRulesForPrompt(model),
  ].join("\n\n");
  const user = [
    `Selected model: ${model}`,
    `Recipe: ${recipe.title} (serves ${recipe.servings})`,
    `Ingredients (0-based indexes):\n${recipe.ingredients
      .map(
        (ingredient, index) =>
          `${index}: ${ingredient.quantity} ${ingredient.unit} ${ingredient.name}`
      )
      .join("\n")}`,
    `Current Thermomix steps (with stable ids):\n${JSON.stringify(
      steps.map((item) => ({ id: item.id, ...stepForPrompt(item.step) })),
      null,
      2
    )}`,
    `User request:\n${request}`,
  ].join("\n\n");
  return { system, user };
}

interface ParsedAiChange {
  aiId: string;
  kind: ThermomixAskChangeKind;
  title: string;
  stepIds: string[];
  placeAfterStepId: string | null;
  afterSteps: ThermomixStepInput[];
}

function malformed(message = "Couldn't make that change, try rewording it."): AskChangeError {
  return new AskChangeError("malformed_response", message);
}

function invalidDiff(
  message = "Couldn't make that change safely, try rewording it."
): AskChangeError {
  return new AskChangeError("invalid_diff", message);
}

function parseAfterSteps(raw: unknown, kind: ThermomixAskChangeKind): ThermomixStepInput[] {
  if (!Array.isArray(raw)) throw malformed();
  if (kind === "changed" || kind === "moved") {
    if (raw.length !== 1) throw invalidDiff();
  } else if (kind === "removed") {
    if (raw.length !== 0) throw invalidDiff();
  } else if (kind === "split") {
    if (raw.length < 2) throw invalidDiff();
  } else if (kind === "inserted") {
    if (raw.length < 1) throw invalidDiff();
  }
  const candidates = raw.map((item, index) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) throw invalidDiff();
    const source = item as Record<string, unknown>;
    const next: Record<string, unknown> = { stepIndex: index };
    const text = typeof source.text === "string" ? source.text : "";
    next.text = text;
    next.techniqueId = typeof source.techniqueId === "string" ? source.techniqueId : null;
    for (const field of [
      "timeSec",
      "temperature",
      "speed",
      "reverse",
      "mode",
      "accessory",
      "turboPulseSec",
    ] as const) {
      const value = source[field];
      if (value !== undefined && value !== null && value !== "") next[field] = value;
    }
    for (const field of ["note", "varomaSuggestion", "cleaningNote"] as const) {
      const value = source[field];
      if (typeof value === "string" && value.trim()) next[field] = value;
    }
    if (Array.isArray(source.ingredientRefs)) next.ingredientRefs = source.ingredientRefs;
    if (Array.isArray(source.sourceStepIndexes)) next.sourceStepIndexes = source.sourceStepIndexes;
    if (typeof source.reordered === "boolean" && source.reordered) next.reordered = true;
    if (Array.isArray(source.subSteps)) {
      next.subSteps = source.subSteps.map((sub) => {
        if (!sub || typeof sub !== "object" || Array.isArray(sub)) return sub;
        const rawSub = sub as Record<string, unknown>;
        const cleanSub: Record<string, unknown> = {
          techniqueId: typeof rawSub.techniqueId === "string" ? rawSub.techniqueId : "",
        };
        for (const field of [
          "timeSec",
          "temperature",
          "speed",
          "reverse",
          "mode",
          "accessory",
          "turboPulseSec",
        ] as const) {
          const value = rawSub[field];
          if (value !== undefined && value !== null && value !== "") cleanSub[field] = value;
        }
        for (const field of ["text", "note"] as const) {
          const value = rawSub[field];
          if (typeof value === "string" && value.trim()) cleanSub[field] = value;
        }
        return cleanSub;
      });
    }
    return next;
  });
  const parsed = parseThermomixStepsInput(candidates);
  if (!parsed.ok) throw invalidDiff();
  return parsed.steps;
}

function parseAiChanges(raw: unknown): { summary: string; changes: ParsedAiChange[] } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw malformed();
  const data = raw as Record<string, unknown>;
  if (typeof data.summary !== "string" || !Array.isArray(data.changes)) throw malformed();
  const changes: ParsedAiChange[] = [];
  const seenAiIds = new Set<string>();
  data.changes.forEach((item, index) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) throw malformed();
    const rawChange = item as Record<string, unknown>;
    if (typeof rawChange.kind !== "string") throw malformed();
    const kind = rawChange.kind.trim() as ThermomixAskChangeKind;
    if (
      kind !== "changed" &&
      kind !== "inserted" &&
      kind !== "removed" &&
      kind !== "moved" &&
      kind !== "split"
    ) {
      throw malformed();
    }
    if (
      !Array.isArray(rawChange.stepIds) ||
      !rawChange.stepIds.every((id) => typeof id === "string")
    ) {
      throw malformed();
    }
    let aiId =
      typeof rawChange.id === "string" && rawChange.id.trim()
        ? rawChange.id.trim()
        : `ai-change-${index + 1}`;
    if (seenAiIds.has(aiId)) aiId = `${aiId}-${index + 1}`;
    seenAiIds.add(aiId);
    const title =
      typeof rawChange.title === "string" && rawChange.title.trim()
        ? rawChange.title.trim().slice(0, 140)
        : "";
    let placeAfterStepId: string | null = null;
    if (rawChange.placeAfterStepId !== undefined && rawChange.placeAfterStepId !== null) {
      if (typeof rawChange.placeAfterStepId !== "string" || !rawChange.placeAfterStepId.trim()) {
        throw malformed();
      }
      placeAfterStepId = rawChange.placeAfterStepId.trim();
    }
    changes.push({
      aiId,
      kind,
      title,
      stepIds: rawChange.stepIds.map((id) => (id as string).trim()).filter(Boolean),
      placeAfterStepId,
      afterSteps: parseAfterSteps(rawChange.afterSteps, kind),
    });
  });
  return { summary: data.summary.trim(), changes };
}

const REQUEST_STOP_WORDS = new Set([
  "the",
  "this",
  "that",
  "these",
  "those",
  "and",
  "or",
  "but",
  "for",
  "with",
  "from",
  "into",
  "onto",
  "after",
  "before",
  "then",
  "first",
  "next",
  "last",
  "step",
  "steps",
  "set",
  "aside",
  "instead",
  "use",
  "using",
  "make",
  "change",
  "changes",
  "please",
  "can",
  "you",
  "want",
  "would",
  "like",
  "all",
  "any",
  "some",
  "one",
  "two",
  "three",
  "four",
  "five",
  "six",
  "seven",
  "eight",
  "nine",
  "ten",
  "its",
  "it",
  "is",
  "are",
  "be",
  "to",
  "of",
  "in",
  "on",
  "at",
  "as",
  "by",
  "an",
  "a",
  "should",
  "need",
  "needs",
  "just",
  "only",
  "now",
  "move",
  "remove",
  "delete",
  "add",
  "insert",
  "split",
  "combine",
  "speed",
  "time",
  "temperature",
  "power",
  "setting",
  "settings",
  "recipe",
  "thermomix",
]);

function stemWord(word: string): string {
  let value = word.toLowerCase();
  if (value.length > 5 && value.endsWith("ing")) value = value.slice(0, -3);
  else if (value.length > 4 && value.endsWith("ed")) value = value.slice(0, -2);
  else if (value.length > 4 && value.endsWith("es")) value = value.slice(0, -2);
  else if (value.length > 3 && value.endsWith("s") && !value.endsWith("ss")) {
    value = value.slice(0, -1);
  }
  return value;
}

function tokensOf(text: string): string[] {
  const cleaned = text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
  return (cleaned.match(/[a-z0-9]+/g) ?? [])
    .filter((token) => token.length >= 3 && !/^\d+$/.test(token))
    .map(stemWord);
}

function requestKeywords(request: string): string[] {
  const raw = request
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .match(/[a-z0-9]+/g);
  if (!raw) return [];
  const keywords = new Set<string>();
  for (const token of raw) {
    if (token.length < 3 || /^\d+$/.test(token) || REQUEST_STOP_WORDS.has(token)) continue;
    const stem = stemWord(token);
    if (stem.length >= 3 && !REQUEST_STOP_WORDS.has(stem)) keywords.add(stem);
  }
  return [...keywords];
}

function explicitStepIndexes(request: string): Set<number> {
  const indexes = new Set<number>();
  const re = /\bsteps?\s+(\d+)(?:\s*(?:,|and|&|-|to)\s*(\d+))?/gi;
  let match: RegExpExecArray | null = re.exec(request);
  while (match) {
    const first = Number(match[1]);
    if (Number.isInteger(first) && first > 0) indexes.add(first - 1);
    if (match[2]) {
      const second = Number(match[2]);
      if (Number.isInteger(second) && second > 0) {
        const from = Math.min(first, second);
        const to = Math.max(first, second);
        if (to - from <= 20) {
          for (let n = from; n <= to; n += 1) indexes.add(n - 1);
        } else {
          indexes.add(second - 1);
        }
      }
    }
    match = re.exec(request);
  }
  return indexes;
}

function stepSearchTokens(
  step: ThermomixStepSetting,
  recipe: AskChangeRecipe,
  library: TechniqueLibrary
): Set<string> {
  const parts: string[] = [];
  const addStepText = (item: {
    text?: string;
    note?: string;
    varomaSuggestion?: string;
    cleaningNote?: string;
    techniqueId?: string | null;
    mode?: string;
    accessory?: string;
    subSteps?: Array<{ text?: string; note?: string; techniqueId?: string }>;
  }) => {
    if (item.text) parts.push(item.text);
    if (item.note) parts.push(item.note);
    if (item.varomaSuggestion) parts.push(item.varomaSuggestion);
    if (item.cleaningNote) parts.push(item.cleaningNote);
    if (item.techniqueId) {
      parts.push(item.techniqueId);
      const technique = library.techniques.find((t) => t.id === item.techniqueId);
      if (technique) parts.push(technique.label);
    }
    if (item.mode) parts.push(item.mode);
    if (item.accessory) parts.push(item.accessory);
    for (const sub of item.subSteps ?? []) {
      if (sub.text) parts.push(sub.text);
      if (sub.note) parts.push(sub.note);
      if (sub.techniqueId) parts.push(sub.techniqueId);
    }
  };
  addStepText(step);
  for (const sourceIndex of thermomixSourceStepIndexes(step)) {
    if (recipe.steps[sourceIndex]) parts.push(recipe.steps[sourceIndex]!);
  }
  for (const ref of step.ingredientRefs ?? []) {
    if (recipe.ingredients[ref]) parts.push(recipe.ingredients[ref]!.name);
  }
  return new Set(tokensOf(parts.join(" ")));
}

function tokensMatchRequest(tokens: Iterable<string>, keywords: string[]): boolean {
  for (const keyword of keywords) {
    for (const token of tokens) {
      if (token === keyword) return true;
      if (keyword.length >= 4 && token.startsWith(keyword)) return true;
      if (token.length >= 4 && keyword.startsWith(token)) return true;
      if (keyword.length >= 5 && token.length >= 5 && keyword.slice(0, 5) === token.slice(0, 5)) {
        return true;
      }
    }
  }
  return false;
}

interface AppliedChange {
  id: string;
  kind: ThermomixAskChangeKind;
  title: string;
  aiId: string;
  sourceId: string | null;
  sourceIds: string[];
  placeAfterStepId: string | null;
  afterIds: string[];
  afterSteps: ThermomixStepInput[];
}

function stepFieldChanges(
  before: ThermomixStepSetting,
  after: ThermomixStepSetting,
  library: TechniqueLibrary
): ThermomixAskChangeField[] {
  const fields: ThermomixAskChangeField[] = [];
  const techniqueLabel = (value: string | null) =>
    value ? (library.techniques.find((t) => t.id === value)?.label ?? value) : "Manual";
  const durationLabel = (value: number | undefined) =>
    value === undefined ? "None" : `${value} s`;
  const temperatureLabel = (value: number | "varoma" | undefined) =>
    value === undefined ? "None" : value === "varoma" ? "Varoma" : `${value}°C`;
  const add = (field: string, label: string, from: string, to: string) => {
    if (from !== to) fields.push({ field, label, from, to });
  };
  add(
    "techniqueId",
    "Technique",
    techniqueLabel(before.techniqueId),
    techniqueLabel(after.techniqueId)
  );
  add("timeSec", "Time", durationLabel(before.timeSec), durationLabel(after.timeSec));
  add(
    "temperature",
    "Temperature",
    temperatureLabel(before.temperature),
    temperatureLabel(after.temperature)
  );
  add("speed", "Speed", before.speed ?? "None", after.speed ?? "None");
  add("reverse", "Reverse", before.reverse ? "On" : "Off", after.reverse ? "On" : "Off");
  add("mode", "Mode", before.mode ?? "None", after.mode ?? "None");
  add("accessory", "Accessory", before.accessory ?? "None", after.accessory ?? "None");
  add(
    "ingredientRefs",
    "Ingredients",
    (before.ingredientRefs ?? []).join(", ") || "None",
    (after.ingredientRefs ?? []).join(", ") || "None"
  );
  add(
    "sourceStepIndexes",
    "Original steps",
    (before.sourceStepIndexes ?? []).map((n) => n + 1).join(", ") || "None",
    (after.sourceStepIndexes ?? []).map((n) => n + 1).join(", ") || "None"
  );
  add(
    "subSteps",
    "Sub-steps",
    String(before.subSteps?.length ?? 0),
    String(after.subSteps?.length ?? 0)
  );
  return fields;
}

/** Map provider failures to clear public error codes without echoing provider detail or keys. */
export function classifyAskChangeError(err: unknown): {
  code: ThermomixAskChangeErrorCode;
  message: string;
  status: number;
} {
  if (err instanceof AskChangeError) {
    const status =
      err.code === "invalid_request" || err.code === "no_key"
        ? 400
        : err.code === "timeout"
          ? 504
          : err.code === "out_of_credits"
            ? 503
            : err.code === "ai_unavailable"
              ? 502
              : 422;
    return { code: err.code, message: err.message, status };
  }
  if (err instanceof AiCallError) {
    if (
      err.status === 429 ||
      err.status === 402 ||
      /(?:credit|quota|billing|insufficient|rate limit|too many requests)/i.test(err.message)
    ) {
      return {
        code: "out_of_credits",
        message:
          "Thermomix AI is unavailable or out of credits. Check Settings or try again later.",
        status: 503,
      };
    }
    if (err.code === "network_timeout") {
      return {
        code: "timeout",
        message: "Thermomix AI took too long to answer. Try again.",
        status: 504,
      };
    }
    return {
      code: "ai_unavailable",
      message: "Thermomix AI is unavailable right now. Try again later.",
      status: 502,
    };
  }
  return {
    code: "ai_unavailable",
    message: "Thermomix AI is unavailable right now. Try again later.",
    status: 502,
  };
}

function parseStepNumberFromRequest(request: string): number | null {
  const match = /\bstep\s+(\d+)/i.exec(request);
  if (!match) return null;
  const n = Number(match[1]);
  return Number.isInteger(n) && n > 0 ? n - 1 : null;
}

function splitStepText(text: string): [string, string] {
  if (/\bgarlic\b/i.test(text) && /\bonion/i.test(text)) {
    return ["Chop the garlic and set aside.", "Chop the onions."];
  }
  const byAnd = text.split(/\s+and\s+/i);
  if (byAnd.length === 2 && byAnd[0]!.trim() && byAnd[1]!.trim()) {
    const finish = (part: string) => {
      const trimmed = part.trim().replace(/[.,;]+$/, "");
      const sentence = trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
      return `${sentence}.`;
    };
    return [finish(byAnd[0]!), finish(byAnd[1]!)];
  }
  return [`${text.trim()} (part 1)`, `${text.trim()} (part 2)`];
}

function chopTechniqueId(
  library: TechniqueLibrary,
  model: ThermomixModel,
  preferred: "fine" | "coarse"
): string | null {
  const order =
    preferred === "fine"
      ? ["chop_fine", "chop_coarse", "pulse_chop"]
      : ["chop_coarse", "chop_fine", "pulse_chop"];
  for (const id of order) {
    if (
      library.techniques.some(
        (technique) => technique.id === id && technique.models.includes(model)
      )
    ) {
      return id;
    }
  }
  return null;
}

function chopPatchForText(
  text: string,
  library: TechniqueLibrary,
  model: ThermomixModel
): Partial<ThermomixStepSetting> | null {
  const lower = text.toLowerCase();
  if (!/\b(chop|dice|mince|peel)\b/.test(lower)) return null;
  const fine = /\bgarlic\b/.test(lower);
  const coarse = /\bonion/.test(lower);
  if (fine) {
    const techniqueId = chopTechniqueId(library, model, "fine");
    return {
      text,
      ...(techniqueId ? { techniqueId } : {}),
      timeSec: 3,
      temperature: undefined,
      speed: "7",
      reverse: false,
    };
  }
  if (coarse || /\b(chop|dice|mince)\b/.test(lower)) {
    const techniqueId = chopTechniqueId(library, model, "coarse");
    return {
      text,
      ...(techniqueId ? { techniqueId } : {}),
      timeSec: 5,
      temperature: undefined,
      speed: "5",
      reverse: false,
    };
  }
  return null;
}

function ingredientIndexesInText(text: string, ingredients: Ingredient[]): number[] {
  const words = new Set(tokensOf(text));
  const indexes: number[] = [];
  ingredients.forEach((ingredient, index) => {
    const nameTokens = tokensOf(ingredient.name);
    if (nameTokens.length > 0 && nameTokens.every((token) => words.has(token))) {
      indexes.push(index);
    }
  });
  return indexes;
}

function splitIngredientRefs(
  originalRefs: number[] | undefined,
  ingredients: Ingredient[],
  parts: string[]
): number[][] {
  const mentioned = parts.map((part) => new Set(ingredientIndexesInText(part, ingredients)));
  const source =
    originalRefs && originalRefs.length > 0
      ? [...new Set(originalRefs)]
      : [...new Set(mentioned.flatMap((set) => [...set]))];
  const result: number[][] = parts.map(() => []);
  const leftovers: number[] = [];
  for (const ref of source) {
    const index = mentioned.findIndex((set) => set.has(ref));
    if (index >= 0) result[index]!.push(ref);
    else leftovers.push(ref);
  }
  leftovers.forEach((ref, index) => {
    if (parts.length > 0) result[index % parts.length]!.push(ref);
  });
  return result.map((refs) => [...new Set(refs)].sort((a, b) => a - b));
}

function splitAfterSteps(
  target: AskChangeInputStep,
  parts: [string, string],
  recipe: AskChangeRecipe,
  model: ThermomixModel,
  library: TechniqueLibrary
): Record<string, unknown>[] {
  const refs = splitIngredientRefs(target.step.ingredientRefs, recipe.ingredients, parts);
  return parts.map((text, index) => {
    const chop = chopPatchForText(text, library, model);
    const patch: Partial<ThermomixStepSetting> = {
      ...(chop ?? { text }),
      ingredientRefs: refs[index] ?? [],
    };
    return afterStepForAi(target.step, patch);
  });
}

function fixtureStepById(
  steps: AskChangeInputStep[],
  predicate: (step: AskChangeInputStep, index: number) => boolean
): AskChangeInputStep | null {
  return steps.find(predicate) ?? null;
}

function fixtureSpeedChange(steps: AskChangeInputStep[]): Record<string, unknown> | null {
  const target =
    fixtureStepById(
      steps,
      (item) => /\bblend/i.test(item.step.text ?? "") || /blend/i.test(item.step.techniqueId ?? "")
    ) ??
    fixtureStepById(steps, (item) => {
      const speed = Number(item.step.speed);
      return Number.isFinite(speed) && speed > 4;
    }) ??
    steps[0] ??
    null;
  if (!target) return null;
  const nextText = (target.step.text ?? "").replace(/\bspeed\s+\d+(?:\.\d+)?/i, "speed 4");
  return {
    id: "speed-4",
    kind: "changed",
    stepIds: [target.id],
    title: "Use speed 4 for blending",
    placeAfterStepId: null,
    afterSteps: [afterStepForAi(target.step, { speed: "4", text: nextText })],
  };
}

function fixtureMoveStock(steps: AskChangeInputStep[]): Record<string, unknown> | null {
  const stock = fixtureStepById(steps, (item) => /\bstock\b|\bbroth\b/i.test(item.step.text ?? ""));
  const blend = fixtureStepById(
    steps,
    (item) =>
      item.id !== stock?.id &&
      (/\bblend/i.test(item.step.text ?? "") || /blend/i.test(item.step.techniqueId ?? ""))
  );
  if (!stock || !blend) return null;
  return {
    id: "move-stock",
    kind: "moved",
    stepIds: [stock.id],
    title: "Move the stock to after blending",
    placeAfterStepId: blend.id,
    afterSteps: [afterStepForAi(stock.step)],
  };
}

function fixtureSplitGarlicOnion(
  steps: AskChangeInputStep[],
  recipe: AskChangeRecipe,
  model: ThermomixModel,
  library: TechniqueLibrary
): Record<string, unknown> | null {
  const target =
    fixtureStepById(
      steps,
      (item) => /\bgarlic\b/i.test(item.step.text ?? "") && /\bonion/i.test(item.step.text ?? "")
    ) ??
    fixtureStepById(steps, (item) => /\bgarlic\b/i.test(item.step.text ?? "")) ??
    steps[0] ??
    null;
  if (!target) return null;
  const parts = splitStepText(target.step.text ?? "Chop the ingredients.");
  return {
    id: "split-garlic-onion",
    kind: "split",
    stepIds: [target.id],
    title: "Split the garlic and onion into separate steps",
    placeAfterStepId: null,
    afterSteps: splitAfterSteps(target, parts, recipe, model, library),
  };
}

function fixtureSplitStep(
  steps: AskChangeInputStep[],
  request: string,
  recipe: AskChangeRecipe,
  model: ThermomixModel,
  library: TechniqueLibrary
): Record<string, unknown> | null {
  const requested = parseStepNumberFromRequest(request);
  if (requested !== null && steps[requested]) {
    const target = steps[requested]!;
    const parts = splitStepText(target.step.text ?? "Step");
    return {
      id: "split-step",
      kind: "split",
      stepIds: [target.id],
      title: `Split step ${requested + 1} into two steps`,
      placeAfterStepId: null,
      afterSteps: splitAfterSteps(target, parts, recipe, model, library),
    };
  }
  return fixtureSplitGarlicOnion(steps, recipe, model, library);
}

function fixtureRemoveStep(
  steps: AskChangeInputStep[],
  request: string
): Record<string, unknown> | null {
  const requested = parseStepNumberFromRequest(request);
  const target = (requested !== null ? steps[requested] : null) ?? steps[1] ?? steps[0] ?? null;
  if (!target) return null;
  const index = steps.findIndex((item) => item.id === target.id);
  return {
    id: "remove-step",
    kind: "removed",
    stepIds: [target.id],
    title: `Remove step ${index + 1}`,
    placeAfterStepId: null,
    afterSteps: [],
  };
}

function fixtureUnrelatedChange(
  steps: AskChangeInputStep[],
  relevantStepId: string | null
): Record<string, unknown> | null {
  const target =
    fixtureStepById(
      steps,
      (item) =>
        item.id !== relevantStepId &&
        !/\bblend/i.test(item.step.text ?? "") &&
        !/blend/i.test(item.step.techniqueId ?? "")
    ) ?? null;
  if (!target) return null;
  return {
    id: "unrelated-step",
    kind: "changed",
    stepIds: [target.id],
    title: "Tidy an unrelated step",
    placeAfterStepId: null,
    afterSteps: [afterStepForAi(target.step, { text: `${target.step.text ?? "Step"} (tidied)` })],
  };
}

function fixtureWholeRecipe(steps: AskChangeInputStep[]): Array<Record<string, unknown>> {
  return steps.map((item, index) => ({
    id: `whole-recipe-${index + 1}`,
    kind: "changed",
    stepIds: [item.id],
    afterSteps: [afterStepForAi(item.step, { text: `${item.step.text ?? "Step"} (rewrite)` })],
    title: "Rewrite the whole recipe",
    placeAfterStepId: null,
  }));
}

async function runFixture(
  fixture: AskChangeFixture,
  request: string,
  steps: AskChangeInputStep[],
  recipe: AskChangeRecipe,
  model: ThermomixModel,
  library: TechniqueLibrary
): Promise<unknown> {
  if (fixture === "malformed") {
    return "{not valid json";
  }
  if (fixture === "provider-error") {
    throw new AiCallError("Provider fixture error (HTTP 500)", "provider_error", 500);
  }
  if (fixture === "out-of-credits") {
    throw new AiCallError("Provider fixture error (HTTP 429): no credits", "provider_error", 429);
  }
  if (fixture === "timeout") {
    throw new AiCallError("The AI provider took too long to respond.", "network_timeout");
  }
  if (fixture === "slow-speed-4") {
    await new Promise((resolve) => setTimeout(resolve, 1200));
  }
  if (fixture === "no-changes") {
    return { summary: "No changes needed.", changes: [] };
  }
  if (fixture === "slow-speed-4" || fixture === "speed-4") {
    const change = fixtureSpeedChange(steps);
    return {
      summary: change ? "Use speed 4 for blending." : "No changes needed.",
      changes: change ? [change] : [],
    };
  }
  if (fixture === "move-stock") {
    const change = fixtureMoveStock(steps);
    return {
      summary: change ? "Move the stock step to after blending." : "No changes needed.",
      changes: change ? [change] : [],
    };
  }
  if (fixture === "remove-step") {
    const change = fixtureRemoveStep(steps, request);
    return {
      summary: change ? "Remove the requested step." : "No changes needed.",
      changes: change ? [change] : [],
    };
  }
  if (fixture === "split-garlic-onion") {
    const change = fixtureSplitGarlicOnion(steps, recipe, model, library);
    return {
      summary: change
        ? "Split the garlic and onion into two separate steps."
        : "No changes needed.",
      changes: change ? [change] : [],
    };
  }
  if (fixture === "split-step") {
    const change = fixtureSplitStep(steps, request, recipe, model, library);
    return {
      summary: change ? "Split the requested step into two steps." : "No changes needed.",
      changes: change ? [change] : [],
    };
  }
  if (fixture === "whole-recipe") {
    return {
      summary: "Rewrite the whole recipe.",
      changes: steps.length ? fixtureWholeRecipe(steps) : [],
    };
  }
  if (fixture === "unrelated-only") {
    const relevant = fixtureSpeedChange(steps);
    const relevantStepId =
      relevant && Array.isArray(relevant.stepIds) ? (relevant.stepIds[0] as string) : null;
    const change = fixtureUnrelatedChange(steps, relevantStepId);
    return {
      summary: "Tidy a step.",
      changes: change ? [change] : [],
    };
  }
  // unrelated-step: one relevant change plus one deliberately unrelated change.
  const relevant = fixtureSpeedChange(steps);
  const relevantStepId =
    relevant && Array.isArray(relevant.stepIds) ? (relevant.stepIds[0] as string) : null;
  const unrelated = fixtureUnrelatedChange(steps, relevantStepId);
  const changes = [relevant, unrelated].filter(Boolean);
  return {
    summary: relevant ? "Use speed 4 for blending." : "No changes needed.",
    changes,
  };
}

function detectFixture(request: string): AskChangeFixture {
  const lower = request.toLowerCase();
  if (/out of credits|no credits|credit/.test(lower)) return "out-of-credits";
  if (/malformed/.test(lower)) return "malformed";
  if (/provider error|trigger error|fail/.test(lower)) return "provider-error";
  if (/no changes|nothing to change|as is/.test(lower)) return "no-changes";
  if (/\bslow\b/.test(lower)) return "slow-speed-4";
  if (/\bremove\b|\bdelete\b/.test(lower)) return "remove-step";
  if (/\bmove\b/.test(lower) && /\bstock\b|\bbroth\b/.test(lower)) return "move-stock";
  if (/\bspeed\b/.test(lower)) return "speed-4";
  if (/\bsplit\b/.test(lower) && /step\s+\d+/i.test(lower)) return "split-step";
  if (/\bsplit\b/.test(lower) || (/\bgarlic\b/.test(lower) && /\bonion/.test(lower))) {
    return "split-garlic-onion";
  }
  return "no-changes";
}

function isFixtureName(value: string): value is AskChangeFixture {
  return (ASK_CHANGE_FIXTURES as readonly string[]).includes(value);
}

function applyChangesAndValidate(options: {
  steps: AskChangeInputStep[];
  parsed: ParsedAiChange[];
  model: ThermomixModel;
  library: TechniqueLibrary;
  recipe: AskChangeRecipe;
  request: string;
}): ThermomixAskChangeResult {
  const { steps, parsed, model, library, recipe, request } = options;
  const originalById = new Map(steps.map((item) => [item.id, item.step]));
  const originalIndexById = new Map(steps.map((item, index) => [item.id, index]));
  const keywords = requestKeywords(request);
  const explicitSteps = explicitStepIndexes(request);
  const related = (change: ParsedAiChange, beforeSteps: ThermomixStepSetting[]): boolean => {
    if (explicitSteps.size > 0) {
      for (const step of beforeSteps) {
        const sourceIndexes = thermomixSourceStepIndexes(step);
        const positions = [step.stepIndex, ...sourceIndexes];
        if (positions.some((position) => explicitSteps.has(position))) return true;
      }
    }
    if (keywords.length === 0) return false;
    for (const step of beforeSteps) {
      if (tokensMatchRequest(stepSearchTokens(step, recipe, library), keywords)) return true;
    }
    for (const after of change.afterSteps) {
      const setting = after as ThermomixStepSetting;
      if (tokensMatchRequest(stepSearchTokens(setting, recipe, library), keywords)) return true;
    }
    if (change.kind === "inserted" && change.placeAfterStepId) {
      const anchor = originalById.get(change.placeAfterStepId);
      if (anchor && tokensMatchRequest(stepSearchTokens(anchor, recipe, library), keywords)) {
        return true;
      }
    }
    return false;
  };

  const working: ParsedAiChange[] = [];
  const seenSources = new Set<string>();
  const pendingById = new Map<string, ParsedAiChange>();
  parsed.forEach((change, index) => {
    const changeId = `change-${index + 1}`;
    if (change.kind === "inserted") {
      if (change.stepIds.length !== 0) throw invalidDiff();
    } else {
      if (change.stepIds.length !== 1) throw invalidDiff();
      const sourceId = change.stepIds[0]!;
      if (!originalById.has(sourceId)) throw invalidDiff();
      if (seenSources.has(sourceId)) throw invalidDiff();
      seenSources.add(sourceId);
    }
    if (change.kind === "inserted" || change.kind === "moved") {
      if (change.placeAfterStepId !== null) {
        if (!originalById.has(change.placeAfterStepId)) throw invalidDiff();
        if (change.kind === "moved" && change.placeAfterStepId === change.stepIds[0]) {
          throw invalidDiff();
        }
      }
    }
    pendingById.set(changeId, change);
    const beforeSteps = change.stepIds
      .map((id) => originalById.get(id))
      .filter((step): step is ThermomixStepSetting => Boolean(step));
    const beforeStep = beforeSteps[0];
    const afterStep = change.afterSteps[0] as ThermomixStepSetting | undefined;
    if (change.kind === "changed" && beforeStep && afterStep) {
      if (
        stableStringify(withoutStepIndexOrFlags(beforeStep)) ===
        stableStringify(withoutStepIndexOrFlags(afterStep))
      ) {
        return;
      }
    }
    if (change.kind === "moved" && beforeStep && afterStep) {
      const sourcePosition = originalIndexById.get(change.stepIds[0]!) ?? -1;
      const anchorPosition =
        change.placeAfterStepId === null
          ? -1
          : (originalIndexById.get(change.placeAfterStepId) ?? Number.NaN);
      const samePlace =
        (sourcePosition === 0 && change.placeAfterStepId === null) ||
        (Number.isInteger(anchorPosition) && anchorPosition === sourcePosition - 1);
      if (
        samePlace &&
        stableStringify(withoutStepIndexOrFlags(beforeStep)) ===
          stableStringify(withoutStepIndexOrFlags(afterStep))
      ) {
        return;
      }
    }
    if (!related(change, beforeSteps)) return;
    working.push(change);
  });

  if (working.length === 0) {
    return { status: "no_changes", summary: "No changes needed.", changes: [] };
  }

  // Never rewrite the whole recipe or touch most of it in one request.
  const touched = new Set<string>();
  for (const change of working) for (const id of change.stepIds) touched.add(id);
  if (steps.length > 1) {
    const limit = Math.max(1, Math.floor(steps.length * 0.75));
    if (touched.size >= steps.length || touched.size > limit) {
      throw new AskChangeError(
        "whole_recipe_rewrite",
        "That change would rewrite too much of the recipe. Try asking for smaller changes."
      );
    }
  }

  // Anchors must not point at steps another change removes or moves away.
  const movedOrRemoved = new Set<string>();
  for (const change of working) {
    if ((change.kind === "moved" || change.kind === "removed") && change.stepIds[0]) {
      movedOrRemoved.add(change.stepIds[0]!);
    }
  }
  for (const change of working) {
    if (
      (change.kind === "inserted" || change.kind === "moved") &&
      change.placeAfterStepId &&
      movedOrRemoved.has(change.placeAfterStepId)
    ) {
      throw invalidDiff();
    }
  }

  const usedIds = new Set(steps.map((item) => item.id));
  const claimedAfterIds = new Set<string>();
  const applied: AppliedChange[] = working.map((change, index) => {
    const changeNumber = index + 1;
    const afterIds = change.afterSteps.map((_step, stepNumber) => {
      const keepsSourceId =
        (change.kind === "changed" || change.kind === "moved" || change.kind === "split") &&
        stepNumber === 0;
      if (keepsSourceId) return change.stepIds[0]!;
      let nextId: string;
      if (change.kind === "split") {
        nextId = `${change.stepIds[0]!}-split-${stepNumber}`;
      } else {
        nextId = `change-${changeNumber}-new-${stepNumber + 1}`;
      }
      let candidate = nextId;
      let suffix = 2;
      while (usedIds.has(candidate) || claimedAfterIds.has(candidate)) {
        candidate = `${nextId}-${suffix}`;
        suffix += 1;
      }
      claimedAfterIds.add(candidate);
      return candidate;
    });
    return {
      id: `change-${index + 1}`,
      kind: change.kind,
      title: change.title || defaultChangeTitle(change.kind),
      aiId: change.aiId,
      sourceId: change.stepIds[0] ?? null,
      sourceIds: change.stepIds,
      placeAfterStepId:
        change.kind === "inserted" || change.kind === "moved" ? change.placeAfterStepId : null,
      afterIds,
      afterSteps: change.afterSteps,
    };
  });

  interface WorkingItem {
    id: string;
    step: ThermomixStepInput;
    original: boolean;
    touched: boolean;
  }
  const items: WorkingItem[] = steps.map((item) => ({
    id: item.id,
    step: { ...(item.step as ThermomixStepSetting), flags: undefined } as ThermomixStepInput,
    original: true,
    touched: false,
  }));
  const anchorTail = new Map<string, string>();

  const insertAfterAnchor = (newItems: WorkingItem[], anchorId: string | null): number => {
    const key = anchorId ?? "__start__";
    let insertIndex = anchorId === null ? 0 : items.findIndex((item) => item.id === anchorId) + 1;
    if (anchorId !== null && insertIndex <= 0) throw invalidDiff();
    const tailId = anchorTail.get(key);
    if (tailId) {
      const tailIndex = items.findIndex((item) => item.id === tailId);
      if (tailIndex >= 0) insertIndex = tailIndex + 1;
    }
    items.splice(insertIndex, 0, ...newItems);
    const last = newItems[newItems.length - 1];
    if (last) anchorTail.set(key, last.id);
    return insertIndex;
  };

  for (const change of applied) {
    if (change.kind === "changed" || change.kind === "split" || change.kind === "removed") {
      const sourceId = change.sourceId!;
      const index = items.findIndex((item) => item.id === sourceId);
      if (index < 0) throw invalidDiff();
      const replacement: WorkingItem[] = change.afterSteps.map((step, stepNumber) => ({
        id: change.afterIds[stepNumber]!,
        step: { ...step, flags: undefined } as ThermomixStepInput,
        original: false,
        touched: true,
      }));
      if (replacement.length === 0) items.splice(index, 1);
      else items.splice(index, 1, ...replacement);
      if (change.kind === "split" && replacement.length > 1) {
        // keep any later anchors after the first split piece as before
      }
    } else if (change.kind === "inserted") {
      const added: WorkingItem[] = change.afterSteps.map((step, stepNumber) => ({
        id: change.afterIds[stepNumber]!,
        step: { ...step, flags: undefined } as ThermomixStepInput,
        original: false,
        touched: true,
      }));
      insertAfterAnchor(added, change.placeAfterStepId);
    } else {
      const sourceId = change.sourceId!;
      const index = items.findIndex((item) => item.id === sourceId);
      if (index < 0) throw invalidDiff();
      const existing = items[index]!;
      items.splice(index, 1);
      const replacement: WorkingItem = {
        id: change.afterIds[0]!,
        step: { ...change.afterSteps[0]!, flags: undefined } as ThermomixStepInput,
        original: existing.original,
        touched: true,
      };
      insertAfterAnchor([replacement], change.placeAfterStepId);
    }
  }

  if (items.length === 0) throw invalidDiff();

  const proposedInput = items.map((item, index) => ({
    ...(item.step as Record<string, unknown>),
    stepIndex: index,
  }));
  const parsedProposed = parseThermomixStepsInput(proposedInput);
  if (!parsedProposed.ok) throw invalidDiff();
  const validated = validateThermomixSteps(model, parsedProposed.steps, library);
  const validatedByIndex = new Map(validated.steps.map((step, index) => [index, step] as const));

  const finalSteps: ThermomixStepSetting[] = items.map((item, index) => {
    if (item.original && !item.touched) {
      const originalStep = originalById.get(item.id)!;
      const next: ThermomixStepSetting = { ...originalStep, stepIndex: index };
      if (
        stableStringify(withoutStepIndex(originalStep)) !== stableStringify(withoutStepIndex(next))
      ) {
        throw invalidDiff();
      }
      return next;
    }
    const checked = validatedByIndex.get(index);
    if (!checked) throw invalidDiff();
    if (checked.flags.some((flag) => flag.severity === "error")) {
      throw invalidDiff();
    }
    const flags = [...checked.flags];
    if (checked.techniqueId === null && !flags.some((flag) => flag.code === "needs_settings")) {
      flags.unshift({ code: "needs_settings", severity: "warning", message: "Needs settings" });
    }
    return { ...checked, stepIndex: index, flags };
  });

  // Enforce untouched steps stayed byte-identical except for stepIndex renumbering.
  const finalById = new Map(finalSteps.map((step, index) => [items[index]!.id, step] as const));
  for (const item of items) {
    if (!item.original || item.touched) continue;
    const originalStep = originalById.get(item.id)!;
    const finalStep = finalById.get(item.id)!;
    if (
      stableStringify(withoutStepIndex(originalStep)) !==
      stableStringify(withoutStepIndex(finalStep))
    ) {
      throw invalidDiff();
    }
  }

  const finalIndexById = new Map(items.map((item, index) => [item.id, index] as const));
  const changes: ThermomixAskChange[] = applied.map((change) => {
    const before: ThermomixAskChangeStep[] = change.sourceIds.map((id) => ({
      id,
      stepIndex: originalIndexById.get(id) ?? 0,
      step: originalById.get(id)!,
    }));
    const after: ThermomixAskChangeStep[] = change.afterIds.map((id) => {
      const index = finalIndexById.get(id);
      if (index === undefined) throw invalidDiff();
      return { id, stepIndex: index, step: finalSteps[index]! };
    });
    const fields =
      change.kind === "split" && before[0]
        ? after.flatMap((entry) =>
            stepFieldChanges(before[0]!.step, entry.step, library)
              .filter(
                (field) => field.field !== "ingredientRefs" && field.field !== "sourceStepIndexes"
              )
              .map((field) => ({
                ...field,
                label: `Step ${entry.stepIndex + 1} ${field.label.toLowerCase()}`,
              }))
          )
        : (change.kind === "changed" || change.kind === "moved") && before[0] && after[0]
          ? stepFieldChanges(before[0].step, after[0].step, library)
          : [];
    const ids = [...new Set([...before.map((item) => item.id), ...after.map((item) => item.id)])];
    const indexes = [
      ...new Set([...before.map((item) => item.stepIndex), ...after.map((item) => item.stepIndex)]),
    ].sort((a, b) => a - b);
    return {
      id: change.id,
      kind: change.kind,
      title: change.title,
      stepIds: ids,
      stepIndexes: indexes,
      before,
      after,
      ...(change.kind === "inserted" || change.kind === "moved"
        ? { placeAfterStepId: change.placeAfterStepId }
        : {}),
      fields,
    };
  });

  const originalSummary = (rawSummaryFromParsed.get(parsed) ?? "").trim();
  const summary = originalSummary.slice(0, 300) || defaultSummary(changes.length);

  return { status: "changes", summary, changes, steps: finalSteps };
}

// Small side table so the summary survives filtering without threading another param.
const rawSummaryFromParsed = new WeakMap<ParsedAiChange[], string>();

function defaultChangeTitle(kind: ThermomixAskChangeKind): string {
  switch (kind) {
    case "changed":
      return "Change a step";
    case "inserted":
      return "Add a step";
    case "removed":
      return "Remove a step";
    case "moved":
      return "Move a step";
    case "split":
      return "Split a step";
    default:
      return "Change a step";
  }
}

function defaultSummary(count: number): string {
  return count === 1 ? "1 step changed." : `${count} steps changed.`;
}

export async function askThermomixChange(
  options: AskThermomixChangeOptions
): Promise<ThermomixAskChangeResult> {
  const {
    recipe,
    model,
    request,
    steps,
    settings,
    apiKey,
    library,
    fetchImpl,
    fallbackState,
    fixtureMode,
    fixture,
  } = options;
  if (!request.trim())
    throw new AskChangeError("invalid_request", "Describe what you want to change.");
  if (request.trim().length > 2000) {
    throw new AskChangeError("invalid_request", "Keep the request under 2000 characters.");
  }
  if (steps.length === 0)
    throw new AskChangeError("invalid_request", "Add at least one step first.");

  let rawAiText: string;
  let fixtureName: AskChangeFixture | null = null;
  if (fixtureMode) {
    if (fixture && fixture.trim()) {
      const requested = fixture.trim();
      if (!isFixtureName(requested)) {
        throw new AskChangeError("invalid_request", "Unknown mock fixture.");
      }
      fixtureName = requested;
    } else {
      fixtureName = detectFixture(request);
    }
    const fixtureResult = await runFixture(fixtureName, request, steps, recipe, model, library);
    rawAiText = typeof fixtureResult === "string" ? fixtureResult : JSON.stringify(fixtureResult);
  } else {
    if (!apiKey) {
      throw new AskChangeError("no_key", "No AI API key is saved. Add one in Settings.");
    }
    const prompt = buildAskChangePrompt(recipe, model, request.trim(), steps, library);
    rawAiText = await callAi(
      {
        provider: settings.aiProvider,
        apiKey,
        model: settings.aiModel,
        baseUrl: settings.aiBaseUrl,
        system: prompt.system,
        user: prompt.user,
        schema: ASK_CHANGE_SCHEMA,
        schemaName: "thermomix_ask_change",
        maxTokens: 4096,
        temperature: 0,
      },
      { fetchImpl, fallbackState }
    );
  }

  let raw: unknown;
  try {
    raw = parseAiJson(rawAiText);
  } catch {
    throw malformed();
  }
  let parsed: { summary: string; changes: ParsedAiChange[] };
  try {
    parsed = parseAiChanges(raw);
  } catch (err) {
    if (err instanceof AskChangeError) throw err;
    throw malformed();
  }
  if (!parsed.summary && parsed.changes.length === 0) parsed.summary = "No changes needed.";
  rawSummaryFromParsed.set(parsed.changes, parsed.summary);
  if (parsed.changes.length === 0) {
    return {
      status: "no_changes",
      summary: parsed.summary || "No changes needed.",
      changes: [],
    };
  }
  return applyChangesAndValidate({
    steps,
    parsed: parsed.changes,
    model,
    library,
    recipe,
    request,
  });
}
