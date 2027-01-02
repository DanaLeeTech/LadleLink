import { describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { NoticeAutoDismissController } from "./notice-auto-dismiss";

function withFakeTimers(run: () => void) {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    run();
  } finally {
    mock.timers.reset();
  }
}

function notice(key: string, message: string, running: boolean, dismissed: string[]) {
  return {
    key,
    message,
    running,
    dismiss: () => dismissed.push(`${key}:${message}`),
  };
}

describe("bottom notice auto-dismiss", () => {
  it("auto-dismisses a finished notice 30 seconds after it appears", () => {
    withFakeTimers(() => {
      const dismissed: string[] = [];
      const controller = new NoticeAutoDismissController();
      controller.sync([notice("sync", "Synced (pushed 0, pulled 0).", false, dismissed)]);
      mock.timers.tick(29_999);
      assert.deepEqual(dismissed, []);
      mock.timers.tick(1);
      assert.deepEqual(dismissed, ["sync:Synced (pushed 0, pulled 0)."]);
      controller.dispose();
    });
  });

  it("keeps a running job notice and starts 30 seconds when it completes", () => {
    withFakeTimers(() => {
      const dismissed: string[] = [];
      const controller = new NoticeAutoDismissController();
      controller.sync([notice("finder", "Finding best models…", true, dismissed)]);
      mock.timers.tick(120_000);
      assert.deepEqual(dismissed, []);
      controller.sync([notice("finder", "Find best models finished.", false, dismissed)]);
      mock.timers.tick(29_999);
      assert.deepEqual(dismissed, []);
      mock.timers.tick(1);
      assert.deepEqual(dismissed, ["finder:Find best models finished."]);
      controller.dispose();
    });
  });

  it("resets the 30-second timer when a settled notice message changes", () => {
    withFakeTimers(() => {
      const dismissed: string[] = [];
      const controller = new NoticeAutoDismissController();
      controller.sync([notice("sync", "Syncing…", true, dismissed)]);
      controller.sync([notice("sync", "Synced (pushed 0, pulled 0).", false, dismissed)]);
      mock.timers.tick(20_000);
      controller.sync([notice("sync", "Sync failed: offline.", false, dismissed)]);
      mock.timers.tick(10_000);
      assert.deepEqual(dismissed, []);
      mock.timers.tick(19_999);
      assert.deepEqual(dismissed, []);
      mock.timers.tick(1);
      assert.deepEqual(dismissed, ["sync:Sync failed: offline."]);
      controller.dispose();
    });
  });

  it("cancels the timer on manual dismissal and on unmount", () => {
    withFakeTimers(() => {
      const dismissed: string[] = [];
      const controller = new NoticeAutoDismissController();
      controller.sync([notice("finder", "Find best models finished.", false, dismissed)]);
      mock.timers.tick(10_000);
      controller.clear("finder");
      mock.timers.tick(40_000);
      assert.deepEqual(dismissed, []);

      controller.sync([notice("finder", "Find best models finished.", false, dismissed)]);
      mock.timers.tick(20_000);
      controller.dispose();
      mock.timers.tick(40_000);
      assert.deepEqual(dismissed, []);
    });
  });
});
