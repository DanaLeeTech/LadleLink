import { useEffect, useRef, type RefObject } from "react";

export type AskChangeSheetStage = "typing" | "loading" | "error" | "no_changes";

const EXAMPLE_CHIPS = [
  "Chop the garlic first and set it aside, then chop the onions.",
  "Split step 3 into two steps",
  "Use speed 4 instead for blending",
  "Move the stock to after blending",
];

interface Props {
  request: string;
  stage: AskChangeSheetStage;
  error: string | null;
  returnFocusRef?: RefObject<HTMLElement | null>;
  onRequestChange: (value: string) => void;
  onSubmit: () => void;
  onClose: () => void;
}

export function AskChangeSheet({
  request,
  stage,
  error,
  returnFocusRef,
  onRequestChange,
  onSubmit,
  onClose,
}: Props) {
  const panelRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const stageRef = useRef(stage);
  const onCloseRef = useRef(onClose);
  const returnFocusRefCurrent = useRef(returnFocusRef);
  stageRef.current = stage;
  onCloseRef.current = onClose;
  returnFocusRefCurrent.current = returnFocusRef;

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    textareaRef.current?.focus();

    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        if (stageRef.current === "loading") return;
        event.preventDefault();
        onCloseRef.current();
        return;
      }
      if (event.key !== "Tab" || !panelRef.current) return;
      const focusables = Array.from(
        panelRef.current.querySelectorAll<HTMLElement>(
          "button:not(:disabled), textarea:not(:disabled), [href], input:not(:disabled)"
        )
      );
      if (!focusables.length) return;
      const first = focusables[0]!;
      const last = focusables[focusables.length - 1]!;
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }

    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      const target = returnFocusRefCurrent.current?.current ?? previous;
      target?.focus?.();
    };
  }, []);

  const loading = stage === "loading";
  const noChanges = stage === "no_changes";

  return (
    <div
      className="tm-ask-overlay"
      role="presentation"
      onClick={(event) => {
        if (event.target === event.currentTarget && !loading) onClose();
      }}
    >
      <div
        ref={panelRef}
        className="tm-ask-sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby="ask-change-sheet-title"
        aria-describedby="ask-change-hint"
      >
        <span className="tm-ask-handle" aria-hidden="true" />
        <div className="tm-ask-sheet-head">
          <h2 id="ask-change-sheet-title" className="tm-ask-sheet-title">
            Ask for a change
          </h2>
          <button
            className="btn secondary tm-ask-close"
            type="button"
            aria-label="Close"
            disabled={loading}
            onClick={onClose}
          >
            ×
          </button>
        </div>
        <form
          className="tm-ask-form"
          onSubmit={(event) => {
            event.preventDefault();
            if (!loading && request.trim()) onSubmit();
          }}
        >
          <label className="tm-ask-label" htmlFor="ask-change-request">
            What would you like to change?
          </label>
          <textarea
            ref={textareaRef}
            id="ask-change-request"
            className="tm-ask-textarea"
            rows={3}
            maxLength={2000}
            value={request}
            placeholder="e.g. Chop the garlic first and set it aside, then chop the onions."
            readOnly={loading}
            aria-readonly={loading}
            onChange={(event) => onRequestChange(event.target.value)}
          />
          {!loading && (
            <div className="tm-ask-chips" aria-label="Example requests">
              {EXAMPLE_CHIPS.map((chip) => (
                <button
                  key={chip}
                  className="tm-ask-chip"
                  type="button"
                  onClick={() => onRequestChange(chip)}
                >
                  {chip}
                </button>
              ))}
            </div>
          )}
          {loading && (
            <p className="tm-ask-loading" role="status">
              <span className="tm-ask-spinner" aria-hidden="true" />
              Working out which steps to change…
            </p>
          )}
          {stage === "error" && error && (
            <p className="tm-ask-error" role="alert">
              {error}
            </p>
          )}
          {noChanges && (
            <p className="tm-ask-no-changes" role="status">
              No changes needed — the recipe already does what you asked.
            </p>
          )}
          <div className="tm-ask-actions">
            <button className="btn secondary" type="button" disabled={loading} onClick={onClose}>
              {noChanges ? "Close" : "Cancel"}
            </button>
            <button
              className="btn tm-ask-submit"
              type="submit"
              disabled={loading || !request.trim()}
            >
              {loading ? "Working…" : stage === "error" ? "Try again" : "Suggest changes"}
            </button>
          </div>
          <p id="ask-change-hint" className="tm-ask-hint">
            Only the steps that need to change will be touched. You&apos;ll review everything before
            it&apos;s applied.
          </p>
        </form>
      </div>
    </div>
  );
}
