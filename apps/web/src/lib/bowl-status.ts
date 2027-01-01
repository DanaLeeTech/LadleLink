import type { ThermomixModel } from "@ladlelink/types";
import { formatApproxVolume, type BowlVolumeEstimate } from "./bowl-volume-estimate";

export type BowlStatus =
  | { kind: "none" }
  | { kind: "estimate"; text: string }
  | { kind: "warning"; text: string; maxFit: number | null };

/** One compact bowl card for the Thermomix view: volume, servings warning or both. */
export function bowlStatus(input: {
  model: ThermomixModel;
  servings: number;
  maxFit: number | null;
  estimate: BowlVolumeEstimate | null;
}): BowlStatus {
  const { model, servings, maxFit, estimate } = input;
  const servingsOver = maxFit === null || servings > maxFit;
  const volumeOver = estimate?.overCapacity === true;
  if (!servingsOver && !volumeOver) {
    return estimate ? { kind: "estimate", text: estimate.text } : { kind: "none" };
  }
  if (volumeOver && estimate) {
    const amount = formatApproxVolume(estimate.volumeMl);
    const capacity = formatApproxVolume(estimate.maxCapacityMl);
    if (maxFit === null) {
      return {
        kind: "warning",
        text: `About ${amount} — more than the ${model} bowl holds (${capacity}). Too much even at 1 serving — cook in batches.`,
        maxFit: null,
      };
    }
    const fits = maxFit === 1 ? "1 serving fits" : `${maxFit} or fewer servings fits`;
    return {
      kind: "warning",
      text: `About ${amount} — more than the ${model} bowl holds (${capacity}). ${fits}, or cook it in batches.`,
      maxFit,
    };
  }
  if (maxFit === null) {
    return {
      kind: "warning",
      text: `Too much for the ${model} bowl even at 1 serving — cook in batches.`,
      maxFit: null,
    };
  }
  const fits = maxFit === 1 ? "1 serving fits" : `${maxFit} or fewer servings fits`;
  return {
    kind: "warning",
    text: `Too much for the ${model} bowl at ${servings} ${servings === 1 ? "serving" : "servings"}; ${fits}.`,
    maxFit,
  };
}
