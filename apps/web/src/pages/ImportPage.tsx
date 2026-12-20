import { useEffect, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import {
  combineIngredientsForRegion,
  detectRecipeRegion,
  parseRecipeText,
} from "@ladlelink/parser";
import type {
  Ingredient,
  MeasurementPrefs,
  MeasurementRegion,
  ParsedRecipe,
  SectionGroup,
  SectionTitleError,
} from "@ladlelink/types";
import {
  DEFAULT_MEASUREMENT_PREFS,
  mergeSections,
  removeItem,
  splitBySection,
  validateSectionGroups,
  withStepGroupStarts,
} from "@ladlelink/types";
import {
  REGION_COUNTRIES,
  REGION_LABELS,
  defaultRecipeRegionFor,
  isMeasurementRegion,
  normalizeCountryCode,
} from "@ladlelink/units";
import { RegionPicker } from "../components/RegionPicker";
import { UnitSelect } from "../components/UnitSelect";
import { IngredientNameInput, MeasureAsSelect } from "../components/IngredientNameInput";
import { QuantityInput } from "../components/QuantityInput";
import { isValidServings, ServingsInput, type ServingsValue } from "../components/ServingsInput";
import { SectionEditor } from "../components/SectionEditor";
import { StepsSectionTextarea } from "../components/StepsSectionTextarea";
import { TemperatureFormatHint } from "../components/TemperatureFormatHint";
import { PhotoPicker } from "../components/PhotoPicker";
import { useRepository } from "../data/RepositoryProvider";
import { isDemoMode } from "../data/demo";
import {
  applyIngredientPatch,
  formatIngredientPreview,
  measureSelectValue,
  patchFromMeasureSelect,
  type IngredientPatch,
} from "../lib/ingredient-ui";
import {
  importRecipeFromImages,
  MAX_IMPORT_IMAGES,
  MAX_IMPORT_IMAGE_MB,
} from "../lib/recipe-card-import";
import { recipeInputFromDraft } from "../lib/import-draft";
import { INVALID_IMPORT_URL_MESSAGE, normalizeImportUrl } from "../lib/import-url";
import { scheduleSlowImportHint } from "../lib/import-progress";
import { clearReimportDraft, loadReimportDraft } from "../lib/reimport";

const emptyIngredient = (): Ingredient => ({
  quantity: 0,
  unit: "",
  name: "",
});

type ImportDraft = Omit<ParsedRecipe, "servings"> & {
  servings: ServingsValue;
  measurementRegion?: MeasurementRegion | null;
  measurementCountry?: string | null;
  /** Ordered photos kept in the review; first is cover. */
  photos?: string[];
  /** Photos added from the site on reimport, badged "New". */
  newPhotos?: string[];
  /** When set, Save updates this recipe id instead of creating a new one. */
  reimportOf?: string;
  /** Site title from a reimport, shown as a hint when it differs from the kept title. */
  siteTitle?: string;
};
type ImportMode = "url" | "text" | "image";

export function ImportPage() {
  const navigate = useNavigate();
  const repo = useRepository();
  const demo = isDemoMode();
  const [searchParams] = useSearchParams();
  const reimportId = searchParams.get("reimport");
  const [mode, setMode] = useState<ImportMode>("url");
  const [url, setUrl] = useState("");
  const [pasteText, setPasteText] = useState("");
  const [draft, setDraft] = useState<ImportDraft | null>(null);
  const [ingredientGroups, setIngredientGroups] = useState<SectionGroup<Ingredient>[]>([]);
  const [stepGroups, setStepGroups] = useState<SectionGroup<string>[]>([]);
  const [sectionErrors, setSectionErrors] = useState<{
    ingredients: SectionTitleError | null;
    steps: SectionTitleError | null;
  }>({ ingredients: null, steps: null });
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadingMessage, setLoadingMessage] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [importHint, setImportHint] = useState<string | null>(null);
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const [pendingSourceUrl, setPendingSourceUrl] = useState<string | null>(null);
  const [imageNames, setImageNames] = useState<string[]>([]);
  const [prefs, setPrefs] = useState<MeasurementPrefs>(DEFAULT_MEASUREMENT_PREFS);
  const prefsRef = useRef<MeasurementPrefs>(DEFAULT_MEASUREMENT_PREFS);
  const abortRef = useRef<AbortController | null>(null);

  async function refreshPrefs(): Promise<MeasurementPrefs> {
    try {
      const loaded = await repo.getMeasurementPrefs();
      prefsRef.current = loaded;
      setPrefs(loaded);
      return loaded;
    } catch {
      return prefsRef.current;
    }
  }

  useEffect(() => {
    void refreshPrefs();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- load once per repository
  }, [repo]);

  useEffect(() => {
    if (!reimportId) return;
    const stored = loadReimportDraft(reimportId);
    if (!stored) {
      navigate(`/recipes/${encodeURIComponent(reimportId)}/edit?reimport=missing`, {
        replace: true,
      });
      return;
    }
    setDraft(stored);
    setIngredientGroups(splitBySection("ingredients", stored.ingredients, stored.sections ?? []));
    setStepGroups(splitBySection("steps", stored.steps, stored.sections ?? []));
    setSectionErrors({ ingredients: null, steps: null });
    setError(null);
  }, [reimportId, navigate]);

  function recombineIngredientGroups(
    groups: SectionGroup<Ingredient>[],
    region: MeasurementRegion
  ): SectionGroup<Ingredient>[] {
    const recombined = combineIngredientsForRegion(
      groups.flatMap((group) => group.items),
      region
    );
    let index = 0;
    return groups.map((group) => ({
      ...group,
      items: group.items.map(() => recombined[index++]!),
    }));
  }

  function applyDraft(parsed: ParsedRecipe) {
    // The public demo keeps no photos at all — not even the imported ones.
    const clean = demo ? { ...parsed, photoUrl: null, photoUrlCandidates: undefined } : parsed;
    const photos = clean.photoUrl ? [clean.photoUrl] : [];
    const detection = clean.regionDetection;
    const detected =
      detection &&
      (detection.confidence === "high" || detection.confidence === "medium") &&
      isMeasurementRegion(detection.region)
        ? detection
        : null;
    const measurementRegion = detected
      ? detected.region!
      : defaultRecipeRegionFor(prefsRef.current);
    const detectedCountry = detected ? normalizeCountryCode(detected.country) : null;
    const measurementCountry =
      detectedCountry ??
      (detected
        ? REGION_COUNTRIES[measurementRegion].length === 1
          ? REGION_COUNTRIES[measurementRegion][0]!.code
          : null
        : null);
    const combinedIngredients = combineIngredientsForRegion(clean.ingredients, measurementRegion);
    setDraft({
      ...clean,
      ingredients: combinedIngredients,
      measurementRegion,
      measurementCountry,
      photos,
    });
    setIngredientGroups(splitBySection("ingredients", combinedIngredients, clean.sections ?? []));
    setStepGroups(splitBySection("steps", clean.steps, clean.sections ?? []));
    setSectionErrors({ ingredients: null, steps: null });
  }

  function onSourceUrlChange(value: string) {
    if (!draft) return;
    const detection = detectRecipeRegion({
      sourceUrl: value,
      ingredients: mergeSections("ingredients", ingredientGroups).items,
      steps: mergeSections("steps", stepGroups).items,
      notes: draft.notes,
      title: draft.title,
    });
    const next: ImportDraft = { ...draft, sourceUrl: value, regionDetection: detection };
    if (
      (detection.confidence === "high" || detection.confidence === "medium") &&
      isMeasurementRegion(detection.region)
    ) {
      next.measurementRegion = detection.region;
      next.measurementCountry = normalizeCountryCode(detection.country);
      const nextGroups = recombineIngredientGroups(ingredientGroups, detection.region);
      next.ingredients = nextGroups.flatMap((group) => group.items);
      setIngredientGroups(nextGroups);
    }
    setDraft(next);
  }

  async function runUrlImport(target: string) {
    const controller = new AbortController();
    abortRef.current = controller;
    setLoading(true);
    setLoadingMessage(null);
    setError(null);
    setDraft(null);
    setFailedUrl(null);
    const cancelSlowHint = scheduleSlowImportHint((message) => {
      if (!controller.signal.aborted) setLoadingMessage(message);
    });
    try {
      const parsed = await repo.importFromUrl(target, {
        signal: controller.signal,
        onProgress: setLoadingMessage,
      });
      if (controller.signal.aborted) return;
      await refreshPrefs();
      if (controller.signal.aborted) return;
      applyDraft(parsed);
    } catch (err) {
      if (controller.signal.aborted) {
        setError("Import cancelled.");
      } else {
        setError(err instanceof Error ? err.message : "Import failed");
        setFailedUrl(target);
      }
    } finally {
      cancelSlowHint();
      abortRef.current = null;
      setLoading(false);
      setLoadingMessage(null);
    }
  }

  useEffect(() => {
    const shared = searchParams.get("url");
    if (!shared) return;
    const target = normalizeImportUrl(shared);
    setMode("url");
    setUrl(shared);
    if (!target) {
      setError(INVALID_IMPORT_URL_MESSAGE);
      return;
    }
    void runUrlImport(target);
  }, [searchParams, repo]);

  function onFetch(e: React.FormEvent) {
    e.preventDefault();
    const target = normalizeImportUrl(url);
    if (!target) {
      setError(INVALID_IMPORT_URL_MESSAGE);
      return;
    }
    setUrl(target);
    void runUrlImport(target);
  }

  async function onParseText(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setLoadingMessage(null);
    setImportHint(null);
    setError(null);
    setDraft(null);
    try {
      const parsed = parseRecipeText(pasteText);
      const sourceUrl = parsed.sourceUrl || pendingSourceUrl || "";
      const withUrl = sourceUrl
        ? {
            ...parsed,
            sourceUrl,
            regionDetection: detectRecipeRegion({
              sourceUrl,
              ingredients: parsed.ingredients,
              steps: parsed.steps,
              notes: parsed.notes,
              title: parsed.title,
            }),
          }
        : parsed;
      await refreshPrefs();
      applyDraft(withUrl);
      setPendingSourceUrl(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Import failed");
    } finally {
      setLoading(false);
    }
  }

  async function onParseImage(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const input = form.elements.namedItem("recipe-image") as HTMLInputElement | null;
    const files = Array.from(input?.files ?? []);
    if (!files.length) {
      setError("Choose an image file first.");
      return;
    }
    const chosen = files.slice(0, MAX_IMPORT_IMAGES);
    const truncated =
      files.length > MAX_IMPORT_IMAGES
        ? `Only the first ${MAX_IMPORT_IMAGES} images were used. `
        : "";
    setLoading(true);
    setImportHint(null);
    setError(null);
    setDraft(null);
    try {
      const result = await importRecipeFromImages(chosen, setLoadingMessage);
      await refreshPrefs();
      applyDraft(result.recipe);
      if (result.source === "metadata") {
        setImportHint(`${truncated}Loaded exact recipe data from the image file.`);
      } else if (result.source === "qr") {
        setImportHint(`${truncated}Loaded recipe data from the QR code on the image.`);
      } else {
        const count =
          chosen.length === 1 ? "Read with OCR" : `Read ${chosen.length} images with OCR`;
        setImportHint(`${truncated}${count} — please review ingredients and steps carefully.`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Import failed");
    } finally {
      setLoading(false);
      setLoadingMessage(null);
    }
  }

  const ingredientCount = ingredientGroups.reduce((sum, group) => sum + group.items.length, 0);
  const effectiveStepStarts = withStepGroupStarts(stepGroups);
  const detectedDraft =
    draft?.regionDetection &&
    (draft.regionDetection.confidence === "high" ||
      draft.regionDetection.confidence === "medium") &&
    isMeasurementRegion(draft.regionDetection.region)
      ? draft.regionDetection
      : null;
  const keptRegionHint = draft?.measurementRegion
    ? ` (${REGION_LABELS[draft.measurementRegion]})`
    : "";
  const detectedText = detectedDraft
    ? `Detected: ${REGION_LABELS[detectedDraft.region!]}${
        detectedDraft.reasons.length ? ` (${detectedDraft.reasons.join("; ")})` : ""
      }`
    : null;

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

  async function onSave() {
    if (!draft) return;
    if (!isValidServings(draft.servings)) {
      setError("Enter a servings amount.");
      return;
    }
    const cleanedIngredientGroups = ingredientGroups.map((group) => ({
      ...group,
      items: group.items.filter((ing) => ing.name.trim() || ing.quantity),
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
    try {
      const mergedIngredients = mergeSections("ingredients", cleanedIngredientGroups);
      const mergedSteps = mergeSections("steps", cleanedStepGroups);
      const input = recipeInputFromDraft(
        {
          ...draft,
          servings: draft.servings,
          sections: [...mergedIngredients.sections, ...mergedSteps.sections],
        },
        mergedIngredients.items,
        mergedSteps.items
      );
      const recipe = draft.reimportOf
        ? await repo.updateRecipe(draft.reimportOf, input)
        : await repo.createRecipe(input);
      if (draft.reimportOf) clearReimportDraft();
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

  return (
    <main className="panel">
      <div className="hero-block">
        <h1 className="page-title">Import</h1>
        <p className="lede">
          Paste a recipe link, recipe text, or up to {MAX_IMPORT_IMAGES} images (photos,
          screenshots, or a LadleLink card). We extract ingredients and steps, then ask you to
          review before saving.
        </p>
      </div>

      <div className="toolbar" role="group" aria-label="Import source">
        <button
          type="button"
          className={mode === "url" ? "btn" : "btn secondary"}
          aria-pressed={mode === "url"}
          onClick={() => setMode("url")}
        >
          URL
        </button>
        <button
          type="button"
          className={mode === "text" ? "btn" : "btn secondary"}
          aria-pressed={mode === "text"}
          onClick={() => setMode("text")}
        >
          Text
        </button>
        <button
          type="button"
          className={mode === "image" ? "btn" : "btn secondary"}
          aria-pressed={mode === "image"}
          onClick={() => setMode("image")}
        >
          Image
        </button>
      </div>

      {mode === "url" ? (
        <form className="toolbar" onSubmit={onFetch} noValidate>
          <input
            className="search-input"
            type="url"
            placeholder="https://…"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            required
          />
          <button className="btn" type="submit" disabled={loading}>
            {loading ? loadingMessage || "Fetching…" : "Fetch recipe"}
          </button>
          {loading && (
            <button
              className="btn secondary"
              type="button"
              onClick={() => {
                abortRef.current?.abort();
                setLoading(false);
                setLoadingMessage(null);
                setError("Import cancelled.");
              }}
            >
              Cancel
            </button>
          )}
        </form>
      ) : mode === "text" ? (
        <form className="form-grid" onSubmit={onParseText}>
          <div className="field">
            <label htmlFor="paste-text">Recipe text</label>
            <textarea
              id="paste-text"
              rows={14}
              placeholder="Paste a recipe… Include Ingredients and Instructions headings when you can."
              value={pasteText}
              onChange={(e) => setPasteText(e.target.value)}
              required
            />
          </div>
          <div className="toolbar">
            <button className="btn" type="submit" disabled={loading}>
              {loading ? "Parsing…" : "Parse recipe"}
            </button>
          </div>
        </form>
      ) : (
        <form className="form-grid" onSubmit={onParseImage}>
          <div className="field">
            <label htmlFor="recipe-image">Recipe images</label>
            <input
              id="recipe-image"
              name="recipe-image"
              type="file"
              accept="image/*"
              multiple
              required
              onChange={(e) =>
                setImageNames(Array.from(e.currentTarget.files ?? []).map((f) => f.name))
              }
            />
            <p className="lede" style={{ marginTop: "0.35rem", fontSize: "0.95rem" }}>
              Up to {MAX_IMPORT_IMAGES} images for one recipe (each up to {MAX_IMPORT_IMAGE_MB} MB),
              read in the order you pick them. LadleLink cards restore exactly via embedded data or
              QR parts. Other photos use on-device OCR.
            </p>
            {imageNames.length > 0 && (
              <p className="lede" style={{ fontSize: "0.9rem" }}>
                {imageNames.length} image{imageNames.length === 1 ? "" : "s"}:{" "}
                {imageNames.join(", ")}
              </p>
            )}
          </div>
          <div className="toolbar">
            <button className="btn" type="submit" disabled={loading}>
              {loading
                ? loadingMessage || "Reading…"
                : "Import image" + (imageNames.length > 1 ? "s" : "")}
            </button>
          </div>
        </form>
      )}

      {error && <p className="error">{error}</p>}
      {error && failedUrl && mode === "url" && (
        <button
          className="btn secondary"
          type="button"
          onClick={() => {
            setPendingSourceUrl(failedUrl);
            setFailedUrl(null);
            setMode("text");
          }}
        >
          Paste the recipe text instead
        </button>
      )}
      {importHint && !error && <p className="success">{importHint}</p>}

      {draft && (
        <div className="form-grid">
          {!demo && (
            <PhotoPicker
              photos={draft.photos ?? []}
              candidates={draft.photoUrlCandidates}
              newPhotos={draft.newPhotos}
              canUpload={!repo.isNative()}
              onChange={(photos) =>
                setDraft({
                  ...draft,
                  photos,
                  photoUrl: photos[0] ?? null,
                })
              }
            />
          )}
          <div className="field">
            <label htmlFor="title">Title</label>
            <input
              id="title"
              value={draft.title}
              onChange={(e) => setDraft({ ...draft, title: e.target.value })}
            />
            {draft.reimportOf && draft.siteTitle && draft.siteTitle !== draft.title && (
              <p className="hint">Site title: {draft.siteTitle}</p>
            )}
          </div>
          <div className="field">
            <label htmlFor="servings">Servings</label>
            <ServingsInput
              id="servings"
              value={draft.servings}
              onChange={(servings) => setDraft({ ...draft, servings })}
              required
            />
            {draft.servingsFromSource === false && (
              <p className="hint">
                {draft.reimportOf
                  ? "No servings found in the source — kept this recipe’s servings."
                  : "No servings found in the source — set the right amount before saving."}
              </p>
            )}
          </div>

          <RegionPicker
            id="measurementRegion"
            region={draft.measurementRegion}
            country={draft.measurementCountry}
            onChange={(choice) => {
              const nextGroups = recombineIngredientGroups(ingredientGroups, choice.region);
              setIngredientGroups(nextGroups);
              setDraft({
                ...draft,
                measurementRegion: choice.region,
                measurementCountry: choice.country,
                ingredients: nextGroups.flatMap((group) => group.items),
              });
            }}
          />
          <p className="hint">
            {draft.reimportOf
              ? detectedText
                ? `${detectedText} — kept this recipe's saved region${keptRegionHint}.`
                : `Kept this recipe's saved region${keptRegionHint}.`
              : detectedText
                ? detectedText
                : `Not detected — using your default recipe region (${REGION_LABELS[defaultRecipeRegionFor(prefs)]}).`}
          </p>

          <h2 className="section-label">Ingredients (review)</h2>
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
                    {ing.combinedFrom && (
                      <p className="ingredient-combined-from">Combined from {ing.combinedFrom}</p>
                    )}
                  </li>
                ))}
              </ul>
            )}
          />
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
              renderItems={(group, groupIndex, actions) => (
                <div className="step-group">
                  <StepsSectionTextarea
                    id={groupIndex === 0 ? "steps" : `steps-${groupIndex}`}
                    rows={stepGroups.length > 1 ? 6 : 12}
                    steps={group.items}
                    start={effectiveStepStarts[groupIndex]?.start ?? 1}
                    aria-label={group.title ? `${group.title} steps` : "Steps"}
                    onChange={(items, start) => actions.updateItems(items, start)}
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
            <div className="field-label">
              <label htmlFor="notes">Notes</label>
              <TemperatureFormatHint />
            </div>
            <textarea
              id="notes"
              rows={3}
              value={draft.notes ?? ""}
              onChange={(e) => setDraft({ ...draft, notes: e.target.value })}
            />
          </div>
          <div className="field">
            <label htmlFor="source-url">Source URL</label>
            <input
              id="source-url"
              type="url"
              value={draft.sourceUrl ?? ""}
              onChange={(e) => onSourceUrlChange(e.target.value)}
            />
          </div>

          <div className="toolbar">
            <button className="btn" type="button" onClick={onSave} disabled={saving}>
              {saving ? "Saving…" : "Save recipe"}
            </button>
            <Link
              className="btn secondary"
              to={draft.reimportOf ? `/recipes/${draft.reimportOf}` : "/"}
              onClick={() => {
                if (draft.reimportOf) clearReimportDraft();
              }}
            >
              Cancel
            </Link>
          </div>
        </div>
      )}
    </main>
  );
}
