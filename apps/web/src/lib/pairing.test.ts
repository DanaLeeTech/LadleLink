import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { inflateSync } from "node:zlib";
import { PAIRING_QR_OPTIONS, renderPairingQrDataUrl } from "../components/ConnectPhoneSection";
import * as referencePairing from "./pairing-app-reference";
import {
  PAIRING_BAD_URL,
  PAIRING_QR_DAMAGED,
  PAIRING_QR_ERROR,
  buildPairingPayload,
  isLoopbackAddress,
  normaliseServerUrl,
  parsePairingPayload,
} from "./pairing";

const here = dirname(fileURLToPath(import.meta.url));
const siblingPairingPath = resolve(
  here,
  "../../../../../ladlelink-app/apps/web/src/lib/pairing.ts"
);
const referencePath = join(here, "./pairing-app-reference.ts");

let realAppPairingPromise: Promise<typeof referencePairing> | null = null;
function loadRealAppPairing(): Promise<typeof referencePairing> {
  if (!realAppPairingPromise) {
    realAppPairingPromise = existsSync(siblingPairingPath)
      ? import(pathToFileURL(siblingPairingPath).href).then(
          (module) => module as typeof referencePairing
        )
      : Promise.resolve(referencePairing);
  }
  return realAppPairingPromise;
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function decodeRgbaPng(dataUrl: string): {
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
} {
  const prefix = "data:image/png;base64,";
  assert.ok(dataUrl.startsWith(prefix), "QR data URL should be a PNG");
  const png = Buffer.from(dataUrl.slice(prefix.length), "base64");
  assert.equal(png.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
  let width = 0;
  let height = 0;
  const idat: Buffer[] = [];
  for (let offset = 8; offset < png.length;) {
    const length = png.readUInt32BE(offset);
    const type = png.subarray(offset + 4, offset + 8).toString("ascii");
    const data = png.subarray(offset + 8, offset + 8 + length);
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      assert.equal(data[8], 8, "PNG bit depth");
      assert.equal(data[9], 6, "PNG colour type RGBA");
      assert.equal(data[12], 0, "PNG interlace");
    } else if (type === "IDAT") {
      idat.push(data);
    } else if (type === "IEND") {
      break;
    }
    offset += 12 + length;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const bpp = 4;
  const stride = width * bpp;
  const rgba = new Uint8ClampedArray(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]!;
    const rowOffset = y * (stride + 1) + 1;
    for (let x = 0; x < stride; x++) {
      const value = raw[rowOffset + x]!;
      const left = x >= bpp ? rgba[y * stride + x - bpp]! : 0;
      const up = y > 0 ? rgba[(y - 1) * stride + x]! : 0;
      const upLeft = y > 0 && x >= bpp ? rgba[(y - 1) * stride + x - bpp]! : 0;
      let decoded = value;
      if (filter === 1) decoded += left;
      else if (filter === 2) decoded += up;
      else if (filter === 3) decoded += Math.floor((left + up) / 2);
      else if (filter === 4) decoded += paeth(left, up, upLeft);
      else assert.equal(filter, 0, "PNG filter type");
      rgba[y * stride + x] = decoded & 0xff;
    }
  }
  return { width, height, rgba };
}

describe("LadleLink pairing payload", () => {
  it("accepts the server URL and optional token", () => {
    assert.deepEqual(parsePairingPayload('{"ladlelink":1,"url":"http://192.168.1.20:8080"}'), {
      ok: true,
      config: { baseUrl: "http://192.168.1.20:8080", authToken: "" },
    });
    assert.deepEqual(
      parsePairingPayload(
        '{"ladlelink":1,"url":"https://recipes.example.test/","token":"secret-token"}'
      ),
      {
        ok: true,
        config: { baseUrl: "https://recipes.example.test", authToken: "secret-token" },
      }
    );
    assert.equal(
      buildPairingPayload("http://host:8080/", "abc"),
      '{"ladlelink":1,"url":"http://host:8080","token":"abc"}'
    );
    assert.equal(
      buildPairingPayload("http://host:8080"),
      '{"ladlelink":1,"url":"http://host:8080"}'
    );
  });

  it("never includes a device AI key in pairing data", () => {
    const testKey = "sk-qa-pairing-secret-key-123456";
    const payload = buildPairingPayload("http://host:8080", "token");
    assert.equal(payload.includes(testKey), false);
    const parsed = parsePairingPayload(
      JSON.stringify({ ladlelink: 1, url: "http://host:8080", aiApiKey: testKey })
    );
    assert.equal(JSON.stringify(parsed).includes(testKey), false);
  });

  it("ignores unknown fields and non-string tokens", () => {
    const result = parsePairingPayload(
      '{"ladlelink":1,"url":"http://host:8080","token":123,"apiKey":"leak","cookidooEmail":"x"}'
    );
    assert.deepEqual(result, {
      ok: true,
      config: { baseUrl: "http://host:8080", authToken: "" },
    });
  });

  it("rejects other QR codes, bad JSON and bad URLs", () => {
    assert.deepEqual(parsePairingPayload("https://example.com"), {
      ok: false,
      error: PAIRING_QR_ERROR,
    });
    assert.deepEqual(parsePairingPayload("{not json"), {
      ok: false,
      error: PAIRING_QR_DAMAGED,
    });
    assert.deepEqual(parsePairingPayload('{"ladlelink":2,"url":"http://host"}'), {
      ok: false,
      error: PAIRING_QR_ERROR,
    });
    assert.deepEqual(parsePairingPayload('{"hello":"world"}'), {
      ok: false,
      error: PAIRING_QR_ERROR,
    });
    assert.deepEqual(parsePairingPayload('{"ladlelink":1}'), {
      ok: false,
      error: PAIRING_BAD_URL,
    });
    assert.deepEqual(parsePairingPayload('{"ladlelink":1,"url":"ftp://host"}'), {
      ok: false,
      error: PAIRING_BAD_URL,
    });
    assert.deepEqual(parsePairingPayload('{"ladlelink":1,"url":"not a url"}'), {
      ok: false,
      error: PAIRING_BAD_URL,
    });
  });

  it("normalises only http(s) server addresses and spots loopback", () => {
    assert.equal(normaliseServerUrl(" http://host:8080/ "), "http://host:8080");
    assert.equal(normaliseServerUrl("javascript:alert(1)"), null);
    assert.equal(isLoopbackAddress("http://127.0.0.1:18082"), true);
    assert.equal(isLoopbackAddress("http://localhost:8080"), true);
    assert.equal(isLoopbackAddress("http://192.168.1.20:8080"), false);
  });
});

describe("LadleLink phone pairing compatibility with the app", () => {
  it("keeps the committed app parser fixture unchanged and matches the sibling source when present", () => {
    const fixture = readFileSync(referencePath, "utf8");
    assert.equal(readFileSync(join(here, "./pairing.ts"), "utf8"), fixture);
    if (!existsSync(siblingPairingPath)) return;
    assert.equal(readFileSync(siblingPairingPath, "utf8"), fixture);
  });

  it("matches the app's buildPairingPayload byte for byte and adds no extra fields", async () => {
    const appPairing = await loadRealAppPairing();
    const cases: Array<[string, string]> = [
      ["http://192.168.1.20:8080/", ""],
      ["http://192.168.1.20:8080/", "fake-password-token"],
      ["https://recipes.example.test/sub/path/", "another-fake-token"],
    ];
    for (const [url, token] of cases) {
      const payload = buildPairingPayload(url, token);
      assert.equal(payload, appPairing.buildPairingPayload(url, token));
      const parsed = JSON.parse(payload) as Record<string, unknown>;
      assert.deepEqual(
        Object.keys(parsed),
        token ? ["ladlelink", "url", "token"] : ["ladlelink", "url"]
      );
      assert.equal(parsed.ladlelink, 1);
      assert.equal(parsed.url, url.replace(/\/+$/, ""));
      if (token) assert.equal(parsed.token, token);
      assert.equal(payload.includes("sk-qa"), false);
      assert.equal("aiApiKey" in parsed, false);
      assert.equal("apiKey" in parsed, false);
    }
  });

  it("renders open and password QR images that jsQR decodes and the app parser accepts", async () => {
    const appPairing = await loadRealAppPairing();
    const { default: jsQR } = await import("jsqr");
    const cases: Array<[string, string]> = [
      ["http://192.168.1.20:8080", ""],
      ["https://recipes.example.test/sub/path", "fake-password-token-1234"],
    ];
    assert.equal(PAIRING_QR_OPTIONS.color.dark.toLowerCase(), "#000000");
    assert.equal(PAIRING_QR_OPTIONS.color.light.toLowerCase(), "#ffffff");
    assert.ok(PAIRING_QR_OPTIONS.margin >= 4);

    for (const [url, token] of cases) {
      const payload = buildPairingPayload(url, token);
      const dataUrl = await renderPairingQrDataUrl(payload);
      const image = decodeRgbaPng(dataUrl);
      assert.ok(image.width >= 200 && image.height >= 200);
      const corner = image.rgba.slice(0, 4);
      assert.deepEqual(Array.from(corner), [255, 255, 255, 255], "quiet zone starts white");
      const decoded = jsQR(image.rgba, image.width, image.height, {
        inversionAttempts: "attemptBoth",
      });
      assert.ok(decoded, "jsQR should decode the rendered pairing QR image");
      assert.equal(decoded.data, payload);
      const appParsed = appPairing.parsePairingPayload(decoded.data);
      const mainParsed = parsePairingPayload(decoded.data);
      assert.deepEqual(appParsed, mainParsed);
      assert.deepEqual(appParsed, {
        ok: true,
        config: { baseUrl: url, authToken: token },
      });
    }
  });
});
