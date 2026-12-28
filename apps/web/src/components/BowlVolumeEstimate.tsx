import type { Recipe, ThermomixModel } from "@ladlelink/types";
import { estimateBowlVolume } from "../lib/bowl-volume-estimate";

interface BowlVolumeEstimateProps {
  recipe: Pick<Recipe, "ingredients" | "steps" | "servings">;
  servings: number;
  model: ThermomixModel;
}

/** Estimated bowl volume shown beside the portion slider in the Thermomix view only. */
export function BowlVolumeEstimate({ recipe, servings, model }: BowlVolumeEstimateProps) {
  if (!Number.isFinite(servings) || servings <= 0) return null;
  const scaleFactor = recipe.servings > 0 && servings > 0 ? servings / recipe.servings : 1;
  const estimate = estimateBowlVolume(recipe.ingredients, recipe.steps, model, scaleFactor);
  if (!estimate) return null;
  return (
    <div
      className={"tm-volume-estimate" + (estimate.overCapacity ? " is-over" : "")}
      data-testid="tm-volume-estimate"
    >
      <span className="tm-volume-estimate-text">{estimate.text}</span>
      {estimate.warning && (
        <span className="tm-volume-estimate-warning" role="status" aria-live="polite">
          {estimate.warning}
        </span>
      )}
    </div>
  );
}
