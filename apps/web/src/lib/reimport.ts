import type { MeasurementRegion, ParsedRecipe, Recipe } from "@ladlelink/types";
import { resolveStoredPhotos } from "@ladlelink/types";
import { isMeasurementRegion } from "@ladlelink/units";
import { combineIngredientsForRegion } from "@ladlelink/parser";
import {
  mergePhotoLists,
  photoContentSignature,
  readPhotoBytes,
  type MergedPhotos,
  type PhotoSignatureReader,
} from "./photo-set";

/** Draft handed from the editor to the import review when reimporting a recipe. */
export type ReimportDraft = Omit<ParsedRecipe, "servings" | "sourceUrl"> & {
  servings: number;
  sourceUrl: string;
  measurementRegion: MeasurementRegion;
  measurementCountry: string | null;
  photos: string[];
  newPhotos: string[];
  /** Stored tags at the time of reimport, so untouched comma tags stay exact. */
  keptTags: string[];
  /** Title the site gave the page, shown as a hint when it differs from the kept title. */
  siteTitle?: string;
  reimportOf: string;
};

const REIMPORT_STORAGE_KEY = "ladlelink:reimport-draft";

export const REIMPORT_ERROR_MESSAGE =
  "Couldn't reimport from this web address. Check the link and try again — your recipe is unchanged.";

export function saveReimportDraft(draft: ReimportDraft): void {
  try {
    sessionStorage.setItem(REIMPORT_STORAGE_KEY, JSON.stringify(draft));
  } catch {
    // Private mode or full storage: the review screen still opens from state if possible.
  }
}

export function loadReimportDraft(id: string): ReimportDraft | null {
  try {
    const raw = sessionStorage.getItem(REIMPORT_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<ReimportDraft>;
    if (
      !parsed ||
      parsed.reimportOf !== id ||
      typeof parsed.title !== "string" ||
      !Array.isArray(parsed.ingredients) ||
      !Array.isArray(parsed.steps) ||
      !Array.isArray(parsed.photos)
    ) {
      return null;
    }
    return parsed as ReimportDraft;
  } catch {
    return null;
  }
}

export function clearReimportDraft(): void {
  try {
    sessionStorage.removeItem(REIMPORT_STORAGE_KEY);
  } catch {
    // Storage unavailable: nothing to clear.
  }
}

/** Site photo candidates from a freshly parsed page, in order. */
export function parsedPhotoCandidates(parsed: ParsedRecipe): string[] {
  if (parsed.photoUrlCandidates?.length) return parsed.photoUrlCandidates;
  return parsed.photoUrl ? [parsed.photoUrl] : [];
}

/** Keep existing photos and append the site's deduped new photos. */
export async function mergeReimportPhotos(
  existingPhotos: string[],
  parsed: ParsedRecipe,
  readBytes: (url: string) => Promise<Uint8Array | null> = readPhotoBytes,
  readSignature: PhotoSignatureReader = photoContentSignature
): Promise<MergedPhotos> {
  return mergePhotoLists(existingPhotos, parsedPhotoCandidates(parsed), readBytes, readSignature);
}

/**
 * Build the review draft for a reimport: fresh ingredients/steps/sections, but
 * the recipe's title, notes, tags, measurement region and merged photos are kept.
 */
export function buildReimportDraft(
  existing: Recipe,
  parsed: ParsedRecipe,
  merged: MergedPhotos,
  keptRegion: MeasurementRegion | null | undefined,
  keptCountry: string | null
): ReimportDraft {
  const region: MeasurementRegion = isMeasurementRegion(keptRegion)
    ? keptRegion
    : isMeasurementRegion(existing.measurementRegion)
      ? existing.measurementRegion
      : "metric";
  const existingPhotos = resolveStoredPhotos(
    existing.photos,
    existing.photoPath,
    existing.imageUrl
  );
  const photos = merged.photos.length ? merged.photos : existingPhotos;
  const allCandidates = parsedPhotoCandidates(parsed);
  const keptPhotoSet = new Set(photos.map((url) => url.trim()));
  // Candidates dropped as duplicates during the merge should not be offered again.
  const photoUrlCandidates =
    merged.photos.length || merged.added.length
      ? allCandidates.filter((url) => keptPhotoSet.has(url.trim()))
      : allCandidates;
  const keptTitle = existing.title.trim();
  const siteTitle = parsed.title.trim();
  const keptTags = [...(existing.tags ?? [])];
  const draft: ReimportDraft = {
    title: keptTitle || siteTitle,
    servings:
      parsed.servingsFromSource === false
        ? existing.servings
        : parsed.servings > 0
          ? parsed.servings
          : existing.servings,
    ...(parsed.servingsFromSource !== undefined
      ? { servingsFromSource: parsed.servingsFromSource }
      : {}),
    ingredients: combineIngredientsForRegion(parsed.ingredients, region),
    steps: [...parsed.steps],
    tags: [...keptTags],
    keptTags,
    notes: existing.notes ?? null,
    photoUrl: photos[0] ?? null,
    photoUrlCandidates,
    photos,
    newPhotos: merged.added,
    sourceUrl: parsed.sourceUrl || existing.sourceUrl || "",
    measurementRegion: region,
    measurementCountry: keptCountry,
    reimportOf: existing.id,
  };
  if (siteTitle && siteTitle !== (keptTitle || siteTitle)) draft.siteTitle = siteTitle;
  if (parsed.sections?.length) draft.sections = parsed.sections.map((s) => ({ ...s }));
  if (parsed.regionDetection) draft.regionDetection = parsed.regionDetection;
  return draft;
}
