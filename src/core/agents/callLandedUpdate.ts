import type { NoteDoing } from "../noteDoingTypes";

export function applyCallLandedUpdate(
  state: {
    landedOnNote: "written" | "checked" | null;
    doing: NoteDoing | null;
    activeCalls: readonly unknown[];
    turnChecks: {
      advance(mindId: string): boolean;
      end?(mindId: string): void;
      current(): { done: number; total: number } | null;
    };
  },
  call: {
    outcome: string;
    tool: string;
    changeCounts?: unknown;
    checkReport?: { finished: boolean; stopped?: boolean; stopReason?: string };
  },
  targetMindId: string | null,
  frontMindId: string,
): boolean {
  let immediate = false;
  if (
    call.outcome === "done" &&
    call.tool === "propose_changes" &&
    targetMindId === frontMindId &&
    call.changeCounts !== undefined
  ) {
    state.landedOnNote = "written";
    if (state.activeCalls.length <= 1) {
      state.doing = { kind: "landed", what: "written" };
      immediate = true;
    }
  }
  if (
    (call.outcome === "done" || call.outcome === "failed") &&
    (call.tool === "check_mind_yourself" || call.tool === "report_check") &&
    call.checkReport?.stopped === true &&
    call.checkReport.stopReason === "newer-version" &&
    targetMindId !== null
  ) {
    state.turnChecks.end?.(targetMindId);
    const progress = state.turnChecks.current();
    if (progress) {
      state.doing = { kind: "checking", ...progress };
    } else if (state.doing?.kind === "checking") {
      state.doing = null;
      immediate = true;
    }
    return immediate;
  }
  if (
    call.outcome === "done" &&
    (call.tool === "check_mind_yourself" || call.tool === "report_check") &&
    targetMindId !== null
  ) {
    if (state.turnChecks.advance(targetMindId)) immediate = true;
    const progress = state.turnChecks.current();
    if (progress) {
      state.doing = { kind: "checking", ...progress };
    } else if (
      call.tool === "report_check" &&
      targetMindId === frontMindId &&
      call.checkReport?.finished === true
    ) {
      state.landedOnNote = "checked";
      if (state.activeCalls.length <= 1) {
        state.doing = { kind: "landed", what: "checked" };
        immediate = true;
      }
    }
  }
  return immediate;
}
