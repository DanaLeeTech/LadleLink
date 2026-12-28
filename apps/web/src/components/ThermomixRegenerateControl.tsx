import { useEffect, useRef, type RefObject } from "react";
import type { ThermomixModel } from "@ladlelink/types";

export interface ThermomixRegenerateControlProps {
  model: ThermomixModel;
  confirmOpen: boolean;
  busy: boolean;
  error: string | null;
  onRequest: () => void;
  onConfirm: () => void;
  onCancel: () => void;
  /** Hide the idle Regenerate button (the action lives elsewhere, e.g. a menu). */
  hideTrigger?: boolean;
  /** Element to focus when the confirm closes, when the trigger is hidden. */
  returnFocusRef?: RefObject<HTMLElement | null>;
}

export function ThermomixRegenerateControl({
  model,
  confirmOpen,
  busy,
  error,
  onRequest,
  onConfirm,
  onCancel,
  hideTrigger = false,
  returnFocusRef,
}: ThermomixRegenerateControlProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const wasConfirm = useRef(false);
  const wasBusy = useRef(false);

  useEffect(() => {
    if (confirmOpen) {
      wasConfirm.current = true;
      rootRef.current?.querySelector<HTMLElement>(".tm-confirm button")?.focus();
    } else if (wasConfirm.current) {
      wasConfirm.current = false;
      if (!busy) (hideTrigger ? returnFocusRef?.current : triggerRef.current)?.focus();
    }
  }, [confirmOpen, busy, hideTrigger, returnFocusRef]);

  useEffect(() => {
    if (busy) {
      wasBusy.current = true;
    } else if (wasBusy.current) {
      wasBusy.current = false;
      if (!confirmOpen) (hideTrigger ? returnFocusRef?.current : triggerRef.current)?.focus();
    }
  }, [busy, confirmOpen, hideTrigger, returnFocusRef]);

  return (
    <div className="tm-regenerate" ref={rootRef}>
      {busy ? (
        <p className="hint" role="status">
          Regenerating Thermomix version…
        </p>
      ) : confirmOpen ? (
        <div
          className="tm-confirm"
          role="alertdialog"
          aria-label="Regenerate Thermomix version"
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.stopPropagation();
              onCancel();
            }
          }}
        >
          <p>
            Replace the saved Thermomix version for {model}? The original recipe will not change.
          </p>
          <div className="toolbar">
            <button className="btn" type="button" onClick={onConfirm}>
              Replace Thermomix version
            </button>
            <button className="btn secondary" type="button" onClick={onCancel}>
              Cancel
            </button>
          </div>
        </div>
      ) : (
        !hideTrigger && (
          <button ref={triggerRef} className="btn secondary" type="button" onClick={onRequest}>
            Regenerate
          </button>
        )
      )}
      {error && (
        <p className="error tm-regenerate-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
