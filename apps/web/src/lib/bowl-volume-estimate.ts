import type { Ingredient, ThermomixModel } from "@ladlelink/types";
import { BOWL_CAPACITY_ML, estimateBowlCapacity, sumIngredientVolumeMl } from "@ladlelink/units";

export interface BowlVolumeEstimate {
  volumeMl: number;
  maxCapacityMl: number;
  overCapacity: boolean;
  text: string;
  warning: string | null;
}

/** "850 ml" or "1.6 L". */
export function formatApproxVolume(ml: number): string {
  if (ml < 1000) {
    const rounded = Math.max(10, Math.round(ml / 10) * 10);
    return rounded + " ml";
  }
  const litres = ml / 1000;
  return litres.toFixed(1) + " L";
}

/**
 * Estimated volume in the bowl for the scaled recipe. Uses the peak bowl volume
 * from the shared bowl-capacity estimate (only what goes into the bowl, allowing
 * for the bowl being emptied between stages); falls back to the sum of all
 * ingredients when no bowl stage is detected.
 */
export function estimateBowlVolume(
  ingredients: Ingredient[],
  steps: string[],
  model: ThermomixModel,
  scaleFactor: number
): BowlVolumeEstimate | null {
  const factor = Number.isFinite(scaleFactor) && scaleFactor > 0 ? scaleFactor : 1;
  const capacity = estimateBowlCapacity(ingredients, steps, model, factor, 1);
  let volumeMl = capacity.peakVolumeMl;
  if (!(volumeMl > 0)) volumeMl = sumIngredientVolumeMl(ingredients, factor);
  if (!(volumeMl > 0) || !Number.isFinite(volumeMl)) return null;
  const maxCapacityMl = BOWL_CAPACITY_ML[model] ?? capacity.maxCapacityMl;
  const overCapacity = volumeMl > maxCapacityMl + 1e-6;
  const text = "About " + formatApproxVolume(volumeMl) + " in the bowl";
  const warning = overCapacity
    ? "Warning: this is more than the " +
      model +
      " bowl holds (" +
      formatApproxVolume(maxCapacityMl) +
      "). Try fewer portions or cook it in batches."
    : null;
  return { volumeMl, maxCapacityMl, overCapacity, text, warning };
}
