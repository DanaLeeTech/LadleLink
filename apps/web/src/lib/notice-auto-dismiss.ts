export const NOTICE_AUTO_DISMISS_MS = 30_000;

export interface AutoDismissNotice {
  key: string;
  message: string;
  running: boolean;
  dismiss: () => void;
}

interface Entry {
  signature: string;
  timer: ReturnType<typeof setTimeout> | null;
}

/** Auto-dismisses settled bottom notices after 30 s; running job notices wait until finished. */
export class NoticeAutoDismissController {
  private entries = new Map<string, Entry>();

  sync(notices: readonly AutoDismissNotice[]): void {
    const keys = new Set(notices.map((notice) => notice.key));
    for (const key of [...this.entries.keys()]) {
      if (!keys.has(key)) this.clear(key);
    }
    for (const notice of notices) {
      const signature = `${notice.running ? "running" : "settled"}:${notice.message}`;
      const existing = this.entries.get(notice.key);
      if (notice.running) {
        if (existing) {
          if (existing.timer !== null) clearTimeout(existing.timer);
          existing.signature = signature;
          existing.timer = null;
        } else {
          this.entries.set(notice.key, { signature, timer: null });
        }
        continue;
      }
      if (existing && existing.signature === signature && existing.timer !== null) continue;
      if (existing?.timer != null) clearTimeout(existing.timer);
      const timer = setTimeout(() => {
        const current = this.entries.get(notice.key);
        if (!current || current.timer !== timer) return;
        this.entries.delete(notice.key);
        notice.dismiss();
      }, NOTICE_AUTO_DISMISS_MS);
      this.entries.set(notice.key, { signature, timer });
    }
  }

  clear(key: string): void {
    const entry = this.entries.get(key);
    if (!entry) return;
    if (entry.timer !== null) clearTimeout(entry.timer);
    this.entries.delete(key);
  }

  dispose(): void {
    for (const entry of this.entries.values()) {
      if (entry.timer !== null) clearTimeout(entry.timer);
    }
    this.entries.clear();
  }
}
