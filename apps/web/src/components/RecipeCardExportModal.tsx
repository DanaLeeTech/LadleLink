import { useEffect, useMemo, useRef, useState } from "react";
import type { Recipe, RecipeCardTheme } from "@ladlelink/types";
import {
  BUILT_IN_CARD_THEME_ID,
  MAX_CARD_THEME_NAME_LENGTH,
  MAX_CARD_THEMES,
  resolveStoredPhotos,
  validateCardThemes,
} from "@ladlelink/types";
import type { ScaledIngredient } from "@ladlelink/scaling";
import {
  DEFAULT_RECIPE_CARD_COLORS,
  DEFAULT_RECIPE_CARD_SIZE,
  RECIPE_CARD_SIZES,
  buildExportPayload,
  cardImageFilename,
  cardZipFilename,
  downloadBlob,
  formatIngredientLine,
  readHideQrPreference,
  recipeCardSize,
  renderRecipeCardSet,
  writeHideQrPreference,
  type RecipeCardColors,
  type RecipeCardSizeId,
  type RenderedRecipeCardSet,
} from "../lib/recipe-card-export";
import { createStoreZip } from "../lib/recipe-card-zip";
import { fetchCardThemes, saveCardThemes } from "../lib/card-themes";
import { isDemoMode } from "../data/demo";
import { newId } from "../lib/id";
import type { TempUnit } from "../lib/temperature";

interface Props {
  recipe: Recipe;
  scaled: ScaledIngredient[];
  servings: number;
  temperatureDefaultUnit?: TempUnit;
  onClose: () => void;
}

interface PreviewCards extends RenderedRecipeCardSet {
  urls: string[];
}

function shareFiles(blobs: Blob[], title: string): File[] {
  return blobs.map(
    (blob, index) =>
      new File([blob], cardImageFilename(title, index, blobs.length), { type: "image/png" })
  );
}

export function RecipeCardExportModal({
  recipe,
  scaled,
  servings,
  temperatureDefaultUnit,
  onClose,
}: Props) {
  const panelRef = useRef<HTMLDivElement>(null);
  const stripRef = useRef<HTMLDivElement>(null);
  const urlsRef = useRef<string[]>([]);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const [size, setSize] = useState<RecipeCardSizeId>(DEFAULT_RECIPE_CARD_SIZE);
  const [colors, setColors] = useState<RecipeCardColors>(DEFAULT_RECIPE_CARD_COLORS);
  const [hideQr, setHideQr] = useState(() => readHideQrPreference());
  const [cards, setCards] = useState<PreviewCards | null>(null);
  const [rendering, setRendering] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [previewScale, setPreviewScale] = useState(0.28);
  const [activePage, setActivePage] = useState(0);
  const [canShare, setCanShare] = useState(false);
  const demo = isDemoMode();
  const [themes, setThemes] = useState<RecipeCardTheme[]>([]);
  const [themesReady, setThemesReady] = useState(false);
  const [themesBusy, setThemesBusy] = useState(false);
  const [themesError, setThemesError] = useState<string | null>(null);
  const [themesMessage, setThemesMessage] = useState<string | null>(null);
  const [selectedThemeId, setSelectedThemeId] = useState(BUILT_IN_CARD_THEME_ID);
  const [newThemeName, setNewThemeName] = useState("");
  const [renaming, setRenaming] = useState(false);
  const [renameValue, setRenameValue] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const sizeOption = recipeCardSize(size);
  const coverPhoto =
    resolveStoredPhotos(recipe.photos, recipe.photoPath, recipe.imageUrl)[0] ?? null;
  const selectedTheme =
    selectedThemeId === BUILT_IN_CARD_THEME_ID
      ? null
      : (themes.find((theme) => theme.id === selectedThemeId) ?? null);

  const payload = useMemo(
    () => buildExportPayload(recipe, scaled, servings),
    [recipe, scaled, servings]
  );

  const ingredientLines = useMemo(() => scaled.map((ing) => formatIngredientLine(ing)), [scaled]);

  useEffect(() => {
    let cancelled = false;
    setRendering(true);
    setError(null);
    const timer = window.setTimeout(() => {
      void renderRecipeCardSet({
        title: recipe.title,
        ingredients: ingredientLines,
        steps: recipe.steps,
        sections: recipe.sections,
        temperatureDefaultUnit,
        colors,
        coverPhotoUrl: coverPhoto,
        payload,
        size,
        hideQr,
      })
        .then((result) => {
          if (cancelled) return;
          const urls = result.blobs.map((blob) => URL.createObjectURL(blob));
          const previous = urlsRef.current;
          urlsRef.current = urls;
          for (const url of previous) URL.revokeObjectURL(url);
          setCards({ ...result, urls });
          setRendering(false);
          setActivePage((current) => Math.min(current, Math.max(0, urls.length - 1)));
        })
        .catch((err) => {
          if (cancelled) return;
          const previous = urlsRef.current;
          urlsRef.current = [];
          for (const url of previous) URL.revokeObjectURL(url);
          setCards(null);
          setRendering(false);
          setError(err instanceof Error ? err.message : "Export failed");
        });
    }, 100);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [
    recipe.title,
    recipe.steps,
    recipe.sections,
    temperatureDefaultUnit,
    colors,
    size,
    hideQr,
    coverPhoto,
    ingredientLines,
    payload,
  ]);

  useEffect(
    () => () => {
      for (const url of urlsRef.current) URL.revokeObjectURL(url);
      urlsRef.current = [];
    },
    []
  );

  useEffect(() => {
    function updateScale() {
      const maxW = Math.min(window.innerWidth - 48, 360);
      const maxH = Math.min(window.innerHeight * 0.45, 520);
      const scale = Math.min(maxW / sizeOption.width, maxH / sizeOption.height);
      setPreviewScale(Math.max(0.18, scale));
    }
    updateScale();
    window.addEventListener("resize", updateScale);
    return () => window.removeEventListener("resize", updateScale);
  }, [sizeOption.width, sizeOption.height]);

  useEffect(() => {
    setActivePage(0);
    stripRef.current?.scrollTo({ left: 0 });
  }, [size]);

  useEffect(() => {
    if (
      !cards ||
      typeof navigator === "undefined" ||
      typeof File === "undefined" ||
      typeof navigator.canShare !== "function" ||
      typeof navigator.share !== "function"
    ) {
      setCanShare(false);
      return;
    }
    try {
      setCanShare(navigator.canShare({ files: shareFiles(cards.blobs, recipe.title) }));
    } catch {
      setCanShare(false);
    }
  }, [cards, recipe.title]);

  useEffect(() => {
    if (demo) return;
    let cancelled = false;
    fetchCardThemes()
      .then((saved) => {
        if (cancelled) return;
        setThemes(saved);
        setThemesReady(true);
      })
      .catch(() => {
        if (cancelled) return;
        setThemesError(
          "Saved themes could not be loaded. Export still works with the current colours."
        );
      });
    return () => {
      cancelled = true;
    };
  }, [demo]);

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    panelRef.current?.querySelector<HTMLElement>("input, select, button")?.focus();

    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      onCloseRef.current();
    }

    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      previous?.focus?.();
    };
  }, []);

  function setColor<K extends keyof RecipeCardColors>(key: K, value: string) {
    setColors((prev) => ({ ...prev, [key]: value }));
  }

  function selectTheme(id: string) {
    setSelectedThemeId(id);
    setRenaming(false);
    setConfirmDelete(false);
    setThemesError(null);
    setThemesMessage(null);
    if (id === BUILT_IN_CARD_THEME_ID) {
      setColors(DEFAULT_RECIPE_CARD_COLORS);
      return;
    }
    const theme = themes.find((item) => item.id === id);
    if (theme) setColors({ ...theme.colors });
  }

  async function persistThemes(
    next: RecipeCardTheme[],
    successMessage: string
  ): Promise<RecipeCardTheme[] | null> {
    setThemesError(null);
    setThemesMessage(null);
    const checked = validateCardThemes(next);
    if (!checked.ok) {
      setThemesError(checked.error);
      return null;
    }
    setThemesBusy(true);
    try {
      const saved = await saveCardThemes(checked.themes);
      setThemes(saved);
      setThemesMessage(successMessage);
      return saved;
    } catch (err) {
      setThemesError(err instanceof Error ? err.message : "Themes could not be saved.");
      return null;
    } finally {
      setThemesBusy(false);
    }
  }

  async function onSaveTheme(event: React.FormEvent) {
    event.preventDefault();
    if (themesBusy || !themesReady) return;
    if (!newThemeName.trim()) {
      setThemesError("Give the theme a name.");
      return;
    }
    if (themes.length >= MAX_CARD_THEMES) {
      setThemesError(`You can save at most ${MAX_CARD_THEMES} colour themes.`);
      return;
    }
    const theme: RecipeCardTheme = {
      id: newId(),
      name: newThemeName.trim(),
      colors: { ...colors },
    };
    const saved = await persistThemes([...themes, theme], "Theme saved.");
    if (saved) {
      setSelectedThemeId(theme.id);
      setNewThemeName("");
    }
  }

  function openRename() {
    if (!selectedTheme) return;
    setRenaming(true);
    setConfirmDelete(false);
    setRenameValue(selectedTheme.name);
    setThemesError(null);
    setThemesMessage(null);
  }

  async function onRenameTheme(event: React.FormEvent) {
    event.preventDefault();
    if (!selectedTheme || themesBusy) return;
    if (!renameValue.trim()) {
      setThemesError("Give the theme a name.");
      return;
    }
    const next = themes.map((theme) =>
      theme.id === selectedTheme.id ? { ...theme, name: renameValue.trim() } : theme
    );
    const saved = await persistThemes(next, "Theme renamed.");
    if (saved) setRenaming(false);
  }

  async function onDeleteTheme() {
    if (!selectedTheme || themesBusy) return;
    const saved = await persistThemes(
      themes.filter((theme) => theme.id !== selectedTheme.id),
      "Theme deleted."
    );
    if (saved) {
      setConfirmDelete(false);
      setSelectedThemeId(BUILT_IN_CARD_THEME_ID);
    }
  }

  function scrollToCard(index: number) {
    const target = stripRef.current;
    const total = cards?.urls.length ?? 0;
    if (!target || total === 0) return;
    const next = Math.max(0, Math.min(total - 1, index));
    const pageWidth = sizeOption.width * previewScale + 12;
    target.scrollTo({ left: next * pageWidth, behavior: "smooth" });
    setActivePage(next);
  }

  function onStripScroll() {
    const target = stripRef.current;
    const total = cards?.urls.length ?? 0;
    if (!target || total <= 1) return;
    const pageWidth = sizeOption.width * previewScale + 12;
    setActivePage(
      Math.max(0, Math.min(total - 1, Math.round(target.scrollLeft / Math.max(1, pageWidth))))
    );
  }

  function onDownloadPage(index: number) {
    if (!cards) return;
    const blob = cards.blobs[index];
    if (!blob) return;
    downloadBlob(blob, cardImageFilename(recipe.title, index, cards.blobs.length));
  }

  async function onDownloadAll() {
    if (!cards || busy || rendering) return;
    setBusy(true);
    setError(null);
    try {
      const total = cards.blobs.length;
      if (total === 1) {
        downloadBlob(cards.blobs[0]!, cardImageFilename(recipe.title, 0, 1));
        return;
      }
      const entries = await Promise.all(
        cards.blobs.map(async (blob, index) => ({
          name: cardImageFilename(recipe.title, index, total),
          data: new Uint8Array(await blob.arrayBuffer()),
        }))
      );
      const zip = createStoreZip(entries);
      downloadBlob(
        new Blob([zip.buffer as ArrayBuffer], { type: "application/zip" }),
        cardZipFilename(recipe.title)
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Export failed");
    } finally {
      setBusy(false);
    }
  }

  async function onShare() {
    if (!cards || !canShare || busy || rendering) return;
    setBusy(true);
    setError(null);
    try {
      await navigator.share({
        title: recipe.title,
        files: shareFiles(cards.blobs, recipe.title),
      });
    } catch (err) {
      if ((err as { name?: string } | null)?.name !== "AbortError") {
        setError("Could not open the share sheet.");
      }
    } finally {
      setBusy(false);
    }
  }

  const totalImages = cards?.urls.length ?? 0;
  const previewWidth = sizeOption.width * previewScale;
  const previewHeight = sizeOption.height * previewScale;

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={panelRef}
        className="modal-panel recipe-card-export-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="export-card-title"
      >
        <div className="hero-block">
          <h2 id="export-card-title" className="page-title" style={{ fontSize: "1.75rem" }}>
            Export image
          </h2>
          <p className="lede">
            Choose a size. Long recipes split into a numbered set automatically; every image has the
            full recipe in its file data, with optional QR codes. Import the images back in
            LadleLink to open the recipe — nothing is uploaded anywhere.
          </p>
        </div>

        <fieldset className="recipe-card-size-choice">
          <legend className="section-label">Size</legend>
          <div className="recipe-card-size-options">
            {RECIPE_CARD_SIZES.map((option) => (
              <label
                key={option.id}
                className={`recipe-card-size-option${
                  size === option.id ? " recipe-card-size-option--selected" : ""
                }`}
              >
                <input
                  type="radio"
                  name="recipe-card-size"
                  value={option.id}
                  checked={size === option.id}
                  onChange={() => setSize(option.id)}
                />
                <span>
                  <strong>{option.label}</strong>
                  <small>
                    {option.width}×{option.height}
                  </small>
                </span>
              </label>
            ))}
          </div>
        </fieldset>

        <div className="recipe-card-export-layout">
          <div className="recipe-card-export-preview-shell" aria-busy={rendering}>
            {cards ? (
              <div className="recipe-card-preview-wrap">
                {totalImages > 1 && (
                  <div className="recipe-card-preview-nav">
                    <button
                      className="btn secondary"
                      type="button"
                      aria-label="Previous image"
                      onClick={() => scrollToCard(activePage - 1)}
                      disabled={activePage <= 0}
                    >
                      Previous
                    </button>
                    <span aria-live="polite">
                      Image {activePage + 1} of {totalImages}
                    </span>
                    <button
                      className="btn secondary"
                      type="button"
                      aria-label="Next image"
                      onClick={() => scrollToCard(activePage + 1)}
                      disabled={activePage >= totalImages - 1}
                    >
                      Next
                    </button>
                  </div>
                )}
                <div className="recipe-card-preview-strip" ref={stripRef} onScroll={onStripScroll}>
                  {cards.urls.map((url, index) => (
                    <figure
                      key={index}
                      className="recipe-card-preview-page"
                      style={{ width: previewWidth }}
                    >
                      <img
                        src={url}
                        width={previewWidth}
                        height={previewHeight}
                        alt={
                          totalImages > 1
                            ? `Recipe card ${index + 1} of ${totalImages}: ${recipe.title}`
                            : `Recipe card: ${recipe.title}`
                        }
                      />
                      {totalImages > 1 && (
                        <figcaption>
                          <button
                            className="btn secondary recipe-card-page-download"
                            type="button"
                            onClick={() => onDownloadPage(index)}
                            disabled={busy || rendering}
                          >
                            Download image {index + 1}
                          </button>
                        </figcaption>
                      )}
                    </figure>
                  ))}
                </div>
              </div>
            ) : error ? null : (
              <p className="recipe-card-preview-empty" role="status">
                {rendering ? "Preparing preview…" : null}
              </p>
            )}
          </div>

          <div className="recipe-card-export-controls">
            <h3 className="section-label">Colours</h3>
            <div className="recipe-card-color-grid">
              {(
                [
                  ["background", "Background"],
                  ["card", "Card"],
                  ["title", "Title"],
                  ["body", "Body text"],
                  ["section", "Section labels"],
                ] as const
              ).map(([key, label]) => (
                <label key={key} className="recipe-card-color-field">
                  <span>{label}</span>
                  <input
                    type="color"
                    value={toColorInputValue(colors[key])}
                    onChange={(e) => setColor(key, e.target.value)}
                  />
                </label>
              ))}
            </div>

            <label className="recipe-card-hide-qr">
              <input
                type="checkbox"
                checked={hideQr}
                aria-describedby={hideQr ? "recipe-card-hide-qr-disclaimer" : undefined}
                onChange={(e) => {
                  const next = e.target.checked;
                  setHideQr(next);
                  writeHideQrPreference(next);
                }}
              />
              <span>Hide QR codes</span>
            </label>
            {hideQr && (
              <p id="recipe-card-hide-qr-disclaimer" className="recipe-card-hide-qr-disclaimer">
                Downloaded cards still import exactly from the file data; if that data is removed
                and QR codes are hidden, LadleLink reads the image text and can lose servings,
                quantities or the title.
              </p>
            )}

            {!demo && (
              <div className="recipe-card-themes">
                <h3 className="section-label">Saved themes</h3>
                <div className="field">
                  <label htmlFor="card-theme-select">Theme</label>
                  <select
                    id="card-theme-select"
                    value={selectedThemeId}
                    onChange={(e) => selectTheme(e.target.value)}
                    disabled={!themesReady || themesBusy}
                  >
                    <option value={BUILT_IN_CARD_THEME_ID}>Default (built in)</option>
                    {themes.map((theme) => (
                      <option key={theme.id} value={theme.id}>
                        {theme.name}
                      </option>
                    ))}
                  </select>
                </div>

                <form className="recipe-card-theme-form" onSubmit={(e) => void onSaveTheme(e)}>
                  <label htmlFor="card-theme-name">Save current colours as</label>
                  <div className="recipe-card-theme-row">
                    <input
                      id="card-theme-name"
                      value={newThemeName}
                      maxLength={MAX_CARD_THEME_NAME_LENGTH}
                      onChange={(e) => setNewThemeName(e.target.value)}
                      placeholder="Theme name"
                      disabled={!themesReady || themesBusy}
                    />
                    <button
                      className="btn secondary"
                      type="submit"
                      disabled={!themesReady || themesBusy}
                    >
                      Save theme
                    </button>
                  </div>
                </form>

                {selectedTheme && (
                  <div className="toolbar recipe-card-theme-actions">
                    <button
                      className="btn secondary"
                      type="button"
                      onClick={openRename}
                      disabled={themesBusy}
                    >
                      Rename
                    </button>
                    <button
                      className="btn secondary"
                      type="button"
                      onClick={() => {
                        setConfirmDelete(true);
                        setRenaming(false);
                        setThemesError(null);
                        setThemesMessage(null);
                      }}
                      disabled={themesBusy}
                    >
                      Delete
                    </button>
                  </div>
                )}

                {renaming && selectedTheme && (
                  <form className="recipe-card-theme-form" onSubmit={(e) => void onRenameTheme(e)}>
                    <label htmlFor="card-theme-rename">Rename theme</label>
                    <div className="recipe-card-theme-row">
                      <input
                        id="card-theme-rename"
                        value={renameValue}
                        maxLength={MAX_CARD_THEME_NAME_LENGTH}
                        onChange={(e) => setRenameValue(e.target.value)}
                        disabled={themesBusy}
                        autoFocus
                      />
                      <button className="btn" type="submit" disabled={themesBusy}>
                        Save name
                      </button>
                      <button
                        className="btn secondary"
                        type="button"
                        onClick={() => setRenaming(false)}
                        disabled={themesBusy}
                      >
                        Cancel
                      </button>
                    </div>
                  </form>
                )}

                {confirmDelete && selectedTheme && (
                  <div
                    className="recipe-card-theme-confirm"
                    role="alertdialog"
                    aria-label="Delete theme confirmation"
                  >
                    <p>
                      Delete the theme “{selectedTheme.name}”? Your current colours stay as they
                      are.
                    </p>
                    <div className="toolbar">
                      <button
                        className="btn"
                        type="button"
                        onClick={() => void onDeleteTheme()}
                        disabled={themesBusy}
                      >
                        Delete theme
                      </button>
                      <button
                        className="btn secondary"
                        type="button"
                        onClick={() => setConfirmDelete(false)}
                        disabled={themesBusy}
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                )}

                {themesError && (
                  <p className="error" role="alert">
                    {themesError}
                  </p>
                )}
                {themesMessage && (
                  <p className="success" role="status">
                    {themesMessage}
                  </p>
                )}
                <p className="hint">
                  Default colours are built in. Saved themes are stored on this server for the full
                  app.
                </p>
              </div>
            )}

            {error && (
              <p className="error" role="alert">
                {error}
              </p>
            )}

            <div className="toolbar recipe-card-export-actions">
              <button
                className="btn"
                type="button"
                onClick={onDownloadAll}
                disabled={busy || rendering || !cards}
              >
                {busy
                  ? "Exporting…"
                  : cards && cards.blobs.length > 1
                    ? "Download all (.zip)"
                    : "Download PNG"}
              </button>
              {canShare && (
                <button
                  className="btn secondary"
                  type="button"
                  onClick={onShare}
                  disabled={busy || rendering || !cards}
                >
                  Share
                </button>
              )}
              <button className="btn secondary" type="button" onClick={onClose}>
                Cancel
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function toColorInputValue(color: string): string {
  if (/^#[0-9a-fA-F]{6}$/.test(color)) return color;
  return "#000000";
}
