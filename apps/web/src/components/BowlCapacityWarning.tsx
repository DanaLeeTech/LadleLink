import type { Recipe, ThermomixModel } from "@ladlelink/types";
import { computeMaxFittingServings } from "@ladlelink/units";

interface BowlCapacityWarningProps {
  recipe: Pick<Recipe, "ingredients" | "steps" | "servings">;
  servings: number;
  model: ThermomixModel;
  onSetServings: (servings: number) => void;
}

/** Live bowl-overflow warning shown next to a servings selector. */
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
  if (maxFit !== null && servings <= maxFit) return null;
  const text =
    maxFit === null
      ? `Too much for the ${model} bowl even at 1 serving — cook in batches`
      : `Too much for the ${model} bowl at ${servings} ${servings === 1 ? "serving" : "servings"}; ${maxFit} or fewer fits`;
  return (
    <div className="tm-bowl-warning" role="status" aria-live="polite">
      <span className="tm-bowl-warning-text">
        <strong>Warning:</strong> {text}
      </span>
      {maxFit !== null && (
        <button
          className="btn secondary tm-bowl-warning-btn"
          type="button"
          onClick={() => onSetServings(maxFit)}
        >
          Set to {maxFit} {maxFit === 1 ? "serving" : "servings"}
        </button>
      )}
    </div>
  );
}
