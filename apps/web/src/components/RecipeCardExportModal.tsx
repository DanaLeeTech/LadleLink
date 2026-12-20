import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import type { Recipe } from "@ladlelink/types";
import { splitBySection, resolveStoredPhotos, withStepGroupStarts } from "@ladlelink/types";
import type { ScaledIngredient } from "@ladlelink/scaling";
import {
  DEFAULT_RECIPE_CARD_COLORS,
  QR_OMITTED_NOTICE,
  RECIPE_CARD_HEIGHT,
  RECIPE_CARD_WIDTH,
  buildExportPayload,
  downloadBlob,
  formatIngredientLine,
  generateQrDataUrl,
  renderRecipeCardPng,
  slugFilename,
  type RecipeCardColors,
} from "../lib/recipe-card-export";
import { formatTemperatures, type TempUnit } from "../lib/temperature";
import { photoReadUrl } from "../lib/photo-proxy";

interface Props {
  recipe: Recipe;
  scaled: ScaledIngredient[];
  servings: number;
  temperatureDefaultUnit?: TempUnit;
  onClose: () => void;
}

export function RecipeCardExportModal({
  recipe,
  scaled,
  servings,
  temperatureDefaultUnit,
  onClose,
}: Props) {
  const cardRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const [colors, setColors] = useState<RecipeCardColors>(DEFAULT_RECIPE_CARD_COLORS);
  const [qrUrl, setQrUrl] = useState<string | null>(null);
  const [qrNotice, setQrNotice] = useState<string | null>(null);
  const [qrReady, setQrReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [previewScale, setPreviewScale] = useState(0.28);
  const [previewPhotoFailed, setPreviewPhotoFailed] = useState(false);
  const coverPhoto =
    resolveStoredPhotos(recipe.photos, recipe.photoPath, recipe.imageUrl)[0] ?? null;
  const previewPhoto = coverPhoto ? photoReadUrl(coverPhoto) : null;

  useEffect(() => {
    setPreviewPhotoFailed(false);
  }, [coverPhoto]);

  const payload = useMemo(
    () => buildExportPayload(recipe, scaled, servings),
    [recipe, scaled, servings]
  );

  const ingredientLines = useMemo(() => scaled.map((ing) => formatIngredientLine(ing)), [scaled]);
  const stepLines = useMemo(
    () => recipe.steps.map((step) => formatTemperatures(step, temperatureDefaultUnit)),
    [recipe.steps, temperatureDefaultUnit]
  );
  const ingredientGroups = useMemo(
    () => splitBySection("ingredients", ingredientLines, recipe.sections ?? []),
    [ingredientLines, recipe.sections]
  );
  const stepGroups = useMemo(
    () => withStepGroupStarts(splitBySection("steps", stepLines, recipe.sections ?? [])),
    [stepLines, recipe.sections]
  );

  const dense =
    ingredientLines.length + recipe.steps.length > 18 || recipe.steps.some((s) => s.length > 160);

  useEffect(() => {
    let cancelled = false;
    setQrReady(false);
    setQrUrl(null);
    setQrNotice(null);
    void generateQrDataUrl(payload)
      .then((result) => {
        if (cancelled) return;
        setQrUrl(result.dataUrl);
        setQrNotice(result.notice);
        setQrReady(true);
      })
      .catch(() => {
        if (cancelled) return;
        // A QR problem never blocks the PNG: the full recipe is in its metadata.
        setQrUrl(null);
        setQrNotice(QR_OMITTED_NOTICE);
        setQrReady(true);
      });
    return () => {
      cancelled = true;
    };
  }, [payload]);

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

  useEffect(() => {
    function updateScale() {
      const maxW = Math.min(window.innerWidth - 48, 360);
      const maxH = Math.min(window.innerHeight * 0.45, 520);
      const s = Math.min(maxW / RECIPE_CARD_WIDTH, maxH / RECIPE_CARD_HEIGHT);
      setPreviewScale(Math.max(0.18, s));
    }
    updateScale();
    window.addEventListener("resize", updateScale);
    return () => window.removeEventListener("resize", updateScale);
  }, []);

  function setColor<K extends keyof RecipeCardColors>(key: K, value: string) {
    setColors((prev) => ({ ...prev, [key]: value }));
  }

  async function onDownload() {
    if (!qrReady) return;
    setBusy(true);
    setError(null);
    try {
      const blob = await renderRecipeCardPng({
        title: recipe.title,
        ingredients: ingredientLines,
        steps: recipe.steps,
        sections: recipe.sections,
        temperatureDefaultUnit,
        colors,
        qrDataUrl: qrUrl,
        coverPhotoUrl: coverPhoto,
        payload,
        dense,
      });
      downloadBlob(blob, slugFilename(recipe.title));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Export failed");
    } finally {
      setBusy(false);
    }
  }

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
            1080×1920 recipe card. Notes and source link are stored in the file data (and the QR
            when it fits), not shown on the card.
          </p>
        </div>

        <div className="recipe-card-export-layout">
          <div className="recipe-card-export-preview-shell">
            <div
              className="recipe-card-export-preview-scaler"
              style={{
                width: RECIPE_CARD_WIDTH * previewScale,
                height: RECIPE_CARD_HEIGHT * previewScale,
              }}
            >
              <div
                ref={cardRef}
                className={`recipe-card-canvas${dense ? " recipe-card-canvas--dense" : ""}`}
                style={{
                  width: RECIPE_CARD_WIDTH,
                  height: RECIPE_CARD_HEIGHT,
                  transform: `scale(${previewScale})`,
                  background: colors.background,
                  color: colors.body,
                }}
              >
                <div
                  className="recipe-card-paper"
                  style={{ background: colors.card, color: colors.body }}
                >
                  <h1 className="recipe-card-title" style={{ color: colors.title }}>
                    {recipe.title}
                  </h1>
                  {previewPhoto && !previewPhotoFailed && (
                    <img
                      className="recipe-card-photo"
                      src={previewPhoto}
                      alt=""
                      onError={() => setPreviewPhotoFailed(true)}
                    />
                  )}

                  <h2 className="recipe-card-section" style={{ color: colors.section }}>
                    Ingredients
                  </h2>
                  <div
                    className={`recipe-card-ingredients-row${
                      qrUrl ? "" : " recipe-card-ingredients-row--no-qr"
                    }`}
                  >
                    <div className="recipe-card-ingredients-groups">
                      {ingredientGroups.map((group, gi) => (
                        <Fragment key={gi}>
                          {group.title && (
                            <h3
                              className="recipe-card-subsection"
                              style={{ color: colors.section }}
                            >
                              {group.title}
                            </h3>
                          )}
                          <ul className="recipe-card-ingredients">
                            {group.items.map((line, i) => (
                              <li key={i}>{line}</li>
                            ))}
                          </ul>
                        </Fragment>
                      ))}
                    </div>
                    {qrUrl ? (
                      <div className="recipe-card-qr-block">
                        <img
                          className="recipe-card-qr"
                          src={qrUrl}
                          alt=""
                          width={320}
                          height={320}
                          crossOrigin="anonymous"
                        />
                        <p className="recipe-card-qr-note" style={{ color: colors.body }}>
                          Import into LadleLink
                        </p>
                      </div>
                    ) : null}
                  </div>

                  <h2 className="recipe-card-section" style={{ color: colors.section }}>
                    Steps
                  </h2>
                  {stepGroups.map((group, gi) => (
                    <Fragment key={gi}>
                      {group.title && (
                        <h3
                          className="recipe-card-subsection recipe-card-subsection--step"
                          style={{ color: colors.section }}
                        >
                          {group.title}
                        </h3>
                      )}
                      <ol className="recipe-card-steps" start={group.start}>
                        {group.items.map((step, i) => (
                          <li key={i}>
                            <span
                              className="recipe-card-step-num"
                              style={{ color: colors.section }}
                            >
                              {group.start + i}
                            </span>
                            <span>{step}</span>
                          </li>
                        ))}
                      </ol>
                    </Fragment>
                  ))}
                </div>
              </div>
            </div>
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

            {qrNotice && (
              <p className="hint" role="status">
                {qrNotice}
              </p>
            )}

            {error && <p className="error">{error}</p>}

            <div className="toolbar">
              <button
                className="btn"
                type="button"
                onClick={onDownload}
                disabled={busy || !qrReady}
              >
                {busy ? "Exporting…" : "Download PNG"}
              </button>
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
