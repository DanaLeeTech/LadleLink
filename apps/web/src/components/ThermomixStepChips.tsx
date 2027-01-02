import React, { type ReactNode } from "react";
import type {
  ThermomixFlag,
  ThermomixStepSetting,
  ThermomixSubStepSetting,
} from "@ladlelink/types";
import { thermomixSourceStepIndexes } from "@ladlelink/types";

export function formatThermomixDuration(timeSec: number): string {
  const total = Math.max(0, Math.round(timeSec));
  if (total >= 60) {
    const minutes = Math.floor(total / 60);
    const seconds = total % 60;
    return seconds ? `${minutes} min ${seconds} sec` : `${minutes} min`;
  }
  if (total === 0) return "0 sec";
  return `${total} sec`;
}

export function ThermomixFlags({ flags }: { flags: ThermomixFlag[] }) {
  const visible = flags.filter((flag) => flag.code !== "reviewer_check");
  if (!visible.length) return null;
  return (
    <ul className="tm-flags" aria-label="Thermomix warnings">
      {visible.map((flag, index) => {
        const label =
          flag.severity === "warning" ? "Warning" : flag.severity === "error" ? "Error" : null;
        return (
          <li key={`${flag.code}-${index}`} className={`tm-flag tm-flag--${flag.severity}`}>
            {label && <strong className="tm-flag-label">{label}: </strong>}
            {flag.message}
          </li>
        );
      })}
    </ul>
  );
}

type ChipSetting = Pick<
  ThermomixStepSetting,
  "timeSec" | "temperature" | "speed" | "reverse" | "mode" | "accessory"
>;

function chipsForSetting(
  setting: ChipSetting
): Array<{ key: string; label: string; value: string }> {
  const chips: Array<{ key: string; label: string; value: string }> = [];
  if (setting.timeSec !== undefined) {
    chips.push({ key: "time", label: "Time", value: formatThermomixDuration(setting.timeSec) });
  }
  if (setting.temperature === "varoma") {
    chips.push({ key: "temperature", label: "Temp", value: "Varoma" });
  } else if (typeof setting.temperature === "number") {
    chips.push({ key: "temperature", label: "Temp", value: `${setting.temperature}°C` });
  }
  if (setting.speed) {
    chips.push({ key: "speed", label: "Speed", value: setting.speed });
  }
  if (setting.reverse) {
    chips.push({ key: "reverse", label: "Direction", value: "Reverse" });
  }
  if (setting.mode) {
    chips.push({ key: "mode", label: "Mode", value: setting.mode });
  }
  if (setting.accessory) {
    chips.push({
      key: "accessory",
      label: "Accessory",
      value: setting.accessory.replace(/_/g, " "),
    });
  }
  return chips;
}

function SubStepItem({
  subStep,
  parentFlags,
  renderText,
}: {
  subStep: ThermomixSubStepSetting;
  parentFlags: ThermomixFlag[];
  renderText?: (text: string) => ReactNode;
}) {
  const chips = chipsForSetting(subStep);
  const extraFlags = (subStep.flags ?? []).filter(
    (flag) =>
      flag.code !== "reviewer_check" &&
      !parentFlags.some((item) => item.code === flag.code && item.message === flag.message)
  );
  if (!chips.length && !extraFlags.length && !subStep.text) return null;
  return (
    <li className="tm-substep">
      {subStep.text && (
        <span className="tm-substep-text">
          {renderText ? renderText(subStep.text) : subStep.text}
        </span>
      )}
      {chips.length > 0 && (
        <ul className="tm-chips tm-substep-chips" aria-label="Additional Thermomix settings">
          {chips.map((chip) => (
            <li key={chip.key} className={`tm-chip tm-chip--${chip.key}`}>
              <span className="tm-chip-label">{chip.label}</span>
              <span className="tm-chip-value">{chip.value}</span>
            </li>
          ))}
        </ul>
      )}
      <ThermomixFlags flags={extraFlags} />
    </li>
  );
}

/** Converted Cookidoo-style step text, falling back to mapped original text on legacy 1:1 data. */
export function thermomixDisplayStepText(
  step: Pick<ThermomixStepSetting, "stepIndex" | "sourceStepIndexes" | "text">,
  recipeSteps: string[]
): string {
  const converted = typeof step.text === "string" ? step.text.trim() : "";
  if (converted) return converted;
  return thermomixSourceStepIndexes(step)
    .map((index) => recipeSteps[index] ?? "")
    .filter(Boolean)
    .join(" ");
}

/** Subtle tag for moved prep steps. */
export function ThermomixStepBadges({
  setting,
}: {
  setting: Pick<ThermomixStepSetting, "sourceStepIndexes" | "reordered">;
}) {
  if (!setting.reordered) return null;
  return (
    <span className="tm-step-badges">
      {setting.reordered && <span className="tm-step-badge tm-step-badge--prep">Prep first</span>}
    </span>
  );
}

/** Readable reference block showing the mapped original recipe step text(s). */
export function ThermomixOriginalSteps({
  recipeSteps,
  setting,
}: {
  recipeSteps: string[];
  setting: Pick<ThermomixStepSetting, "stepIndex" | "sourceStepIndexes">;
}) {
  const items = thermomixSourceStepIndexes(setting)
    .map((index) => ({ index, text: recipeSteps[index] ?? "" }))
    .filter((item) => item.text);
  if (!items.length) return null;
  const label =
    items.length > 1
      ? `Original steps ${items[0]!.index + 1}-${items[items.length - 1]!.index + 1}`
      : `Original step ${items[0]!.index + 1}`;
  return (
    <details className="tm-original-ref">
      <summary className="tm-original-ref-label tm-original-summary">{label}</summary>
      {items.map((item) => (
        <p key={item.index} className="tm-original-ref-text">
          {item.text}
        </p>
      ))}
    </details>
  );
}

/** Optional bowl cleaning reminder before a Thermomix step. */
export function ThermomixCleaningNote({ note }: { note?: string }) {
  if (!note) return null;
  return (
    <p className="tm-cleaning-note">
      <strong>Bowl prep:</strong> {note}
    </p>
  );
}

/** Optional Varoma or simmering-basket opportunity while the bowl cooks. */
export function ThermomixVaromaSuggestion({ suggestion }: { suggestion?: string }) {
  if (!suggestion) return null;
  return (
    <p className="tm-varoma-suggestion">
      <span className="tm-advice-icon" aria-hidden="true">
        ♨
      </span>{" "}
      <strong>Varoma tip:</strong> {suggestion}
    </p>
  );
}

export function ThermomixStepChips({
  setting,
  variant = "default",
  renderSubStepText,
}: {
  setting: ThermomixStepSetting;
  variant?: "default" | "cooking";
  /** Reader-only renderer for sub-step text (inline unit dropdowns); editor leaves it plain. */
  renderSubStepText?: (text: string, index: number) => ReactNode;
}) {
  const flags = (setting.flags ?? []).filter((flag) => flag.code !== "reviewer_check");
  const chips = chipsForSetting(setting);
  const subSteps = setting.subSteps ?? [];
  if (!chips.length && !flags.length && !subSteps.length) return null;
  const cookingParts = chips.filter((chip) => chip.key !== "accessory");
  const cookingValue = (chip: { key: string; value: string }) =>
    chip.key === "speed"
      ? `Speed ${chip.value}`
      : chip.key === "mode"
        ? `Mode ${chip.value.replace(/_/g, " ")}`
        : chip.value;
  return (
    <div className={`tm-step-meta${variant === "cooking" ? " tm-step-meta--cooking" : ""}`}>
      {variant === "cooking"
        ? cookingParts.length > 0 && (
            <p className="tm-cooking-settings">
              {cookingParts.map((chip, index) => (
                <span key={chip.key} className="tm-cooking-setting">
                  {cookingValue(chip)}
                  {index < cookingParts.length - 1 && (
                    <span className="tm-cooking-sep" aria-hidden="true">
                      {" ·"}
                    </span>
                  )}
                </span>
              ))}
            </p>
          )
        : chips.length > 0 && (
            <ul className="tm-chips" aria-label="Thermomix settings">
              {chips.map((chip) => (
                <li key={chip.key} className={`tm-chip tm-chip--${chip.key}`}>
                  <span className="tm-chip-label">{chip.label}</span>
                  <span className="tm-chip-value">{chip.value}</span>
                </li>
              ))}
            </ul>
          )}
      <ThermomixFlags flags={flags} />
      {subSteps.length > 0 && (
        <ul className="tm-substeps" aria-label="Additional Thermomix actions">
          {subSteps.map((subStep, index) => (
            <SubStepItem
              key={`${subStep.techniqueId}-${index}`}
              subStep={subStep}
              parentFlags={flags}
              renderText={renderSubStepText ? (text) => renderSubStepText(text, index) : undefined}
            />
          ))}
        </ul>
      )}
    </div>
  );
}
