import { useId } from "react";
import type { ThermomixApprovedAccessoryKind } from "../lib/thermomix-readability";
import { prepareThermomixAccessorySvg } from "../lib/thermomix-accessory-icon";
import butterflyWhiskSvg from "./thermomix/icons/butterfly-whisk.svg?raw";
import simmeringBasketSvg from "./thermomix/icons/simmering-basket.svg?raw";
import varomaSvg from "./thermomix/icons/varoma.svg?raw";
import spatulaSvg from "./thermomix/icons/spatula.svg?raw";
import removeButterflySvg from "./thermomix/icons/remove-butterfly.svg?raw";
import doughBladeSvg from "./thermomix/icons/dough-blade.svg?raw";

const ACCESSORY_ICON_SVGS: Record<ThermomixApprovedAccessoryKind, string> = {
  butterfly: butterflyWhiskSvg,
  simmering_basket: simmeringBasketSvg,
  varoma: varomaSvg,
  spatula: spatulaSvg,
  remove_butterfly: removeButterflySvg,
  dough_blade: doughBladeSvg,
};

export function ThermomixAccessoryIcon({
  accessory,
}: {
  accessory: ThermomixApprovedAccessoryKind;
}) {
  const instanceId = useId();
  return (
    <span
      className="tm-accessory-glyph"
      aria-hidden="true"
      dangerouslySetInnerHTML={{
        __html: prepareThermomixAccessorySvg(ACCESSORY_ICON_SVGS[accessory], instanceId),
      }}
    />
  );
}
