import { isDemoMode } from "../data/demo";

export const PHOTO_PROXY_PATH = "/api/photo-proxy";

export function isRemotePhotoUrl(url: string): boolean {
  return /^https?:\/\//i.test(url.trim());
}

/**
 * Address the browser reads a photo from. In the full app remote images go
 * through our same-origin proxy so canvases stay readable; the demo has no
 * server and keeps the direct address with its existing CORS fallbacks.
 */
export function photoReadUrl(url: string, demo: boolean = isDemoMode()): string {
  const trimmed = url.trim();
  if (demo || !isRemotePhotoUrl(trimmed)) return trimmed;
  return `${PHOTO_PROXY_PATH}?url=${encodeURIComponent(trimmed)}`;
}
