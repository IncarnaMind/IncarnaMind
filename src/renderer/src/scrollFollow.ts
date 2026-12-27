/** Distance from the end (in px) still treated as pinned at the end (covers sub-pixel rounding). */
const AT_END_PX = 1;

export interface ScrollBox {
  readonly scrollTop: number;
  readonly scrollHeight: number;
  readonly clientHeight: number;
}

const gapOf = (box: ScrollBox): number => box.scrollHeight - box.scrollTop - box.clientHeight;

export interface ScrollFollow {
  readonly following: boolean;
  /** Stops following on a wheel up before its scroll event arrives; resumes on wheel down near the end. */
  onWheel(deltaY: number, box: ScrollBox): boolean;
  /** Updates following from a scroll event. */
  onScroll(box: ScrollBox): boolean;
  /** Syncs the last seen scroll position after a programmatic scroll. */
  sync(box: ScrollBox, following: boolean): void;
}

/**
 * Tracks whether a live scrolling view should keep following new items at its end (#1741).
 * Going up stops following at once (on wheel up, or any scroll to a lower `scrollTop` that isn't
 * still pinned at the end from a taller view or shorter page). Coming back within `nearEndPx` by
 * scrolling down starts it again.
 */
export function createScrollFollow(nearEndPx: number): ScrollFollow {
  let following = true;
  let lastTop = 0;
  return {
    get following() {
      return following;
    },
    onWheel(deltaY, box) {
      if (deltaY < 0 && box.scrollHeight > box.clientHeight + AT_END_PX) {
        following = false;
        if (Number.isFinite(box.scrollTop)) lastTop = box.scrollTop;
      } else if (deltaY > 0 && !following && gapOf(box) <= nearEndPx) {
        following = true;
      }
      return following;
    },
    onScroll(box) {
      const top = box.scrollTop;
      const gap = gapOf(box);
      const wentUp = top < lastTop;
      const wentDown = top > lastTop + AT_END_PX;
      if (Number.isFinite(top)) lastTop = top;
      if (wentUp && gap > AT_END_PX) {
        following = false;
      } else if (following) {
        if (!(gap <= nearEndPx)) following = false;
      } else if (wentDown && gap <= nearEndPx) {
        following = true;
      }
      return following;
    },
    sync(box, nextFollowing) {
      following = nextFollowing;
      lastTop = Number.isFinite(box.scrollTop) ? box.scrollTop : 0;
    },
  };
}

/** Keeps a followed scroll container pinned to its end when its viewport or content resizes (#1741, #4351). */
export function observeFollowEnd(
  container: HTMLElement,
  follow: ScrollFollow,
  content?: HTMLElement | null,
): () => void {
  if (typeof ResizeObserver === "undefined") return () => undefined;
  const observer = new ResizeObserver(() => {
    if (!follow.following) return;
    container.scrollTop = container.scrollHeight;
    follow.sync(container, true);
  });
  observer.observe(container);
  if (content) observer.observe(content);
  return () => observer.disconnect();
}
