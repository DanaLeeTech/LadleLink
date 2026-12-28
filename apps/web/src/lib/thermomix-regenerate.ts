import type { ThermomixModel } from "@ladlelink/types";

/** History state set when navigating from a successful regenerate to the editor. */
export const THERMOMIX_REGENERATED_NAV_STATE = { thermomixRegenerated: true } as const;

export function thermomixEditorPath(recipeId: string, model: ThermomixModel): string {
  return `/recipes/${encodeURIComponent(recipeId)}/thermomix?model=${encodeURIComponent(model)}`;
}

/** True only for a visit that arrived straight after a successful regeneration. */
export function isThermomixRegeneratedArrival(state: unknown): boolean {
  return (
    typeof state === "object" &&
    state !== null &&
    (state as { thermomixRegenerated?: unknown }).thermomixRegenerated === true
  );
}

/** Synchronous busy gate: a second tap while a request is running is ignored. */
export function createSingleFlightGate() {
  let busy = false;
  return {
    acquire(): boolean {
      if (busy) return false;
      busy = true;
      return true;
    },
    release(): void {
      busy = false;
    },
  };
}
