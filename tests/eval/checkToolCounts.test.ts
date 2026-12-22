import { describe, expect, it } from "vitest";
import { extractScopedTraceInfo } from "../../eval/ownAiLive/profile";

const reported = (name: string, result: Record<string, unknown>) =>
  extractScopedTraceInfo(
    [
      {
        at: "2026-12-21T22:00:00.000Z",
        elapsedMs: 10,
        event: "tool.start",
        data: { id: "t-1", name, input: {} },
      },
      {
        at: "2026-12-21T22:00:01.000Z",
        elapsedMs: 20,
        event: "tool.end",
        data: { id: "t-1", name, result: { structuredContent: result } },
      },
    ],
    false,
    new Map(),
    new Map(),
  ).checkToolCounts;

describe("the counts the evaluation reads from a Check's trace (#4138)", () => {
  // protects=a count a Check leaves out, as it does for zero, reads as zero; fails_when=a report without notChecked or supported is dropped
  it("reads a count the Check leaves out as zero", () => {
    expect(reported("report_check", { counts: { supported: 2, needLook: 1 } })).toEqual({
      supported: 2,
      needLook: 1,
      notChecked: 0,
      canBeCited: 0,
    });
    expect(reported("check_this_note", { status: "checked", counts: { canBeCited: 6 } })).toEqual({
      supported: 0,
      needLook: 0,
      notChecked: 0,
      canBeCited: 6,
    });
  });

  // protects=a call that gave no counts isn't read as four zeros; fails_when=a missing counts object becomes a report
  it("reads no counts from a call that gave none", () => {
    expect(reported("check_this_note", { status: "running" })).toBeNull();
  });
});
