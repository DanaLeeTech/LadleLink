import type {
  ThermomixAskChange,
  ThermomixAskChangeErrorCode,
  ThermomixAskChangeKind,
  ThermomixAskChangeResult,
  ThermomixAskChangeStep,
  ThermomixModel,
  ThermomixStepSetting,
} from "@ladlelink/types";
import { readToken } from "../auth-context";

export const ASK_CHANGE_KIND_LABELS: Record<ThermomixAskChangeKind, string> = {
  changed: "Modified",
  inserted: "Added",
  removed: "Removed",
  moved: "Moved",
  split: "Split",
};

export function askChangeKindLabel(kind: ThermomixAskChangeKind): string {
  return ASK_CHANGE_KIND_LABELS[kind] ?? "Modified";
}

export type AskChangeDecision = "accepted" | "rejected";

function stepNumber(entry: ThermomixAskChangeStep | undefined): number | null {
  return entry ? entry.stepIndex + 1 : null;
}

function countWord(count: number): string {
  if (count === 2) return "two";
  if (count === 3) return "three";
  return String(count);
}

/** Short plain-English summary built from the step numbers, e.g. "Step 2 becomes step 3, text edited". */
export function askChangeSummary(change: ThermomixAskChange): string {
  const beforeN = stepNumber(change.before[0]);
  const afterN = stepNumber(change.after[0]);
  if (change.kind === "split") {
    const count = change.after.length;
    return `Step ${beforeN ?? afterN ?? 1} is split into ${countWord(count)} steps`;
  }
  if (change.kind === "removed") return `Step ${beforeN ?? 1} is removed`;
  if (change.kind === "inserted") {
    const count = change.after.length;
    if (count === 1) return `New step added as step ${afterN ?? 1}`;
    return `${count} new steps added from step ${afterN ?? 1}`;
  }
  if (change.kind === "moved") {
    return `Step ${beforeN ?? "?"} moves to step ${afterN ?? "?"}`;
  }
  const beforeText = change.before[0]?.step.text ?? "";
  const afterText = change.after[0]?.step.text ?? "";
  const parts: string[] = [];
  if (beforeText !== afterText) parts.push("text edited");
  const fieldNames = [
    ...new Set(change.fields.map((field) => field.label.trim().toLowerCase())),
  ].filter(Boolean);
  if (fieldNames.length === 1) parts.push(`${fieldNames[0]} changed`);
  else if (fieldNames.length > 1) parts.push(`${fieldNames.join(", ")} changed`);
  const detail = parts.length ? parts.join(" and ") : "changed";
  if (beforeN !== null && afterN !== null && beforeN !== afterN) {
    return `Step ${beforeN} becomes step ${afterN}, ${detail}`;
  }
  if (detail === "text edited") return `Step ${beforeN ?? afterN ?? 1} text edited`;
  return `Step ${beforeN ?? afterN ?? 1} ${detail}`;
}

export class ThermomixAskChangeRequestError extends Error {
  readonly code: ThermomixAskChangeErrorCode | "unknown";
  readonly status: number;

  constructor(message: string, code: ThermomixAskChangeErrorCode | "unknown", status: number) {
    super(message);
    this.name = "ThermomixAskChangeRequestError";
    this.code = code;
    this.status = status;
  }
}

export function friendlyAskChangeError(error: unknown): string {
  const code = error instanceof ThermomixAskChangeRequestError ? error.code : "unknown";
  if (code === "out_of_credits" || code === "ai_unavailable") {
    return "Thermomix AI is unavailable or out of credits right now. Check Settings or try again later.";
  }
  if (code === "timeout") return "Thermomix AI took too long to answer. Try again.";
  if (code === "no_key") return "Add an AI API key in Settings before asking for changes.";
  if (code === "whole_recipe_rewrite") {
    return "That change would rewrite too much of the recipe. Try asking for smaller changes.";
  }
  if (code === "invalid_diff") return "Couldn't use that suggestion safely, try rewording it.";
  return "Couldn't make that change, try rewording it.";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function parseAskStep(value: unknown): ThermomixAskChangeStep {
  if (!isRecord(value) || typeof value.id !== "string" || !isRecord(value.step)) {
    throw new Error("The suggested change could not be read.");
  }
  if (!Number.isInteger(value.stepIndex)) {
    throw new Error("The suggested change could not be read.");
  }
  return {
    id: value.id,
    stepIndex: value.stepIndex as number,
    step: value.step as unknown as ThermomixStepSetting,
  };
}

function parseAskChange(value: unknown): ThermomixAskChange {
  if (
    !isRecord(value) ||
    typeof value.id !== "string" ||
    typeof value.kind !== "string" ||
    !["changed", "inserted", "removed", "moved", "split"].includes(value.kind) ||
    typeof value.title !== "string" ||
    !Array.isArray(value.stepIds) ||
    !value.stepIds.every((id) => typeof id === "string") ||
    !Array.isArray(value.stepIndexes) ||
    !value.stepIndexes.every((index) => Number.isInteger(index)) ||
    !Array.isArray(value.before) ||
    !Array.isArray(value.after) ||
    !Array.isArray(value.fields) ||
    (value.placeAfterStepId !== undefined &&
      value.placeAfterStepId !== null &&
      typeof value.placeAfterStepId !== "string")
  ) {
    throw new Error("The suggested change could not be read.");
  }
  const fields = value.fields.map((field) => {
    if (
      !isRecord(field) ||
      typeof field.field !== "string" ||
      typeof field.label !== "string" ||
      typeof field.from !== "string" ||
      typeof field.to !== "string"
    ) {
      throw new Error("The suggested change could not be read.");
    }
    return { field: field.field, label: field.label, from: field.from, to: field.to };
  });
  return {
    id: value.id,
    kind: value.kind as ThermomixAskChangeKind,
    title: value.title,
    stepIds: value.stepIds as string[],
    stepIndexes: value.stepIndexes as number[],
    before: value.before.map(parseAskStep),
    after: value.after.map(parseAskStep),
    ...(typeof value.placeAfterStepId === "string" || value.placeAfterStepId === null
      ? { placeAfterStepId: value.placeAfterStepId }
      : {}),
    fields,
  };
}

export function parseThermomixAskChangeResult(value: unknown): ThermomixAskChangeResult {
  if (
    !isRecord(value) ||
    (value.status !== "changes" && value.status !== "no_changes") ||
    typeof value.summary !== "string" ||
    !Array.isArray(value.changes)
  ) {
    throw new Error("The suggested change could not be read.");
  }
  const changes = value.changes.map(parseAskChange);
  if (value.status === "no_changes") {
    return { status: "no_changes", summary: value.summary, changes: [] };
  }
  if (!Array.isArray(value.steps)) {
    throw new Error("The suggested change could not be read.");
  }
  return {
    status: "changes",
    summary: value.summary,
    changes,
    steps: value.steps as ThermomixStepSetting[],
  };
}

export async function askThermomixChangeRequest(input: {
  recipeId: string;
  model: ThermomixModel;
  request: string;
  steps: Array<{ id: string; step: ThermomixStepSetting }>;
  fixture?: string;
}): Promise<ThermomixAskChangeResult> {
  const headers = new Headers();
  headers.set("Content-Type", "application/json");
  const token = readToken();
  if (token) headers.set("Authorization", `Bearer ${token}`);
  let res: Response;
  try {
    res = await fetch(
      `/api/thermomix/conversions/${encodeURIComponent(input.recipeId)}/ask-change`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          model: input.model,
          request: input.request,
          steps: input.steps.map(({ id, step }) => ({ ...step, id })),
          ...(input.fixture ? { fixture: input.fixture } : {}),
        }),
      }
    );
  } catch {
    throw new ThermomixAskChangeRequestError(
      "Couldn't make that change, try rewording it.",
      "unknown",
      0
    );
  }
  let data: unknown = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  if (!res.ok) {
    const code =
      isRecord(data) &&
      typeof data.code === "string" &&
      [
        "invalid_request",
        "no_key",
        "out_of_credits",
        "ai_unavailable",
        "timeout",
        "malformed_response",
        "invalid_diff",
        "whole_recipe_rewrite",
      ].includes(data.code)
        ? (data.code as ThermomixAskChangeErrorCode)
        : "unknown";
    const message =
      isRecord(data) && typeof data.error === "string"
        ? data.error
        : "Couldn't make that change, try rewording it.";
    throw new ThermomixAskChangeRequestError(message, code, res.status);
  }
  try {
    return parseThermomixAskChangeResult(data);
  } catch {
    throw new ThermomixAskChangeRequestError(
      "Couldn't make that change, try rewording it.",
      "malformed_response",
      res.status
    );
  }
}

function cloneStep(step: ThermomixStepSetting): ThermomixStepSetting {
  return JSON.parse(JSON.stringify(step)) as ThermomixStepSetting;
}

/** Accepted changes always apply; undecided ones apply only when saving (includeUndecided). Rejected ones never apply. */
export function askChangeIdsToApply(
  changes: ThermomixAskChange[],
  decisions: Record<string, AskChangeDecision>,
  includeUndecided: boolean
): string[] {
  return changes
    .filter((change) => {
      const decision = decisions[change.id];
      return decision === "accepted" || (includeUndecided && !decision);
    })
    .map((change) => change.id);
}

/**
 * Apply the selected proposed changes to a snapshot of the edit form steps.
 * Unselected changes leave their steps exactly as they were; steps are renumbered.
 */
export function applyThermomixAskChanges(
  base: Array<{ id: string; step: ThermomixStepSetting }>,
  changes: ThermomixAskChange[],
  acceptedIds: Iterable<string>
): Array<{ id: string; step: ThermomixStepSetting }> {
  const accepted = new Set(acceptedIds);
  const items = base.map((item) => ({ id: item.id, step: cloneStep(item.step) }));
  const anchorTail = new Map<string, string>();

  function insertAfterAnchor(
    added: Array<{ id: string; step: ThermomixStepSetting }>,
    anchorId: string | null
  ) {
    const key = anchorId ?? "__start__";
    let index = anchorId === null ? 0 : items.findIndex((item) => item.id === anchorId) + 1;
    if (anchorId !== null && index <= 0) {
      throw new Error("Could not apply that change.");
    }
    const tailId = anchorTail.get(key);
    if (tailId) {
      const tailIndex = items.findIndex((item) => item.id === tailId);
      if (tailIndex >= 0) index = tailIndex + 1;
    }
    items.splice(index, 0, ...added);
    const last = added[added.length - 1];
    if (last) anchorTail.set(key, last.id);
  }

  for (const change of changes) {
    if (!accepted.has(change.id)) continue;
    if (change.kind === "changed" || change.kind === "split" || change.kind === "removed") {
      const sourceId = change.before[0]?.id;
      if (!sourceId) throw new Error("Could not apply that change.");
      const index = items.findIndex((item) => item.id === sourceId);
      if (index < 0) throw new Error("Could not apply that change.");
      if (change.kind === "removed") {
        items.splice(index, 1);
      } else {
        const replacement = change.after.map((item) => ({
          id: item.id,
          step: cloneStep(item.step),
        }));
        if (replacement.length === 0) throw new Error("Could not apply that change.");
        items.splice(index, 1, ...replacement);
      }
    } else if (change.kind === "inserted") {
      const added = change.after.map((item) => ({
        id: item.id,
        step: cloneStep(item.step),
      }));
      insertAfterAnchor(added, change.placeAfterStepId ?? null);
    } else if (change.kind === "moved") {
      const sourceId = change.before[0]?.id;
      const replacementStep = change.after[0];
      if (!sourceId || !replacementStep) throw new Error("Could not apply that change.");
      const index = items.findIndex((item) => item.id === sourceId);
      if (index < 0) throw new Error("Could not apply that change.");
      items.splice(index, 1);
      insertAfterAnchor(
        [{ id: replacementStep.id, step: cloneStep(replacementStep.step) }],
        change.placeAfterStepId ?? null
      );
    }
  }
  return items.map((item, index) => ({
    id: item.id,
    step: { ...item.step, stepIndex: index },
  }));
}
