import { describe, expect, it } from "vitest";
import { drawnConversationIndices, scrollTopForRow } from "../../src/renderer/src/conversationRows";
import { keepsPreviousFound } from "../../src/renderer/src/finding";

describe("SidebarConversations virtualized keyboard reach", () => {
  it("computes minimal scrollTop to reveal a target row above or below the viewport", () => {
    // Already visible inside [140, 420): scrollTop stays unchanged.
    expect(scrollTopForRow(7, 28, 140, 280)).toBe(140);
    // Above the viewport (row 0 at y=0 < 140): scrolls up to row top.
    expect(scrollTopForRow(0, 28, 140, 280)).toBe(0);
    // Below the viewport (row 59 ends at 1680 > 140+280): scrolls down to reveal full row.
    expect(scrollTopForRow(59, 28, 140, 280)).toBe(1680 - 280);
  });

  it("pins an out-of-window keyboard target index without mounting intermediate rows", () => {
    // Windowed slice is [0, 14), End targets index 59 out of 60: only 15 indices drawn.
    const indices = drawnConversationIndices(0, 14, 60, 59);
    expect(indices).toHaveLength(15);
    expect(indices[0]).toBe(0);
    expect(indices.at(-1)).toBe(59);

    // Once the scroll catches up and covers 59, it is not duplicated.
    const caughtUp = drawnConversationIndices(46, 60, 60, 59);
    expect(caughtUp).toHaveLength(14);
    expect(caughtUp.filter((i) => i === 59)).toHaveLength(1);
  });

  it("keeps a focused row outside the window in ascending DOM order without duplicating it", () => {
    const indices = drawnConversationIndices(45, 60, 60, [null, 2]);
    expect(indices).toHaveLength(16);
    expect(indices[0]).toBe(2);
    expect(indices[1]).toBe(45);
    expect(indices.at(-1)).toBe(59);

    const both = drawnConversationIndices(0, 14, 60, [59, 2]);
    expect(both).toHaveLength(15);
    expect(both.filter((i) => i === 2)).toHaveLength(1);
    expect(both.at(-1)).toBe(59);
  });
});

describe("CommandPalette keepsPreviousFound", () => {
  it("keeps previous hits while extending, back-trimming, or front-trimming spaced or unspaced words", () => {
    expect(keepsPreviousFound("ALPHA", "ALPHA-1500")).toBe(true);
    expect(keepsPreviousFound("ALPHA-1500", "alpha")).toBe(true);
    expect(keepsPreviousFound("ALPHA-1500", "1500")).toBe(true);
    expect(keepsPreviousFound("长三角", "长三角绿色能源")).toBe(true);
    expect(keepsPreviousFound("长三角绿色能源", "绿色能源")).toBe(true);
    expect(keepsPreviousFound("绿色能源", "长三角绿色能源")).toBe(true);
    expect(keepsPreviousFound("长三角绿色能源 报告", "绿色能源")).toBe(true);
    expect(keepsPreviousFound("coastal hydrology", "hydrology")).toBe(true);
    expect(keepsPreviousFound("coastal hydrology", "HYDROLOGY")).toBe(true);
    expect(keepsPreviousFound("coastal river hydrology", "coastal hydrology")).toBe(true);
    expect(keepsPreviousFound("hydrology", "coastal hydrology")).toBe(true);
  });

  it("drops stale hits immediately when switching to an unrelated query or empty text", () => {
    expect(keepsPreviousFound("ALPHA-1500", "长三角绿色能源")).toBe(false);
    expect(keepsPreviousFound("长三角绿色能源", "珠三角")).toBe(false);
    expect(keepsPreviousFound("documentation", "at")).toBe(false);
    expect(keepsPreviousFound("coastal", "harbour")).toBe(false);
    expect(keepsPreviousFound("coastal hydrology", "coastal harbour")).toBe(false);
    expect(keepsPreviousFound("ALPHA-1500", "ALPHA-1600")).toBe(false);
    expect(keepsPreviousFound("ALPHA-1500", "")).toBe(false);
    expect(keepsPreviousFound("", "ALPHA-1500")).toBe(false);
  });
});
