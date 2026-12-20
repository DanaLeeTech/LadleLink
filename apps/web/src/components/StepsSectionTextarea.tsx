import { useEffect, useState } from "react";
import { formatStepsForEditor, parseStepsFromEditorWithStart } from "../lib/steps-text";
import { StepsTextarea } from "./StepsTextarea";

interface Props {
  id?: string;
  rows?: number;
  steps: string[];
  /** Number to display on the first step of this section. */
  start?: number;
  onChange: (steps: string[], start?: number) => void;
  required?: boolean;
  "aria-label"?: string;
}

/**
 * One method section's editor textarea. Keeps the raw text (including a trailing
 * newline while typing) and resyncs when steps are moved in from another section.
 */
export function StepsSectionTextarea({
  id,
  rows,
  steps,
  start,
  onChange,
  required,
  "aria-label": ariaLabel,
}: Props) {
  const firstNumber = start ?? 1;
  const [text, setText] = useState(() => formatStepsForEditor(steps, firstNumber));

  useEffect(() => {
    setText((current) => {
      const parsed = parseStepsFromEditorWithStart(current);
      const currentSteps = parsed.steps;
      const sameSteps =
        currentSteps.length === steps.length && currentSteps.every((step, i) => step === steps[i]);
      // An unnumbered draft the user typed stays unnumbered; otherwise follow the stored start.
      const sameStart = parsed.start == null || parsed.start === firstNumber;
      return sameSteps && sameStart ? current : formatStepsForEditor(steps, firstNumber);
    });
  }, [steps, firstNumber]);

  return (
    <StepsTextarea
      id={id}
      rows={rows}
      value={text}
      required={required}
      aria-label={ariaLabel}
      onChange={(next) => {
        setText(next);
        const parsed = parseStepsFromEditorWithStart(next);
        onChange(parsed.steps, parsed.start);
      }}
    />
  );
}
