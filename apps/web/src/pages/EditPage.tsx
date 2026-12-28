import { useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import type {
  Ingredient,
  MeasurementRegion,
  Recipe,
  RecipeInput,
  SectionGroup,
  SectionTitleError,
} from "@ladlelink/types";
import {
  mergeSections,
  removeItem,
  resolveStoredPhotos,
  splitBySection,
  validateSectionGroups,
  withStepGroupStarts,
} from "@ladlelink/types";
import {
  defaultRecipeRegionFor,
  isMeasurementRegion,
  normalizeCountryCode,
} from "@ladlelink/units";
import { RegionPicker } from "../components/RegionPicker";
import { UnitSelect } from "../components/UnitSelect";
import { IngredientNameInput, MeasureAsSelect } from "../components/IngredientNameInput";
import { QuantityInput } from "../components/QuantityInput";
import { SectionEditor } from "../components/SectionEditor";
import { ServingsInput, type ServingsValue } from "../components/ServingsInput";
import { StepsSectionTextarea } from "../components/StepsSectionTextarea";
import { TemperatureFormatHint } from "../components/TemperatureFormatHint";
import { PhotoPicker } from "../components/PhotoPicker";
import { useRepository } from "../data/RepositoryProvider";
import { isDemoMode } from "../data/demo";
import { isNotFound } from "../data/repository";
import { tagsForSave, validateRecipeForm } from "../lib/recipe-form";
import { scheduleSlowImportHint, SLOW_IMPORT_HINT_MESSAGE } from "../lib/import-progress";
import {
  REIMPORT_ERROR_MESSAGE,
  buildReimportDraft,
  mergeReimportPhotos,
  saveReimportDraft,
} from "../lib/reimport";
import { useUnsavedChangesWarning } from "../lib/unsaved-changes";
import {
  applyIngredientPatch,
  formatIngredientPreview,
  measureSelectValue,
  patchFromMeasureSelect,
  type IngredientPatch,
} from "../lib/ingredient-ui";

const emptyIngredient = (): Ingredient => ({
  quantity: 1,
  unit: "g",
  name: "",
});
const emptyIngredientGroups = (): SectionGroup<Ingredient>[] => [
  { title: null, items: [emptyIngredient()] },
];
const emptyStepGroups = (): SectionGroup<string>[] => [{ title: null, items: [] }];

function snapshot(fields: {
  title: string;
  servings: ServingsValue;
  ingredientGroups: SectionGroup<Ingredient>[];
  stepGroups: SectionGroup<string>[];
  tagsText: string;
  notes: string;
  sourceUrl: string;
  photos: string[];
  measurementRegion: MeasurementRegion | null;
  measurementCountry: string | null;
}): string {
  return JSON.stringify(fields);
}

function isHttpUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  try {
    const url = new URL(trimmed);
    return (url.protocol === "http:" || url.protocol === "https:") && Boolean(url.hostname);
  } catch {
    return false;
  }
}

interface ReimportDialogProps {
  busy: boolean;
  slow: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

function ReimportConfirmDialog({ busy, slow, onConfirm, onCancel }: ReimportDialogProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const onCancelRef = useRef(onCancel);
  onCancelRef.current = onCancel;

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    cancelRef.current?.focus();
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        onCancelRef.current();
      }
      if (event.key === "Tab" && panelRef.current) {
        const focusables = Array.from(
          panelRef.current.querySelectorAll<HTMLElement>("button:not(:disabled)")
        );
        if (!focusables.length) return;
        const first = focusables[0]!;
        const last = focusables[focusables.length - 1]!;
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }
    }
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      previous?.focus?.();
    };
  }, []);

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) onCancel();
      }}
    >
      <div
        ref={panelRef}
        className="modal-panel confirm-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="reimport-dialog-title"
        aria-describedby="reimport-dialog-message"
      >
        <h2 id="reimport-dialog-title" className="confirm-dialog-title">
          Reimport from URL?
        </h2>
        <p id="reimport-dialog-message">
          Replace ingredients and method with the latest version from this site? Your edits to them
          will be lost.
        </p>
        {busy && slow && (
          <p className="hint" role="status">
            {SLOW_IMPORT_HINT_MESSAGE}
          </p>
        )}
        <div className="toolbar confirm-dialog-actions">
          <button
            ref={cancelRef}
            className="btn secondary"
            type="button"
            onClick={onCancel}
            disabled={busy}
          >
            Cancel
          </button>
          <button className="btn" type="button" onClick={onConfirm} disabled={busy}>
            {busy ? "Reimporting…" : "Reimport"}
          </button>
        </div>
      </div>
    </div>
  );
}

export function EditPage() {
  const { id } = useParams();
  const isNew = !id;
  const navigate = useNavigate();
  const repo = useRepository();
  const demo = isDemoMode();
  const [searchParams] = useSearchParams();
  const reimportExpired = searchParams.get("reimport") === "missing";
  const [title, setTitle] = useState("");
  const [servings, setServings] = useState<ServingsValue>(4);
  const [ingredientGroups, setIngredientGroups] =
    useState<SectionGroup<Ingredient>[]>(emptyIngredientGroups);
  const [stepGroups, setStepGroups] = useState<SectionGroup<string>[]>(emptyStepGroups);
  const [sectionErrors, setSectionErrors] = useState<{
    ingredients: SectionTitleError | null;
    steps: SectionTitleError | null;
  }>({ ingredients: null, steps: null });
  const [tagsText, setTagsText] = useState("");
  const [storedTags, setStoredTags] = useState<string[]>([]);
  const [notes, setNotes] = useState("");
  const [sourceUrl, setSourceUrl] = useState("");
  const [photos, setPhotos] = useState<string[]>([]);
  const [measurementRegion, setMeasurementRegion] = useState<MeasurementRegion | null>(null);
  const [measurementCountry, setMeasurementCountry] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reimportOpen, setReimportOpen] = useState(false);
  const [reimportBusy, setReimportBusy] = useState(false);
  const [reimportSlow, setReimportSlow] = useState(false);
  const [reimportError, setReimportError] = useState<string | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [saving, setSaving] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<{ title?: string; servings?: string }>({});
  const [baseline, setBaseline] = useState(() =>
    snapshot({
      title: "",
      servings: 4,
      ingredientGroups: emptyIngredientGroups(),
      stepGroups: emptyStepGroups(),
      tagsText: "",
      notes: "",
      sourceUrl: "",
      photos: [],
      measurementRegion: null,
      measurementCountry: null,
    })
  );

  const current = snapshot({
    title,
    servings,
    ingredientGroups,
    stepGroups,
    tagsText,
    notes,
    sourceUrl,
    photos,
    measurementRegion,
    measurementCountry,
  });
  useUnsavedChangesWarning(current !== baseline);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const prefs = await repo.getMeasurementPrefs();
        const defaultRegion = defaultRecipeRegionFor(prefs);
        const recipe: Recipe | null = id ? await repo.getRecipe(id) : null;
        if (cancelled) return;
        if (!recipe) {
          setMeasurementRegion(defaultRegion);
          setMeasurementCountry(null);
          setBaseline(
            snapshot({
              title: "",
              servings: 4,
              ingredientGroups: emptyIngredientGroups(),
              stepGroups: emptyStepGroups(),
              tagsText: "",
              notes: "",
              sourceUrl: "",
              photos: [],
              measurementRegion: defaultRegion,
              measurementCountry: null,
            })
          );
          return;
        }
        const loadedIngredients = recipe.ingredients.length
          ? recipe.ingredients
          : [emptyIngredient()];
        const loadedIngredientGroups = splitBySection(
          "ingredients",
          loadedIngredients,
          recipe.sections ?? []
        );
        const loadedStepGroups = splitBySection("steps", recipe.steps, recipe.sections ?? []);
        const loadedTags = recipe.tags.join(", ");
        const loadedNotes = recipe.notes || "";
        const loadedSource = recipe.sourceUrl || "";
        const loadedPhotos = resolveStoredPhotos(recipe.photos, recipe.photoPath, recipe.imageUrl);
        const loadedRegion = isMeasurementRegion(recipe.measurementRegion)
          ? recipe.measurementRegion
          : defaultRegion;
        const loadedCountry = normalizeCountryCode(recipe.measurementCountry);
        setTitle(recipe.title);
        setServings(recipe.servings);
        setIngredientGroups(loadedIngredientGroups);
        setStepGroups(loadedStepGroups);
        setSectionErrors({ ingredients: null, steps: null });
        setTagsText(loadedTags);
        setStoredTags(recipe.tags);
        setNotes(loadedNotes);
        setSourceUrl(loadedSource);
        setPhotos(loadedPhotos);
        setMeasurementRegion(loadedRegion);
        setMeasurementCountry(loadedCountry);
        setBaseline(
          snapshot({
            title: recipe.title,
            servings: recipe.servings,
            ingredientGroups: loadedIngredientGroups,
            stepGroups: loadedStepGroups,
            tagsText: loadedTags,
            notes: loadedNotes,
            sourceUrl: loadedSource,
            photos: loadedPhotos,
            measurementRegion: loadedRegion,
            measurementCountry: loadedCountry,
          })
        );
      } catch (err) {
        if (cancelled) return;
        if (err instanceof Error && isNotFound(err)) setNotFound(true);
        else setError(err instanceof Error ? err.message : "Failed to load recipe");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [id, repo]);

  const ingredientCount = ingredientGroups.reduce((sum, group) => sum + group.items.length, 0);
  const effectiveStepStarts = withStepGroupStarts(stepGroups);

  function updateIngredient(groupIndex: number, itemIndex: number, patch: IngredientPatch) {
    setIngredientGroups((prev) =>
      prev.map((group, gi) =>
        gi !== groupIndex
          ? group
          : {
              ...group,
              items: group.items.map((ing, ii) =>
                ii === itemIndex ? applyIngredientPatch(ing, patch) : ing
              ),
            }
      )
    );
  }

  function removeIngredient(groupIndex: number, itemIndex: number) {
    if (ingredientCount <= 1) return;
    setIngredientGroups((prev) => removeItem(prev, groupIndex, itemIndex));
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    const found = validateRecipeForm(title, servings);
    setFieldErrors(found);
    if (found.title || found.servings) return;
    const cleanedIngredientGroups = ingredientGroups.map((group) => ({
      ...group,
      items: group.items.filter((ing) => ing.name.trim()),
    }));
    const cleanedStepGroups = stepGroups.map((group) => ({
      ...group,
      items: group.items.filter((step) => step.trim()),
    }));
    const ingredientError = validateSectionGroups("ingredients", cleanedIngredientGroups);
    if (ingredientError) {
      setSectionErrors({ ingredients: ingredientError, steps: null });
      return;
    }
    const stepError = validateSectionGroups("steps", cleanedStepGroups);
    if (stepError) {
      setSectionErrors({ ingredients: null, steps: stepError });
      return;
    }
    setSectionErrors({ ingredients: null, steps: null });
    setSaving(true);
    setError(null);
    const mergedIngredients = mergeSections("ingredients", cleanedIngredientGroups);
    const mergedSteps = mergeSections("steps", cleanedStepGroups);
    const input: RecipeInput = {
      title: title.trim(),
      servings: servings as number,
      ingredients: mergedIngredients.items,
      steps: mergedSteps.items,
      sections: [...mergedIngredients.sections, ...mergedSteps.sections],
      tags: tagsForSave(tagsText, storedTags),
      notes: notes.trim() || null,
      sourceUrl: sourceUrl.trim() || null,
      photos,
      measurementRegion,
      measurementCountry,
    };
    try {
      const recipe = isNew ? await repo.createRecipe(input) : await repo.updateRecipe(id!, input);
      setBaseline(current);
      navigate(`/recipes/${recipe.id}`);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Save failed";
      if (message.startsWith("Give each ingredient section")) {
        setSectionErrors({
          ingredients: { kind: "ingredients", index: 0, message },
          steps: null,
        });
      } else if (message.startsWith("Give each method section")) {
        setSectionErrors({
          ingredients: null,
          steps: { kind: "steps", index: 0, message },
        });
      }
      setError(message);
    } finally {
      setSaving(false);
    }
  }

  const showReimport = Boolean(id) && isHttpUrl(sourceUrl);

  async function onConfirmReimport() {
    if (!id || reimportBusy) return;
    setReimportBusy(true);
    setReimportSlow(false);
    setReimportError(null);
    const cancelSlowHint = scheduleSlowImportHint(() => setReimportSlow(true));
    try {
      const parsed = await repo.importFromUrl(sourceUrl.trim());
      if (!parsed || !parsed.ingredients?.length || !parsed.steps?.length) {
        throw new Error("Not a recipe");
      }
      const saved = await repo.getRecipe(id);
      const savedRegion = isMeasurementRegion(saved.measurementRegion)
        ? saved.measurementRegion
        : isMeasurementRegion(measurementRegion)
          ? measurementRegion
          : defaultRecipeRegionFor(await repo.getMeasurementPrefs());
      const keptRegion = isMeasurementRegion(measurementRegion) ? measurementRegion : savedRegion;
      const keptCountry = measurementCountry ?? normalizeCountryCode(saved.measurementCountry);
      const existingForDraft: Recipe = {
        ...saved,
        notes: notes.trim() || null,
        tags: tagsForSave(tagsText, storedTags),
        photos,
        photoPath: null,
        imageUrl: null,
        measurementRegion: keptRegion,
        measurementCountry: keptCountry,
      };
      const merged = demo ? { photos: [], added: [] } : await mergeReimportPhotos(photos, parsed);
      const draft = buildReimportDraft(existingForDraft, parsed, merged, keptRegion, keptCountry);
      saveReimportDraft(draft);
      setReimportOpen(false);
      navigate(`/import?reimport=${encodeURIComponent(id)}`);
    } catch {
      setReimportOpen(false);
      setReimportError(REIMPORT_ERROR_MESSAGE);
    } finally {
      cancelSlowHint();
      setReimportSlow(false);
      setReimportBusy(false);
    }
  }

  if (notFound) {
    return (
      <main className="panel">
        <p className="error">Recipe not found.</p>
        <Link to="/">Back to recipes</Link>
      </main>
    );
  }

  return (
    <main className="panel">
      <div className="hero-block">
        <h1 className="page-title">{isNew ? "Add recipe" : "Edit recipe"}</h1>
        <p className="lede">Ingredients, steps, tags, and notes for this recipe.</p>
      </div>
      {reimportExpired && (
        <p className="hint" role="status">
          The reimport review expired — start the reimport again from this recipe’s source URL.
        </p>
      )}

      <form className="form-grid" noValidate onSubmit={onSubmit}>
        <div className="field">
          <label htmlFor="title">Title</label>
          <input
            id="title"
            value={title}
            onChange={(e) => {
              setTitle(e.target.value);
              if (fieldErrors.title) setFieldErrors((prev) => ({ ...prev, title: undefined }));
            }}
            aria-invalid={fieldErrors.title ? true : undefined}
            aria-describedby={fieldErrors.title ? "title-error" : undefined}
            required
          />
          {fieldErrors.title && (
            <p className="field-error" id="title-error" role="alert">
              {fieldErrors.title}
            </p>
          )}
        </div>

        <div className="field">
          <label htmlFor="servings">Servings</label>
          <ServingsInput
            id="servings"
            value={servings}
            onChange={(value) => {
              setServings(value);
              if (fieldErrors.servings) {
                setFieldErrors((prev) => ({ ...prev, servings: undefined }));
              }
            }}
            required
          />
          {fieldErrors.servings && (
            <p className="field-error" id="servings-error" role="alert">
              {fieldErrors.servings}
            </p>
          )}
        </div>

        <RegionPicker
          id="measurementRegion"
          region={measurementRegion}
          country={measurementCountry}
          onChange={(choice) => {
            setMeasurementRegion(choice.region);
            setMeasurementCountry(choice.country);
          }}
        />

        {!demo && <PhotoPicker photos={photos} canUpload={!repo.isNative()} onChange={setPhotos} />}

        <h2 className="section-label">Ingredients</h2>
        <div className="ingredient-col-headers ingredient-col-headers--edit" aria-hidden="true">
          <span>Qty</span>
          <span>Unit</span>
          <span>Ingredient</span>
          <span>Advanced</span>
          <span />
        </div>
        <SectionEditor
          kind="ingredients"
          groups={ingredientGroups}
          onChange={setIngredientGroups}
          error={sectionErrors.ingredients}
          onErrorCleared={() => setSectionErrors((prev) => ({ ...prev, ingredients: null }))}
          addSectionLabel="Add ingredient section"
          addItemButton={
            <button
              type="button"
              className="btn secondary"
              onClick={() =>
                setIngredientGroups((prev) =>
                  prev.length
                    ? prev.map((group, i) =>
                        i === prev.length - 1
                          ? { ...group, items: [...group.items, emptyIngredient()] }
                          : group
                      )
                    : [{ title: null, items: [emptyIngredient()] }]
                )
              }
            >
              Add ingredient
            </button>
          }
          renderItems={(group, groupIndex, actions) => (
            <ul className="ingredient-list">
              {group.items.map((ing, itemIndex) => (
                <li key={itemIndex}>
                  <div className="ingredient-main ingredient-review-row">
                    <QuantityInput
                      quantity={ing.quantity}
                      quantityMax={ing.quantityMax}
                      unit={ing.unit}
                      onCommit={(next) => updateIngredient(groupIndex, itemIndex, next)}
                    />
                    <UnitSelect
                      value={measureSelectValue(ing)}
                      includeSizes
                      aria-label="Size or unit"
                      title="Change size or unit"
                      onChange={(value) =>
                        updateIngredient(groupIndex, itemIndex, patchFromMeasureSelect(value))
                      }
                    />
                    <IngredientNameInput
                      value={ing.name}
                      onChangeName={(name) => updateIngredient(groupIndex, itemIndex, { name })}
                      required={groupIndex === 0 && itemIndex === 0}
                    />
                    <details
                      className="measure-advanced"
                      open={ing.conversionKey ? true : undefined}
                    >
                      <summary className="measure-advanced-toggle">Advanced</summary>
                      <label className="advanced-field">
                        <span>Measure as</span>
                        <MeasureAsSelect
                          name={ing.name}
                          conversionKey={ing.conversionKey}
                          onChange={(conversionKey) =>
                            updateIngredient(groupIndex, itemIndex, {
                              conversionKey: conversionKey ?? null,
                            })
                          }
                        />
                      </label>
                      <label className="advanced-field">
                        <span>Note</span>
                        <input
                          value={ing.notes ?? ""}
                          placeholder="melted, to serve"
                          onChange={(e) =>
                            updateIngredient(groupIndex, itemIndex, {
                              notes: e.target.value || undefined,
                            })
                          }
                        />
                      </label>
                    </details>
                    <div className="row-move-controls" role="group" aria-label="Move ingredient">
                      <button
                        type="button"
                        className="btn secondary icon-btn"
                        onClick={() => actions.moveItem(itemIndex, -1)}
                        disabled={groupIndex === 0 && itemIndex === 0}
                        aria-label={
                          itemIndex === 0 && groupIndex > 0
                            ? "Move ingredient to previous section"
                            : "Move ingredient up"
                        }
                        title="Move ingredient up"
                      >
                        ↑
                      </button>
                      <button
                        type="button"
                        className="btn secondary icon-btn"
                        onClick={() => actions.moveItem(itemIndex, 1)}
                        disabled={
                          groupIndex === ingredientGroups.length - 1 &&
                          itemIndex === group.items.length - 1
                        }
                        aria-label={
                          itemIndex === group.items.length - 1 &&
                          groupIndex < ingredientGroups.length - 1
                            ? "Move ingredient to next section"
                            : "Move ingredient down"
                        }
                        title="Move ingredient down"
                      >
                        ↓
                      </button>
                    </div>
                    <button
                      type="button"
                      className="btn secondary icon-btn"
                      onClick={() => removeIngredient(groupIndex, itemIndex)}
                      disabled={ingredientCount === 1}
                      aria-label="Remove ingredient"
                      title="Remove ingredient"
                    >
                      ×
                    </button>
                  </div>
                  <p className="ingredient-preview">{formatIngredientPreview(ing)}</p>
                </li>
              ))}
            </ul>
          )}
        />

        <div className="field">
          <div className="field-label">
            <label htmlFor="steps">Steps</label>
            <TemperatureFormatHint />
          </div>
          <SectionEditor
            kind="steps"
            groups={stepGroups}
            onChange={setStepGroups}
            error={sectionErrors.steps}
            onErrorCleared={() => setSectionErrors((prev) => ({ ...prev, steps: null }))}
            addSectionLabel="Add method section"
            addItemButton={
              <button
                type="button"
                className="btn secondary"
                onClick={() =>
                  setStepGroups((prev) =>
                    prev.length
                      ? prev.map((group, i) =>
                          i === prev.length - 1 ? { ...group, items: [...group.items, ""] } : group
                        )
                      : [{ title: null, items: [""] }]
                  )
                }
              >
                Add step
              </button>
            }
            renderItems={(group, groupIndex, actions) => (
              <div className="step-group">
                <StepsSectionTextarea
                  id={groupIndex === 0 ? "steps" : `steps-${groupIndex}`}
                  rows={stepGroups.length > 1 ? 6 : 10}
                  steps={group.items}
                  start={effectiveStepStarts[groupIndex]?.start ?? 1}
                  aria-label={group.title ? `${group.title} steps` : "Steps"}
                  onChange={(items, start) => actions.updateItems(items, start)}
                  required
                />
                <div className="step-move-controls">
                  {groupIndex > 0 && (
                    <button
                      type="button"
                      className="btn secondary btn-compact"
                      disabled={!group.items.length}
                      onClick={() => actions.moveItem(0, -1)}
                      aria-label="Move first step to previous section"
                    >
                      Move first step up
                    </button>
                  )}
                  {groupIndex < stepGroups.length - 1 && (
                    <button
                      type="button"
                      className="btn secondary btn-compact"
                      disabled={!group.items.length}
                      onClick={() => actions.moveItem(group.items.length - 1, 1)}
                      aria-label="Move last step to next section"
                    >
                      Move last step down
                    </button>
                  )}
                </div>
              </div>
            )}
          />
        </div>

        <div className="field">
          <label htmlFor="tags">Tags (comma-separated)</label>
          <input id="tags" value={tagsText} onChange={(e) => setTagsText(e.target.value)} />
        </div>

        <div className="field">
          <div className="field-label">
            <label htmlFor="notes">Notes</label>
            <TemperatureFormatHint />
          </div>
          <textarea id="notes" rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} />
        </div>

        <div className="field">
          <label htmlFor="sourceUrl">Source URL</label>
          <div className="source-url-row">
            <input
              id="sourceUrl"
              type="url"
              value={sourceUrl}
              onChange={(e) => {
                setSourceUrl(e.target.value);
                if (reimportError) setReimportError(null);
              }}
            />
            {showReimport && (
              <button
                type="button"
                className="btn secondary icon-btn"
                aria-label="Reimport from URL"
                title="Reimport from URL"
                onClick={() => {
                  setReimportError(null);
                  setReimportOpen(true);
                }}
              >
                ↻
              </button>
            )}
          </div>
          {reimportError && (
            <p className="field-error" role="alert">
              {reimportError}
            </p>
          )}
        </div>

        {error && <p className="error">{error}</p>}

        <div className="toolbar editor-save-bar">
          <button className="btn" type="submit" disabled={saving}>
            {saving ? "Saving…" : "Save recipe"}
          </button>
          <Link className="btn secondary" to={id ? `/recipes/${id}` : "/"}>
            Cancel
          </Link>
        </div>
      </form>
      {reimportOpen && (
        <ReimportConfirmDialog
          busy={reimportBusy}
          slow={reimportSlow}
          onConfirm={() => void onConfirmReimport()}
          onCancel={() => {
            if (!reimportBusy) setReimportOpen(false);
          }}
        />
      )}
    </main>
  );
}
