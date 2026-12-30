import { useState, type ReactNode } from "react";
import type { ThermomixAskChange, ThermomixAskChangeStep } from "@ladlelink/types";
import {
  thermomixDisplayStepText,
  ThermomixOriginalSteps,
  ThermomixStepChips,
} from "./ThermomixStepChips";
import {
  askChangeKindLabel,
  askChangeSummary,
  type AskChangeDecision,
} from "../lib/thermomix-ask-change";

interface Props {
  change: ThermomixAskChange;
  decision: AskChangeDecision | null;
  recipeSteps: string[];
  resolvedSteps?: ReactNode;
  onAccept: () => void;
  onReject: () => void;
}

function ReviewStepCard({
  entry,
  recipeSteps,
}: {
  entry: ThermomixAskChangeStep;
  recipeSteps: string[];
}) {
  const text = thermomixDisplayStepText(entry.step, recipeSteps);
  return (
    <div className="tm-ask-step-card">
      <div className="tm-ask-step-head">
        <span className="tm-step-badge">Step {entry.stepIndex + 1}</span>
        <ThermomixStepChips setting={entry.step} />
      </div>
      <p className="tm-ask-step-text">{text}</p>
      <ThermomixOriginalSteps recipeSteps={recipeSteps} setting={entry.step} />
    </div>
  );
}

export function AskChangeReviewCard({
  change,
  decision,
  recipeSteps,
  resolvedSteps,
  onAccept,
  onReject,
}: Props) {
  const [view, setView] = useState<"before" | "after">("after");
  const resolved = decision !== null;
  const kindLabel = askChangeKindLabel(change.kind);
  const summary = askChangeSummary(change);
  return (
    <section
      className={`tm-ask-card tm-ask-card--${change.kind}${resolved ? " tm-ask-card--resolved" : ""}`}
      aria-label={`${kindLabel}: ${summary}`}
    >
      <div className="tm-ask-card-head">
        <span className={`tm-ask-kind tm-ask-kind--${change.kind}`}>{kindLabel}</span>
        <h3 className="tm-ask-card-title">{summary}</h3>
        {!resolved && (
          <div className="tm-ask-toggle" role="group" aria-label="Before or after the change">
            {(["before", "after"] as const).map((choice) => (
              <button
                key={choice}
                type="button"
                className="tm-ask-toggle-btn"
                aria-pressed={view === choice}
                onClick={() => setView(choice)}
              >
                {choice === "before" ? "Before" : "After"}
              </button>
            ))}
          </div>
        )}
      </div>
      {resolved ? (
        <div className="tm-ask-resolved-steps">{resolvedSteps}</div>
      ) : (
        <>
          {view === "after" ? (
            change.after.length === 0 ? (
              <p className="tm-ask-empty">This step will be removed.</p>
            ) : (
              change.after.map((entry) => (
                <ReviewStepCard
                  key={`after-${entry.id}-${entry.stepIndex}`}
                  entry={entry}
                  recipeSteps={recipeSteps}
                />
              ))
            )
          ) : change.before.length === 0 ? (
            <p className="tm-ask-empty">Nothing here before.</p>
          ) : (
            change.before.map((entry) => (
              <ReviewStepCard
                key={`before-${entry.id}-${entry.stepIndex}`}
                entry={entry}
                recipeSteps={recipeSteps}
              />
            ))
          )}
          {view === "after" && change.fields.length > 0 && (
            <ul className="tm-ask-fields" aria-label="Setting changes">
              {change.fields.map((field) => (
                <li key={field.field} className="tm-ask-field">
                  {field.label}: {field.from} → {field.to}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      <div className="tm-ask-card-foot">
        {decision && (
          <span className="tm-ask-card-status">
            {decision === "accepted" ? "Will be applied" : "Won't be applied"}
          </span>
        )}
        <div className="tm-ask-card-actions">
          <button
            className={`btn tm-ask-accept${decision === "accepted" ? "" : " secondary"}`}
            type="button"
            aria-pressed={decision === "accepted"}
            onClick={onAccept}
          >
            Accept
          </button>
          <button
            className={`btn tm-ask-reject${decision === "rejected" ? "" : " secondary"}`}
            type="button"
            aria-pressed={decision === "rejected"}
            onClick={onReject}
          >
            Reject
          </button>
        </div>
      </div>
    </section>
  );
}
