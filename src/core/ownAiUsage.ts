/**
 * Verdict counting and outside-agent MCP call grouping for own-AI usage events (#4048).
 * Nothing is held in memory while usage data is off, and turning it off or quitting drops all held state.
 */
import type {
  AgentActivity,
  AgentToolName,
  ClaimCheckBasis,
  ClaimCheckResult,
  NoteTurnProblem,
} from "./api";
import {
  type AiProgram,
  type AiRequestOutcome,
  aiProgramOf,
  type CheckOutcome,
  type CheckProgram,
  type CheckStartedBy,
  durationBand,
  sentenceBand,
  type UsageEvent,
  type UsageEventFields,
} from "./usageEvents";

export type CheckVerdictKind =
  | "supported"
  | "contradicted"
  | "unsupported"
  | "not_found"
  | "not_checked"
  | "nothing_to_check";

export interface CheckVerdictEntry {
  id: string;
  verdict: CheckVerdictKind;
}

export interface CheckVerdictSummary {
  totalSentences: number;
  supported: number;
  contradicted: number;
  unsupported: number;
  not_found: number;
  not_checked: number;
}

export interface CheckReportUsage {
  mindId: string;
  verdicts: readonly CheckVerdictEntry[];
  finished: boolean;
  unkept: number;
}

function verdictKindFrom(
  state: string,
  unsupportedWord?: string | null,
): Exclude<CheckVerdictKind, "nothing_to_check"> {
  if (state === "supported") return "supported";
  if (state === "contradicted") return "contradicted";
  if (state === "unsupported") {
    return unsupportedWord === "not-found" ? "not_found" : "unsupported";
  }
  return "not_checked";
}

export function verdictKindOf(
  result: ClaimCheckResult,
): Exclude<CheckVerdictKind, "nothing_to_check"> {
  return verdictKindFrom(
    result.verdict,
    result.verdict === "unsupported" ? result.unsupported?.word : null,
  );
}

export function verdictSummaryOfMarks(
  marks: readonly { check: Pick<ClaimCheckBasis, "id" | "state" | "unsupported"> }[],
): CheckVerdictSummary {
  const tracker = createCheckVerdictTracker();
  for (const { check } of marks) {
    tracker.record([
      { id: check.id, verdict: verdictKindFrom(check.state, check.unsupported?.word) },
    ]);
  }
  return tracker.summary();
}

export function createCheckVerdictTracker() {
  const bySentence = new Map<string, CheckVerdictKind>();
  let extraUnkept = 0;

  return {
    record(entries: readonly CheckVerdictEntry[]): void {
      for (const entry of entries) bySentence.set(entry.id, entry.verdict);
    },
    addUnkept(count: number): void {
      if (count > 0) extraUnkept += count;
    },
    summary(): CheckVerdictSummary {
      let supported = 0;
      let contradicted = 0;
      let unsupported = 0;
      let not_found = 0;
      let not_checked = extraUnkept;
      for (const verdict of bySentence.values()) {
        if (verdict === "supported") supported += 1;
        else if (verdict === "contradicted") contradicted += 1;
        else if (verdict === "unsupported") unsupported += 1;
        else if (verdict === "not_found") not_found += 1;
        else if (verdict === "not_checked") not_checked += 1;
      }
      return {
        totalSentences: bySentence.size + extraUnkept,
        supported,
        contradicted,
        unsupported,
        not_found,
        not_checked,
      };
    },
  };
}

export type CheckVerdictTracker = ReturnType<typeof createCheckVerdictTracker>;

export function checkRunFields(input: {
  startedBy: CheckStartedBy;
  program: CheckProgram;
  outcome: CheckOutcome;
  durationMs: number;
  verdicts: CheckVerdictSummary;
}): UsageEventFields<"check_run"> {
  return {
    started_by: input.startedBy,
    program: input.program,
    sentences: sentenceBand(input.verdicts.totalSentences),
    outcome: input.outcome,
    duration: durationBand(input.durationMs),
    supported: sentenceBand(input.verdicts.supported),
    contradicted: sentenceBand(input.verdicts.contradicted),
    unsupported: sentenceBand(input.verdicts.unsupported),
    not_found: sentenceBand(input.verdicts.not_found),
    not_checked: sentenceBand(input.verdicts.not_checked),
  };
}

const REFUSED_TURN_PROBLEMS: ReadonlySet<NoteTurnProblem> = new Set([
  "read-only",
  "access",
  "local-mode",
  "taken-back",
  "beyond-reach",
]);

export function conversationRequestOutcome(
  state: "landed" | "stopped" | "failed",
  problem: NoteTurnProblem | null,
): AiRequestOutcome {
  if (state === "landed") return "answered";
  if (state === "stopped") return "stopped";
  return problem !== null && REFUSED_TURN_PROBLEMS.has(problem) ? "refused" : "failed";
}

const CHECK_HELPER_TOOLS: ReadonlySet<AgentToolName> = new Set([
  "search",
  "read_passages",
  "cite",
  "run_analysis",
]);

/** Two minutes without a Tool call ends an outside AI's request run (#4048). */
export const DEFAULT_OUTSIDE_IDLE_MS = 120_000;

export interface OutsideCallInfo {
  pairingId: string;
  client: string | null;
  tool: AgentToolName;
  outcome: AgentActivity["outcome"];
  durationMs: number;
  documentIds: readonly string[];
  mindId: string | null;
  isContinuation?: boolean;
  askedCheckHolds?: boolean;
  /** Note id when `read_request` read a "fix" request from a check result, or null for any other request. */
  fixAskMindId?: string | null;
  /** True only when `check_mind_yourself` handed sentences over to be judged, not when reading results. */
  handedSentences?: boolean;
  checkReport?: CheckReportUsage;
}

interface OutsideBurst {
  program: AiProgram;
  startedAt: number;
  lastEndedAt: number;
  wroteNote: boolean;
  madeNote: boolean;
  carriedCitations: boolean;
  anyDone: boolean;
  anyRefused: boolean;
  anyFailed: boolean;
  fixAskMindId: string | null;
  timer: ReturnType<typeof setTimeout> | null;
}

interface OutsideCheck {
  pairingId: string;
  mindId: string;
  startedBy: Extract<CheckStartedBy, "button" | "outside_agent">;
  program: AiProgram;
  startedAt: number;
  lastActivityAt: number;
  verdicts: CheckVerdictTracker;
  hadReport: boolean;
  nothingLeft: boolean;
}

export function createOutsideAiUsageTracker(options: {
  enabled(): boolean;
  record(event: UsageEvent): void;
  now(): number;
  idleMs?: number;
}) {
  const idleMs = options.idleMs ?? DEFAULT_OUTSIDE_IDLE_MS;
  const bursts = new Map<string, OutsideBurst>();
  const checks = new Map<string, OutsideCheck>();

  const checkKey = (pairingId: string, mindId: string) => `${pairingId}\u0000${mindId}`;

  const hasActiveCheck = (pairingId: string): boolean => {
    for (const active of checks.values()) {
      if (active.pairingId === pairingId) return true;
    }
    return false;
  };

  const flushBurst = (pairingId: string) => {
    const burst = bursts.get(pairingId);
    if (!burst) return;
    if (burst.timer !== null) clearTimeout(burst.timer);
    bursts.delete(pairingId);
    if (!options.enabled()) return;
    const outcome: AiRequestOutcome = burst.anyDone
      ? "answered"
      : burst.anyRefused
        ? "refused"
        : "failed";
    options.record({
      event: "ai_request_ended",
      fields: {
        where: "outside_agent",
        program: burst.program,
        outcome,
        duration: durationBand(burst.lastEndedAt - burst.startedAt),
        wrote_note: burst.wroteNote,
        made_note: burst.madeNote,
        carried_citations: burst.carriedCitations,
      },
    });
  };

  const finishCheck = (key: string, outcome: CheckOutcome, endedAt: number, extraUnkept = 0) => {
    const active = checks.get(key);
    if (!active) return;
    checks.delete(key);
    if (!options.enabled()) return;
    if (extraUnkept > 0) active.verdicts.addUnkept(extraUnkept);
    options.record({
      event: "check_run",
      fields: checkRunFields({
        startedBy: active.startedBy,
        program: active.program,
        outcome,
        durationMs: endedAt - active.startedAt,
        verdicts: active.verdicts.summary(),
      }),
    });
  };

  const scheduleBurst = (pairingId: string, burst: OutsideBurst) => {
    if (burst.timer !== null) clearTimeout(burst.timer);
    const timer = setTimeout(() => flushBurst(pairingId), idleMs);
    timer.unref?.();
    burst.timer = timer;
  };

  return {
    onCall(info: OutsideCallInfo): void {
      if (!options.enabled()) return;
      const now = options.now();
      const startedAt = Math.max(0, now - Math.max(0, info.durationMs));
      const program = aiProgramOf(info.client);

      if (info.tool === "check_mind_yourself" || info.tool === "report_check") {
        if (info.mindId === null) return;
        const key = checkKey(info.pairingId, info.mindId);
        if (info.tool === "check_mind_yourself") {
          if (info.outcome !== "done") return;
          const existing = checks.get(key);
          if (!info.handedSentences) {
            if (existing) {
              existing.lastActivityAt = now;
              existing.nothingLeft = true;
              return;
            }
            // Reading already-checked results without an active check belongs to normal Q&A, not check_run.
          } else {
            if (!existing) {
              checks.set(key, {
                pairingId: info.pairingId,
                mindId: info.mindId,
                startedBy: info.askedCheckHolds ? "button" : "outside_agent",
                program,
                startedAt,
                lastActivityAt: now,
                verdicts: createCheckVerdictTracker(),
                hadReport: false,
                nothingLeft: false,
              });
            } else {
              existing.lastActivityAt = now;
            }
            return;
          }
        } else {
          if (info.outcome !== "done" || !info.checkReport) return;
          // Only update checks opened while usage data was enabled; never emit a check begun while off.
          const active = checks.get(key);
          if (!active) return;
          active.lastActivityAt = now;
          active.hadReport = true;
          active.verdicts.record(info.checkReport.verdicts);
          if (info.checkReport.finished) {
            finishCheck(key, "done", now, info.checkReport.unkept);
          }
          return;
        }
      }

      if (info.tool === "check_mind") return;

      // Reading a button-asked check request belongs to that check_run, not a Q&A request burst.
      if (info.tool === "read_request" && info.askedCheckHolds) return;

      if (
        !bursts.has(info.pairingId) &&
        hasActiveCheck(info.pairingId) &&
        CHECK_HELPER_TOOLS.has(info.tool)
      ) {
        return;
      }

      if (info.tool === "read_request" && !info.isContinuation && bursts.has(info.pairingId)) {
        flushBurst(info.pairingId);
      }

      let burst = bursts.get(info.pairingId);
      if (!burst) {
        burst = {
          program,
          startedAt,
          lastEndedAt: now,
          wroteNote: false,
          madeNote: false,
          carriedCitations: false,
          anyDone: false,
          anyRefused: false,
          anyFailed: false,
          fixAskMindId: null,
          timer: null,
        };
        bursts.set(info.pairingId, burst);
      } else {
        burst.program = program;
        burst.lastEndedAt = Math.max(burst.lastEndedAt, now);
      }
      if (info.tool === "read_request" && !info.isContinuation && info.outcome === "done") {
        burst.fixAskMindId = info.fixAskMindId ?? null;
      }
      if (info.outcome === "done") {
        burst.anyDone = true;
        if (info.tool === "propose_changes") {
          burst.wroteNote = true;
          if (info.documentIds.length > 0) burst.carriedCitations = true;
        } else if (info.tool === "create_mind") {
          burst.madeNote = true;
          if (info.documentIds.length > 0) burst.carriedCitations = true;
        }
      } else if (info.outcome === "refused") {
        burst.anyRefused = true;
      } else {
        burst.anyFailed = true;
      }
      scheduleBurst(info.pairingId, burst);
    },

    onAskedCheckEnded(
      pairingId: string,
      mindId: string,
      reason: "timeout" | "refused" | undefined,
      unkept = 0,
    ): void {
      if (!reason) return;
      const key = checkKey(pairingId, mindId);
      if (!checks.has(key)) return;
      finishCheck(key, "failed", options.now(), unkept);
    },

    onPairingIdle(pairingId: string): void {
      flushBurst(pairingId);
      for (const [key, active] of [...checks.entries()]) {
        if (active.pairingId !== pairingId) continue;
        // Button-asked checks stay open while the ask still stands so an agent can reconnect.
        if (active.startedBy === "button") continue;
        finishCheck(
          key,
          active.hadReport || active.nothingLeft ? "done" : "failed",
          active.lastActivityAt,
        );
      }
    },

    onDisconnected(pairingId: string): void {
      flushBurst(pairingId);
      for (const [key, active] of [...checks.entries()]) {
        if (active.pairingId !== pairingId) continue;
        finishCheck(
          key,
          active.hadReport || active.nothingLeft ? "done" : "failed",
          active.lastActivityAt,
        );
      }
    },

    /** The Note id of an active outside fix ask for `pairingId`, or null when none is active (#4048). */
    fixAskMindOf(pairingId: string): string | null {
      return options.enabled() ? (bursts.get(pairingId)?.fixAskMindId ?? null) : null;
    },

    /** Drops all held bursts and checks without sending, on disable, local mode, or quit (#4048). */
    clear(): void {
      for (const burst of bursts.values()) {
        if (burst.timer !== null) clearTimeout(burst.timer);
      }
      bursts.clear();
      checks.clear();
    },
  };
}

export type OutsideAiUsageTracker = ReturnType<typeof createOutsideAiUsageTracker>;
