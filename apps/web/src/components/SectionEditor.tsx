import { useEffect, useRef, useState, type ReactNode } from "react";
import type { SectionGroup, SectionKind, SectionTitleError } from "@ladlelink/types";
import {
  addSection,
  moveItem as moveItemInGroups,
  moveItemToSection,
  moveSection,
  removeSection,
  renameSection,
} from "@ladlelink/types";

export interface SectionGroupActions<T> {
  updateItems: (items: T[], start?: number) => void;
  moveItem: (itemIndex: number, direction: -1 | 1) => void;
  moveItemTo: (itemIndex: number, toGroup: number) => void;
}

interface SectionEditorProps<T> {
  kind: SectionKind;
  groups: SectionGroup<T>[];
  onChange: (groups: SectionGroup<T>[]) => void;
  renderItems: (
    group: SectionGroup<T>,
    groupIndex: number,
    actions: SectionGroupActions<T>
  ) => ReactNode;
  addSectionLabel: string;
  addItemButton?: ReactNode;
  error?: SectionTitleError | null;
  onErrorCleared?: () => void;
}

function itemNoun(kind: SectionKind, count: number): string {
  if (kind === "ingredients") return count === 1 ? "ingredient" : "ingredients";
  return count === 1 ? "step" : "steps";
}

function sectionTitleText(group: SectionGroup<unknown> | undefined, index: number): string {
  const title = (group?.title ?? "").trim();
  return title || `section ${index + 1}`;
}

function removeMessage<T>(kind: SectionKind, groups: SectionGroup<T>[], index: number): string {
  const group = groups[index]!;
  const name = (group.title ?? "").trim();
  const count = group.items.length;
  const what = `${count} ${itemNoun(kind, count)}`;
  if (groups.length === 1) {
    return name
      ? `Remove section ‘${name}’? It is the only section; its title will be cleared and its ${what} will stay.`
      : `Its ${what} will stay.`;
  }
  if (index > 0) {
    const previous = sectionTitleText(groups[index - 1], index - 1);
    return name
      ? `Remove section ‘${name}’? Its ${what} will move to ‘${previous}’.`
      : `Remove this untitled section? Its ${what} will move to ‘${previous}’.`;
  }
  const next = sectionTitleText(groups[1], 1);
  return name
    ? `Remove section ‘${name}’? Its ${what} will move to ‘${next}’.`
    : `Remove this untitled section? Its ${what} will move to ‘${next}’.`;
}

interface ConfirmDialogProps {
  message: string;
  onConfirm: () => void;
  onCancel: () => void;
}

function ConfirmDialog({ message, onConfirm, onCancel }: ConfirmDialogProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const onCancelRef = useRef(onCancel);
  onCancelRef.current = onCancel;

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    cancelRef.current?.focus();
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        onCancelRef.current();
      }
      if (event.key === "Tab" && panelRef.current) {
        const focusables = Array.from(
          panelRef.current.querySelectorAll<HTMLElement>("button:not(:disabled)")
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
    }
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      previous?.focus?.();
    };
  }, []);

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget) onCancel();
      }}
    >
      <div
        ref={panelRef}
        className="modal-panel confirm-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="confirm-dialog-title"
        aria-describedby="confirm-dialog-message"
      >
        <h2 id="confirm-dialog-title" className="confirm-dialog-title">
          Remove section?
        </h2>
        <p id="confirm-dialog-message">{message}</p>
        <div className="toolbar confirm-dialog-actions">
          <button className="btn danger" type="button" onClick={onConfirm}>
            Remove
          </button>
          <button ref={cancelRef} className="btn secondary" type="button" onClick={onCancel}>
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * Shared ingredient/method section editor: optional single title, required titles
 * when there is more than one section, reorder/remove with an accessible confirm
 * dialog, and item move helpers. Empty sections stay while editing.
 */
export function SectionEditor<T>({
  kind,
  groups,
  onChange,
  renderItems,
  addSectionLabel,
  addItemButton,
  error,
  onErrorCleared,
}: SectionEditorProps<T>) {
  const [pendingRemove, setPendingRemove] = useState<number | null>(null);
  const [focusIndex, setFocusIndex] = useState<number | null>(null);
  const titleRefs = useRef<Record<number, HTMLInputElement | null>>({});
  const kindLabel = kind === "ingredients" ? "Ingredient" : "Method";

  useEffect(() => {
    if (error) setFocusIndex(error.index);
  }, [error]);

  useEffect(() => {
    if (focusIndex == null) return;
    const input = titleRefs.current[focusIndex];
    if (input) {
      input.focus();
      setFocusIndex(null);
    }
  }, [focusIndex, groups]);

  function update(next: SectionGroup<T>[]) {
    onChange(next);
    if (error) onErrorCleared?.();
  }

  function performRemove(index: number) {
    update(removeSection(groups, index));
  }

  function requestRemove(index: number) {
    const group = groups[index];
    if (!group) return;
    // Removing an empty, untitled section needs no confirmation.
    if (!group.items.length && !(group.title ?? "").trim()) {
      if (groups.length > 1) performRemove(index);
      return;
    }
    setPendingRemove(index);
  }

  const pendingGroup = pendingRemove != null ? groups[pendingRemove] : null;
  const dialogMessage = pendingRemove != null ? removeMessage(kind, groups, pendingRemove) : null;

  return (
    <div className="section-editor" data-kind={kind}>
      {groups.map((group, index) => {
        const showTitle =
          groups.length > 1 || group.title !== null || (error != null && error.index === index);
        const title = group.title ?? "";
        const name = (group.title ?? "").trim();
        const errorHere = error != null && error.index === index;
        const errorId = `${kind}-section-${index}-title-error`;
        const inputId = `${kind}-section-${index}-title`;
        const actions: SectionGroupActions<T> = {
          updateItems: (items, start) =>
            update(
              groups.map((g, i) => {
                if (i !== index) return g;
                if (kind !== "steps") return { ...g, items };
                const next: SectionGroup<T> = { ...g, items };
                delete next.start;
                return start != null ? { ...next, start } : next;
              })
            ),
          moveItem: (itemIndex, direction) =>
            update(moveItemInGroups(groups, index, itemIndex, direction)),
          moveItemTo: (itemIndex, toGroup) =>
            update(moveItemToSection(groups, index, itemIndex, toGroup)),
        };

        return (
          <section
            key={index}
            className="section-block"
            aria-label={`${kindLabel} section ${index + 1}${name ? `: ${name}` : ""}`}
          >
            <div className="section-block-head">
              {showTitle ? (
                <div className="section-title-field">
                  <label htmlFor={inputId}>{`${kindLabel} section title`}</label>
                  <input
                    id={inputId}
                    ref={(el) => {
                      titleRefs.current[index] = el;
                    }}
                    value={title}
                    placeholder={
                      groups.length > 1 ? "Section title (required)" : "Section title (optional)"
                    }
                    aria-label={`${kindLabel} section ${index + 1} title`}
                    aria-invalid={errorHere ? true : undefined}
                    aria-describedby={errorHere ? errorId : undefined}
                    onChange={(e) => {
                      update(renameSection(groups, index, e.target.value));
                    }}
                  />
                  {errorHere && (
                    <p className="field-error" id={errorId} role="alert">
                      {error.message}
                    </p>
                  )}
                </div>
              ) : (
                <button
                  type="button"
                  className="btn secondary btn-compact"
                  onClick={() => {
                    update(renameSection(groups, index, ""));
                    setFocusIndex(index);
                  }}
                >
                  Add section title
                </button>
              )}
              <div className="section-controls" role="group" aria-label="Section actions">
                <button
                  type="button"
                  className="btn secondary btn-compact"
                  disabled={index === 0}
                  aria-label={`Move section ${name || index + 1} up`}
                  title="Move section up"
                  onClick={() => update(moveSection(groups, index, -1))}
                >
                  Move up
                </button>
                <button
                  type="button"
                  className="btn secondary btn-compact"
                  disabled={index === groups.length - 1}
                  aria-label={`Move section ${name || index + 1} down`}
                  title="Move section down"
                  onClick={() => update(moveSection(groups, index, 1))}
                >
                  Move down
                </button>
                <button
                  type="button"
                  className="btn secondary btn-compact"
                  aria-label={`Remove section ${name || index + 1}`}
                  title="Remove section"
                  onClick={() => requestRemove(index)}
                >
                  Remove section
                </button>
              </div>
            </div>
            {renderItems(group, index, actions)}
          </section>
        );
      })}
      {addItemButton}
      <button type="button" className="btn secondary" onClick={() => update(addSection(groups))}>
        {addSectionLabel}
      </button>

      {pendingRemove != null && pendingGroup && dialogMessage && (
        <ConfirmDialog
          message={dialogMessage}
          onConfirm={() => {
            performRemove(pendingRemove);
            setPendingRemove(null);
          }}
          onCancel={() => setPendingRemove(null)}
        />
      )}
    </div>
  );
}
