import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  mergePhotoLists,
  normaliseRemotePhotoUrl,
  photoDedupeKey,
  sha256Hex,
  signaturesMatch,
} from "./photo-set";
import { PHOTO_PROXY_PATH } from "./photo-proxy";

describe("photo URL normalisation and dedupe", () => {
  it("ignores scheme, query strings, fragments and WordPress size suffixes", () => {
    const base = normaliseRemotePhotoUrl(
      "https://Example.com/wp-content/uploads/2026/12/cake-1024x683.jpg"
    );
    assert.equal(base, "example.com/wp-content/uploads/2026/12/cake.jpg");
    assert.equal(
      normaliseRemotePhotoUrl(
        "http://example.com/wp-content/uploads/2026/12/cake-300x200.jpg?ver=2#top"
      ),
      base
    );
    assert.equal(
      normaliseRemotePhotoUrl("https://example.com/wp-content/uploads/2026/12/cake.jpg?download=1"),
      base
    );
    // A hyphenated name that is not a size suffix stays intact.
    assert.equal(
      normaliseRemotePhotoUrl("https://example.com/images/my-cake-photo.jpg"),
      "example.com/images/my-cake-photo.jpg"
    );
    assert.equal(normaliseRemotePhotoUrl("/api/photos/local.jpg"), null);
  });

  it("strips WordPress -scaled, -rotated and combined suffixes", () => {
    const base = "example.com/wp-content/uploads/2026/12/cake.jpg";
    for (const name of [
      "cake-scaled.jpg",
      "cake-rotated.jpg",
      "cake-scaled-500x500.jpg",
      "cake-500x500-scaled.jpg",
      "cake-1024x683-scaled.jpg",
      "cake-SCALED.jpg",
    ]) {
      assert.equal(
        normaliseRemotePhotoUrl(`https://example.com/wp-content/uploads/2026/12/${name}?v=3`),
        base,
        name
      );
    }
  });

  it("hashes local photo contents with SHA-256", async () => {
    const bytes = new TextEncoder().encode("same image bytes");
    const hash = await sha256Hex(bytes);
    assert.match(hash, /^[0-9a-f]{64}$/);
    const key = await photoDedupeKey("/api/photos/one.jpg", async () => bytes);
    assert.equal(key, `sha256:${hash}`);
    const fallback = await photoDedupeKey("/api/photos/missing.jpg", async () => null);
    assert.equal(fallback, "local:/api/photos/missing.jpg");
  });

  it("keeps existing photos first, adds new ones and drops URL/hash duplicates", async () => {
    const existing = ["https://example.com/uploads/cake.jpg", "/api/photos/local-one.jpg"];
    const incoming = [
      "http://EXAMPLE.com/uploads/cake-300x200.jpg?w=300",
      "https://example.com/uploads/new.jpg",
      "/api/photos/local-one-copy.jpg",
      "/api/photos/local-two.jpg",
    ];
    const bytesByUrl: Record<string, Uint8Array> = {
      "/api/photos/local-one.jpg": new Uint8Array([1, 2, 3]),
      "/api/photos/local-one-copy.jpg": new Uint8Array([1, 2, 3]),
      "/api/photos/local-two.jpg": new Uint8Array([4, 5, 6]),
    };
    const merged = await mergePhotoLists(
      existing,
      incoming,
      async (url) => bytesByUrl[url] ?? null
    );
    assert.deepEqual(merged.photos, [
      "https://example.com/uploads/cake.jpg",
      "/api/photos/local-one.jpg",
      "https://example.com/uploads/new.jpg",
      // The identical-content copy of local-one was dropped.
      "/api/photos/local-two.jpg",
    ]);
    assert.deepEqual(merged.added, [
      "https://example.com/uploads/new.jpg",
      "/api/photos/local-two.jpg",
    ]);
  });

  it("compares image content so a local copy of a site photo is not added again", async () => {
    const signatures: Record<string, string | null> = {
      "/api/photos/local-cover.jpg": "a1b2c3d4e5f60718",
      "https://example.com/uploads/cover-scaled.jpg": "a1b2c3d4e5f60718",
      "https://example.com/uploads/other-crop.jpg": "ffeeddccbbaa9988",
      "https://example.com/uploads/unreadable.jpg": null,
    };
    const merged = await mergePhotoLists(
      ["/api/photos/local-cover.jpg"],
      [
        "https://example.com/uploads/cover-scaled.jpg",
        "https://example.com/uploads/other-crop.jpg",
        "https://example.com/uploads/unreadable.jpg",
      ],
      async () => null,
      async (url) => signatures[url] ?? null
    );
    assert.deepEqual(merged.photos, [
      "/api/photos/local-cover.jpg",
      "https://example.com/uploads/other-crop.jpg",
      "https://example.com/uploads/unreadable.jpg",
    ]);
    assert.deepEqual(merged.added, [
      "https://example.com/uploads/other-crop.jpg",
      "https://example.com/uploads/unreadable.jpg",
    ]);
  });

  it("matches dHashes only within the tolerance and rejects different colours", () => {
    assert.equal(signaturesMatch("0000000000000000", "0000000000000000"), true);
    assert.equal(signaturesMatch("0000000000000000", "00000000000000ff"), true);
    assert.equal(signaturesMatch("0000000000000000", "ffffffffffffffff"), false);
    assert.equal(signaturesMatch("token-a", "token-b"), false);
    assert.equal(signaturesMatch("0123456789abcdef:e62828", "0123456789abcdef:e62829"), true);
    assert.equal(signaturesMatch("0123456789abcdef:e62828", "0123456789abcdef:28be3c"), false);
  });
});

interface FakePattern {
  light: boolean;
  color: [number, number, number];
}

async function withFakePhotoImages(
  patterns: Record<string, FakePattern>,
  failing: Set<string>,
  run: (requested: string[]) => Promise<void>
): Promise<void> {
  const requested: string[] = [];
  let drawn: { pattern: FakePattern } | null = null;
  const ctx = {
    drawImage(img: { pattern: FakePattern }) {
      drawn = img;
    },
    getImageData() {
      const pattern = drawn?.pattern;
      if (!pattern) throw new Error("No image drawn");
      const data = new Uint8ClampedArray(9 * 8 * 4);
      for (let y = 0; y < 8; y++) {
        for (let x = 0; x < 9; x++) {
          const index = (y * 9 + x) * 4;
          const bright = pattern.light === (x % 2 === 0);
          data[index] = bright ? pattern.color[0] : 0;
          data[index + 1] = bright ? pattern.color[1] : 0;
          data[index + 2] = bright ? pattern.color[2] : 0;
          data[index + 3] = 255;
        }
      }
      return { data };
    },
  };
  const fakeDoc = {
    createElement: () => ({ width: 0, height: 0, getContext: () => ctx }),
  };
  class FakeImage {
    crossOrigin = "";
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    naturalWidth = 800;
    naturalHeight = 600;
    width = 800;
    height = 600;
    pattern: FakePattern | null = null;
    set src(value: string) {
      requested.push(value);
      const prefix = `${PHOTO_PROXY_PATH}?url=`;
      const original = value.startsWith(prefix)
        ? decodeURIComponent(value.slice(prefix.length))
        : value;
      const pattern = failing.has(original) ? undefined : patterns[original];
      queueMicrotask(() => {
        if (!pattern) this.onerror?.();
        else {
          this.pattern = pattern;
          this.onload?.();
        }
      });
    }
  }
  const originalDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
  const originalImage = Object.getOwnPropertyDescriptor(globalThis, "Image");
  Object.defineProperty(globalThis, "document", { value: fakeDoc, configurable: true });
  Object.defineProperty(globalThis, "Image", { value: FakeImage, configurable: true });
  try {
    await run(requested);
  } finally {
    if (originalDocument) Object.defineProperty(globalThis, "document", originalDocument);
    else delete (globalThis as { document?: unknown }).document;
    if (originalImage) Object.defineProperty(globalThis, "Image", originalImage);
    else delete (globalThis as { Image?: unknown }).Image;
  }
}

describe("photo content comparison through the photo proxy", () => {
  const local = "/api/photos/local-cover.jpg";
  const matchingRemote = "https://example.com/uploads/site-cover-scaled.jpg";
  const differentRemote = "https://example.com/uploads/site-cover-crop.jpeg";
  const red: FakePattern = { light: true, color: [220, 30, 30] };
  const blue: FakePattern = { light: false, color: [30, 30, 220] };

  it("dedupes a remote copy of a local photo loaded via the proxy", async () => {
    await withFakePhotoImages(
      { [local]: red, [matchingRemote]: red },
      new Set(),
      async (requested) => {
        const merged = await mergePhotoLists(
          [local],
          [matchingRemote],
          async () => new Uint8Array([1, 2, 3])
        );
        assert.deepEqual(merged.photos, [local]);
        assert.deepEqual(merged.added, []);
        assert.ok(
          requested.includes(`${PHOTO_PROXY_PATH}?url=${encodeURIComponent(matchingRemote)}`),
          "the remote image was requested through the proxy"
        );
        assert.equal(requested.includes(matchingRemote), false);
      }
    );
  });

  it("still adds a clearly different remote photo", async () => {
    await withFakePhotoImages({ [local]: red, [differentRemote]: blue }, new Set(), async () => {
      const merged = await mergePhotoLists(
        [local],
        [differentRemote],
        async () => new Uint8Array([1, 2, 3])
      );
      assert.deepEqual(merged.photos, [local, differentRemote]);
      assert.deepEqual(merged.added, [differentRemote]);
    });
  });

  it("falls back to URL/hash matching when the proxy fails", async () => {
    const existingRemote = "https://example.com/uploads/cover.jpg";
    const scaledVariant = "https://example.com/uploads/cover-scaled.jpg?w=300";
    const otherRemote = "https://example.com/uploads/other.jpg";
    await withFakePhotoImages(
      { [local]: red },
      new Set([existingRemote, scaledVariant, otherRemote]),
      async (requested) => {
        const merged = await mergePhotoLists(
          [existingRemote, local],
          [scaledVariant, otherRemote],
          async (url) => (url === local ? new Uint8Array([1, 2, 3]) : new Uint8Array([4, 5, 6]))
        );
        assert.deepEqual(merged.photos, [existingRemote, local, otherRemote]);
        assert.deepEqual(merged.added, [otherRemote]);
        assert.ok(
          requested.every((src) => src.startsWith("/api/") || src.startsWith(PHOTO_PROXY_PATH))
        );
      }
    );
  });
});
