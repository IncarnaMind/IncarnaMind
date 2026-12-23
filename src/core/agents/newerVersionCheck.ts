import type { AgentToolName } from "../api";
import {
  type CheckReportUsage,
  type CheckVerdictEntry,
  type CheckVerdictSummary,
  createCheckVerdictTracker,
} from "../checkVerdicts";
import { unsavedReason } from "../unsavedChanges";
import type { AskedChecks, RunCall } from "./askedChecks";
import type { OwnAiNoteCheckEnd } from "./ownRunPrompts";
import { isNewerVersionWriteCall } from "./replyWritingTypes";

const CHECK_STOP_TOOLS: ReadonlySet<AgentToolName> = new Set([
  "check_mind_yourself",
  "report_check",
]);

const MAX_REMEMBERED_STOPS = 200;

export interface NewerVersionCheckEndState {
  pairingId: string;
  mindId: string;
  checkRuns: Map<string, unknown>;
  heldTasks: Map<string, string>;
  directCheck?: { ended: boolean; again?: { done: boolean } };
  endRules?: () => void;
  askedChecks: Pick<AskedChecks, "end">;
  rememberedStops?: Set<string>;
  stopKey?: string;
}

export function newerVersionStopReport(
  mindId: string,
  verdicts: readonly CheckVerdictEntry[] = [],
): CheckReportUsage {
  return {
    mindId,
    verdicts,
    finished: false,
    stopped: true,
    stopReason: "newer-version",
    unkept: 0,
  };
}

export const isDiskFull = (failure: unknown) => unsavedReason(failure) === "full";

export function buildCheckReportUsage(input: {
  mindId: string;
  verdicts: readonly CheckVerdictEntry[];
  finished: boolean;
  stoppedReadOnly: boolean;
  unkept: number;
  evidenceUnkept: readonly { reason: string }[];
}): CheckReportUsage {
  if (input.stoppedReadOnly) return newerVersionStopReport(input.mindId, input.verdicts);
  return {
    mindId: input.mindId,
    verdicts: input.verdicts,
    finished: input.finished,
    unkept: input.unkept,
    ...(input.evidenceUnkept.some((each) => isDiskFull(each.reason)) && {
      diskFull: true as const,
    }),
  };
}

export function endCheckForNewerVersion(state: NewerVersionCheckEndState): void {
  state.checkRuns.delete(state.mindId);
  state.heldTasks.delete(state.mindId);
  if (state.directCheck) {
    state.directCheck.ended = true;
    if (state.directCheck.again) state.directCheck.again.done = true;
  }
  state.endRules?.();
  state.askedChecks.end(state.pairingId, state.mindId);
  if (state.rememberedStops && state.stopKey) {
    state.rememberedStops.delete(state.stopKey);
    state.rememberedStops.add(state.stopKey);
    if (state.rememberedStops.size > MAX_REMEMBERED_STOPS) {
      const oldest = state.rememberedStops.values().next().value;
      if (oldest !== undefined) state.rememberedStops.delete(oldest);
    }
  }
}

export function createNewerVersionCheckStopper(deps: {
  checkRuns: Map<string, unknown>;
  heldTasks: Map<string, string>;
  directChecks: Map<string, { ended: boolean; again?: { done: boolean } }>;
  askedChecks: Pick<AskedChecks, "end">;
  rememberedStops?: Set<string>;
  keyOf(pairingId: string, mindId: string): string;
  endRules(mindId: string): void;
}) {
  return (
    pairingId: string,
    mindId: string,
    options?: { directCheck?: { ended: boolean; again?: { done: boolean } }; withRules?: boolean },
  ): void => {
    const stopKey = deps.keyOf(pairingId, mindId);
    endCheckForNewerVersion({
      pairingId,
      mindId,
      checkRuns: deps.checkRuns,
      heldTasks: deps.heldTasks,
      directCheck: options?.directCheck ?? deps.directChecks.get(stopKey),
      ...(options?.withRules && { endRules: () => deps.endRules(mindId) }),
      askedChecks: deps.askedChecks,
      rememberedStops: deps.rememberedStops,
      stopKey,
    });
  };
}

export function stoppedCheckMindId(
  tool: AgentToolName,
  effects: readonly { scope: { kind: string; mindId?: string } }[],
): string | null {
  if (!CHECK_STOP_TOOLS.has(tool)) return null;
  const scope = effects.find((each) => each.scope.kind === "mind")?.scope;
  return scope?.kind === "mind" && typeof scope.mindId === "string" && scope.mindId !== ""
    ? scope.mindId
    : null;
}

/** What a check's call that failed on a full disk reports, so its check stops there. */
export function diskFullReport(
  tool: AgentToolName,
  effects: Parameters<typeof stoppedCheckMindId>[1],
  error: unknown,
): CheckReportUsage | undefined {
  if (!isDiskFull(error) || !CHECK_STOP_TOOLS.has(tool)) return undefined;
  const mindId = stoppedCheckMindId(tool, effects) ?? "";
  return { mindId, verdicts: [], finished: false, unkept: 0, diskFull: true };
}

export function isNewerVersionCheckStop(call: RunCall, mindId: string): boolean {
  if (call.checkReport?.stopped === true && call.checkReport.stopReason === "newer-version") {
    return call.checkReport.mindId === mindId;
  }
  return isNewerVersionWriteCall(call, mindId);
}

export function isNewerVersionCheckEnd(outcome: OwnAiNoteCheckEnd): boolean {
  return (
    (outcome.kind === "problem" && outcome.problem === "newer-version") ||
    (outcome.kind === "complete" && outcome.end.problem === "newer-version")
  );
}

export interface ConversationCheckUsageEntry {
  startedAt: number;
  verdicts: ReturnType<typeof createCheckVerdictTracker>;
  hadReport: boolean;
}

export function recordConversationCheckReport(
  checks: Map<string, ConversationCheckUsageEntry>,
  call: {
    outcome: string;
    tool: AgentToolName;
    checkReport?: CheckReportUsage;
  },
  defaultStartedAt: number,
  record: (settled: {
    outcome: "done" | "stopped";
    startedAt: number;
    verdicts: CheckVerdictSummary;
  }) => void,
): void {
  if (!call.checkReport) return;
  if (call.outcome === "done" && call.tool === "report_check") {
    const { mindId: checkedId, verdicts, finished, stopped, unkept } = call.checkReport;
    let entry = checks.get(checkedId);
    if (!entry) {
      entry = {
        startedAt: defaultStartedAt,
        verdicts: createCheckVerdictTracker(),
        hadReport: false,
      };
      checks.set(checkedId, entry);
    }
    entry.hadReport = true;
    entry.verdicts.record(verdicts);
    if (finished || stopped) {
      if (unkept > 0) entry.verdicts.addUnkept(unkept);
      checks.delete(checkedId);
      record({
        outcome: finished ? "done" : "stopped",
        startedAt: entry.startedAt,
        verdicts: entry.verdicts.summary(),
      });
    }
    return;
  }
  if (
    call.outcome === "failed" &&
    CHECK_STOP_TOOLS.has(call.tool) &&
    call.checkReport.stopped === true
  ) {
    const entry = checks.get(call.checkReport.mindId);
    if (!entry) return;
    checks.delete(call.checkReport.mindId);
    record({
      outcome: "stopped",
      startedAt: entry.startedAt,
      verdicts: entry.verdicts.summary(),
    });
  }
}
