import { describe, expect, it } from "vitest";
import { rowClass } from "../../src/renderer/src/components/sidebarRows";

describe("sidebar row contrast token on selected fill", () => {
  // protects=selected sidebar rows remap --color-ink-meta to --color-ink-secondary on their direct .row-main button so untitled Notes and metadata pass WCAG AA 4.5:1 on bg-press without affecting popovers; fails_when=selected rows leave text-ink-meta at 4.07:1 on bg-press
  it("remaps --color-ink-meta on .row-main when selected, and leaves unselected rows unchanged", () => {
    const single = rowClass(true, "app", false);
    const multi = rowClass(true, "app", true);
    const idle = rowClass(false, "app", false);

    expect(single).toContain("[&>.row-main]:[--color-ink-meta:var(--color-ink-secondary)]");
    expect(multi).toContain("[&>.row-main]:[--color-ink-meta:var(--color-ink-secondary)]");
    expect(idle).not.toContain("--color-ink-meta");
  });
});
