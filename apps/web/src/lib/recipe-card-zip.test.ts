import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createStoreZip } from "./recipe-card-zip";
import { crc32 } from "./recipe-card-payload";

function readUint16(bytes: Uint8Array, offset: number): number {
  return bytes[offset]! | (bytes[offset + 1]! << 8);
}

function readUint32(bytes: Uint8Array, offset: number): number {
  return (
    (bytes[offset]! |
      (bytes[offset + 1]! << 8) |
      (bytes[offset + 2]! << 16) |
      (bytes[offset + 3]! << 24)) >>>
    0
  );
}

describe("recipe-card store-only ZIP", () => {
  it("writes local, central and end records with names, data and CRCs", () => {
    const encoder = new TextEncoder();
    const first = encoder.encode("first png bytes");
    const second = encoder.encode("second png bytes, a little longer");
    const zip = createStoreZip([
      { name: "cake-card-1-of-2.png", data: first },
      { name: "cake-card-2-of-2.png", data: second },
    ]);

    assert.equal(readUint32(zip, 0), 0x04034b50);
    const firstNameLen = readUint16(zip, 26);
    const firstDataLen = readUint32(zip, 18);
    assert.equal(readUint16(zip, 8), 0, "method 0 (stored)");
    assert.equal(readUint32(zip, 14), crc32(first));
    assert.equal(firstDataLen, first.length);
    assert.equal(
      new TextDecoder().decode(zip.subarray(30, 30 + firstNameLen)),
      "cake-card-1-of-2.png"
    );
    assert.deepEqual(zip.slice(30 + firstNameLen, 30 + firstNameLen + firstDataLen), first);

    const secondHeader = 30 + firstNameLen + first.length;
    assert.equal(readUint32(zip, secondHeader), 0x04034b50);
    const secondNameLen = readUint16(zip, secondHeader + 26);
    const secondDataLen = readUint32(zip, secondHeader + 18);
    assert.equal(readUint32(zip, secondHeader + 14), crc32(second));
    assert.equal(secondDataLen, second.length);
    assert.equal(
      new TextDecoder().decode(zip.subarray(secondHeader + 30, secondHeader + 30 + secondNameLen)),
      "cake-card-2-of-2.png"
    );
    assert.deepEqual(
      zip.slice(
        secondHeader + 30 + secondNameLen,
        secondHeader + 30 + secondNameLen + secondDataLen
      ),
      second
    );

    const centralStart = secondHeader + 30 + secondNameLen + second.length;
    assert.equal(readUint32(zip, centralStart), 0x02014b50);
    assert.equal(readUint16(zip, centralStart + 28), "cake-card-1-of-2.png".length);
    const centralSecond = centralStart + 46 + "cake-card-1-of-2.png".length;
    assert.equal(readUint32(zip, centralSecond), 0x02014b50);
    assert.equal(readUint32(zip, centralSecond + 42), secondHeader);

    const eocd = centralSecond + 46 + "cake-card-2-of-2.png".length;
    assert.equal(readUint32(zip, eocd), 0x06054b50);
    assert.equal(readUint16(zip, eocd + 8), 2);
    assert.equal(readUint16(zip, eocd + 10), 2);
    assert.equal(readUint32(zip, eocd + 16), centralStart);
    assert.equal(zip.length, eocd + 22);
  });
});
