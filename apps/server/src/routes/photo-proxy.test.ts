import { describe, it } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import type { Server } from "node:http";
import { UnsafeUrlError } from "@ladlelink/url-guard";
import { PHOTO_PROXY_MAX_BYTES, photoProxyRouter, type PhotoProxyFetcher } from "./photo-proxy.js";

const PNG_BYTES = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

async function withProxy(
  fetcher: PhotoProxyFetcher | undefined,
  run: (baseUrl: string) => Promise<void>
): Promise<void> {
  const app = express();
  app.use("/api/photo-proxy", fetcher ? photoProxyRouter(fetcher) : photoProxyRouter());
  const server: Server = await new Promise((resolve) => {
    const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No test server address");
  try {
    await run(`http://127.0.0.1:${address.port}`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

function proxyUrl(baseUrl: string, target: string): string {
  return `${baseUrl}/api/photo-proxy?url=${encodeURIComponent(target)}`;
}

describe("photo proxy route", () => {
  it("returns an allowed image with safe headers", async () => {
    let requested = "";
    const fetcher: PhotoProxyFetcher = async (url) => {
      requested = url;
      return { image: PNG_BYTES, contentType: "image/png" };
    };
    await withProxy(fetcher, async (baseUrl) => {
      const res = await fetch(
        proxyUrl(baseUrl, "https://example.com/wp-content/uploads/cake-scaled.jpg")
      );
      assert.equal(res.status, 200);
      assert.equal(res.headers.get("content-type"), "image/png");
      assert.equal(res.headers.get("x-content-type-options"), "nosniff");
      assert.deepEqual(new Uint8Array(await res.arrayBuffer()), PNG_BYTES);
    });
    assert.equal(requested, "https://example.com/wp-content/uploads/cake-scaled.jpg");
  });

  it("rejects private, loopback and metadata addresses before any network request", async () => {
    await withProxy(undefined, async (baseUrl) => {
      for (const target of [
        "http://127.0.0.1/admin.png",
        "http://10.0.0.5/secret.png",
        "http://192.168.1.1/router.png",
        "http://169.254.169.254/latest/meta-data/",
        "http://[::1]/local.png",
      ]) {
        const res = await fetch(proxyUrl(baseUrl, target));
        assert.equal(res.status, 400, target);
        const body = (await res.json()) as { code?: string };
        assert.equal(body.code, "blocked-address", target);
      }
    });
  });

  it("rejects non-image content types and never forwards the body", async () => {
    const html = "<!doctype html><script>alert(1)</script>";
    const fetcher: PhotoProxyFetcher = async () => ({
      image: new TextEncoder().encode(html),
      contentType: "text/html; charset=utf-8",
    });
    await withProxy(fetcher, async (baseUrl) => {
      const res = await fetch(proxyUrl(baseUrl, "https://example.com/page"));
      assert.equal(res.status, 415);
      const text = await res.text();
      assert.doesNotMatch(text, /<script>/);
    });
    const throwing: PhotoProxyFetcher = async () => {
      throw new UnsafeUrlError("unexpected-content-type", "That address did not return an image");
    };
    await withProxy(throwing, async (baseUrl) => {
      const res = await fetch(proxyUrl(baseUrl, "https://example.com/page"));
      assert.equal(res.status, 400);
    });
  });

  it("rejects images over the size cap", async () => {
    const huge = new Uint8Array(PHOTO_PROXY_MAX_BYTES + 1);
    const fetcher: PhotoProxyFetcher = async () => ({
      image: huge,
      contentType: "image/jpeg",
    });
    await withProxy(fetcher, async (baseUrl) => {
      const res = await fetch(proxyUrl(baseUrl, "https://example.com/huge.jpg"));
      assert.equal(res.status, 413);
    });
    const guardRejected: PhotoProxyFetcher = async () => {
      throw new UnsafeUrlError("response-too-large", "The response is larger than the cap");
    };
    await withProxy(guardRejected, async (baseUrl) => {
      const res = await fetch(proxyUrl(baseUrl, "https://example.com/huge.jpg"));
      assert.equal(res.status, 400);
    });
  });

  it("rejects bad schemes, a missing url and an empty image", async () => {
    await withProxy(undefined, async (baseUrl) => {
      for (const target of [
        "file:///etc/passwd",
        "ftp://example.com/a.png",
        "javascript:alert(1)",
      ]) {
        const res = await fetch(proxyUrl(baseUrl, target));
        assert.equal(res.status, 400, target);
        const body = (await res.json()) as { code?: string };
        assert.equal(body.code, "unsupported-scheme", target);
      }
      const missing = await fetch(`${baseUrl}/api/photo-proxy`);
      assert.equal(missing.status, 400);
    });
    const empty: PhotoProxyFetcher = async () => ({
      image: new Uint8Array(0),
      contentType: "image/png",
    });
    await withProxy(empty, async (baseUrl) => {
      const res = await fetch(proxyUrl(baseUrl, "https://example.com/empty.png"));
      assert.equal(res.status, 422);
    });
  });
});
