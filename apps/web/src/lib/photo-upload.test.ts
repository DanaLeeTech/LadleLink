import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { addPickedPhoto, deleteUploadedPhoto } from "./photo-upload";

const store = new Map<string, string>();
const g = globalThis as typeof globalThis & { localStorage?: Storage };

function stubLocalStorage() {
  if (!g.localStorage) {
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => void store.set(k, v),
        removeItem: (k: string) => void store.delete(k),
      },
    });
  }
}

describe("picked photo uploads", () => {
  it("removes only the new upload when it duplicates an existing photo", async () => {
    const removed: string[] = [];
    const mergedArgs: Array<[string[], string[]]> = [];
    const existing = ["/api/photos/keep.jpg"];
    const newUpload = "/api/photos/new-duplicate.jpg";
    const result = await addPickedPhoto(existing, {} as File, {
      upload: async () => newUpload,
      merge: async (photos, incoming) => {
        mergedArgs.push([photos, incoming]);
        return { photos, added: [] };
      },
      removeUpload: async (url) => {
        removed.push(url);
      },
    });
    assert.deepEqual(result, { photos: existing, added: false });
    assert.deepEqual(removed, [newUpload]);
    assert.deepEqual(mergedArgs, [[existing, [newUpload]]]);
  });

  it("keeps a new upload and does not remove anything when it is not a duplicate", async () => {
    let removed = 0;
    const newUpload = "/api/photos/new-photo.jpg";
    const result = await addPickedPhoto(["/api/photos/keep.jpg"], {} as File, {
      upload: async () => newUpload,
      merge: async (photos, incoming) => ({ photos: [...photos, ...incoming], added: incoming }),
      removeUpload: async () => {
        removed++;
      },
    });
    assert.deepEqual(result, {
      photos: ["/api/photos/keep.jpg", newUpload],
      added: true,
    });
    assert.equal(removed, 0);
  });

  it("still reports a duplicate when removing the new upload fails", async () => {
    const result = await addPickedPhoto(["/api/photos/keep.jpg"], {} as File, {
      upload: async () => "/api/photos/new.jpg",
      merge: async (photos) => ({ photos, added: [] }),
      removeUpload: async () => {
        throw new Error("network down");
      },
    });
    assert.deepEqual(result, { photos: ["/api/photos/keep.jpg"], added: false });
  });
});

describe("uploaded photo deletion request", () => {
  it("sends DELETE to the uploaded photo address with the auth token", async () => {
    stubLocalStorage();
    store.clear();
    store.set("ladlelink-auth-token", "secret-token");
    const realFetch = globalThis.fetch;
    const calls: Array<{ url: string; method: string; auth: string | null }> = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({
        url: String(input),
        method: init?.method ?? "GET",
        auth: (init?.headers as Headers).get("Authorization"),
      });
      return new Response(null, { status: 204 });
    }) as typeof fetch;
    try {
      await deleteUploadedPhoto("/api/photos/rejected.jpg");
      await deleteUploadedPhoto("https://example.com/not-local.jpg");
      assert.deepEqual(calls, [
        {
          url: "/api/photos/rejected.jpg",
          method: "DELETE",
          auth: "Bearer secret-token",
        },
      ]);
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it("ignores an already-missing upload but reports a refused deletion", async () => {
    stubLocalStorage();
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async () => new Response(null, { status: 404 })) as typeof fetch;
    try {
      await deleteUploadedPhoto("/api/photos/already-gone.jpg");
    } finally {
      globalThis.fetch = realFetch;
    }
    globalThis.fetch = (async () => new Response(null, { status: 409 })) as typeof fetch;
    try {
      await assert.rejects(deleteUploadedPhoto("/api/photos/still-used.jpg"));
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});
