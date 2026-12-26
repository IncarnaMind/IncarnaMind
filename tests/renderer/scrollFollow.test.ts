import { describe, expect, test } from "vitest";
import { createScrollFollow } from "../../src/renderer/src/scrollFollow";

const FOLLOW_PX = 48;

describe("createScrollFollow", () => {
  // protects=scrolling up by less than FOLLOW_PX stops following at once so a new line does not pull the view back to the end (#1741); fails_when=following stays true within FOLLOW_PX after scrolling up
  test("a small step up with a new line after it stops following", () => {
    const follow = createScrollFollow(FOLLOW_PX);
    follow.sync({ scrollTop: 500, scrollHeight: 1000, clientHeight: 500 }, true);

    expect(follow.onScroll({ scrollTop: 480, scrollHeight: 1000, clientHeight: 500 })).toBe(false);
    expect(follow.following).toBe(false);
  });

  // protects=a wheel up stops following before its scroll event arrives, so a new line drawn in between cannot pull the view back (#1741); fails_when=following stays true on wheel up or turns back on from a stale scroll at the old top
  test("wheel up with a new line before the scroll event stops following immediately", () => {
    const follow = createScrollFollow(FOLLOW_PX);
    const atBottom = { scrollTop: 500, scrollHeight: 1000, clientHeight: 500 };
    follow.sync(atBottom, true);

    expect(follow.onWheel(-20, atBottom)).toBe(false);
    expect(follow.following).toBe(false);
    // A stale scroll event from the earlier programmatic follow must not turn following back on.
    expect(follow.onScroll(atBottom)).toBe(false);
    // Then the wheel's own scroll event lands.
    expect(follow.onScroll({ scrollTop: 480, scrollHeight: 1030, clientHeight: 500 })).toBe(false);
  });

  // protects=a taller window or shorter page that lowers scrollTop while staying at the end keeps following (#1741); fails_when=clamped scrollTop at the end turns following off
  test("a taller view or shorter page that stays at the end keeps following", () => {
    const follow = createScrollFollow(FOLLOW_PX);
    follow.sync({ scrollTop: 500, scrollHeight: 1000, clientHeight: 500 }, true);

    // Window grows taller by 100 px: browser clamps scrollTop to 400, still at the end (gap 0).
    expect(follow.onScroll({ scrollTop: 400, scrollHeight: 1000, clientHeight: 600 })).toBe(true);
    // Page grows shorter by 100 px with sub-pixel remainder (gap 0.5 <= 1).
    expect(follow.onScroll({ scrollTop: 299.5, scrollHeight: 900, clientHeight: 600 })).toBe(true);
  });

  // protects=scrolling back down within FOLLOW_PX of the end, or jumping to the end, starts following again (#1741); fails_when=following never resumes after returning to the bottom
  test("scrolling back down within FOLLOW_PX of the end starts following again", () => {
    const follow = createScrollFollow(FOLLOW_PX);
    follow.sync({ scrollTop: 500, scrollHeight: 1000, clientHeight: 500 }, true);

    expect(follow.onScroll({ scrollTop: 200, scrollHeight: 1000, clientHeight: 500 })).toBe(false);
    // Scrolling down while still far from the end keeps following off.
    expect(follow.onScroll({ scrollTop: 350, scrollHeight: 1000, clientHeight: 500 })).toBe(false);
    // Scrolling down into the near-end band turns following back on.
    expect(follow.onScroll({ scrollTop: 460, scrollHeight: 1000, clientHeight: 500 })).toBe(true);
  });

  // protects=sub-pixel rounding after wheel up cannot re-enable following, and unmeasured containers (NaN gap) still pause on scroll (#1741); fails_when=sub-pixel jitter or NaN keeps following on
  test("sub-pixel jitter after wheel up and unmeasured heights do not keep following on", () => {
    const follow = createScrollFollow(FOLLOW_PX);
    const atBottom = { scrollTop: 232, scrollHeight: 416, clientHeight: 184 };
    follow.sync(atBottom, true);

    expect(follow.onWheel(-5000, atBottom)).toBe(false);
    expect(follow.onScroll({ scrollTop: 232.5, scrollHeight: 416.5, clientHeight: 184 })).toBe(
      false,
    );

    const unmeasured = createScrollFollow(FOLLOW_PX);
    unmeasured.sync(
      { scrollTop: Number.NaN, scrollHeight: Number.NaN, clientHeight: Number.NaN },
      true,
    );
    expect(
      unmeasured.onScroll({
        scrollTop: 120,
        scrollHeight: Number.NaN,
        clientHeight: Number.NaN,
      }),
    ).toBe(false);
  });
});
