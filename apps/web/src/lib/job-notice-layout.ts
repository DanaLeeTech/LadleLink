export interface NoticeBottomBarRect {
  top: number;
  bottom: number;
}

export interface JobNoticeLayoutInput {
  viewportHeight: number;
  noticeHeight: number;
  /** Distance from the viewport bottom to the notice bottom with no bars (includes safe-area inset). */
  baseBottom: number;
  bars: NoticeBottomBarRect[];
  gap?: number;
}

export interface JobNoticeLayout {
  /** Distance from the viewport bottom to the notice bottom after stacking above bars. */
  bottomOffset: number;
  /** Extra bottom offset above baseBottom (bound to --job-notice-lift). */
  lift: number;
  /** Page bottom space to reserve (bound to --job-notice-space). */
  space: number;
}

/**
 * Place a fixed bottom notice above visible bottom bars, then work out how much
 * page space the notice needs so controls can scroll clear of it.
 */
export function computeJobNoticeLayout({
  viewportHeight,
  noticeHeight,
  baseBottom,
  bars,
  gap = 8,
}: JobNoticeLayoutInput): JobNoticeLayout {
  const height = Math.max(0, noticeHeight);
  const visible = bars.filter(
    (bar) =>
      Number.isFinite(bar.top) &&
      Number.isFinite(bar.bottom) &&
      bar.bottom > 0 &&
      bar.top < viewportHeight &&
      bar.bottom > bar.top
  );
  let bottomOffset = Math.max(0, baseBottom);
  for (let pass = 0; pass <= visible.length; pass += 1) {
    const noticeTop = viewportHeight - bottomOffset - height;
    const noticeBottom = viewportHeight - bottomOffset;
    let nextOffset = bottomOffset;
    for (const bar of visible) {
      if (bar.bottom > noticeTop - gap && bar.top < noticeBottom) {
        nextOffset = Math.max(nextOffset, viewportHeight - Math.max(0, bar.top) + gap);
      }
    }
    if (nextOffset <= bottomOffset + 0.01) break;
    bottomOffset = nextOffset;
  }
  return {
    bottomOffset,
    lift: Math.max(0, bottomOffset - baseBottom),
    space: Math.ceil(bottomOffset + height + gap),
  };
}
