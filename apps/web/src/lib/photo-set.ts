import { isUploadedPhotoUrl } from "@ladlelink/types";
import { photoReadUrl } from "./photo-proxy";

const WORDPRESS_SUFFIX = /-(?:\d+x\d+|scaled|rotated)(?=\.[a-zA-Z0-9]+$)/i;

/** Normalise a remote image address: ignore scheme, query/hash and WordPress size/rotation suffixes. */
export function normaliseRemotePhotoUrl(url: string): string | null {
  const trimmed = url.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    let path = parsed.pathname;
    for (;;) {
      const next = path.replace(WORDPRESS_SUFFIX, "");
      if (next === path) break;
      path = next;
    }
    return `${parsed.host.toLowerCase()}${path}`;
  } catch {
    return null;
  }
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes as BufferSource);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Read a same-origin stored photo's bytes for content hashing; null when unavailable. */
export async function readPhotoBytes(url: string): Promise<Uint8Array | null> {
  if (typeof fetch !== "function") return null;
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    return new Uint8Array(await res.arrayBuffer());
  } catch {
    return null;
  }
}

export async function photoDedupeKey(
  url: string,
  readBytes: (url: string) => Promise<Uint8Array | null> = readPhotoBytes
): Promise<string> {
  if (isUploadedPhotoUrl(url)) {
    try {
      const bytes = await readBytes(url);
      if (bytes?.length) return `sha256:${await sha256Hex(bytes)}`;
    } catch {
      // No bytes available: an exact path still dedupes against itself.
    }
    return `local:${url}`;
  }
  return `remote:${normaliseRemotePhotoUrl(url) ?? url.trim()}`;
}

export type PhotoSignatureReader = (url: string) => Promise<string | null>;

const HASH_W = 9;
const HASH_H = 8;
const PERCEPTUAL_LOAD_TIMEOUT_MS = 1500;
const PERCEPTUAL_OVERALL_TIMEOUT_MS = 3000;
const D_HASH_MAX_DISTANCE = 8;
const MAX_AVERAGE_COLOR_DELTA = 32;
const HEX_SIGNATURES = /^[0-9a-f]{16}$/;
const COLOR_SIGNATURES = /^([0-9a-f]{16}):([0-9a-f]{6})$/;

/**
 * Small greyscale dHash of an image loaded through a canvas. Survives re-encoding
 * and resizing; null when the image cannot be read (no canvas, CORS, timeout).
 */
export async function photoContentSignature(
  url: string,
  timeoutMs = PERCEPTUAL_LOAD_TIMEOUT_MS
): Promise<string | null> {
  if (typeof document === "undefined" || typeof Image === "undefined") return null;
  const img = await new Promise<HTMLImageElement | null>((resolve) => {
    const image = new Image();
    const src = photoReadUrl(url);
    if (/^https?:\/\//i.test(src)) image.crossOrigin = "anonymous";
    let settled = false;
    const finish = (value: HTMLImageElement | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    image.onload = () => finish(image.naturalWidth || image.width ? image : null);
    image.onerror = () => finish(null);
    image.src = src;
  });
  if (!img) return null;
  try {
    const canvas = document.createElement("canvas");
    canvas.width = HASH_W;
    canvas.height = HASH_H;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(img, 0, 0, HASH_W, HASH_H);
    const { data } = ctx.getImageData(0, 0, HASH_W, HASH_H);
    const grey: number[] = [];
    let redSum = 0;
    let greenSum = 0;
    let blueSum = 0;
    for (let i = 0; i < data.length; i += 4) {
      const red = data[i] ?? 0;
      const green = data[i + 1] ?? 0;
      const blue = data[i + 2] ?? 0;
      redSum += red;
      greenSum += green;
      blueSum += blue;
      grey.push(0.299 * red + 0.587 * green + 0.114 * blue);
    }
    let bits = "";
    for (let y = 0; y < HASH_H; y++) {
      for (let x = 0; x < HASH_W - 1; x++) {
        bits += (grey[y * HASH_W + x] ?? 0) > (grey[y * HASH_W + x + 1] ?? 0) ? "1" : "0";
      }
    }
    let hex = "";
    for (let i = 0; i < 16; i++) {
      hex += parseInt(bits.slice(i * 4, i * 4 + 4), 2).toString(16);
    }
    const count = grey.length || 1;
    const color = [redSum, greenSum, blueSum]
      .map((sum) =>
        Math.round(sum / count)
          .toString(16)
          .padStart(2, "0")
      )
      .join("");
    return `${hex}:${color}`;
  } catch {
    return null; // Tainted canvas or decode failure: fall back to URL comparison.
  }
}

function hammingDistance(a: string, b: string): number {
  let distance = 0;
  for (let i = 0; i < 16; i++) {
    let x = parseInt(a[i]!, 16) ^ parseInt(b[i]!, 16);
    while (x) {
      distance += x & 1;
      x >>= 1;
    }
  }
  return distance;
}

function colorDelta(a: string, b: string): number {
  let max = 0;
  for (let i = 0; i < 6; i += 2) {
    const diff = Math.abs(parseInt(a.slice(i, i + 2), 16) - parseInt(b.slice(i, i + 2), 16));
    if (diff > max) max = diff;
  }
  return max;
}

/** True only for clearly the same picture: equal tokens, or close dHash and average colour. */
export function signaturesMatch(a: string, b: string): boolean {
  if (a === b) return true;
  if (HEX_SIGNATURES.test(a) && HEX_SIGNATURES.test(b)) {
    return hammingDistance(a, b) <= D_HASH_MAX_DISTANCE;
  }
  const colorA = COLOR_SIGNATURES.exec(a);
  const colorB = COLOR_SIGNATURES.exec(b);
  if (!colorA || !colorB) return false;
  return (
    hammingDistance(colorA[1]!, colorB[1]!) <= D_HASH_MAX_DISTANCE &&
    colorDelta(colorA[2]!, colorB[2]!) <= MAX_AVERAGE_COLOR_DELTA
  );
}

function withOverallTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve(fallback);
    }, ms);
    const settle = (value: T) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    promise.then(settle, () => settle(fallback));
  });
}

export interface MergedPhotos {
  photos: string[];
  /** Incoming photos that were new and appended (not duplicates). */
  added: string[];
}

/**
 * Keep existing photos first, append new incoming photos and drop duplicates.
 * Remote URLs compare by normalised address; local uploads by SHA-256; and every
 * readable image also compares by perceptual content so a local copy of a site
 * photo is not added again. Unreadable images fall back to URL/digest keys.
 */
export async function mergePhotoLists(
  existing: string[],
  incoming: string[],
  readBytes: (url: string) => Promise<Uint8Array | null> = readPhotoBytes,
  readSignature: PhotoSignatureReader = photoContentSignature
): Promise<MergedPhotos> {
  const existingUrls = existing.map((url) => url.trim()).filter(Boolean);
  const incomingUrls = incoming.map((url) => url.trim()).filter(Boolean);
  const all = [...existingUrls, ...incomingUrls];
  const [keys, signatures] = await Promise.all([
    Promise.all(all.map((url) => photoDedupeKey(url, readBytes))),
    withOverallTimeout(
      Promise.all(
        all.map((url) =>
          Promise.resolve()
            .then(() => readSignature(url))
            .catch(() => null)
        )
      ),
      PERCEPTUAL_OVERALL_TIMEOUT_MS,
      all.map(() => null)
    ),
  ]);
  const photos: string[] = [];
  const added: string[] = [];
  const seenKeys = new Set<string>();
  const seenSignatures: string[] = [];
  const consider = (index: number, isIncoming: boolean) => {
    const url = all[index]!;
    const key = keys[index]!;
    const signature = signatures[index] ?? null;
    if (seenKeys.has(key)) return;
    if (signature && seenSignatures.some((kept) => signaturesMatch(kept, signature))) return;
    seenKeys.add(key);
    if (signature) seenSignatures.push(signature);
    photos.push(url);
    if (isIncoming) added.push(url);
  };
  existingUrls.forEach((_, index) => consider(index, false));
  incomingUrls.forEach((_, index) => consider(existingUrls.length + index, true));
  return { photos, added };
}
