import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { PHOTO_PROXY_PATH, isRemotePhotoUrl, photoReadUrl } from "./photo-proxy";

describe("photo read addresses", () => {
  it("routes remote photos through the same-origin proxy in the full app", () => {
    const remote = "https://example.com/wp-content/uploads/cake-scaled.jpg?v=2";
    assert.equal(isRemotePhotoUrl(remote), true);
    assert.equal(
      photoReadUrl(remote, false),
      `${PHOTO_PROXY_PATH}?url=${encodeURIComponent(remote)}`
    );
    assert.equal(
      photoReadUrl("  https://pinchofyum.com/tachyon/cookies.jpg  ", false),
      `${PHOTO_PROXY_PATH}?url=${encodeURIComponent("https://pinchofyum.com/tachyon/cookies.jpg")}`
    );
  });

  it("leaves local photos alone and skips the proxy in the demo build", () => {
    assert.equal(photoReadUrl("/api/photos/local.jpg", false), "/api/photos/local.jpg");
    assert.equal(
      photoReadUrl("https://example.com/cover.jpg", true),
      "https://example.com/cover.jpg"
    );
    assert.equal(photoReadUrl("/api/photos/local.jpg", true), "/api/photos/local.jpg");
    assert.equal(isRemotePhotoUrl("data:image/png;base64,AAAA"), false);
  });
});
