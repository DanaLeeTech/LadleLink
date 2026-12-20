export const SLOW_IMPORT_HINT_DELAY_MS = 3000;
export const SLOW_IMPORT_HINT_MESSAGE =
  "This site is blocked; trying a browser fetch, this can take a few seconds";

/** Call onSlow after delayMs unless the returned cancel function runs first. */
export function scheduleSlowImportHint(
  onSlow: (message: string) => void,
  delayMs: number = SLOW_IMPORT_HINT_DELAY_MS
): () => void {
  const timer = setTimeout(() => onSlow(SLOW_IMPORT_HINT_MESSAGE), delayMs);
  return () => clearTimeout(timer);
}
