import { Router } from "express";
import {
  DEFAULT_MAX_IMAGE_BYTES,
  DEFAULT_TIMEOUT_MS,
  fetchImageSafely,
  isImageContentType,
  UnsafeUrlError,
} from "@ladlelink/url-guard";

export const PHOTO_PROXY_MAX_BYTES = DEFAULT_MAX_IMAGE_BYTES;
const PHOTO_PROXY_TIMEOUT_MS = DEFAULT_TIMEOUT_MS;

export interface PhotoProxyFetchResult {
  image: Uint8Array;
  contentType: string;
}

export type PhotoProxyFetcher = (url: string) => Promise<PhotoProxyFetchResult>;

function defaultFetcher(url: string): Promise<PhotoProxyFetchResult> {
  return fetchImageSafely(url, {
    timeoutMs: PHOTO_PROXY_TIMEOUT_MS,
    maxBytes: PHOTO_PROXY_MAX_BYTES,
  });
}

/**
 * Same-origin reader for remote recipe photos (browser canvases cannot read
 * cross-origin images without CORS headers). Rejected URLs never reach the
 * network through the URL guard; only raster images are returned.
 */
export function photoProxyRouter(fetchImage: PhotoProxyFetcher = defaultFetcher): Router {
  const router = Router();

  router.get("/", async (req, res) => {
    const url = typeof req.query.url === "string" ? req.query.url.trim() : "";
    if (!url) {
      res.status(400).json({ error: "A url query parameter is required" });
      return;
    }
    try {
      const result = await fetchImage(url);
      if (!isImageContentType(result.contentType)) {
        res.status(415).json({ error: "That address did not return an image" });
        return;
      }
      if (result.image.byteLength === 0) {
        res.status(422).json({ error: "That image was empty" });
        return;
      }
      if (result.image.byteLength > PHOTO_PROXY_MAX_BYTES) {
        res.status(413).json({ error: "That image is too large" });
        return;
      }
      res.setHeader("Content-Type", result.contentType.split(";")[0]!.trim());
      res.setHeader("Content-Length", String(result.image.byteLength));
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Cache-Control", "private, max-age=3600");
      res.status(200).send(Buffer.from(result.image));
    } catch (err) {
      if (err instanceof UnsafeUrlError) {
        res.status(400).json({ error: err.message, code: err.code });
        return;
      }
      res.status(502).json({ error: "Could not load that image" });
    }
  });

  return router;
}
