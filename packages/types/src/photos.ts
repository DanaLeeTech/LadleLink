/** Uploaded photos are served by the full app from this path. */
export const UPLOADED_PHOTO_PREFIX = "/api/photos/";

export function isUploadedPhotoUrl(url: string | null | undefined): boolean {
  return typeof url === "string" && url.startsWith(UPLOADED_PHOTO_PREFIX);
}

/** Ordered photo list from untrusted/stored input: strings only, trimmed, blanks dropped. */
export function normalisePhotoList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") continue;
    const url = item.trim();
    if (url) out.push(url);
  }
  return out;
}

/** Legacy single-photo fields (`photoPath` wins over `imageUrl`) as an ordered list. */
export function photosFromLegacyFields(photoPath: unknown, imageUrl: unknown): string[] {
  if (typeof photoPath === "string" && photoPath.trim()) return [photoPath.trim()];
  if (typeof imageUrl === "string" && imageUrl.trim()) return [imageUrl.trim()];
  return [];
}

/**
 * Resolve a recipe input's photos: an explicit `photos` array wins (including an
 * empty one), else legacy `photoPath` / `imageUrl` fields, else the fallback.
 */
export function resolveInputPhotos(
  input: { photos?: unknown; photoPath?: unknown; imageUrl?: unknown },
  fallback: string[] = []
): string[] {
  if (Array.isArray(input.photos)) return normalisePhotoList(input.photos);
  if (input.photoPath !== undefined || input.imageUrl !== undefined) {
    return photosFromLegacyFields(input.photoPath, input.imageUrl);
  }
  return fallback;
}

/** Stored/read photos: use the photos column/field when non-empty, else old columns. */
export function resolveStoredPhotos(
  photos: unknown,
  photoPath: unknown,
  imageUrl: unknown
): string[] {
  if (Array.isArray(photos)) {
    const list = normalisePhotoList(photos);
    if (list.length) return list;
  } else if (typeof photos === "string") {
    try {
      const list = normalisePhotoList(JSON.parse(photos));
      if (list.length) return list;
    } catch {
      // Damaged photos JSON falls back to the old single-photo columns.
    }
  }
  return photosFromLegacyFields(photoPath, imageUrl);
}

/** Keep the old single-photo fields synced with the cover (first) photo. */
export function photoCoverFields(photos: string[]): {
  photoPath: string | null;
  imageUrl: string | null;
} {
  const cover = photos[0] ?? null;
  if (!cover) return { photoPath: null, imageUrl: null };
  return isUploadedPhotoUrl(cover)
    ? { photoPath: cover, imageUrl: null }
    : { photoPath: null, imageUrl: cover };
}
