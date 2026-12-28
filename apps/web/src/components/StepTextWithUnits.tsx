import React, { Fragment, useMemo, type ReactNode } from "react";
import type { Ingredient, MeasurementPrefs } from "@ladlelink/types";
import { formatStepMeasurement, parseStepMeasurements } from "../lib/thermomix-step-units";
import { UnitSelect } from "./UnitSelect";

export interface StepTextWithUnitsProps {
  text: string;
  ingredients: Ingredient[];
  prefs?: MeasurementPrefs;
  scaleFactor?: number;
  overrides: Record<string, string>;
  overrideNamespace: string;
  onOverrideChange: (key: string, unit: string) => void;
}

/** Step text with inline unit dropdowns for mass/volume measures (display only). */
export function StepTextWithUnits({
  text,
  ingredients,
  prefs,
  scaleFactor,
  overrides,
  overrideNamespace,
  onOverrideChange,
}: StepTextWithUnitsProps): ReactNode {
  const measurements = useMemo(() => parseStepMeasurements(text), [text]);
  if (!measurements.length) return text;

  const parts: ReactNode[] = [];
  let cursor = 0;
  measurements.forEach((measurement, index) => {
    if (measurement.start > cursor) {
      parts.push(
        <Fragment key={`text-${index}`}>{text.slice(cursor, measurement.start)}</Fragment>
      );
    }
    const key = `${overrideNamespace}:${measurement.start}`;
    const display = formatStepMeasurement(measurement, {
      prefs,
      scaleFactor,
      overrideUnit: overrides[key],
      ingredients,
    });
    parts.push(
      <span className="tm-inline-measure" key={`measure-${index}`}>
        <span className="tm-inline-measure-qty">{display.displayQuantity}</span>{" "}
        <UnitSelect
          className="unit-select unit-select--inline"
          value={display.unit}
          quantity={display.quantity}
          allowEmpty={false}
          allowedCountable={null}
          title="Change unit"
          aria-label={`Unit for ${display.label}`}
          onChange={(unit) => onOverrideChange(key, unit)}
        />
      </span>
    );
    cursor = measurement.end;
  });
  if (cursor < text.length) {
    parts.push(<Fragment key="text-tail">{text.slice(cursor)}</Fragment>);
  }
  return <>{parts}</>;
}
