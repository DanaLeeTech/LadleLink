import { isUploadedPhotoUrl, UPLOADED_PHOTO_PREFIX } from "@ladlelink/types";
import { readToken } from "../auth-context";
import { mergePhotoLists, type MergedPhotos } from "./photo-set";

/** Longest edge kept when a picked photo is shrunk before upload. */
const MAX_EDGE = 1600;
const JPEG_QUALITY = 0.85;

async function shrink(file: File): Promise<Blob> {
  if (file.type === "image/gif") return file; // canvas would drop the animation
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, MAX_EDGE / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    const ctx = canvas.getContext("2d");
    if (!ctx) return file;
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, "image/jpeg", JPEG_QUALITY)
    );
    return blob ?? file;
  } catch {
    return file; // a format this browser cannot decode goes up untouched
  }
}

/** Upload one photo and return its /api/photos/... address. */
export async function uploadPhoto(file: File): Promise<string> {
  const blob = await shrink(file);
  const headers = new Headers();
  headers.set("Content-Type", blob.type || file.type || "application/octet-stream");
  const token = readToken();
  if (token) headers.set("Authorization", `Bearer ${token}`);

  const res = await fetch("/api/photos", { method: "POST", headers, body: blob });
  if (!res.ok) {
    let message = `Upload failed (HTTP ${res.status})`;
    try {
      const data = (await res.json()) as { error?: string };
      if (data?.error) message = data.error;
    } catch {
      // Keep the status message when the body is not JSON.
    }
    throw new Error(message);
  }
  const data = (await res.json()) as { url: string };
  return data.url;
}

/** Remove a just-uploaded photo; the server refuses if any recipe still uses it. */
export async function deleteUploadedPhoto(url: string): Promise<void> {
  if (!isUploadedPhotoUrl(url) || typeof fetch !== "function") return;
  const name = url.slice(UPLOADED_PHOTO_PREFIX.length);
  if (!/^[A-Za-z0-9-]+\.(?:jpg|png|webp|gif)$/i.test(name)) return;
  const headers = new Headers();
  const token = readToken();
  if (token) headers.set("Authorization", `Bearer ${token}`);
  const res = await fetch(url, { method: "DELETE", headers });
  if (!res.ok && res.status !== 404) {
    throw new Error(`Could not remove the rejected upload (HTTP ${res.status})`);
  }
}

export interface PickedPhotoResult {
  photos: string[];
  added: boolean;
}

export interface PickedPhotoDeps {
  upload: (file: File) => Promise<string>;
  removeUpload: (url: string) => Promise<void>;
  merge: (existing: string[], incoming: string[]) => Promise<MergedPhotos>;
}

/** Upload a picked file and merge it, removing the new upload again when it is a duplicate. */
export async function addPickedPhoto(
  existing: string[],
  file: File,
  deps: Partial<PickedPhotoDeps> = {}
): Promise<PickedPhotoResult> {
  const upload = deps.upload ?? uploadPhoto;
  const removeUpload = deps.removeUpload ?? deleteUploadedPhoto;
  const merge = deps.merge ?? mergePhotoLists;
  const url = await upload(file);
  const merged = await merge(existing, [url]);
  if (merged.added.length > 0) return { photos: merged.photos, added: true };
  try {
    await removeUpload(url);
  } catch {
    // Best effort: the startup sweep clears unreferenced uploads later.
  }
  return { photos: existing, added: false };
}
