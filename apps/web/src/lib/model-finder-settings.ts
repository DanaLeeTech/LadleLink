/** localStorage keys for the collapsible Find best models section and its last completed run. */
export const FINDER_SEEN_KEY = "ladlelink.settings.finderSeen";
export const FINDER_LAST_COMPLETED_KEY = "ladlelink.settings.finderLastCompletedAt";

type KeyStorage = Pick<Storage, "getItem" | "setItem">;

function defaultStorage(): KeyStorage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

export function readFinderSeen(storage: KeyStorage | null = defaultStorage()): boolean {
  try {
    return storage?.getItem(FINDER_SEEN_KEY) === "1";
  } catch {
    return false;
  }
}

export function recordFinderSeen(storage: KeyStorage | null = defaultStorage()): void {
  try {
    storage?.setItem(FINDER_SEEN_KEY, "1");
  } catch {
    // Storage can be unavailable; the section still expands and toggles for this visit.
  }
}

function validIso(value: string | null): string | null {
  if (!value) return null;
  const time = Date.parse(value);
  return Number.isFinite(time) ? value : null;
}

export function readFinderLastCompleted(
  storage: KeyStorage | null = defaultStorage()
): string | null {
  try {
    return validIso(storage?.getItem(FINDER_LAST_COMPLETED_KEY) ?? null);
  } catch {
    return null;
  }
}

export function recordFinderLastCompleted(
  iso: string,
  storage: KeyStorage | null = defaultStorage()
): void {
  if (!validIso(iso)) return;
  try {
    storage?.setItem(FINDER_LAST_COMPLETED_KEY, iso);
  } catch {
    // Storage can be unavailable; the time is still kept in memory for this page.
  }
}

export interface FinderJobTiming {
  status: "idle" | "running" | "done" | "failed";
  finishedAt?: string | null;
}

/** Completion time only from a finished test; failed or cancelled runs return null. */
export function finderJobCompletedAt(job: FinderJobTiming): string | null {
  if (job.status !== "done") return null;
  return validIso(job.finishedAt ?? null);
}

export function finderDisplayedLastCompleted(
  saved: string | null,
  job: FinderJobTiming
): string | null {
  return finderJobCompletedAt(job) ?? saved;
}

/** Local time in Australian style, e.g. "2 Jan 2027, 10:06 am". */
export function formatFinderLastRun(iso: string | null): string {
  if (!iso) return "Not run yet";
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return "Not run yet";
  const months = [
    "Jan",
    "Feb",
    "Mar",
    "Apr",
    "May",
    "Jun",
    "Jul",
    "Aug",
    "Sep",
    "Oct",
    "Nov",
    "Dec",
  ];
  const hours = date.getHours();
  const period = hours >= 12 ? "pm" : "am";
  const hour12 = hours % 12 || 12;
  const minutes = String(date.getMinutes()).padStart(2, "0");
  return `Last run ${date.getDate()} ${months[date.getMonth()]} ${date.getFullYear()}, ${hour12}:${minutes} ${period}`;
}
