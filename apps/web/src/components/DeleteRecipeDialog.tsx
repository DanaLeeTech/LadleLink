import { useEffect, useId, useRef } from "react";

interface DeleteRecipeDialogProps {
  onConfirm: () => void;
  onCancel: () => void;
  returnFocus?: HTMLElement | null;
}

export function DeleteRecipeDialog({
  onConfirm,
  onCancel,
  returnFocus = null,
}: DeleteRecipeDialogProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const onCancelRef = useRef(onCancel);
  const returnFocusRef = useRef(returnFocus);
  const confirmedRef = useRef(false);
  const titleId = useId();
  const messageId = useId();
  onCancelRef.current = onCancel;

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const requestedReturnFocus = returnFocusRef.current;
    cancelRef.current?.focus();
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        onCancelRef.current();
        return;
      }
      if (event.key !== "Tab" || !panelRef.current) return;
      const focusables = Array.from(
        panelRef.current.querySelectorAll<HTMLElement>("button:not(:disabled), [href]")
      );
      if (!focusables.length) return;
      const first = focusables[0]!;
      const last = focusables[focusables.length - 1]!;
      if (!panelRef.current.contains(document.activeElement)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      } else if (event.shiftKey && document.activeElement === first) {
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
      const target = requestedReturnFocus ?? previous;
      if (target?.isConnected !== false) target?.focus?.();
    };
  }, []);

  function onConfirmClick() {
    if (confirmedRef.current) return;
    confirmedRef.current = true;
    onConfirm();
  }

  return (
    <div
      className="modal-backdrop delete-recipe-backdrop"
      role="presentation"
      onClick={(event) => {
        if (event.target === event.currentTarget) onCancel();
      }}
    >
      <div
        ref={panelRef}
        className="modal-panel confirm-dialog delete-recipe-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={messageId}
      >
        <h2 id={titleId} className="confirm-dialog-title">
          Delete this recipe?
        </h2>
        <p id={messageId}>You’ll have a few seconds to undo it.</p>
        <div className="toolbar confirm-dialog-actions">
          <button ref={cancelRef} className="btn secondary" type="button" onClick={onCancel}>
            Cancel
          </button>
          <button className="btn danger" type="button" onClick={onConfirmClick}>
            Delete
          </button>
        </div>
      </div>
    </div>
  );
}
