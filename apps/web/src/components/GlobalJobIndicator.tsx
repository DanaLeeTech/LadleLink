import { jobNotices } from "../lib/jobs";
import { useJobsState, useJobsStore } from "../lib/jobs-context";

/** Small global indicator for background jobs that survive page navigation. */
export function GlobalJobIndicator() {
  const state = useJobsState();
  const store = useJobsStore();
  const notices = jobNotices(state);
  if (notices.length === 0) return null;
  return (
    <div className="global-jobs" role="region" aria-label="Background jobs">
      {notices.map((notice) => {
        const progress = notice.progress;
        const showProgress = Boolean(progress && progress.total > 0);
        const percent = showProgress
          ? Math.min(100, Math.round(((progress?.completed ?? 0) / (progress?.total ?? 1)) * 100))
          : 0;
        return (
          <div
            key={notice.key}
            className={`global-job is-${notice.status}`}
            role={notice.status === "failed" ? "alert" : "status"}
            aria-live="polite"
          >
            <div className="global-job-body">
              <span className="global-job-text">{notice.message}</span>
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
