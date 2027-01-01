import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  Link,
  Navigate,
  useLocation,
  useNavigate,
  useParams,
  useSearchParams,
} from "react-router-dom";
import type {
  Recipe,
  RecipeInput,
  ThermomixAskChange,
  ThermomixConversion,
  ThermomixFlag,
  ThermomixModel,
  ThermomixSettingsResponse,
  ThermomixStepSetting,
  ThermomixSubStepSetting,
  ThermomixTechniqueSetting,
} from "@ladlelink/types";
import {
  formatThermomixStepText,
  isThermomixModel,
  sectionTitleAt,
  thermomixSourceStepIndexes,
} from "@ladlelink/types";
import {
  ThermomixOriginalSteps,
  ThermomixStepBadges,
  ThermomixStepChips,
} from "../components/ThermomixStepChips";
import { ThermomixRegenerateControl } from "../components/ThermomixRegenerateControl";
import { AskChangeSheet, type AskChangeSheetStage } from "../components/AskChangeSheet";
import { AskChangeReviewCard } from "../components/AskChangeReviewCard";
import { useRepository } from "../data/RepositoryProvider";
import { isDemoMode } from "../data/demo";
import {
  applyThermomixAskChanges,
  askChangeIdsToApply,
  askThermomixChangeRequest,
  friendlyAskChangeError,
  type AskChangeDecision,
} from "../lib/thermomix-ask-change";
import { newId } from "../lib/id";
import {
  convertForThermomix,
  fetchThermomixConversion,
  fetchThermomixProfiles,
  pushThermomixCookidoo,
  regenerateThermomixVersion,
  saveThermomixConversion,
  saveThermomixCustomTechnique,
  saveThermomixOverride,
  validateThermomixStepSettings,
  type ThermomixProfilesPayload,
  thermomixTimeFields,
  thermomixTimeSeconds,
} from "../lib/thermomix";
import { fetchThermomixSettings } from "../lib/thermomix-settings";
import { createSingleFlightGate, isThermomixRegeneratedArrival } from "../lib/thermomix-regenerate";
import { usePopoverPosition } from "../lib/popover-position";

const COMMON_TEMPERATURES = [
  37, 40, 45, 50, 55, 60, 65, 70, 75, 80, 85, 90, 95, 100, 105, 110, 115, 120,
];
const SPEED_OPTIONS = [
  "0.5",
  "1",
  "2",
  "3",
  "3.5",
  "4",
  "5",
  "6",
  "7",
  "8",
  "9",
  "10",
  "spoon",
  "turbo",
  "dough",
];

interface EditableStep {
  stepIndex: number;
  stableId?: string;
  text: string;
  sourceStepIndexes?: number[];
  reordered?: boolean;
  techniqueId: string | null;
  timeMinutes: string;
  timeSeconds: string;
  temperature: string;
  speed: string;
  reverse: boolean;
  mode: string;
  accessory?: string;
  turboPulseSec?: number;
  subSteps?: ThermomixSubStepSetting[];
  note?: string;
  varomaSuggestion?: string;
  cleaningNote?: string;
  ingredientRefs?: number[];
  flags: ThermomixFlag[];
}

function settingToEditable(
  setting: ThermomixStepSetting,
  recipeSteps: string[],
  stableId?: string
): EditableStep {
  const time = thermomixTimeFields(setting.timeSec);
  const fallbackText = thermomixSourceStepIndexes(setting)
    .map((index) => recipeSteps[index] ?? "")
    .filter(Boolean)
    .join(" ");
  return {
    stepIndex: setting.stepIndex,
    ...(stableId ? { stableId } : {}),
    text: setting.text ?? fallbackText,
    ...(setting.sourceStepIndexes?.length
      ? { sourceStepIndexes: [...setting.sourceStepIndexes] }
      : {}),
    ...(setting.reordered ? { reordered: true } : {}),
    techniqueId: setting.techniqueId,
    timeMinutes: time.minutes,
    timeSeconds: time.seconds,
    temperature:
      setting.temperature === "varoma"
        ? "varoma"
        : typeof setting.temperature === "number"
          ? String(setting.temperature)
          : "",
    speed: setting.speed ?? "",
    reverse: Boolean(setting.reverse),
    mode: setting.mode ?? "",
    ...(setting.accessory ? { accessory: setting.accessory } : {}),
    ...(setting.turboPulseSec !== undefined ? { turboPulseSec: setting.turboPulseSec } : {}),
    ...(setting.subSteps?.length ? { subSteps: setting.subSteps } : {}),
    ...(setting.note ? { note: setting.note } : {}),
    ...(setting.varomaSuggestion ? { varomaSuggestion: setting.varomaSuggestion } : {}),
    ...(setting.cleaningNote ? { cleaningNote: setting.cleaningNote } : {}),
    ...(setting.ingredientRefs?.length ? { ingredientRefs: setting.ingredientRefs } : {}),
    flags: setting.flags ?? [],
  };
}

function editableToTechniqueSetting(step: EditableStep): ThermomixTechniqueSetting {
  const setting: ThermomixTechniqueSetting = {};
  const timeSec = thermomixTimeSeconds(step.timeMinutes, step.timeSeconds);
  if (timeSec !== undefined) setting.timeSec = timeSec;
  if (step.temperature === "varoma") setting.temperature = "varoma";
  else if (step.temperature.trim() !== "") {
    const temperature = Number(step.temperature);
    if (Number.isFinite(temperature)) setting.temperature = temperature;
  }
  if (step.speed) setting.speed = step.speed;
  setting.reverse = step.reverse;
  if (step.mode) setting.mode = step.mode;
  if (step.accessory) setting.accessory = step.accessory;
  if (step.turboPulseSec !== undefined) setting.turboPulseSec = step.turboPulseSec;
  return setting;
}

function editableToSetting(step: EditableStep): ThermomixStepSetting {
  return {
    stepIndex: step.stepIndex,
    text: step.text,
    ...(step.sourceStepIndexes?.length ? { sourceStepIndexes: [...step.sourceStepIndexes] } : {}),
    ...(step.reordered ? { reordered: true } : {}),
    techniqueId: step.techniqueId,
    ...editableToTechniqueSetting(step),
    ...(step.ingredientRefs?.length ? { ingredientRefs: step.ingredientRefs } : {}),
    ...(step.subSteps?.length
      ? { subSteps: step.subSteps.map((sub) => ({ ...sub, flags: sub.flags ?? [] })) }
      : {}),
    ...(step.note ? { note: step.note } : {}),
    ...(step.varomaSuggestion ? { varomaSuggestion: step.varomaSuggestion } : {}),
    ...(step.cleaningNote ? { cleaningNote: step.cleaningNote } : {}),
    flags: step.flags,
  };
}

/** Converted steps 0..M-1 (not a fixed 1:1 copy of the recipe step list). */
function editableStepsFrom(sourceSteps: ThermomixStepSetting[], recipe: Recipe): EditableStep[] {
  const ordered = [...sourceSteps].sort((a, b) => a.stepIndex - b.stepIndex);
  if (ordered.length) return ordered.map((step) => settingToEditable(step, recipe.steps));
  return recipe.steps.map((text, index) => ({
    stepIndex: index,
    text,
    techniqueId: null,
    timeMinutes: "",
    timeSeconds: "",
    temperature: "",
    speed: "",
    reverse: false,
    mode: "",
    flags: [],
  }));
}

const MODE_LABELS: Record<string, string> = {
  open_cooking: "Open Cooking",
  browning: "Browning",
  steaming: "Steaming",
  dough: "Dough",
  blend: "Blend",
  egg_boiler: "Egg Boiler",
  kettle: "Kettle",
  thicken: "Thicken",
  rice_cooker: "Rice Cooker",
  slow_cook: "Slow Cook",
  sous_vide: "Sous-vide",
  fermentation: "Fermentation",
  warm_up: "Warm Up",
  turbo: "Turbo",
  pre_clean: "Pre-clean",
  peeler: "Peeler",
  grating: "Grating",
  slicing: "Slicing",
  spiralizing: "Spiralizing",
  sensor: "Sensor",
  sugar_stages: "Sugar Stages",
  high_temperature: "High Temp",
  manual: "Manual",
};

/** "slow_cook" → "Slow Cook"; unknown stored modes are shown as written, with underscores spaced. */
export function thermomixModeLabel(mode: string): string {
  const key = mode
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_");
  if (MODE_LABELS[key]) return MODE_LABELS[key]!;
  const spaced = mode.trim().replace(/_/g, " ");
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

function uniqueOptions(values: string[], current: string): string[] {
  const result = [...values];
  if (current && !result.includes(current)) result.push(current);
  return result;
}

export function ThermomixReviewPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const repo = useRepository();
  const [searchParams] = useSearchParams();
  const available = !isDemoMode() && !repo.isNative();
  const arrivedFromRegeneration = isThermomixRegeneratedArrival(location.state);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const headingFocused = useRef(false);
  const regenerateGate = useRef(createSingleFlightGate()).current;

  const [recipe, setRecipe] = useState<Recipe | null>(null);
  const [settings, setSettings] = useState<ThermomixSettingsResponse | null>(null);
  const [profiles, setProfiles] = useState<ThermomixProfilesPayload | null>(null);
  const [steps, setSteps] = useState<EditableStep[]>([]);
  const [dirtySteps, setDirtySteps] = useState<Set<number>>(new Set());
  const [savedConversion, setSavedConversion] = useState<ThermomixConversion | null>(null);
  const [outdated, setOutdated] = useState(false);
  const [validationFlags, setValidationFlags] = useState<Record<number, ThermomixFlag[]>>({});
  const [loading, setLoading] = useState(true);
  const [loadingMessage, setLoadingMessage] = useState("Loading recipe…");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [savedMessage, setSavedMessage] = useState<string | null>(null);
  const [copyBusy, setCopyBusy] = useState(false);
  const [cookidooBusy, setCookidooBusy] = useState(false);
  const [cookidooMessage, setCookidooMessage] = useState<string | null>(null);
  const [cookidooError, setCookidooError] = useState<string | null>(null);
  const [learningBusy, setLearningBusy] = useState<number | null>(null);
  const [learningMessages, setLearningMessages] = useState<Record<number, string>>({});
  const [learningErrors, setLearningErrors] = useState<Record<number, string>>({});
  const [customOpen, setCustomOpen] = useState<number | null>(null);
  const [customLabel, setCustomLabel] = useState("");
  const [retryKey, setRetryKey] = useState(0);
  const [hasStoredConversion, setHasStoredConversion] = useState(false);
  const [regenerateConfirm, setRegenerateConfirm] = useState(false);
  const [moreActionsOpen, setMoreActionsOpen] = useState(false);
  const moreActionsRef = useRef<HTMLDivElement>(null);
  const moreActionsButtonRef = useRef<HTMLButtonElement>(null);
  const moreActionsMenuRef = useRef<HTMLDivElement>(null);
  const desktopRegenerateRef = useRef<HTMLButtonElement>(null);
  const regenerateReturnRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const more = moreActionsButtonRef.current;
    regenerateReturnRef.current =
      more && more.offsetParent !== null ? more : desktopRegenerateRef.current;
  });
  useEffect(() => {
    if (!moreActionsOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setMoreActionsOpen(false);
        moreActionsButtonRef.current?.focus();
      }
    };
    const onPointer = (event: PointerEvent) => {
      if (!moreActionsRef.current?.contains(event.target as Node)) setMoreActionsOpen(false);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointer);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointer);
    };
  }, [moreActionsOpen]);
  usePopoverPosition(moreActionsOpen, moreActionsButtonRef, moreActionsMenuRef);
  const [regenerating, setRegenerating] = useState(false);
  const [regenerateError, setRegenerateError] = useState<string | null>(null);
  const [askSheetOpen, setAskSheetOpen] = useState(false);
  const [askSheetStage, setAskSheetStage] = useState<AskChangeSheetStage>("typing");
  const [askRequestText, setAskRequestText] = useState("");
  const [askSheetError, setAskSheetError] = useState<string | null>(null);
  const askRequestSeq = useRef(0);
  const askButtonRef = useRef<HTMLButtonElement>(null);
  const [askReview, setAskReview] = useState<{
    request: string;
    summary: string;
    changes: ThermomixAskChange[];
    base: Array<{ id: string; step: ThermomixStepSetting }>;
    baseEditable: EditableStep[];
    baseDirty: Set<number>;
    baseSavedConversion: ThermomixConversion | null;
    baseSavedMessage: string | null;
    baseValidationFlags: Record<number, ThermomixFlag[]>;
    decisions: Record<string, AskChangeDecision>;
  } | null>(null);
  const [askReviewEpoch, setAskReviewEpoch] = useState(0);
  const [askAppliedNotice, setAskAppliedNotice] = useState<string | null>(null);
  const [askManualEdits, setAskManualEdits] = useState<Record<string, EditableStep>>({});

  const queryModelRaw = searchParams.get("model");
  const queryModel = isThermomixModel(queryModelRaw) ? queryModelRaw : null;
  const reconvert = searchParams.get("reconvert") === "1";
  const model: ThermomixModel | null = queryModel ?? settings?.defaultModel ?? null;

  useEffect(() => {
    if (!arrivedFromRegeneration || loading || !recipe || headingFocused.current) return;
    headingFocused.current = true;
    headingRef.current?.focus();
    navigate(`${location.pathname}${location.search}`, { replace: true, state: null });
  }, [arrivedFromRegeneration, loading, recipe, navigate, location.pathname, location.search]);

  useEffect(() => {
    if (!available || !id) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    async function load() {
      setLoading(true);
      setError(null);
      setSavedMessage(null);
      setCookidooMessage(null);
      setCookidooError(null);
      setLearningMessages({});
      setLearningErrors({});
      setCustomOpen(null);
      setRegenerateConfirm(false);
      setRegenerateError(null);
      setHasStoredConversion(false);
      setAskSheetOpen(false);
      setAskSheetStage("typing");
      setAskSheetError(null);
      setAskRequestText("");
      setAskReview(null);
      setAskAppliedNotice(null);
      setAskManualEdits({});
      askRequestSeq.current += 1;
      try {
        setLoadingMessage("Loading recipe…");
        const [loadedRecipe, loadedSettings] = await Promise.all([
          repo.getRecipe(id!),
          fetchThermomixSettings(),
        ]);
        if (cancelled) return;
        setRecipe(loadedRecipe);
        setSettings(loadedSettings);
        if (!loadedSettings.enabled) {
          setLoading(false);
          return;
        }
        const loadedProfiles = await fetchThermomixProfiles();
        if (cancelled) return;
        setProfiles(loadedProfiles);
        const targetModel = queryModel ?? loadedSettings.defaultModel;
        let conversion: ThermomixConversion | null = null;
        let stepsSource: ThermomixStepSetting[] | null = null;
        let initialOutdated = false;
        let hadStored = false;
        setLoadingMessage("Loading saved Thermomix version…");
        const lookup = await fetchThermomixConversion(id!, targetModel);
        if (cancelled) return;
        if (lookup.conversion) {
          conversion = lookup.conversion;
          stepsSource = lookup.conversion.steps;
          initialOutdated = lookup.outdated;
          hadStored = true;
        }
        if (!stepsSource) {
          setLoadingMessage("Converting with AI… this can take a few seconds.");
          const draft = await convertForThermomix({
            recipeId: id!,
            model: targetModel,
          });
          if (cancelled) return;
          stepsSource = draft.steps;
          initialOutdated = false;
        }
        const editable = editableStepsFrom(stepsSource!, loadedRecipe);
        if (cancelled) return;
        setSteps(editable);
        setValidationFlags(
          Object.fromEntries(editable.map((step) => [step.stepIndex, step.flags]))
        );
        setSavedConversion(conversion);
        setHasStoredConversion(true);
        setOutdated(initialOutdated);
        setDirtySteps(new Set());
        if (reconvert && hadStored) setRegenerateConfirm(true);
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : "Could not load the Thermomix review.");
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, [available, id, repo, queryModel, reconvert, retryKey]);

  // Re-validate edited steps (debounced) so flags stay inline and truthful.
  useEffect(() => {
    if (!model || !settings?.enabled || !profiles || loading || !recipe) return;
    if (steps.length === 0) return;
    const timer = setTimeout(() => {
      void validateThermomixStepSettings(model, steps.map(editableToSetting))
        .then((result) => {
          setValidationFlags(
            Object.fromEntries(result.steps.map((step) => [step.stepIndex, step.flags]))
          );
        })
        .catch(() => undefined);
    }, 300);
    return () => clearTimeout(timer);
  }, [steps, model, settings?.enabled, profiles, loading, recipe]);

  const temperatureOptions = useMemo(() => {
    const rawSteps = profiles?.profiles[model ?? ""]?.temperature?.steps;
    const stepsValue =
      rawSteps && rawSteps.status !== "UNVERIFIED" && Array.isArray(rawSteps.value)
        ? rawSteps.value.filter((value): value is number => typeof value === "number")
        : [];
    const base = stepsValue.length ? stepsValue : COMMON_TEMPERATURES;
    return Array.from(new Set(base)).sort((a, b) => a - b);
  }, [profiles, model]);

  function clearLearningMessage(stepIndex: number) {
    setLearningMessages((prev) => {
      if (!(stepIndex in prev)) return prev;
      const next = { ...prev };
      delete next[stepIndex];
      return next;
    });
    setLearningErrors((prev) => {
      if (!(stepIndex in prev)) return prev;
      const next = { ...prev };
      delete next[stepIndex];
      return next;
    });
  }

  function updateStep(stepIndex: number, patch: Partial<EditableStep>) {
    const current = steps.find((step) => step.stepIndex === stepIndex);
    if (askReview && current?.stableId) {
      const stableId = current.stableId;
      setAskManualEdits((prev) => ({ ...prev, [stableId]: { ...current, ...patch } }));
    }
    setSteps((prev) =>
      prev.map((step) => (step.stepIndex === stepIndex ? { ...step, ...patch } : step))
    );
    setDirtySteps((prev) => new Set(prev).add(stepIndex));
    setValidationFlags((prev) => ({ ...prev, [stepIndex]: [] }));
    setSavedConversion(null);
    setSavedMessage(null);
    setCookidooMessage(null);
    setCookidooError(null);
    clearLearningMessage(stepIndex);
  }

  function openAskSheet(prefill?: string) {
    setAskSheetStage("typing");
    setAskSheetError(null);
    if (prefill !== undefined) setAskRequestText(prefill);
    setAskSheetOpen(true);
  }

  function closeAskSheet() {
    setAskSheetOpen(false);
    setAskSheetStage("typing");
    setAskSheetError(null);
  }

  async function onAskSubmit() {
    if (!recipe || !model) return;
    const request = askRequestText.trim();
    if (!request) return;
    const seq = (askRequestSeq.current += 1);
    const usedIds = new Set<string>();
    const baseEditable = steps.map((step, index) => {
      let id =
        step.stableId && !usedIds.has(step.stableId)
          ? step.stableId
          : `ask-${index}-${newId().slice(0, 8)}`;
      while (usedIds.has(id)) id = `ask-${index}-${newId().slice(0, 8)}`;
      usedIds.add(id);
      return { ...step, stableId: id };
    });
    const base = baseEditable.map((step) => ({
      id: step.stableId!,
      step: editableToSetting(step),
    }));
    setAskSheetStage("loading");
    setAskSheetError(null);
    try {
      const result = await askThermomixChangeRequest({
        recipeId: recipe.id,
        model,
        request,
        steps: base,
      });
      if (seq !== askRequestSeq.current) return;
      if (result.status === "no_changes") {
        setAskSheetStage("no_changes");
        return;
      }
      setAskReview({
        request,
        summary: result.summary,
        changes: result.changes,
        base,
        baseEditable,
        baseDirty: new Set(dirtySteps),
        baseSavedConversion: savedConversion,
        baseSavedMessage: savedMessage,
        baseValidationFlags: validationFlags,
        decisions: {},
      });
      setAskReviewEpoch((value) => value + 1);
      setSteps(baseEditable);
      setAskManualEdits({});
      setAskAppliedNotice(null);
      setAskSheetOpen(false);
      setAskSheetStage("typing");
      setAskSheetError(null);
    } catch (err) {
      if (seq !== askRequestSeq.current) return;
      setAskSheetStage("error");
      setAskSheetError(friendlyAskChangeError(err));
    }
  }

  function buildReviewSteps(
    reviewState: NonNullable<typeof askReview>,
    decisions: Record<string, AskChangeDecision>,
    includeUndecided: boolean,
    manualEdits: Record<string, EditableStep> = askManualEdits
  ): EditableStep[] {
    if (!recipe) return [];
    const applied = applyThermomixAskChanges(
      reviewState.base,
      reviewState.changes,
      askChangeIdsToApply(reviewState.changes, decisions, includeUndecided)
    );
    return applied.map(({ id, step }) => {
      const edited = manualEdits[id];
      if (edited) return { ...edited, stepIndex: step.stepIndex, stableId: id };
      return settingToEditable(step, recipe.steps, id);
    });
  }

  function dirtyIndexesFor(
    editable: EditableStep[],
    reviewState: NonNullable<typeof askReview>,
    decisions: Record<string, AskChangeDecision>
  ): Set<number> {
    const dirtyIds = new Set<string>();
    reviewState.baseEditable.forEach((step, index) => {
      if (reviewState.baseDirty.has(index) && step.stableId) dirtyIds.add(step.stableId);
    });
    for (const change of reviewState.changes) {
      if (decisions[change.id] !== "accepted") continue;
      for (const entry of [...change.before, ...change.after]) dirtyIds.add(entry.id);
    }
    for (const id of Object.keys(askManualEdits)) dirtyIds.add(id);
    return new Set(
      editable
        .filter((step) => step.stableId && dirtyIds.has(step.stableId))
        .map((step) => step.stepIndex)
    );
  }

  function applyAskDecisions(
    nextDecisions: Record<string, AskChangeDecision>,
    closeReview = false
  ) {
    if (!askReview || !recipe) return;
    let editable: EditableStep[];
    try {
      editable = buildReviewSteps(askReview, nextDecisions, false);
    } catch {
      return;
    }
    const dirty = dirtyIndexesFor(editable, askReview, nextDecisions);
    setSteps(editable);
    setValidationFlags(Object.fromEntries(editable.map((step) => [step.stepIndex, step.flags])));
    setDirtySteps(dirty);
    setSavedConversion(null);
    setSavedMessage(null);
    setCookidooMessage(null);
    setCookidooError(null);
    setLearningMessages({});
    setLearningErrors({});
    const allDecided = askReview.changes.every((change) => nextDecisions[change.id]);
    if (closeReview || allDecided) {
      setAskReview(null);
      setAskManualEdits({});
      const acceptedAny = askReview.changes.some(
        (change) => nextDecisions[change.id] === "accepted"
      );
      setAskAppliedNotice(
        acceptedAny
          ? "Changes applied to the edit form. Save Thermomix version to keep them."
          : null
      );
    } else {
      setAskReview({ ...askReview, decisions: nextDecisions });
      setAskAppliedNotice(null);
    }
  }

  function onAcceptAskChange(changeId: string) {
    if (!askReview) return;
    applyAskDecisions({ ...askReview.decisions, [changeId]: "accepted" });
  }

  function onRejectAskChange(changeId: string) {
    if (!askReview) return;
    applyAskDecisions({ ...askReview.decisions, [changeId]: "rejected" });
  }

  function onAcceptAllAskChanges() {
    if (!askReview) return;
    const allAccepted: Record<string, AskChangeDecision> = {};
    for (const change of askReview.changes) allAccepted[change.id] = "accepted";
    applyAskDecisions(allAccepted, true);
  }

  function onRejectAllAskChanges() {
    if (!askReview) return;
    if (!recipe) return;
    const rejectedAll: Record<string, AskChangeDecision> = {};
    for (const change of askReview.changes) rejectedAll[change.id] = "rejected";
    let restored: EditableStep[];
    try {
      restored = buildReviewSteps(askReview, rejectedAll, false);
    } catch {
      restored = askReview.baseEditable;
    }
    setSteps(restored);
    setValidationFlags(Object.fromEntries(restored.map((step) => [step.stepIndex, step.flags])));
    setDirtySteps(dirtyIndexesFor(restored, askReview, rejectedAll));
    setSavedConversion(askReview.baseSavedConversion);
    setSavedMessage(askReview.baseSavedMessage);
    setCookidooMessage(null);
    setCookidooError(null);
    setLearningMessages({});
    setLearningErrors({});
    setAskReview(null);
    setAskManualEdits({});
    setAskAppliedNotice(null);
  }

  function onTechniqueChange(step: EditableStep, value: string) {
    const techniqueId = value || null;
    const defaults: ThermomixTechniqueSetting =
      (techniqueId && model && profiles?.techniqueSettings[techniqueId]?.[model]) || {};
    const time = thermomixTimeFields(defaults.timeSec);
    updateStep(step.stepIndex, {
      techniqueId,
      timeMinutes: time.minutes,
      timeSeconds: time.seconds,
      temperature:
        defaults.temperature === "varoma"
          ? "varoma"
          : typeof defaults.temperature === "number"
            ? String(defaults.temperature)
            : "",
      speed: defaults.speed ?? "",
      reverse: Boolean(defaults.reverse),
      mode: defaults.mode ?? "",
      accessory: defaults.accessory,
    });
  }

  function techniqueLabel(techniqueId: string | null): string {
    if (!techniqueId) return "manual";
    return (
      profiles?.techniques.find((technique) => technique.id === techniqueId)?.label ?? techniqueId
    );
  }

  async function onRemember(step: EditableStep) {
    if (!model || !step.techniqueId) return;
    setLearningBusy(step.stepIndex);
    clearLearningMessage(step.stepIndex);
    try {
      const result = await saveThermomixOverride({
        techniqueId: step.techniqueId,
        model,
        settings: editableToTechniqueSetting(step),
      });
      setProfiles((prev) =>
        prev
          ? {
              ...prev,
              libraryVersion: result.libraryVersion,
              overrides: [
                ...prev.overrides.filter(
                  (override) =>
                    !(
                      override.techniqueId === result.override.techniqueId &&
                      override.model === result.override.model
                    )
                ),
                result.override,
              ],
            }
          : prev
      );
      setDirtySteps((prev) => {
        const next = new Set(prev);
        next.delete(step.stepIndex);
        return next;
      });
      setLearningMessages((prev) => ({
        ...prev,
        [step.stepIndex]: `Remembered these settings for “${techniqueLabel(step.techniqueId)}” on ${model}.`,
      }));
    } catch (err) {
      setLearningErrors((prev) => ({
        ...prev,
        [step.stepIndex]: err instanceof Error ? err.message : "Could not save the override.",
      }));
    } finally {
      setLearningBusy(null);
    }
  }

  async function onSaveCustomTechnique(step: EditableStep) {
    if (!model) return;
    const label = customLabel.trim();
    if (!label) {
      setLearningErrors((prev) => ({ ...prev, [step.stepIndex]: "Enter a technique label." }));
      return;
    }
    setLearningBusy(step.stepIndex);
    clearLearningMessage(step.stepIndex);
    try {
      const result = await saveThermomixCustomTechnique({
        label,
        model,
        settings: editableToTechniqueSetting(step),
      });
      setProfiles((prev) =>
        prev
          ? {
              ...prev,
              libraryVersion: result.libraryVersion,
              customTechniques: [...prev.customTechniques, result.technique],
              techniques: [
                ...prev.techniques,
                {
                  id: result.technique.id,
                  label: result.technique.label,
                  models: result.technique.models,
                  status: result.technique.status,
                },
              ],
              techniqueSettings: {
                ...prev.techniqueSettings,
                [result.technique.id]: result.technique.settings,
              },
            }
          : prev
      );
      setSteps((prev) =>
        prev.map((item) =>
          item.stepIndex === step.stepIndex ? { ...item, techniqueId: result.technique.id } : item
        )
      );
      setDirtySteps((prev) => {
        const next = new Set(prev);
        next.delete(step.stepIndex);
        return next;
      });
      setCustomOpen(null);
      setCustomLabel("");
      setLearningMessages((prev) => ({
        ...prev,
        [step.stepIndex]: `Saved as new technique “${result.technique.label}”.`,
      }));
    } catch (err) {
      setLearningErrors((prev) => ({
        ...prev,
        [step.stepIndex]: err instanceof Error ? err.message : "Could not save the technique.",
      }));
    } finally {
      setLearningBusy(null);
    }
  }

  async function onSaveVersion() {
    if (!recipe || !model) return;
    setSaving(true);
    setError(null);
    setSavedMessage(null);
    setCookidooMessage(null);
    setCookidooError(null);
    try {
      let stepsToSave = steps;
      if (askReview) {
        try {
          stepsToSave = buildReviewSteps(askReview, askReview.decisions, true);
        } catch (applyErr) {
          setError(applyErr instanceof Error ? applyErr.message : "Could not apply that change.");
          return;
        }
      }
      const saved = await saveThermomixConversion(recipe.id, {
        model,
        steps: stepsToSave.map(editableToSetting),
        editedByUser: true,
      });
      setSavedConversion(saved);
      setHasStoredConversion(true);
      setOutdated(false);
      const savedEditable = editableStepsFrom(saved.steps, recipe);
      setSteps(savedEditable);
      setValidationFlags(
        Object.fromEntries(savedEditable.map((step) => [step.stepIndex, step.flags]))
      );
      setAskReview(null);
      setAskManualEdits({});
      setAskAppliedNotice(null);
      setAskSheetOpen(false);
      setAskSheetStage("typing");
      setAskSheetError(null);
      setSavedMessage("Thermomix version saved.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save the Thermomix version.");
    } finally {
      setSaving(false);
    }
  }

  async function onConfirmRegenerate() {
    if (!recipe || !model || !regenerateGate.acquire()) return;
    const recipeId = recipe.id;
    const targetModel = model;
    setRegenerateConfirm(false);
    setRegenerating(true);
    setRegenerateError(null);
    setError(null);
    setSavedMessage(null);
    setCookidooMessage(null);
    setCookidooError(null);
    try {
      await regenerateThermomixVersion({ recipeId, model: targetModel });
      const lookup = await fetchThermomixConversion(recipeId, targetModel);
      if (!lookup.conversion) {
        throw new Error("Could not read the regenerated Thermomix version.");
      }
      const saved = lookup.conversion;
      setSavedConversion(saved);
      setHasStoredConversion(true);
      setOutdated(lookup.outdated);
      const editable = editableStepsFrom(saved.steps, recipe);
      setSteps(editable);
      setValidationFlags(Object.fromEntries(editable.map((step) => [step.stepIndex, step.flags])));
      setDirtySteps(new Set());
      setAskReview(null);
      setAskManualEdits({});
      setAskAppliedNotice(null);
      setAskSheetOpen(false);
      setAskSheetStage("typing");
      setAskSheetError(null);
      setSavedMessage("Thermomix version regenerated.");
    } catch (err) {
      setRegenerateError(
        err instanceof Error
          ? err.message
          : "Could not regenerate the Thermomix version. The saved version was kept."
      );
    } finally {
      regenerateGate.release();
      setRegenerating(false);
    }
  }

  async function onSaveAsCopy() {
    if (!recipe || !model) return;
    setCopyBusy(true);
    setError(null);
    try {
      let stepsForCopy = steps;
      if (askReview) {
        try {
          stepsForCopy = buildReviewSteps(askReview, askReview.decisions, true);
        } catch (applyErr) {
          setError(applyErr instanceof Error ? applyErr.message : "Could not apply that change.");
          return;
        }
      }
      const copySteps = stepsForCopy.map((step) =>
        formatThermomixStepText(step.text, editableToSetting(step))
      );
      const input: RecipeInput = {
        title: `${recipe.title} (Thermomix ${model})`,
        servings: recipe.servings,
        ingredients: recipe.ingredients,
        steps: copySteps,
        ...(recipe.sections ? { sections: recipe.sections } : {}),
        tags: recipe.tags,
        notes: recipe.notes,
        photos: recipe.photos,
        sourceUrl: recipe.sourceUrl,
        measurementRegion: recipe.measurementRegion,
        measurementCountry: recipe.measurementCountry,
      };
      const created = await repo.createRecipe(input);
      navigate(`/recipes/${created.id}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save the copy.");
    } finally {
      setCopyBusy(false);
    }
  }

  async function onSendToCookidoo() {
    if (!recipe || !model || !savedConversion) return;
    setCookidooBusy(true);
    setCookidooMessage(null);
    setCookidooError(null);
    try {
      const result = await pushThermomixCookidoo({ recipeId: recipe.id, model });
      if (result.ok) {
        setCookidooMessage(result.id ? `${result.message} (${result.id})` : result.message);
      } else {
        setCookidooError(result.message);
      }
    } catch (err) {
      setCookidooError(
        err instanceof Error ? err.message : "Could not send the recipe to Cookidoo."
      );
    } finally {
      setCookidooBusy(false);
    }
  }

  if (!available) {
    return <Navigate to={id ? `/recipes/${id}` : "/"} replace />;
  }
  if (!loading && settings && !settings.enabled) {
    return <Navigate to={id ? `/recipes/${id}` : "/"} replace />;
  }
  if (loading) {
    return (
      <main className="panel">
        <h1 className="page-title">Thermomix review</h1>
        <p className="empty">{loadingMessage}</p>
      </main>
    );
  }
  if (error && (!recipe || !steps.length)) {
    return (
      <main className="panel">
        <h1 className="page-title">Thermomix review</h1>
        <p className="error">{error}</p>
        <div className="toolbar">
          <button className="btn" type="button" onClick={() => setRetryKey((value) => value + 1)}>
            Try again
          </button>
          <Link className="btn secondary" to={id ? `/recipes/${id}` : "/"}>
            Back
          </Link>
        </div>
      </main>
    );
  }
  if (!recipe || !model || !profiles) {
    return (
      <main className="panel">
        <p className="error">Thermomix review is not available for this recipe.</p>
        <Link to={id ? `/recipes/${id}` : "/"}>Back</Link>
      </main>
    );
  }

  const activeRecipe = recipe;
  const techniquesForModel = profiles.techniques.filter((technique) =>
    technique.models.includes(model)
  );
  const cookidooEnabled = settings?.cookidooEnabled === true;

  const review = askReview;
  const askAffectedIngredientRefs = new Set<number>();
  if (review) {
    for (const change of review.changes) {
      for (const entry of [...change.before, ...change.after]) {
        for (const ref of entry.step.ingredientRefs ?? []) askAffectedIngredientRefs.add(ref);
      }
    }
  }
  function renderEditableStep(step: EditableStep, displayIndex: number) {
    const sourceIndexes = step.sourceStepIndexes?.length
      ? step.sourceStepIndexes
      : [step.stepIndex];
    const primarySource = sourceIndexes[0] ?? step.stepIndex;
    const sectionTitle = sectionTitleAt(activeRecipe.sections, "steps", primarySource);
    const previousStep = displayIndex > 0 ? steps[displayIndex - 1] : undefined;
    const previousSource = previousStep
      ? (previousStep.sourceStepIndexes?.[0] ?? previousStep.stepIndex)
      : null;
    const previousTitle =
      previousSource !== null
        ? sectionTitleAt(activeRecipe.sections, "steps", previousSource)
        : null;
    const flags = validationFlags[step.stepIndex] ?? step.flags;
    const previewSetting = { ...editableToSetting(step), flags };
    const dirty = dirtySteps.has(step.stepIndex);
    const speedChoices = uniqueOptions(SPEED_OPTIONS, step.speed);
    const temperatureChoices = temperatureOptions.map(String);
    const currentTemp = step.temperature === "varoma" ? "varoma" : step.temperature.trim();
    return (
      <section className="tm-step-review">
        {sectionTitle && sectionTitle !== previousTitle && (
          <h3 className="section-label">{sectionTitle}</h3>
        )}
        <div className="tm-step-head">
          <h2 className="section-label">Step {displayIndex + 1}</h2>
          <ThermomixStepBadges setting={step} />
          <ThermomixStepChips setting={previewSetting} />
        </div>
        <p className="tm-original-step">{step.text}</p>
        <ThermomixOriginalSteps recipeSteps={activeRecipe.steps} setting={step} />
        <div className="tm-fields">
          <div className="field">
            <label htmlFor={`tm-${step.stepIndex}-technique`}>Technique</label>
            <select
              id={`tm-${step.stepIndex}-technique`}
              value={step.techniqueId ?? ""}
              onChange={(event) => onTechniqueChange(step, event.target.value)}
            >
              <option value="">No technique (needs settings)</option>
              {techniquesForModel.map((technique) => (
                <option key={technique.id} value={technique.id}>
                  {technique.label}
                  {technique.status === "UNVERIFIED" ? " (unverified)" : ""}
                </option>
              ))}
            </select>
          </div>
          <div className="field tm-time-field">
            <span id={`tm-${step.stepIndex}-time-label`}>Time</span>
            <div
              className="tm-time-inputs"
              role="group"
              aria-labelledby={`tm-${step.stepIndex}-time-label`}
            >
              <label htmlFor={`tm-${step.stepIndex}-time-min`}>Min</label>
              <input
                id={`tm-${step.stepIndex}-time-min`}
                type="number"
                min="0"
                step="1"
                inputMode="numeric"
                value={step.timeMinutes}
                placeholder="0"
                onChange={(event) =>
                  updateStep(step.stepIndex, { timeMinutes: event.target.value })
                }
              />
              <label htmlFor={`tm-${step.stepIndex}-time-sec`}>Sec</label>
              <input
                id={`tm-${step.stepIndex}-time-sec`}
                type="number"
                min="0"
                max="59"
                step="1"
                inputMode="numeric"
                value={step.timeSeconds}
                placeholder="0"
                onChange={(event) =>
                  updateStep(step.stepIndex, { timeSeconds: event.target.value })
                }
              />
            </div>
          </div>
          <div className="field">
            <label htmlFor={`tm-${step.stepIndex}-temperature`}>Temperature</label>
            <select
              id={`tm-${step.stepIndex}-temperature`}
              value={currentTemp}
              onChange={(event) => updateStep(step.stepIndex, { temperature: event.target.value })}
            >
              <option value="">None</option>
              <option value="varoma">Varoma</option>
              {temperatureChoices.map((temperature) => (
                <option key={temperature} value={temperature}>
                  {temperature}°C
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor={`tm-${step.stepIndex}-speed`}>Speed</label>
            <select
              id={`tm-${step.stepIndex}-speed`}
              value={step.speed}
              onChange={(event) => updateStep(step.stepIndex, { speed: event.target.value })}
            >
              <option value="">None</option>
              {speedChoices.map((speed) => (
                <option key={speed} value={speed}>
                  {speed === "spoon" ? "Gentle stir (spoon)" : speed}
                </option>
              ))}
            </select>
          </div>
          <div className="field tm-checkbox">
            <label htmlFor={`tm-${step.stepIndex}-reverse`}>
              <input
                id={`tm-${step.stepIndex}-reverse`}
                type="checkbox"
                checked={step.reverse}
                onChange={(event) => updateStep(step.stepIndex, { reverse: event.target.checked })}
              />{" "}
              Reverse
            </label>
          </div>
        </div>
        {step.mode && (
          <p className="tm-mode-note" data-tm-mode-note="">
            Uses {thermomixModeLabel(step.mode)} mode
          </p>
        )}

        {dirty && (
          <div className="tm-learning">
            <p className="hint">Changed the settings for this step?</p>
            <div className="toolbar">
              {step.techniqueId && (
                <button
                  className="btn secondary"
                  type="button"
                  disabled={learningBusy === step.stepIndex}
                  onClick={() => void onRemember(step)}
                >
                  Remember these settings for “{techniqueLabel(step.techniqueId)}” on {model}
                </button>
              )}
              <button
                className="btn secondary"
                type="button"
                disabled={learningBusy === step.stepIndex}
                onClick={() => {
                  setCustomOpen((current) => (current === step.stepIndex ? null : step.stepIndex));
                  setCustomLabel("");
                }}
              >
                Save as new technique…
              </button>
            </div>
            {customOpen === step.stepIndex && (
              <form
                className="toolbar tm-custom-form"
                onSubmit={(event) => {
                  event.preventDefault();
                  void onSaveCustomTechnique(step);
                }}
              >
                <label htmlFor={`tm-${step.stepIndex}-custom-label`}>Technique label</label>
                <input
                  id={`tm-${step.stepIndex}-custom-label`}
                  value={customLabel}
                  maxLength={60}
                  placeholder="e.g. Gentle fold"
                  onChange={(event) => setCustomLabel(event.target.value)}
                  required
                />
                <button
                  className="btn"
                  type="submit"
                  disabled={learningBusy === step.stepIndex || !customLabel.trim()}
                >
                  Save technique
                </button>
                <button
                  className="btn secondary"
                  type="button"
                  onClick={() => {
                    setCustomOpen(null);
                    setCustomLabel("");
                  }}
                >
                  Cancel
                </button>
              </form>
            )}
          </div>
        )}
        {learningMessages[step.stepIndex] && (
          <p className="success">{learningMessages[step.stepIndex]}</p>
        )}
        {learningErrors[step.stepIndex] && (
          <p className="error">{learningErrors[step.stepIndex]}</p>
        )}
      </section>
    );
  }

  function renderAskCard(change: ThermomixAskChange) {
    if (!review) return null;
    return (
      <AskChangeReviewCard
        key={`${askReviewEpoch}-${change.id}`}
        change={change}
        recipeSteps={activeRecipe.steps}
        onAccept={() => onAcceptAskChange(change.id)}
        onReject={() => onRejectAskChange(change.id)}
      />
    );
  }

  const reviewRows: ReactNode[] = [];
  if (review) {
    const pendingBefore = new Map<string, ThermomixAskChange[]>();
    const pendingAfter = new Map<string, ThermomixAskChange[]>();
    const startCards: ThermomixAskChange[] = [];
    const unplacedCards: ThermomixAskChange[] = [];
    const stepIds = new Set(
      steps.map((step) => step.stableId).filter((id): id is string => Boolean(id))
    );
    for (const change of review.changes) {
      if (review.decisions[change.id]) continue;
      const anchorBefore = change.before[0];
      if (anchorBefore && stepIds.has(anchorBefore.id)) {
        const list = pendingBefore.get(anchorBefore.id) ?? [];
        list.push(change);
        pendingBefore.set(anchorBefore.id, list);
      } else if (change.placeAfterStepId && stepIds.has(change.placeAfterStepId)) {
        const list = pendingAfter.get(change.placeAfterStepId) ?? [];
        list.push(change);
        pendingAfter.set(change.placeAfterStepId, list);
      } else if (!anchorBefore && !change.placeAfterStepId) {
        startCards.push(change);
      } else {
        unplacedCards.push(change);
      }
    }
    const affectedIds = new Set<string>();
    for (const change of review.changes) {
      for (const entry of [...change.before, ...change.after]) affectedIds.add(entry.id);
    }
    for (const change of unplacedCards) reviewRows.push(renderAskCard(change));
    for (const change of startCards) reviewRows.push(renderAskCard(change));
    steps.forEach((step, index) => {
      const baseId = step.stableId;
      const cards = baseId ? pendingBefore.get(baseId) : undefined;
      if (cards) {
        for (const change of cards) reviewRows.push(renderAskCard(change));
      } else if (baseId && !affectedIds.has(baseId)) {
        reviewRows.push(
          <div
            key={`review-unchanged-${baseId}`}
            className="tm-ask-unchanged"
            aria-label={`Step ${index + 1} unchanged`}
          >
            <span className="tm-step-badge">Step {index + 1}</span>
            <span className="tm-ask-unchanged-text">{step.text}</span>
            <span className="tm-ask-unchanged-label">Unchanged</span>
          </div>
        );
      } else {
        reviewRows.push(
          <Fragment key={`review-step-${baseId ?? index}`}>
            {renderEditableStep(step, index)}
          </Fragment>
        );
      }
      const afterChanges = baseId ? pendingAfter.get(baseId) : undefined;
      if (afterChanges) {
        for (const change of afterChanges) reviewRows.push(renderAskCard(change));
      }
    });
  }

  return (
    <main className="panel tm-editor">
      <div className="hero-block">
        <h1 className="page-title" ref={headingRef} tabIndex={-1}>
          {recipe.title} <span className="tm-model-badge">{model}</span>
        </h1>
        <p className="lede">
          Review and edit the Thermomix settings for each step, then save the version or a copy.
        </p>
      </div>

      {outdated && (
        <p className="notice tm-outdated">
          Conversion was made with older settings. Use Regenerate to make a new conversion.
        </p>
      )}

      {error && <p className="error">{error}</p>}

      <p className="hint tm-save-help">
        <strong>Save Thermomix version</strong> updates this recipe’s Thermomix version.{" "}
        <strong>Save as copy</strong> keeps this recipe as it is and saves your changes as a new
        recipe.
      </p>

      {review && review.changes.some((change) => !review.decisions[change.id]) && (
        <section className="tm-ask-review" aria-label="Proposed changes">
          <h2 className="tm-ask-review-title">Review changes for “{review.request}”</h2>
          <p className="tm-ask-review-summary">
            {review.summary} Use Before / After on each highlighted step.
          </p>
          <div className="tm-ask-review-actions">
            <button className="btn" type="button" onClick={onAcceptAllAskChanges}>
              Accept all
            </button>
            <button className="btn secondary" type="button" onClick={onRejectAllAskChanges}>
              Reject all
            </button>
            <button
              className="tm-ask-again"
              type="button"
              onClick={() => openAskSheet(review.request)}
            >
              Ask again
            </button>
          </div>
        </section>
      )}
      {askAppliedNotice && (
        <p className="success tm-ask-applied" role="status">
          {askAppliedNotice}
        </p>
      )}

      <div className="form-grid tm-review">
        {review
          ? reviewRows
          : steps.map((step, index) => (
              <Fragment key={step.stableId ?? step.stepIndex}>
                {renderEditableStep(step, index)}
              </Fragment>
            ))}
      </div>
      <p className="hint tm-ask-ingredients">
        Ingredients:{" "}
        {recipe.ingredients.map((ingredient, index) => (
          <Fragment key={index}>
            <span
              className={`tm-ask-ingredient${
                askAffectedIngredientRefs.has(index) ? " tm-ask-ingredient--affected" : ""
              }`}
            >
              {ingredient.name}
            </span>
            {index < recipe.ingredients.length - 1 ? ", " : ""}
          </Fragment>
        ))}
      </p>

      {savedMessage && <p className="success">{savedMessage}</p>}
      {!savedConversion && cookidooEnabled && (
        <p className="hint">Save the Thermomix version first to send it to Cookidoo.</p>
      )}
      {cookidooMessage && <p className="success">{cookidooMessage}</p>}
      {cookidooError && <p className="error">{cookidooError}</p>}

      <div className="tm-action-bar">
        {hasStoredConversion && (
          <ThermomixRegenerateControl
            hideTrigger
            model={model}
            confirmOpen={regenerateConfirm}
            busy={regenerating}
            error={regenerateError}
            onRequest={() => {
              setRegenerateError(null);
              setRegenerateConfirm(true);
            }}
            onConfirm={() => void onConfirmRegenerate()}
            onCancel={() => setRegenerateConfirm(false)}
            returnFocusRef={regenerateReturnRef}
          />
        )}
        <div className="toolbar tm-actions tm-actions-compact">
          <button
            ref={askButtonRef}
            className="btn secondary tm-ask-change-trigger"
            type="button"
            aria-haspopup="dialog"
            disabled={
              saving || copyBusy || regenerating || learningBusy !== null || steps.length === 0
            }
            onClick={() => openAskSheet()}
          >
            Ask for a change
          </button>
          <button
            className="btn tm-save-primary"
            type="button"
            aria-label="Save Thermomix version"
            disabled={
              saving || copyBusy || regenerating || learningBusy !== null || steps.length === 0
            }
            onClick={() => void onSaveVersion()}
          >
            {saving ? (
              "Saving…"
            ) : (
              <>
                <span className="tm-save-full">Save Thermomix version</span>
                <span className="tm-save-short" aria-hidden="true">
                  Save
                </span>
              </>
            )}
          </button>
          <button
            className="btn secondary tm-desktop-action"
            type="button"
            disabled={saving || copyBusy || regenerating || learningBusy !== null}
            onClick={() => void onSaveAsCopy()}
          >
            {copyBusy ? "Saving copy…" : "Save as copy"}
          </button>
          {cookidooEnabled && savedConversion && (
            <button
              className="btn secondary tm-desktop-action"
              type="button"
              disabled={cookidooBusy || saving || copyBusy || regenerating}
              onClick={() => void onSendToCookidoo()}
            >
              {cookidooBusy ? "Sending…" : "Send to Cookidoo"}
            </button>
          )}
          {hasStoredConversion && (
            <button
              ref={desktopRegenerateRef}
              className="btn secondary tm-desktop-action"
              type="button"
              disabled={regenerating || saving || copyBusy}
              onClick={() => {
                setRegenerateError(null);
                setRegenerateConfirm(true);
              }}
            >
              Regenerate
            </button>
          )}
          <div className="more-menu tm-more-actions" ref={moreActionsRef}>
            <button
              ref={moreActionsButtonRef}
              type="button"
              className="btn secondary icon-btn"
              aria-label="More save options"
              aria-expanded={moreActionsOpen}
              aria-controls="tm-more-actions-menu"
              onClick={() => setMoreActionsOpen((open) => !open)}
            >
              ⋯
            </button>
            {moreActionsOpen && (
              <div
                className="more-menu-list tm-more-actions-list"
                id="tm-more-actions-menu"
                ref={moreActionsMenuRef}
              >
                <button
                  className="btn secondary"
                  type="button"
                  disabled={saving || copyBusy || regenerating || learningBusy !== null}
                  onClick={() => {
                    setMoreActionsOpen(false);
                    void onSaveAsCopy();
                  }}
                >
                  {copyBusy ? "Saving copy…" : "Save as copy"}
                </button>
                {cookidooEnabled && savedConversion && (
                  <button
                    className="btn secondary"
                    type="button"
                    disabled={cookidooBusy || saving || copyBusy || regenerating}
                    onClick={() => {
                      setMoreActionsOpen(false);
                      void onSendToCookidoo();
                    }}
                  >
                    {cookidooBusy ? "Sending…" : "Send to Cookidoo"}
                  </button>
                )}
                {hasStoredConversion && (
                  <button
                    className="btn secondary"
                    type="button"
                    disabled={regenerating || saving || copyBusy}
                    onClick={() => {
                      setMoreActionsOpen(false);
                      setRegenerateError(null);
                      setRegenerateConfirm(true);
                    }}
                  >
                    Regenerate
                  </button>
                )}
                <p className="tm-more-help">
                  Save as copy keeps this recipe as it is and saves your changes as a new recipe.
                </p>
              </div>
            )}
          </div>
          <Link className="btn secondary" to={`/recipes/${recipe.id}`}>
            Cancel
          </Link>
        </div>
        {hasStoredConversion && regenerateError && !regenerateConfirm && !regenerating && (
          <p className="error tm-regenerate-error" role="alert">
            {regenerateError}
          </p>
        )}
      </div>
      {askSheetOpen && (
        <AskChangeSheet
          request={askRequestText}
          stage={askSheetStage}
          error={askSheetError}
          returnFocusRef={askButtonRef}
          onRequestChange={setAskRequestText}
          onSubmit={() => void onAskSubmit()}
          onClose={closeAskSheet}
        />
      )}
    </main>
  );
}
