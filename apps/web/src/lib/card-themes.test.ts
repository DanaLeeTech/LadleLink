import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { RecipeCardTheme } from "@ladlelink/types";
import { fetchCardThemes, saveCardThemes } from "./card-themes";

const theme: RecipeCardTheme = {
  id: "night-1",
  name: "Night",
  colors: {
    background: "#111111",
    card: "#ffffff",
    title: "#222222",
    body: "#333333",
    section: "#444444",
  },
};

const store = new Map<string, string>();
const g = globalThis as typeof globalThis & {
  localStorage?: Storage;
};

function stubLocalStorage() {
  if (!g.localStorage) {
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => void store.set(key, value),
        removeItem: (key: string) => void store.delete(key),
      },
    });
  }
}

describe("card-themes client", () => {
  it("loads themes from the settings route with the auth token", async () => {
    stubLocalStorage();
    store.clear();
    store.set("ladlelink-auth-token", "abc123");
    const realFetch = globalThis.fetch;
    let seenUrl = "";
    let seenInit: RequestInit | undefined;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      seenUrl = String(input);
      seenInit = init;
      return new Response(JSON.stringify([theme]), { status: 200 });
    }) as typeof fetch;
    try {
      assert.deepEqual(await fetchCardThemes(), [theme]);
      assert.equal(seenUrl, "/api/settings/card-themes");
      assert.equal(seenInit?.method, undefined);
      const headers = seenInit?.headers as Headers;
      assert.equal(headers.get("Authorization"), "Bearer abc123");
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it("saves the theme list with PUT and surfaces server 400 errors", async () => {
    stubLocalStorage();
    store.clear();
    const realFetch = globalThis.fetch;
    let seenBody = "";
    let seenMethod = "";
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      seenMethod = init?.method ?? "";
      seenBody = typeof init?.body === "string" ? init.body : "";
      return new Response(JSON.stringify([theme]), { status: 200 });
    }) as typeof fetch;
    try {
      assert.deepEqual(await saveCardThemes([theme]), [theme]);
      assert.equal(seenMethod, "PUT");
      assert.equal(seenBody, JSON.stringify([theme]));
    } finally {
      globalThis.fetch = realFetch;
    }

    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ error: "Theme names must be unique." }), {
        status: 400,
        statusText: "Bad Request",
      })) as typeof fetch;
    try {
      await assert.rejects(saveCardThemes([theme]), /Theme names must be unique/);
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it("rejects a malformed theme response instead of showing it", async () => {
    stubLocalStorage();
    store.clear();
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(JSON.stringify([{ id: "bad id", name: "", colors: {} }]), {
        status: 200,
      })) as typeof fetch;
    try {
      await assert.rejects(fetchCardThemes(), /could not be read/);
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});
