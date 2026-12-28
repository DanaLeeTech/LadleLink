import { useId, type ReactNode } from "react";
import type {
  ThermomixLidCue,
  ThermomixStepAccessories,
  ThermomixStepLinkCues,
  ThermomixTimeSummary,
} from "../lib/thermomix-readability";
import { THERMOMIX_ACCESSORY_LABELS, thermomixAccessoryLabel } from "../lib/thermomix-readability";
import { ThermomixAccessoryIcon } from "./ThermomixAccessoryIcon";
import { ThermomixAccessoryBadge } from "./ThermomixAccessoryBadge";

export function ThermomixTimeSummaryBar({ summary }: { summary: ThermomixTimeSummary }) {
  return (
    <p className="tm-time-summary" aria-label="Time summary">
      <span className="tm-time-summary-part">
        <strong>Machine:</strong> {summary.machineLabel}
      </span>
      <span className="tm-time-summary-sep" aria-hidden="true">
        ·
      </span>
      <span className="tm-time-summary-part">
        <strong>Hands-on:</strong> {summary.handsOnLabel}
      </span>
    </p>
  );
}

export function ThermomixStepCues({ cues }: { cues: ThermomixStepLinkCues }) {
  if (!cues.neededIn.length && !cues.fromSteps.length) return null;
  return (
    <div className="tm-step-cues">
      {cues.neededIn.map((step) => (
        <p key={`need-${step}`} className="tm-step-cue">
          You'll need this in step {step}
        </p>
      ))}
      {cues.fromSteps.map((step) => (
        <p key={`from-${step}`} className="tm-step-cue">
          From step {step}
        </p>
      ))}
    </div>
  );
}

export function ThermomixLidCueText({ cue }: { cue: ThermomixLidCue | null }) {
  if (!cue) return null;
  return (
    <p className="tm-lid-cue">
      <strong>Lid:</strong> {cue}
    </p>
  );
}

export function ThermomixAccessoryRow({ info }: { info: ThermomixStepAccessories }) {
  if (!info.accessories.length && !info.removeButterfly) return null;
  return (
    <ul className="tm-accessories" aria-label="Accessories">
      {info.accessories.map((accessory) => (
        <li key={accessory}>
          <ThermomixAccessoryBadge
            accessory={accessory}
            label={thermomixAccessoryLabel(accessory)}
            icon={<ThermomixAccessoryIcon accessory={accessory} />}
          />
        </li>
      ))}
      {info.removeButterfly && (
        <li>
          <ThermomixAccessoryBadge
            accessory="remove_butterfly"
            label={THERMOMIX_ACCESSORY_LABELS.remove_butterfly}
            icon={<ThermomixAccessoryIcon accessory="remove_butterfly" />}
          />
        </li>
      )}
    </ul>
  );
}

export interface ThermomixChecklistItem {
  key: string;
  label: string;
  checked: boolean;
  /** Rich line pieces when the amount has a unit dropdown. */
  before?: ReactNode;
  measure?: ReactNode;
  after?: ReactNode;
}

function ChecklistRow({
  item,
  onToggle,
}: {
  item: ThermomixChecklistItem;
  onToggle: (key: string, checked: boolean) => void;
}) {
  const checkboxId = useId();
  const rich = item.measure !== undefined || item.before !== undefined || item.after !== undefined;
  if (rich) {
    return (
      <li>
        <div className={`tm-ing-check tm-ing-check--rich${item.checked ? " is-checked" : ""}`}>
          <input
            id={checkboxId}
            type="checkbox"
            checked={item.checked}
            aria-label={item.label}
            onChange={(event) => onToggle(item.key, event.target.checked)}
          />
          <span className="tm-ing-check-text">
            {item.before !== undefined && (
              <span className="tm-ing-check-amount">{item.before}</span>
            )}
            {item.before !== undefined && item.measure !== undefined && " "}
            {item.measure}
            {(item.before !== undefined || item.measure !== undefined) &&
              item.after !== undefined &&
              " "}
            {item.after !== undefined && (
              <label htmlFor={checkboxId} className="tm-ing-check-name">
                {item.after}
              </label>
            )}
          </span>
          <span className="tm-ing-check-tick" aria-hidden="true">
            {item.checked ? "✓" : ""}
          </span>
        </div>
      </li>
    );
  }
  return (
    <li>
      <label className={`tm-ing-check${item.checked ? " is-checked" : ""}`}>
        <input
          type="checkbox"
          checked={item.checked}
          onChange={(event) => onToggle(item.key, event.target.checked)}
        />
        <span className="tm-ing-check-text">{item.label}</span>
        <span className="tm-ing-check-tick" aria-hidden="true">
          {item.checked ? "✓" : ""}
        </span>
      </label>
    </li>
  );
}

export function ThermomixIngredientChecklist({
  items,
  onToggle,
}: {
  items: ThermomixChecklistItem[];
  onToggle: (key: string, checked: boolean) => void;
}) {
  if (!items.length) return null;
  return (
    <details className="tm-ing-checklist">
      <summary className="tm-ing-checklist-title">
        Ingredients for this step ({items.length})
      </summary>
      <ul className="tm-ing-checklist-list">
        {items.map((item) => (
          <ChecklistRow key={item.key} item={item} onToggle={onToggle} />
        ))}
      </ul>
    </details>
  );
}
