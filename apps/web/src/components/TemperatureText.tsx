import { Fragment, useEffect, useState } from "react";
import {
  formatTemperature,
  splitTemperatures,
  temperatureCycle,
  type TemperatureToken,
  type TempUnit,
} from "../lib/temperature";

const UNIT_NAME: Record<TempUnit, string> = {
  c: "Celsius",
  f: "Fahrenheit",
  k: "Kelvin",
};

function TemperatureButton({
  token,
  includeKelvin,
  defaultUnit,
}: {
  token: TemperatureToken;
  includeKelvin: boolean;
  defaultUnit?: TempUnit;
}) {
  const units = temperatureCycle(token, includeKelvin);
  const defaultApplies = defaultUnit === "c" && token.unit === "f";
  const initialIndex = defaultApplies ? Math.max(0, units.indexOf("c")) : 0;
  const [index, setIndex] = useState(initialIndex);
  useEffect(() => {
    setIndex(initialIndex);
  }, [token.raw, defaultUnit, includeKelvin, initialIndex]);
  const unit = units[index] ?? units[0]!;
  const next = units[(index + 1) % units.length]!;
  const text = formatTemperature(token, unit);
  return (
    <button
      type="button"
      className="temp-toggle"
      title={`Switch to ${UNIT_NAME[next]}`}
      aria-label={`${text}, ${UNIT_NAME[unit]}. Switch to ${UNIT_NAME[next]}.`}
      onClick={() => setIndex((current) => (current + 1) % units.length)}
    >
      {text}
    </button>
  );
}

/** Renders recipe text with its temperatures as tap-to-convert buttons. */
export function TemperatureText({
  text,
  includeKelvin = false,
  defaultUnit,
}: {
  text: string;
  includeKelvin?: boolean;
  /** Start in this unit (e.g. US °F shown as °C); tapping still cycles from it. */
  defaultUnit?: TempUnit;
}) {
  return splitTemperatures(text).map((segment, index) =>
    segment.type === "text" ? (
      <Fragment key={index}>{segment.text}</Fragment>
    ) : (
      <TemperatureButton
        key={index}
        token={segment.token}
        includeKelvin={includeKelvin}
        defaultUnit={defaultUnit}
      />
    )
  );
}
