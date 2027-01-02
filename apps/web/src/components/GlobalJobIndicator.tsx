import { useEffect, useRef, type RefObject } from "react";
import { jobNotices } from "../lib/jobs";
import { useJobsState, useJobsStore } from "../lib/jobs-context";
import { SERVER_RECONNECT_MESSAGE } from "../lib/job-reconnect";
import { computeJobNoticeLayout } from "../lib/job-notice-layout";
import { NoticeAutoDismissController } from "../lib/notice-auto-dismiss";

/** Bottom-docked bars the notice must stack above (main app and merged app builds). */
const JOB_NOTICE_BAR_SELECTOR =
  ".cooking-nav, .editor-save-bar, .tm-action-bar, .ad-banner-slot, [data-job-bottom-bar]";

function clearNoticeSpace(root: HTMLElement) {
  root.style.removeProperty("--job-notice-space");
  root.style.removeProperty("--job-notice-lift");
}

function useJobNoticeSpace(
  containerRef: RefObject<HTMLDivElement | null>,
  active: boolean,
  signature: string
) {
  useEffect(() => {
    const container = containerRef.current;
    const root = document.documentElement;
    if (!active || !container) {
      clearNoticeSpace(root);
      return;
    }
    const element = container;

    let lift = 0;
    let space = 0;
    let frame = 0;

    // The probe mirrors env(safe-area-inset-bottom) so ResizeObserver fires when it changes.
    const probe = document.createElement("div");
    probe.className = "job-notice-safe-probe";
    probe.setAttribute("aria-hidden", "true");
    document.body.appendChild(probe);

    function measure() {
      if (!element.isConnected) return;
      // computed bottom = base + current lift + safe-area inset.
      const baseBottom = Math.max(0, (parseFloat(getComputedStyle(element).bottom) || 0) - lift);
      const noticeHeight = element.getBoundingClientRect().height;
      if (noticeHeight <= 0) {
        clearNoticeSpace(root);
        return;
      }
      const viewportHeight = window.innerHeight;
      const bars: { top: number; bottom: number }[] = [];
      for (const bar of document.querySelectorAll<HTMLElement>(JOB_NOTICE_BAR_SELECTOR)) {
        if (bar === element || bar.contains(element)) continue;
        const style = getComputedStyle(bar);
        if (style.position !== "fixed" && style.position !== "sticky") continue;
        if (style.display === "none" || style.visibility === "hidden") continue;
        const rect = bar.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) continue;
        if (rect.bottom <= 0 || rect.top >= viewportHeight) continue;
        bars.push({ top: rect.top, bottom: rect.bottom });
      }
      const layout = computeJobNoticeLayout({
        viewportHeight,
        noticeHeight,
        baseBottom,
        bars,
      });
      if (layout.lift !== lift) {
        lift = layout.lift;
        if (lift > 0) root.style.setProperty("--job-notice-lift", `${lift}px`);
        else root.style.removeProperty("--job-notice-lift");
      }
      if (layout.space !== space) {
        space = layout.space;
        root.style.setProperty("--job-notice-space", `${space}px`);
      }
    }

    function schedule() {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        measure();
      });
    }

    measure();

    const observer = new ResizeObserver(schedule);
    observer.observe(element);
    observer.observe(probe);
    window.addEventListener("resize", schedule);
    window.visualViewport?.addEventListener("resize", schedule);
    window.addEventListener("scroll", schedule, { passive: true, capture: true });
    const mutations = new MutationObserver(schedule);
    mutations.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["class", "style", "hidden"],
    });

    return () => {
      if (frame) cancelAnimationFrame(frame);
      observer.disconnect();
      mutations.disconnect();
      probe.remove();
      window.removeEventListener("resize", schedule);
      window.visualViewport?.removeEventListener("resize", schedule);
      window.removeEventListener("scroll", schedule, true);
      clearNoticeSpace(root);
    };
  }, [containerRef, active, signature]);
}

/** Small global indicator for background jobs that survive page navigation. */
export function GlobalJobIndicator() {
  const state = useJobsState();
  const store = useJobsStore();
  const notices = jobNotices(state);
  const ref = useRef<HTMLDivElement>(null);
  const autoDismissRef = useRef<NoticeAutoDismissController | null>(null);
  if (!autoDismissRef.current) autoDismissRef.current = new NoticeAutoDismissController();
  const signature = notices
    .map(
      (notice) =>
        `${notice.key}:${notice.status}:${notice.message}:${notice.progress?.completed ?? ""}/${notice.progress?.total ?? ""}`
    )
    .join("|");
  useEffect(() => {
    autoDismissRef.current?.sync(
      jobNotices(state).map((notice) => {
        const reconnecting =
          notice.key === "finder" &&
          notice.status === "running" &&
          Boolean(state.finderConnection?.reconnecting);
        return {
          key: notice.key,
          message: reconnecting ? SERVER_RECONNECT_MESSAGE : notice.message,
          running: notice.status === "running",
          dismiss: () => {
            if (notice.key === "finder") store.dismissFinder();
            else store.dismissSync();
          },
        };
      })
    );
  }, [state, store]);
  useEffect(
    () => () => {
      autoDismissRef.current?.dispose();
    },
    []
  );
  useJobNoticeSpace(ref, notices.length > 0, signature);
  if (notices.length === 0) return null;
  return (
    <div ref={ref} className="global-jobs" role="region" aria-label="Background jobs">
      {notices.map((notice) => {
        const progress = notice.progress;
        const reconnecting =
          notice.key === "finder" &&
          notice.status === "running" &&
          Boolean(state.finderConnection?.reconnecting);
        const message = reconnecting ? SERVER_RECONNECT_MESSAGE : notice.message;
        const showProgress = Boolean(progress && progress.total > 0);
        const percent = showProgress
          ? Math.min(100, Math.round(((progress?.completed ?? 0) / (progress?.total ?? 1)) * 100))
          : 0;
        return (
          <div
            key={notice.key}
            className={`global-job is-${notice.status}${reconnecting ? " is-reconnecting" : ""}`}
            role={notice.status === "failed" ? "alert" : "status"}
            aria-live="polite"
          >
            <div className="global-job-body">
              <span className="global-job-text">{message}</span>
              {showProgress && (
                <>
                  <span className="global-job-count">
                    {progress?.completed} of {progress?.total}
                  </span>
                  <span
                    className="global-job-progress"
                    role="progressbar"
                    aria-label="Finding best models progress"
                    aria-valuemin={0}
                    aria-valuemax={progress?.total ?? 0}
                    aria-valuenow={progress?.completed ?? 0}
                  >
                    <span style={{ width: `${percent}%` }} />
                  </span>
                </>
              )}
            </div>
            {notice.status !== "running" && (
              <button
                className="btn secondary global-job-dismiss"
                type="button"
                aria-label={
                  notice.key === "finder"
                    ? "Dismiss Find best models notification"
                    : "Dismiss Sync notification"
                }
                onClick={() => {
                  autoDismissRef.current?.clear(notice.key);
                  if (notice.key === "finder") store.dismissFinder();
                  else store.dismissSync();
                }}
              >
                Dismiss
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
}
