import type { Recipe, ThermomixModel } from "@ladlelink/types";
import { computeMaxFittingServings } from "@ladlelink/units";
import { estimateBowlVolume } from "../lib/bowl-volume-estimate";
import { bowlStatus } from "../lib/bowl-status";

interface BowlCapacityWarningProps {
  recipe: Pick<Recipe, "ingredients" | "steps" | "servings">;
  servings: number;
  model: ThermomixModel;
  onSetServings: (servings: number) => void;
}

/** One compact bowl card for the Thermomix view: volume estimate and overflow warning. */
export function BowlCapacityWarning({
  recipe,
  servings,
  model,
  onSetServings,
}: BowlCapacityWarningProps) {
  if (!Number.isFinite(servings) || servings <= 0) return null;
  const maxFit = computeMaxFittingServings(
    recipe.ingredients,
    recipe.steps,
    model,
    recipe.servings,
    servings
  );
  const scaleFactor = recipe.servings > 0 && servings > 0 ? servings / recipe.servings : 1;
  const estimate = estimateBowlVolume(recipe.ingredients, recipe.steps, model, scaleFactor);
  const status = bowlStatus({ model, servings, maxFit, estimate });
  if (status.kind === "none") return null;
  if (status.kind === "estimate") {
    return (
      <div className="tm-volume-estimate" data-testid="tm-volume-estimate">
        <span className="tm-volume-estimate-text">{status.text}</span>
      </div>
    );
  }
  const showSet = status.maxFit !== null && servings > status.maxFit;
  return (
    <div className="tm-bowl-warning" role="status" aria-live="polite" data-testid="tm-bowl-warning">
      <span className="tm-bowl-warning-text">
        <strong>Warning:</strong> {status.text}
      </span>
      {showSet && (
        <button
          className="btn secondary tm-bowl-warning-btn"
          type="button"
          onClick={() => onSetServings(status.maxFit!)}
        >
          Set to {status.maxFit} {status.maxFit === 1 ? "serving" : "servings"}
        </button>
      )}
    </div>
  );
}
