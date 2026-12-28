import type { ThermomixApprovedAccessoryKind } from "./thermomix-readability";

export const THERMOMIX_ACCESSORY_ICON_FILES: Record<ThermomixApprovedAccessoryKind, string> = {
  butterfly: "butterfly-whisk.svg",
  simmering_basket: "simmering-basket.svg",
  varoma: "varoma.svg",
  spatula: "spatula.svg",
  remove_butterfly: "remove-butterfly.svg",
  dough_blade: "dough-blade.svg",
};

export const THERMOMIX_REMOVE_BUTTERFLY_MASK_ID = "ll-v3-remove-butterfly-cut";

export function prepareThermomixAccessorySvg(rawSvg: string, instanceId: string): string {
  const safeId = instanceId.replace(/[^a-zA-Z0-9_-]/g, "") || "tm";
  const uniqueMaskId = `${THERMOMIX_REMOVE_BUTTERFLY_MASK_ID}-${safeId}`;
  return rawSvg
    .replaceAll(THERMOMIX_REMOVE_BUTTERFLY_MASK_ID, uniqueMaskId)
    .replace(/^<svg\b/, '<svg aria-hidden="true" focusable="false" class="tm-accessory-glyph-svg"');
}
