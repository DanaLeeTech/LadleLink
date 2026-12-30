import type { ThermomixAskChange, ThermomixAskChangeStep } from "@ladlelink/types";
import { formatThermomixSnippet } from "@ladlelink/types";
import { askChangeKindLabel } from "../lib/thermomix-ask-change";

interface Props {
  change: ThermomixAskChange;
  accepted: boolean;
  ingredientNames: string[];
  onAccept: () => void;
  onReject: () => void;
}

function MiniStep({ entry, tone }: { entry: ThermomixAskChangeStep; tone: "before" | "after" }) {
  const snippet = formatThermomixSnippet(entry.step);
  return (
    <div className={`tm-ask-mini-step tm-ask-mini-step--${tone}`}>
      <div className="tm-ask-mini-head">
        <span className="tm-step-badge">Step {entry.stepIndex + 1}</span>
        {snippet && <span className="tm-ask-snippet">{snippet}</span>}
      </div>
      <p className="tm-ask-mini-text">{entry.step.text ?? ""}</p>
    </div>
  );
}

export function AskChangeReviewCard({
  change,
  accepted,
  ingredientNames,
  onAccept,
  onReject,
}: Props) {
  const usedRefs = new Set<number>();
  for (const entry of [...change.before, ...change.after]) {
    for (const ref of entry.step.ingredientRefs ?? []) usedRefs.add(ref);
  }
  const usedNames = ingredientNames.filter((_name, index) => usedRefs.has(index));
  return (
    <section
      className={`tm-ask-change-card tm-ask-change-card--${change.kind}`}
      aria-label={`${askChangeKindLabel(change.kind)}: ${change.title}`}
    >
      <div className="tm-ask-change-head">
        <span className={`tm-ask-kind tm-ask-kind--${change.kind}`}>
          {askChangeKindLabel(change.kind)}
        </span>
        <h3 className="tm-ask-change-title">{change.title}</h3>
      </div>
      {change.fields.length > 0 && (
        <ul className="tm-ask-fields" aria-label="Setting changes">
          {change.fields.map((field) => (
            <li key={field.field} className="tm-ask-field">
              {field.label}: {field.from} → {field.to}
            </li>
          ))}
        </ul>
      )}
      <div className="tm-ask-compare">
        <div className="tm-ask-compare-col">
          <h4 className="tm-ask-compare-label">Before</h4>
          {change.before.length > 0 ? (
            change.before.map((entry) => (
              <MiniStep key={`before-${entry.id}-${entry.stepIndex}`} entry={entry} tone="before" />
            ))
          ) : (
            <p className="tm-ask-none">Nothing here before.</p>
          )}
        </div>
        <div className="tm-ask-compare-col">
          <h4 className="tm-ask-compare-label">After</h4>
          {change.after.length > 0 ? (
            change.after.map((entry) => (
              <MiniStep key={`after-${entry.id}-${entry.stepIndex}`} entry={entry} tone="after" />
            ))
          ) : (
            <p className="tm-ask-none">Removed.</p>
          )}
        </div>
      </div>
      {usedNames.length > 0 && (
        <p className="tm-ask-uses">
          <strong>Uses:</strong> {usedNames.join(", ")}
        </p>
      )}
      <div className="tm-ask-change-actions">
        <span className="tm-ask-change-status">
          {accepted ? "Will be applied" : "Kept as it was"}
        </span>
        <button
          className={`btn ${accepted ? "" : "secondary"} tm-ask-accept`}
          type="button"
          aria-pressed={accepted}
          onClick={onAccept}
        >
          Accept
        </button>
        <button
          className="btn secondary tm-ask-reject"
          type="button"
          aria-pressed={!accepted}
          onClick={onReject}
        >
          Reject
        </button>
      </div>
    </section>
  );
}
