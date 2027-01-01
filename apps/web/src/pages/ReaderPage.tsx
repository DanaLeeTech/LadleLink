import { Fragment, useEffect, useId, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import type {
  MeasurementPrefs,
  ProduceSize,
  Recipe,
  ThermomixConversion,
  ThermomixModel,
  ThermomixSettingsResponse,
  ThermomixStepSetting,
} from "@ladlelink/types";
import {
  DEFAULT_MEASUREMENT_PREFS,
  THERMOMIX_MODELS,
  resolveStoredPhotos,
  sectionTitleAt,
  splitBySection,
  thermomixSourceStepIndexes,
  withStepGroupStarts,
} from "@ladlelink/types";
import {
  REGION_LABELS,
  canonicalizeUnit,
  pluralProduceName,
  pluralUnitLabel,
  unitFamily,
} from "@ladlelink/units";
import { isValidServings, ServingsInput, type ServingsValue } from "../components/ServingsInput";
import { TemperatureText } from "../components/TemperatureText";
import {
  ThermomixCleaningNote,
  ThermomixOriginalSteps,
  ThermomixStepBadges,
  ThermomixStepChips,
  ThermomixVaromaSuggestion,
  thermomixDisplayStepText,
} from "../components/ThermomixStepChips";
import { BowlCapacityWarning } from "../components/BowlCapacityWarning";
import { BowlVolumeEstimate } from "../components/BowlVolumeEstimate";
import {
  ThermomixAccessoryRow,
  ThermomixIngredientChecklist,
  ThermomixLidCueText,
  ThermomixStepCues,
  ThermomixTimeSummaryBar,
  type ThermomixChecklistItem,
} from "../components/ThermomixStepExtras";
import {
  computeSetAsideLinks,
  computeStepAccessoryReminders,
  computeThermomixTimeSummary,
  extractStepIngredientIndexes,
  formatRemainingMachineTime,
  lidCueForStep,
  remainingMachineTimeSeconds,
  setAsideCuesByStep,
} from "../lib/thermomix-readability";
import { ThermomixRegenerateControl } from "../components/ThermomixRegenerateControl";
import { ThermomixIcon } from "../components/ThermomixIcon";
import { StepTextWithUnits } from "../components/StepTextWithUnits";
import { isProduceSize, UnitSelect } from "../components/UnitSelect";
import { useRepository } from "../data/RepositoryProvider";
import { isDemoMode } from "../data/demo";
import { RecipeCardExportModal } from "../components/RecipeCardExportModal";
import { DeleteRecipeDialog } from "../components/DeleteRecipeDialog";
import { fetchThermomixConversion, regenerateThermomixVersion } from "../lib/thermomix";
import {
  createSingleFlightGate,
  THERMOMIX_REGENERATED_NAV_STATE,
  thermomixEditorPath,
} from "../lib/thermomix-regenerate";
import { fetchThermomixSettings } from "../lib/thermomix-settings";
import { capitalizeFirst, softenNameCase } from "../lib/ingredient-ui";
import { sanitizeRecipe } from "../data/recipe-validation";
import { formatIngredientLine } from "../lib/recipe-card-export";
import { recipeRegionView, viewIngredients } from "../lib/recipe-view";
import { defaultTemperatureUnit } from "../lib/temperature";
import { servingsForMultiplier } from "../lib/recipe-form";
import { useWakeLock } from "../lib/wake-lock";
import { usePopoverPosition } from "../lib/popover-position";

/** Units that cannot convert — show as text, not a dropdown. */
function isFixedReaderUnit(unit: string): boolean {
  const u = canonicalizeUnit(unit);
  return u === "to_taste" || u === "garnish";
}

const QUICK_SCALES: { multiplier: number; label: string }[] = [
  { multiplier: 0.5, label: "½×" },
  { multiplier: 1, label: "1×" },
  { multiplier: 2, label: "2×" },
  { multiplier: 3, label: "3×" },
];

const UNDO_MS = 5000;

export function ReaderPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const repo = useRepository();
  const [recipe, setRecipe] = useState<Recipe | null>(null);
  const [prefs, setPrefs] = useState<MeasurementPrefs>(DEFAULT_MEASUREMENT_PREFS);
  const [servings, setServings] = useState<ServingsValue>(1);
  const [unitOverrides, setUnitOverrides] = useState<Record<number, string>>({});
  const [sizeOverrides, setSizeOverrides] = useState<Record<number, ProduceSize>>({});
  const [error, setError] = useState<string | null>(null);
  const [unreadable, setUnreadable] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [photoIndex, setPhotoIndex] = useState(0);
  const [failedPhotos, setFailedPhotos] = useState<Set<string>>(new Set());
  const [menuOpen, setMenuOpen] = useState(false);
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const [pendingDelete, setPendingDelete] = useState(false);
  const [cooking, setCooking] = useState(false);
  const [stepIndex, setStepIndex] = useState(0);
  const [checkedIngredients, setCheckedIngredients] = useState<Record<number, boolean>>({});
  const [cookingIngredientsOpen, setCookingIngredientsOpen] = useState(false);
  const cookingStepRef = useRef<HTMLDivElement>(null);
  const cookingIngredientsId = useId();
  const [checkedStepIngredients, setCheckedStepIngredients] = useState<Record<string, boolean>>({});
  const [stepUnitOverrides, setStepUnitOverrides] = useState<Record<string, string>>({});
  const [showOriginal, setShowOriginal] = useState(false);
  const deleteTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const deletingId = useRef<string | null>(null);
  const moreRef = useRef<HTMLDivElement>(null);
  const moreButtonRef = useRef<HTMLButtonElement>(null);
  const moreMenuRef = useRef<HTMLDivElement>(null);
  const desktopDeleteRef = useRef<HTMLButtonElement>(null);
  const deleteReturnFocusRef = useRef<HTMLElement | null>(null);
  const wakeLock = useWakeLock(cooking);
  const thermomixAvailable = __THERMOMIX_UI__ && !repo.isNative();
  const [thermomixSettings, setThermomixSettings] = useState<ThermomixSettingsResponse | null>(
    null
  );
  const [thermomixModel, setThermomixModel] = useState<ThermomixModel>("TM7");
  const [thermomixConversion, setThermomixConversion] = useState<ThermomixConversion | null>(null);
  const [thermomixOutdated, setThermomixOutdated] = useState(false);
  const [thermomixView, setThermomixView] = useState(false);
  const [thermomixLoading, setThermomixLoading] = useState(false);
  const [thermomixError, setThermomixError] = useState<string | null>(null);
  const [thermomixRegenerateConfirm, setThermomixRegenerateConfirm] = useState(false);
  const [thermomixViewRegenerateConfirm, setThermomixViewRegenerateConfirm] = useState(false);
  const [thermomixRegenerating, setThermomixRegenerating] = useState(false);
  const [thermomixRegenerateError, setThermomixRegenerateError] = useState<string | null>(null);
  const [thermomixPopoverOpen, setThermomixPopoverOpen] = useState(false);
  const thermomixPopoverId = useId();
  const thermomixControlsRef = useRef<HTMLDivElement>(null);
  const thermomixOptionsButtonRef = useRef<HTMLButtonElement>(null);
  const thermomixPopoverRef = useRef<HTMLDivElement>(null);
  const regenerateGate = useRef(createSingleFlightGate()).current;
  const thermomixEnabled = thermomixAvailable && Boolean(thermomixSettings?.enabled);
  usePopoverPosition(menuOpen, moreButtonRef, moreMenuRef);
  usePopoverPosition(thermomixPopoverOpen, thermomixOptionsButtonRef, thermomixPopoverRef);

  /** Delete now (page hide / unmount), without waiting for the undo timer. */
  function flushPendingDelete() {
    if (deleteTimer.current) clearTimeout(deleteTimer.current);
    deleteTimer.current = null;
    const pending = deletingId.current;
    deletingId.current = null;
    if (pending) void repo.deleteRecipe(pending).catch(() => undefined);
  }

  // Leaving mid-countdown still deletes; Undo always has the full 5 s on screen.
  useEffect(
    () => () => {
      flushPendingDelete();
    },
    [repo]
  );

  // Closing the tab skips React's cleanup, so flush the pending delete now.
  useEffect(() => {
    function onVisibilityChange() {
      if (document.visibilityState === "hidden") flushPendingDelete();
    }
    window.addEventListener("pagehide", flushPendingDelete);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      window.removeEventListener("pagehide", flushPendingDelete);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [repo]);

  useEffect(() => {
    if (!menuOpen) return;
    function onPointerDown(event: MouseEvent) {
      if (moreRef.current && !moreRef.current.contains(event.target as Node)) {
        setMenuOpen(false);
      }
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") setMenuOpen(false);
    }
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [menuOpen]);

  useEffect(() => {
    if (!thermomixPopoverOpen) return;
    const first = thermomixPopoverRef.current?.querySelector<HTMLElement>("select");
    first?.focus();
    function optionsButton() {
      return thermomixControlsRef.current?.querySelector<HTMLButtonElement>(
        "button[data-tm-options]"
      );
    }
    function onPointerDown(event: MouseEvent) {
      if (
        thermomixControlsRef.current &&
        !thermomixControlsRef.current.contains(event.target as Node)
      ) {
        setThermomixPopoverOpen(false);
        // Keep keyboard focus on the menu button when the tap landed on static content.
        setTimeout(() => {
          const active = document.activeElement;
          if (!active || active === document.body) optionsButton()?.focus();
        }, 50);
      }
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setThermomixPopoverOpen(false);
        optionsButton()?.focus();
      }
    }
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [thermomixPopoverOpen]);

  useEffect(() => {
    setThermomixPopoverOpen(false);
  }, [id, thermomixEnabled]);

  useEffect(() => {
    if (__THERMOMIX_UI__ && thermomixAvailable) {
      let cancelled = false;
      fetchThermomixSettings()
        .then((settings) => {
          if (cancelled) return;
          setThermomixSettings(settings);
          setThermomixModel(settings.defaultModel);
        })
        .catch(() => {
          if (!cancelled) setThermomixSettings(null);
        });
      return () => {
        cancelled = true;
      };
    }
  }, [thermomixAvailable]);

  useEffect(() => {
    if (__THERMOMIX_UI__ && thermomixEnabled && id) {
      let cancelled = false;
      setThermomixLoading(true);
      setThermomixError(null);
      setThermomixConversion(null);
      setThermomixOutdated(false);
      setThermomixRegenerateConfirm(false);
      setThermomixViewRegenerateConfirm(false);
      setThermomixRegenerateError(null);
      setThermomixRegenerating(false);
      fetchThermomixConversion(id, thermomixModel)
        .then((result) => {
          if (cancelled) return;
          setThermomixConversion(result.conversion);
          setThermomixOutdated(result.outdated);
          if (!result.conversion) setThermomixView(false);
        })
        .catch((err: unknown) => {
          if (cancelled) return;
          setThermomixConversion(null);
          setThermomixOutdated(false);
          setThermomixView(false);
          setThermomixError(
            err instanceof Error ? err.message : "Could not load the saved Thermomix version."
          );
        })
        .finally(() => {
          if (!cancelled) setThermomixLoading(false);
        });
      return () => {
        cancelled = true;
      };
    }
    setThermomixConversion(null);
    setThermomixOutdated(false);
    setThermomixView(false);
    setThermomixError(null);
    setThermomixLoading(false);
    setThermomixRegenerateConfirm(false);
    setThermomixViewRegenerateConfirm(false);
    setThermomixRegenerateError(null);
    setThermomixRegenerating(false);
  }, [thermomixEnabled, id, thermomixModel]);

  useEffect(() => {
    if (!id) return;
    Promise.all([repo.getRecipe(id), repo.getMeasurementPrefs()])
      .then(([stored, p]) => {
        const r = sanitizeRecipe(stored);
        if (!r) {
          setUnreadable(true);
          return;
        }
        setRecipe(r);
        setPrefs(p);
        setServings(r.servings);
        setShowOriginal(false);
        setPhotoIndex(0);
        setFailedPhotos(new Set());
        const overrides: Record<number, string> = {};
        r.ingredients.forEach((ing, i) => {
          if (ing.displayUnit) overrides[i] = ing.displayUnit;
        });
        setUnitOverrides(overrides);
        setSizeOverrides({});
        setCheckedStepIngredients({});
        setStepUnitOverrides({});
      })
      .catch((err: Error) => setError(err.message));
  }, [id, repo]);

  const { displayRegion, recipeRegion, regionDiffers } = useMemo(
    () => recipeRegionView(recipe, prefs),
    [recipe, prefs]
  );

  const scaled = useMemo(() => {
    if (!recipe) return [];
    const activeServings = isValidServings(servings) ? servings : recipe.servings;
    return viewIngredients(recipe, prefs, activeServings, {
      unitOverrides,
      sizeOverrides,
      showOriginal: regionDiffers && showOriginal,
    });
  }, [recipe, servings, prefs, unitOverrides, sizeOverrides, regionDiffers, showOriginal]);
  const displayScaled = useMemo(() => {
    if (!recipe || !thermomixView) return scaled;
    const dryUnit = canonicalizeUnit(prefs.dryPreferredUnit);
    const wetUnit = canonicalizeUnit(prefs.wetPreferredUnit);
    if (dryUnit !== "none" && wetUnit !== "g" && wetUnit !== "none") return scaled;
    const activeServings = isValidServings(servings) ? servings : recipe.servings;
    const thermomixPrefs = {
      ...prefs,
      dryPreferredUnit: dryUnit === "none" ? ("g" as const) : prefs.dryPreferredUnit,
      wetPreferredUnit:
        wetUnit === "g" || wetUnit === "none" ? ("ml" as const) : prefs.wetPreferredUnit,
    };
    return viewIngredients(recipe, thermomixPrefs, activeServings, {
      unitOverrides,
      sizeOverrides,
      showOriginal: regionDiffers && showOriginal,
    });
  }, [
    recipe,
    thermomixView,
    prefs,
    scaled,
    servings,
    unitOverrides,
    sizeOverrides,
    regionDiffers,
    showOriginal,
  ]);

  async function onConfirmRegenerate() {
    if (!recipe || !regenerateGate.acquire()) return;
    const recipeId = recipe.id;
    const model = thermomixModel;
    setThermomixRegenerateConfirm(false);
    setThermomixViewRegenerateConfirm(false);
    setThermomixRegenerating(true);
    setThermomixRegenerateError(null);
    try {
      await regenerateThermomixVersion({ recipeId, model });
      const lookup = await fetchThermomixConversion(recipeId, model);
      setThermomixConversion(lookup.conversion);
      setThermomixOutdated(lookup.outdated);
      setThermomixPopoverOpen(false);
      navigate(thermomixEditorPath(recipeId, model), {
        state: THERMOMIX_REGENERATED_NAV_STATE,
      });
    } catch (err) {
      setThermomixPopoverOpen(false);
      setThermomixRegenerateError(
        err instanceof Error
          ? err.message
          : "Could not regenerate the Thermomix version. The saved version was kept."
      );
    } finally {
      regenerateGate.release();
      setThermomixRegenerating(false);
    }
  }

  function onThermomixOptionsClick() {
    setMenuOpen(false);
    setThermomixPopoverOpen((open) => !open);
  }

  function closeThermomixPopover() {
    setThermomixPopoverOpen(false);
  }

  function onMeasureChange(index: number, value: string, includeSizes: boolean) {
    if (includeSizes && isProduceSize(value)) {
      setSizeOverrides((prev) => ({ ...prev, [index]: value }));
      // Selecting a size returns to count view (mass-preserved). Clear unit override.
      // If somehow we need to stay on mass/volume, only sizes aren't selectable concurrently
      // in the same control; grams stay stable when re-selected because base mass is authored.
      setUnitOverrides((prev) => {
        if (!(index in prev)) return prev;
        const next = { ...prev };
        delete next[index];
        return next;
      });
      return;
    }

    // Stay on mass/volume: keep size override as context but convert via authored mass.
    const family = unitFamily(value);
    if (family === "mass" || family === "volume") {
      setUnitOverrides((prev) => ({ ...prev, [index]: value }));
      return;
    }

    setUnitOverrides((prev) => ({ ...prev, [index]: value }));
  }

  function onStepUnitChange(key: string, unit: string) {
    setStepUnitOverrides((prev) => ({ ...prev, [key]: unit }));
  }

  function requestDelete(trigger: HTMLElement | null) {
    if (!recipe || deletingId.current) return;
    deleteReturnFocusRef.current = trigger;
    setMenuOpen(false);
    setThermomixPopoverOpen(false);
    setDeleteConfirmOpen(true);
  }

  function onDelete() {
    setDeleteConfirmOpen(false);
    setMenuOpen(false);
    if (!recipe || deletingId.current) return;
    deletingId.current = recipe.id;
    setPendingDelete(true);
    deleteTimer.current = setTimeout(() => {
      const pending = deletingId.current;
      deletingId.current = null;
      deleteTimer.current = null;
      if (pending) void repo.deleteRecipe(pending).catch(() => undefined);
      navigate("/");
    }, UNDO_MS);
  }

  function onUndo() {
    if (deleteTimer.current) clearTimeout(deleteTimer.current);
    deleteTimer.current = null;
    deletingId.current = null;
    setPendingDelete(false);
  }

  // Damaged stored fields: hand off to the route error boundary for Delete + Back.
  if (unreadable) throw new Error("This recipe couldn't be loaded");

  if (error) {
    return (
      <main className="panel">
        <p className="error">{error}</p>
        <Link to="/">Back</Link>
      </main>
    );
  }

  if (!recipe) {
    return (
      <main className="panel">
        <p className="empty">Loading recipe…</p>
      </main>
    );
  }

  const activeServings = isValidServings(servings) ? servings : recipe.servings;
  const servingsScaled = activeServings !== recipe.servings;
  const thermomixSteps =
    __THERMOMIX_UI__ && thermomixView && thermomixConversion ? thermomixConversion.steps : null;
  const tmSetAsideLinks = thermomixSteps ? computeSetAsideLinks(thermomixSteps, recipe.steps) : [];
  const tmLinkCues = thermomixSteps
    ? setAsideCuesByStep(tmSetAsideLinks, thermomixSteps.length)
    : [];
  const tmAccessories = thermomixSteps
    ? computeStepAccessoryReminders(thermomixSteps, recipe.steps)
    : [];
  const tmTimeSummary = thermomixSteps
    ? computeThermomixTimeSummary(thermomixSteps, recipe.steps)
    : null;
  const recipeIngredients = recipe.ingredients;
  const servingScaleFactor =
    recipe.servings > 0 && activeServings > 0 ? activeServings / recipe.servings : 1;
  const stepUnitNamespace = `${thermomixModel}:${thermomixConversion?.updatedAt ?? "none"}`;
  function renderStepTextWithUnits(text: string, positionKey: string) {
    return (
      <StepTextWithUnits
        text={text}
        ingredients={recipeIngredients}
        prefs={prefs}
        scaleFactor={servingScaleFactor}
        overrides={stepUnitOverrides}
        overrideNamespace={`${stepUnitNamespace}:${positionKey}`}
        onOverrideChange={onStepUnitChange}
      />
    );
  }
  function onToggleStepIngredient(key: string, checked: boolean) {
    setCheckedStepIngredients((prev) => ({ ...prev, [key]: checked }));
  }
  function stepChecklistItems(
    tmStep: ThermomixStepSetting,
    displayText: string,
    stepPosition: number
  ): ThermomixChecklistItem[] {
    return extractStepIngredientIndexes(displayText, displayScaled, tmStep.ingredientRefs)
      .map((ingredientIndex) => {
        const key = `${stepPosition}:${ingredientIndex}`;
        const ingredient = displayScaled[ingredientIndex];
        const authored = recipeIngredients[ingredientIndex];
        const checked = Boolean(checkedStepIngredients[key]);
        const label = ingredient ? formatIngredientLine(ingredient) : "";
        if (!ingredient || !authored || !label) return { key, label, checked };
        const includeSizes = Boolean(authored.size);
        const unitText = String(ingredient.unit || authored.unit || "");
        const fixedUnit = !includeSizes && isFixedReaderUnit(unitText);
        const showMeasure =
          !fixedUnit && (includeSizes || Boolean(ingredient.unit) || Boolean(authored.unit));
        if (!showMeasure) return { key, label, checked };
        const qtyForPlural = ingredient.quantityMax ?? ingredient.quantity;
        const measureValue = unitOverrides[ingredientIndex]
          ? unitOverrides[ingredientIndex]!
          : includeSizes
            ? (sizeOverrides[ingredientIndex] ?? ingredient.size ?? authored.size ?? "")
            : String(ingredient.unit || authored.unit || "");
        const measure = (
          <UnitSelect
            key={`unit-${key}`}
            className="unit-select unit-select--reader unit-select--inline"
            value={measureValue}
            quantity={qtyForPlural}
            allowEmpty={false}
            includeSizes={includeSizes}
            allowedCountable={
              unitFamily(authored.unit) === "countable" && authored.unit
                ? String(authored.unit)
                : null
            }
            title={includeSizes ? "Change size or unit" : "Change unit"}
            aria-label={
              includeSizes ? `Size or unit for ${ingredient.name}` : `Unit for ${ingredient.name}`
            }
            onChange={(value) => onMeasureChange(ingredientIndex, value, includeSizes)}
          />
        );
        const showSize = !includeSizes && Boolean(ingredient.size);
        const displayName = softenNameCase(
          ingredient.unit ? ingredient.name : pluralProduceName(ingredient.name, qtyForPlural)
        );
        const beforeParts = [ingredient.displayQuantity];
        if (showSize && ingredient.size) beforeParts.push(ingredient.size);
        const before = beforeParts.filter(Boolean).join(" ");
        const after = `${displayName}${ingredient.notes ? ` (${ingredient.notes})` : ""}`;
        return {
          key,
          label,
          checked,
          ...(before ? { before } : {}),
          measure,
          after,
        };
      })
      .filter((item) => item.label);
  }
  const ingredientGroups = splitBySection("ingredients", recipe.ingredients, recipe.sections ?? []);
  const ingredientGroupOffsets: number[] = [];
  {
    let offset = 0;
    for (const group of ingredientGroups) {
      ingredientGroupOffsets.push(offset);
      offset += group.items.length;
    }
  }
  const stepGroups = withStepGroupStarts(
    splitBySection("steps", recipe.steps, recipe.sections ?? [])
  );
  const stepGroupOffsets: number[] = [];
  {
    let offset = 0;
    for (const group of stepGroups) {
      stepGroupOffsets.push(offset);
      offset += group.items.length;
    }
  }
  const showingOriginal = regionDiffers && showOriginal;
  const includeKelvin = Boolean(prefs.includeKelvin);
  const regionBadge = regionDiffers
    ? `${REGION_LABELS[recipeRegion]} recipe, ${
        showOriginal
          ? "showing original measures"
          : `converted to ${REGION_LABELS[displayRegion]} measures`
      }`
    : null;
  const temperatureDefaultUnit = defaultTemperatureUnit(
    displayRegion,
    regionDiffers && showOriginal
  );

  if (pendingDelete) {
    return (
      <main className="panel">
        <h1 className="page-title">Recipe deleted</h1>
        <p className="empty">You can undo this for a few seconds.</p>
        <div className="toast" role="status" aria-live="polite">
          <span>Deleted “{recipe.title}”.</span>
          <button className="btn" type="button" onClick={onUndo} autoFocus>
            Undo
          </button>
        </div>
      </main>
    );
  }

  function goToCookingStep(next: number) {
    setStepIndex(next);
    window.requestAnimationFrame(() => {
      cookingStepRef.current?.scrollIntoView({ block: "start", behavior: "smooth" });
    });
  }

  if (cooking) {
    const totalSteps = thermomixSteps ? thermomixSteps.length : recipe.steps.length;
    const activeIndex = Math.max(0, Math.min(stepIndex, Math.max(0, totalSteps - 1)));
    const activeTmStep = thermomixSteps ? (thermomixSteps[activeIndex] ?? null) : null;
    const originalIndex = activeTmStep
      ? (thermomixSourceStepIndexes(activeTmStep)[0] ?? activeIndex)
      : activeIndex;
    const step = activeTmStep
      ? thermomixDisplayStepText(activeTmStep, recipe.steps)
      : (recipe.steps[activeIndex] ?? "");
    const stepSection = sectionTitleAt(recipe.sections, "steps", originalIndex);
    let displayedStep = activeIndex + 1;
    if (!activeTmStep) {
      let consumed = 0;
      for (const group of stepGroups) {
        if (activeIndex < consumed + group.items.length) {
          displayedStep = group.start + (activeIndex - consumed);
          break;
        }
        consumed += group.items.length;
      }
    }
    const showOriginalRef = Boolean(
      activeTmStep &&
      (activeTmStep.text ||
        activeTmStep.reordered ||
        (activeTmStep.sourceStepIndexes?.length ?? 0) > 1)
    );
    const activeLinkCues = thermomixSteps
      ? (tmLinkCues[activeIndex] ?? { neededIn: [], fromSteps: [] })
      : null;
    const activeAccessories = thermomixSteps
      ? (tmAccessories[activeIndex] ?? { accessories: [], removeButterfly: false })
      : null;
    const activeLidCue = activeTmStep ? lidCueForStep(activeTmStep, recipe.steps) : null;
    const activeChecklist = activeTmStep ? stepChecklistItems(activeTmStep, step, activeIndex) : [];
    const remainingMachineSec = thermomixSteps
      ? remainingMachineTimeSeconds(thermomixSteps, activeIndex)
      : 0;
    return (
      <main className="panel cooking">
        <div className="toolbar">
          <h1 className="page-title">{recipe.title}</h1>
          <button className="btn secondary" type="button" onClick={() => setCooking(false)}>
            Exit cooking
          </button>
        </div>

        {!wakeLock.supported && (
          <p className="hint">
            This browser can’t keep the screen on — raise your screen timeout if it dims.
          </p>
        )}

        {totalSteps > 0 && (
          <div className="cooking-progress" role="status" aria-live="polite">
            <p className="cooking-progress-step">
              Step {displayedStep} of {totalSteps}
            </p>
            {thermomixSteps && (
              <p className="cooking-progress-time">
                Remaining machine time: {formatRemainingMachineTime(remainingMachineSec)}
              </p>
            )}
          </div>
        )}

        {totalSteps > 0 && (
          <div className="cooking-step-block" ref={cookingStepRef}>
            <h2 className="section-label">
              Step {displayedStep} of {totalSteps}
              {stepSection && <span className="step-section-name"> · {stepSection}</span>}
            </h2>
            {__THERMOMIX_UI__ && activeTmStep ? (
              <div className="tm-cooking-step">
                <ThermomixCleaningNote note={activeTmStep.cleaningNote} />
                <p className="cooking-step">{renderStepTextWithUnits(step, String(activeIndex))}</p>
                <ThermomixStepBadges setting={activeTmStep} />
                <ThermomixStepChips
                  setting={activeTmStep}
                  variant="cooking"
                  renderSubStepText={(text, subIndex) =>
                    renderStepTextWithUnits(text, `${activeIndex}:sub:${subIndex}`)
                  }
                />
                <ThermomixVaromaSuggestion suggestion={activeTmStep.varomaSuggestion} />
                {activeAccessories && <ThermomixAccessoryRow info={activeAccessories} />}
                {activeLinkCues && <ThermomixStepCues cues={activeLinkCues} />}
                <ThermomixLidCueText cue={activeLidCue} />
                <ThermomixIngredientChecklist
                  items={activeChecklist}
                  onToggle={onToggleStepIngredient}
                />
                {showOriginalRef && (
                  <ThermomixOriginalSteps recipeSteps={recipe.steps} setting={activeTmStep} />
                )}
              </div>
            ) : (
              <p className="cooking-step">
                <TemperatureText
                  text={step}
                  includeKelvin={includeKelvin}
                  defaultUnit={temperatureDefaultUnit}
                />
              </p>
            )}
            {__THERMOMIX_UI__ && activeTmStep && (thermomixOutdated || servingsScaled) && (
              <div className="tm-cooking-meta">
                {thermomixOutdated && (
                  <p className="hint tm-outdated">Conversion was made with older settings.</p>
                )}
                {servingsScaled && (
                  <p className="hint tm-scaled-note">
                    Scaled servings: Thermomix settings are not scaled automatically. Check times,
                    temperatures and speeds for this serving size.
                  </p>
                )}
              </div>
            )}
          </div>
        )}

        <div className="servings-row cooking-servings">
          <label htmlFor="cooking-servings">
            Servings: {isValidServings(servings) ? servings : "—"}
          </label>
          <ServingsInput
            id="cooking-servings"
            className="servings-number"
            value={servings}
            onChange={setServings}
            aria-label="Cooking servings"
          />
          {__THERMOMIX_UI__ && thermomixEnabled && isValidServings(servings) && (
            <BowlCapacityWarning
              recipe={recipe}
              servings={servings}
              model={thermomixModel}
              onSetServings={setServings}
            />
          )}
          {__THERMOMIX_UI__ &&
            thermomixView &&
            thermomixConversion &&
            isValidServings(servings) && (
              <BowlVolumeEstimate recipe={recipe} servings={servings} model={thermomixModel} />
            )}
        </div>

        <div className="cooking-ingredients-panel">
          <button
            className="btn secondary cooking-ingredients-toggle"
            type="button"
            aria-expanded={cookingIngredientsOpen}
            aria-controls={cookingIngredientsId}
            onClick={() => setCookingIngredientsOpen((open) => !open)}
          >
            {cookingIngredientsOpen ? "Hide ingredients" : "Show ingredients"}
          </button>
          <div
            id={cookingIngredientsId}
            className={"cooking-ingredients-body" + (cookingIngredientsOpen ? " is-open" : "")}
          >
            <h2 className="section-label">Ingredients</h2>
            {regionBadge && <p className="region-badge">{regionBadge}</p>}
            {ingredientGroups.map((group, groupIndex) => {
              const groupOffset = ingredientGroupOffsets[groupIndex]!;
              return (
                <Fragment key={groupIndex}>
                  {group.title && (
                    <h3 className="section-label cooking-section-label">{group.title}</h3>
                  )}
                  <ul className="cooking-ingredients">
                    {group.items.map((_, localIndex) => {
                      const i = groupOffset + localIndex;
                      const ing = displayScaled[i]!;
                      return (
                        <li key={`${ing.name}-${i}`}>
                          <label
                            className={`cooking-ing${checkedIngredients[i] ? " is-done" : ""}`}
                          >
                            <input
                              type="checkbox"
                              checked={Boolean(checkedIngredients[i])}
                              onChange={(e) =>
                                setCheckedIngredients((prev) => ({
                                  ...prev,
                                  [i]: e.target.checked,
                                }))
                              }
                            />
                            <span>{formatIngredientLine(ing)}</span>
                          </label>
                        </li>
                      );
                    })}
                  </ul>
                </Fragment>
              );
            })}
          </div>
        </div>

        {totalSteps > 0 && (
          <div className="toolbar cooking-nav" role="group" aria-label="Step navigation">
            <button
              className="btn secondary"
              type="button"
              disabled={activeIndex === 0}
              onClick={() => goToCookingStep(Math.max(0, activeIndex - 1))}
            >
              Back
            </button>
            <button
              className="btn"
              type="button"
              disabled={activeIndex >= totalSteps - 1}
              onClick={() => goToCookingStep(Math.min(totalSteps - 1, activeIndex + 1))}
            >
              Next
            </button>
          </div>
        )}
      </main>
    );
  }

  // The public demo keeps no photos; there is no blank box when a recipe has none.
  const photos = isDemoMode()
    ? []
    : resolveStoredPhotos(recipe.photos, recipe.photoPath, recipe.imageUrl);
  const currentPhotoIndex = Math.min(photoIndex, Math.max(0, photos.length - 1));
  const photo = photos[currentPhotoIndex] ?? null;

  return (
    <main className="panel">
      {photo && !failedPhotos.has(photo) && (
        <img
          className="recipe-photo"
          src={photo}
          alt={recipe.title}
          onError={() => setFailedPhotos((prev) => new Set(prev).add(photo))}
        />
      )}
      {photos.length > 1 && (
        <ul className="photo-thumbs" aria-label="Recipe photos">
          {photos.map((url, index) => (
            <li key={`${url}-${index}`}>
              <button
                type="button"
                className="photo-thumb"
                aria-label={`Show photo ${index + 1} of ${photos.length}`}
                aria-pressed={index === currentPhotoIndex}
                onClick={() => setPhotoIndex(index)}
              >
                <img
                  src={url}
                  alt=""
                  loading="lazy"
                  onError={() => setFailedPhotos((prev) => new Set(prev).add(url))}
                />
              </button>
            </li>
          ))}
        </ul>
      )}

      <div className="hero-block">
        <h1 className="page-title">{recipe.title}</h1>
        {recipe.sourceUrl && (
          <p className="lede">
            Source:{" "}
            <a className="source-link" href={recipe.sourceUrl} target="_blank" rel="noreferrer">
              {recipe.sourceUrl}
            </a>
          </p>
        )}
        {recipe.notes && (
          <p className="lede">
            <TemperatureText
              text={recipe.notes}
              includeKelvin={includeKelvin}
              defaultUnit={temperatureDefaultUnit}
            />
          </p>
        )}
        {recipe.tags.length > 0 && (
          <ul className="tag-chips" aria-label="Tags">
            {recipe.tags.map((tag) => (
              <li key={tag} className="chip">
                {tag}
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="toolbar reader-toolbar">
        <Link className="btn secondary" to={`/recipes/${recipe.id}/edit`}>
          Edit
        </Link>
        <button className="btn secondary" type="button" onClick={() => setExportOpen(true)}>
          Export image
        </button>
        <button
          className="btn secondary"
          type="button"
          onClick={() => {
            setStepIndex(0);
            setCooking(true);
          }}
        >
          Cooking mode
        </button>
        {__THERMOMIX_UI__ && thermomixEnabled && (
          <div className="tm-quick" ref={thermomixControlsRef}>
            <button
              ref={thermomixOptionsButtonRef}
              className="btn secondary tm-icon-btn"
              type="button"
              aria-label="Thermomix options"
              title="Thermomix options"
              aria-haspopup="dialog"
              aria-expanded={thermomixPopoverOpen}
              aria-controls={thermomixPopoverId}
              data-tm-options=""
              onClick={onThermomixOptionsClick}
            >
              <ThermomixIcon />
            </button>
            {thermomixPopoverOpen && (
              <div
                className="tm-popover"
                id={thermomixPopoverId}
                ref={thermomixPopoverRef}
                role="dialog"
                aria-label="Thermomix options"
              >
                <label htmlFor="tm-model">Thermomix model</label>
                <select
                  id="tm-model"
                  value={thermomixModel}
                  onChange={(e) => setThermomixModel(e.target.value as ThermomixModel)}
                >
                  {THERMOMIX_MODELS.map((model) => (
                    <option key={model} value={model}>
                      {model}
                    </option>
                  ))}
                </select>
                <div className="tm-popover-actions">
                  {thermomixConversion ? (
                    thermomixRegenerateConfirm || thermomixRegenerating ? (
                      <ThermomixRegenerateControl
                        model={thermomixModel}
                        confirmOpen={thermomixRegenerateConfirm}
                        busy={thermomixRegenerating}
                        error={thermomixRegenerateError}
                        onRequest={() => {
                          setThermomixRegenerateError(null);
                          setThermomixRegenerateConfirm(true);
                        }}
                        onConfirm={() => void onConfirmRegenerate()}
                        onCancel={() => setThermomixRegenerateConfirm(false)}
                      />
                    ) : (
                      <>
                        <div className="tm-popover-row">
                          <button
                            className="btn secondary"
                            type="button"
                            aria-label="Edit Thermomix conversion"
                            disabled={thermomixLoading}
                            onClick={() => {
                              closeThermomixPopover();
                              navigate(`/recipes/${recipe.id}/thermomix?model=${thermomixModel}`);
                            }}
                          >
                            Edit conversion
                          </button>
                          <ThermomixRegenerateControl
                            model={thermomixModel}
                            confirmOpen={false}
                            busy={false}
                            error={null}
                            onRequest={() => {
                              setThermomixRegenerateError(null);
                              setThermomixRegenerateConfirm(true);
                            }}
                            onConfirm={() => void onConfirmRegenerate()}
                            onCancel={() => setThermomixRegenerateConfirm(false)}
                          />
                        </div>
                        {thermomixRegenerateError && (
                          <p className="error tm-regenerate-error" role="alert">
                            {thermomixRegenerateError}
                          </p>
                        )}
                      </>
                    )
                  ) : (
                    <button
                      className="btn"
                      type="button"
                      disabled={thermomixLoading || thermomixRegenerating}
                      onClick={() => {
                        closeThermomixPopover();
                        navigate(`/recipes/${recipe.id}/thermomix?model=${thermomixModel}`);
                      }}
                    >
                      Convert
                    </button>
                  )}
                  <button
                    className="btn"
                    type="button"
                    disabled={!thermomixConversion || thermomixLoading || thermomixRegenerating}
                    onClick={() => {
                      setThermomixView(true);
                      closeThermomixPopover();
                    }}
                  >
                    Open Thermomix view
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
        <button
          ref={desktopDeleteRef}
          className="btn danger reader-delete"
          type="button"
          onClick={(event) => requestDelete(event.currentTarget)}
        >
          Delete
        </button>
        <div className="more-menu" ref={moreRef}>
          <button
            ref={moreButtonRef}
            type="button"
            className="btn secondary icon-btn"
            aria-label="More actions"
            aria-expanded={menuOpen}
            aria-controls="recipe-more-menu"
            onClick={() => {
              setThermomixPopoverOpen(false);
              setMenuOpen((open) => !open);
            }}
          >
            ⋯
          </button>
          {menuOpen && (
            <div className="more-menu-list" id="recipe-more-menu" ref={moreMenuRef}>
              <button
                className="btn danger"
                type="button"
                onClick={() => requestDelete(moreButtonRef.current)}
              >
                Delete
              </button>
            </div>
          )}
        </div>
      </div>

      {__THERMOMIX_UI__ && thermomixEnabled && (
        <div className="tm-status">
          {thermomixLoading && <p className="hint">Loading Thermomix version…</p>}
          {thermomixError && <p className="hint error-text">{thermomixError}</p>}
          {!thermomixView && !thermomixPopoverOpen && thermomixRegenerating && (
            <p className="hint" role="status">
              Regenerating Thermomix version…
            </p>
          )}
          {!thermomixView && !thermomixPopoverOpen && thermomixRegenerateError && (
            <p className="error tm-regenerate-error" role="alert">
              {thermomixRegenerateError}
            </p>
          )}
          {thermomixConversion && thermomixOutdated && (
            <p className="hint tm-outdated">
              Conversion was made with older settings.{" "}
              <Link to={`/recipes/${recipe.id}/thermomix?model=${thermomixModel}&reconvert=1`}>
                Regenerate
              </Link>
            </p>
          )}
          {thermomixView && thermomixConversion && servingsScaled && (
            <p className="hint tm-scaled-note">
              Scaled servings: Thermomix settings are not scaled automatically. Check times,
              temperatures and speeds for this serving size.
            </p>
          )}
          {thermomixView && thermomixConversion && !thermomixPopoverOpen && (
            <div className="tm-view-regenerate">
              <ThermomixRegenerateControl
                model={thermomixModel}
                confirmOpen={thermomixViewRegenerateConfirm}
                busy={thermomixRegenerating}
                error={thermomixRegenerateError}
                onRequest={() => {
                  setThermomixRegenerateError(null);
                  setThermomixRegenerateConfirm(false);
                  setThermomixViewRegenerateConfirm(true);
                }}
                onConfirm={() => void onConfirmRegenerate()}
                onCancel={() => setThermomixViewRegenerateConfirm(false)}
              />
            </div>
          )}
        </div>
      )}

      {__THERMOMIX_UI__ && thermomixSteps && tmTimeSummary && (
        <ThermomixTimeSummaryBar summary={tmTimeSummary} />
      )}

      {exportOpen && (
        <RecipeCardExportModal
          recipe={recipe}
          scaled={scaled}
          servings={activeServings}
          temperatureDefaultUnit={temperatureDefaultUnit}
          onClose={() => setExportOpen(false)}
        />
      )}

      <div className="servings-row">
        <label htmlFor="servings">Servings: {isValidServings(servings) ? servings : "—"}</label>
        <div className="servings-slider">
          <button
            type="button"
            className="btn secondary servings-step"
            aria-label="Fewer servings"
            disabled={activeServings <= 1}
            onClick={() => setServings(Math.max(1, Math.round(activeServings) - 1))}
          >
            −
          </button>
          <input
            id="servings"
            type="range"
            min={1}
            max={Math.max(24, Math.ceil(recipe.servings * 4))}
            step={1}
            value={activeServings}
            onChange={(e) => setServings(Number(e.target.value))}
          />
          <button
            type="button"
            className="btn secondary servings-step"
            aria-label="More servings"
            disabled={activeServings >= Math.max(24, Math.ceil(recipe.servings * 4))}
            onClick={() =>
              setServings(
                Math.min(
                  Math.max(24, Math.ceil(recipe.servings * 4)),
                  Math.floor(activeServings) + 1
                )
              )
            }
          >
            +
          </button>
        </div>
        <ServingsInput
          className="servings-number"
          value={servings}
          onChange={setServings}
          aria-label="Servings number"
        />
        {__THERMOMIX_UI__ && thermomixEnabled && isValidServings(servings) && (
          <BowlCapacityWarning
            recipe={recipe}
            servings={servings}
            model={thermomixModel}
            onSetServings={setServings}
          />
        )}
        {__THERMOMIX_UI__ && thermomixView && thermomixConversion && isValidServings(servings) && (
          <BowlVolumeEstimate recipe={recipe} servings={servings} model={thermomixModel} />
        )}
        <div className="scale-buttons" role="group" aria-label="Quick scale servings">
          {QUICK_SCALES.map(({ multiplier, label }) => {
            const target = servingsForMultiplier(recipe.servings, multiplier);
            const redundant =
              multiplier !== 1 &&
              QUICK_SCALES.some(
                (other) =>
                  other.multiplier !== multiplier &&
                  (other.multiplier === 1 || other.multiplier > multiplier) &&
                  Math.abs(servingsForMultiplier(recipe.servings, other.multiplier) - target) <
                    0.001
              );
            const active = !redundant && Math.abs(activeServings - target) < 0.001;
            return (
              <button
                key={multiplier}
                type="button"
                className={`btn secondary scale-btn${active ? " is-active" : ""}`}
                aria-pressed={active}
                disabled={redundant}
                title={
                  redundant
                    ? `${label} would give the same as another button for this recipe`
                    : undefined
                }
                onClick={() => setServings(target)}
              >
                {label}
              </button>
            );
          })}
        </div>
      </div>

      <div className="ingredients-head">
        <h2 className="section-label">Ingredients</h2>
        {regionDiffers && (
          <div className="region-conversion">
            <span className="region-badge">{regionBadge}</span>
            <button
              type="button"
              className="btn secondary region-toggle"
              aria-pressed={showOriginal}
              onClick={() => setShowOriginal((value) => !value)}
            >
              {showOriginal ? "Show converted" : "Show original"}
            </button>
          </div>
        )}
      </div>
      {ingredientGroups.map((group, groupIndex) => {
        const groupOffset = ingredientGroupOffsets[groupIndex]!;
        return (
          <Fragment key={groupIndex}>
            {group.title && <h3 className="section-label">{group.title}</h3>}
            <ul className="ingredient-list">
              {group.items.map((_, localIndex) => {
                const i = groupOffset + localIndex;
                const ing = displayScaled[i]!;
                const authored = recipe.ingredients[i]!;
                const originalCombined = showingOriginal && Boolean(authored.combinedFrom);
                const includeSizes = Boolean(authored.size) && !originalCombined;
                const unitText = String(ing.unit || authored.unit || "");
                const fixedUnit = !originalCombined && !includeSizes && isFixedReaderUnit(unitText);
                const showMeasure =
                  !originalCombined &&
                  !fixedUnit &&
                  (includeSizes || Boolean(ing.unit) || Boolean(authored.unit));
                const measureValue = unitOverrides[i]
                  ? unitOverrides[i]!
                  : includeSizes
                    ? (sizeOverrides[i] ?? authored.size ?? "")
                    : originalCombined
                      ? ""
                      : String(ing.unit || authored.unit || "");
                const showSize = !originalCombined && !includeSizes && Boolean(ing.size);
                const displayQuantity = originalCombined
                  ? authored.combinedFrom!
                  : ing.displayQuantity;
                const lineStartsWithQty = Boolean(displayQuantity);
                const qtyForPlural = ing.quantityMax ?? ing.quantity;
                const unitLabel = pluralUnitLabel(unitText, qtyForPlural);
                // Same rule as the import preview: a countable name pluralizes itself.
                const displayName = softenNameCase(
                  ing.unit ? ing.name : pluralProduceName(ing.name, qtyForPlural)
                );
                // Match import preview: sentence-case the first token when the line has no qty.
                const nameLeadsLine = !lineStartsWithQty && !showSize && !fixedUnit && !showMeasure;

                return (
                  <li key={`${ing.name}-${i}`}>
                    <div className="ingredient-main ingredient-main--reader">
                      {displayQuantity ? <span className="qty">{displayQuantity}</span> : null}
                      {showSize ? (
                        <span className="size-label">
                          {!lineStartsWithQty ? capitalizeFirst(ing.size!) : ing.size}
                        </span>
                      ) : null}
                      {fixedUnit ? (
                        <span className="unit-label">
                          {!lineStartsWithQty && !showSize ? capitalizeFirst(unitLabel) : unitLabel}
                        </span>
                      ) : null}
                      {showMeasure ? (
                        <UnitSelect
                          className="unit-select unit-select--reader"
                          value={measureValue}
                          quantity={qtyForPlural}
                          allowEmpty={false}
                          includeSizes={includeSizes}
                          allowedCountable={
                            unitFamily(authored.unit) === "countable" && authored.unit
                              ? String(authored.unit)
                              : null
                          }
                          title={includeSizes ? "Change size or unit" : "Change unit"}
                          aria-label={
                            includeSizes ? `Size or unit for ${ing.name}` : `Unit for ${ing.name}`
                          }
                          onChange={(value) => onMeasureChange(i, value, includeSizes)}
                        />
                      ) : null}
                      <span className="ingredient-name">
                        {nameLeadsLine ? capitalizeFirst(displayName) : displayName}
                      </span>
                      {ing.notes && <span className="meta">({ing.notes})</span>}
                    </div>
                    {ing.densityFallback && (
                      <span className="hint">
                        {unitFamily(ing.unit) === "volume"
                          ? "Density unknown — shown by volume"
                          : "Density unknown — shown as written"}
                      </span>
                    )}
                    {!ing.densityFallback && ing.needsWeight && (
                      <span className="hint">
                        Average piece weight unknown for this conversion — try grams/ounces, or pick
                        a different unit.
                      </span>
                    )}
                    {!ing.densityFallback && ing.needsDensity && (
                      <span className="hint">
                        Density needed for this volume↔mass conversion — try another unit, or edit
                        the ingredient to set density g/ml.
                      </span>
                    )}
                  </li>
                );
              })}
            </ul>
          </Fragment>
        );
      })}

      <h2 className="section-label">Steps</h2>
      {__THERMOMIX_UI__ && thermomixSteps ? (
        <ol className="step-list">
          {thermomixSteps.map((tmStep, index) => {
            const displayText = thermomixDisplayStepText(tmStep, recipe.steps);
            const showOriginalRef =
              Boolean(tmStep.text) ||
              Boolean(tmStep.reordered) ||
              (tmStep.sourceStepIndexes?.length ?? 0) > 1;
            const cues = tmLinkCues[index] ?? { neededIn: [], fromSteps: [] };
            const accessoryInfo = tmAccessories[index] ?? {
              accessories: [],
              removeButterfly: false,
            };
            const checklist = stepChecklistItems(tmStep, displayText, index);
            return (
              <li key={`${tmStep.stepIndex}-${index}`} className="tm-step-item">
                <span className="step-num">{index + 1}</span>
                <span className="tm-step-body">
                  <ThermomixCleaningNote note={tmStep.cleaningNote} />
                  <span className="tm-step-text">
                    {renderStepTextWithUnits(displayText, String(index))}
                  </span>
                  <ThermomixStepBadges setting={tmStep} />
                  <ThermomixStepChips
                    setting={tmStep}
                    renderSubStepText={(text, subIndex) =>
                      renderStepTextWithUnits(text, `${index}:sub:${subIndex}`)
                    }
                  />
                  <ThermomixAccessoryRow info={accessoryInfo} />
                  <ThermomixStepCues cues={cues} />
                  <ThermomixLidCueText cue={lidCueForStep(tmStep, recipe.steps)} />
                  <ThermomixVaromaSuggestion suggestion={tmStep.varomaSuggestion} />
                  <ThermomixIngredientChecklist
                    items={checklist}
                    onToggle={onToggleStepIngredient}
                  />
                  {showOriginalRef && (
                    <ThermomixOriginalSteps recipeSteps={recipe.steps} setting={tmStep} />
                  )}
                </span>
              </li>
            );
          })}
        </ol>
      ) : (
        stepGroups.map((group, groupIndex) => (
          <Fragment key={groupIndex}>
            {group.title && <h3 className="section-label">{group.title}</h3>}
            <ol className="step-list" start={group.start}>
              {group.items.map((step, stepOffset) => {
                const number = group.start + stepOffset;
                return (
                  <li key={`${group.start}-${stepOffset}`}>
                    <span className="step-num">{number}</span>
                    <span>
                      <TemperatureText
                        text={step}
                        includeKelvin={includeKelvin}
                        defaultUnit={temperatureDefaultUnit}
                      />
                    </span>
                  </li>
                );
              })}
            </ol>
          </Fragment>
        ))
      )}
      {deleteConfirmOpen && (
        <DeleteRecipeDialog
          onCancel={() => setDeleteConfirmOpen(false)}
          onConfirm={onDelete}
          returnFocus={deleteReturnFocusRef.current}
        />
      )}
    </main>
  );
}
