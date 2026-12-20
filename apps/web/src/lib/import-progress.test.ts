import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  scheduleSlowImportHint,
  SLOW_IMPORT_HINT_DELAY_MS,
  SLOW_IMPORT_HINT_MESSAGE,
} from "./import-progress";

describe("slow URL import hint", () => {
  it("shows the browser-fetch message after the delay", async () => {
    const messages: string[] = [];
    const cancel = scheduleSlowImportHint((message) => messages.push(message), 5);
    await new Promise((resolve) => setTimeout(resolve, 25));
    cancel();
    assert.deepEqual(messages, [SLOW_IMPORT_HINT_MESSAGE]);
    assert.equal(
      SLOW_IMPORT_HINT_MESSAGE,
      "This site is blocked; trying a browser fetch, this can take a few seconds"
    );
    assert.equal(SLOW_IMPORT_HINT_DELAY_MS, 3000);
  });

  it("clears the hint without firing once the fetch finishes or fails", async () => {
    let fired = false;
    const cancel = scheduleSlowImportHint(() => {
      fired = true;
    }, 5);
    cancel();
    await new Promise((resolve) => setTimeout(resolve, 25));
    assert.equal(fired, false);
  });
});
