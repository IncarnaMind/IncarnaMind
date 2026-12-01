/**
 * Usage tracking for the User's own-AI path (#4048): verdict counting across check runs and
 * grouping outside-agent MCP calls into `ai_request_ended` and `check_run` events. Every value
 * emitted belongs to a closed list, a count or a flag — never names, paths, titles or text.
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

/** Classifies a landed `ClaimCheckResult` into its usage-event verdict bucket. */
export function verdictKindOf(
  result: ClaimCheckResult,
): Exclude<CheckVerdictKind, "nothing_to_check"> {
  if (result.verdict === "supported") return "supported";
  if (result.verdict === "contradicted") return "contradicted";
  if (result.verdict === "not-checked") return "not_checked";
  return result.unsupported?.word === "not-found" ? "not_found" : "unsupported";
}

/** Summarises stored check marks of one run into `check_run` verdict counts. */
export function verdictSummaryOfMarks(
  marks: readonly { check: Pick<ClaimCheckBasis, "id" | "state" | "unsupported"> }[],
): CheckVerdictSummary {
  const tracker = createCheckVerdictTracker();
  for (const { check } of marks) {
    const verdict: CheckVerdictKind =
      check.state === "supported"
        ? "supported"
        : check.state === "contradicted"
          ? "contradicted"
          : check.state === "unsupported"
            ? check.unsupported?.word === "not-found"
              ? "not_found"
              : "unsupported"
            : "not_checked";
    tracker.record([{ id: check.id, verdict }]);
  }
  return tracker.summary();
}

/** Counts distinct sentences checked in one run without double-counting retried sentences. */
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

/** Builds a `check_run` event payload from a completed check's summary. */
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
    supported: input.verdicts.supported,
    contradicted: input.verdicts.contradicted,
    unsupported: input.verdicts.unsupported,
    not_found: input.verdicts.not_found,
    not_checked: input.verdicts.not_checked,
  };
}

const REFUSED_TURN_PROBLEMS: ReadonlySet<NoteTurnProblem> = new Set([
  "read-only",
  "access",
  "local-mode",
  "taken-back",
  "beyond-reach",
]);

/** Maps a Note conversation turn's ending state and problem to `ai_request_ended.outcome`. */
export function conversationRequestOutcome(
  state: "landed" | "stopped" | "failed",
  problem: NoteTurnProblem | null,
): AiRequestOutcome {
  if (state === "landed") return "answered";
  if (state === "stopped") return "stopped";
  return problem !== null && REFUSED_TURN_PROBLEMS.has(problem) ? "refused" : "failed";
}

/** Tools an outside agent calls purely in service of an active check run. */
const CHECK_HELPER_TOOLS: ReadonlySet<AgentToolName> = new Set([
  "search",
  "read_passages",
  "cite",
  "run_analysis",
]);

/** Idle gap after which an outside agent's MCP call burst settles as one request. */
const DEFAULT_OUTSIDE_IDLE_MS = 15_000;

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
  nothingLeftToCheck?: boolean;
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

/**
 * Tracks MCP tool bursts and check runs from outside agents (`grant === undefined`) so they
 * emit `ai_request_ended` and `check_run` events without flooding on every single search call.
 */
export function createOutsideAiUsageTracker(options: {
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
      const now = options.now();
      const startedAt = Math.max(0, now - Math.max(0, info.durationMs));
      const program = aiProgramOf(info.client);

      if (info.tool === "check_mind_yourself" || info.tool === "report_check") {
        if (info.mindId === null) return;
        const key = checkKey(info.pairingId, info.mindId);
        if (info.tool === "check_mind_yourself") {
          if (info.outcome !== "done") return;
          const existing = checks.get(key);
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
              nothingLeft: info.nothingLeftToCheck === true,
            });
          } else {
            existing.lastActivityAt = now;
            if (info.nothingLeftToCheck === true) existing.nothingLeft = true;
          }
          return;
        }
        // `report_check`
        if (info.outcome !== "done" || !info.checkReport) return;
        let active = checks.get(key);
        if (!active) {
          active = {
            pairingId: info.pairingId,
            mindId: info.mindId,
            startedBy: info.askedCheckHolds ? "button" : "outside_agent",
            program,
            startedAt,
            lastActivityAt: now,
            verdicts: createCheckVerdictTracker(),
            hadReport: false,
            nothingLeft: false,
          };
          checks.set(key, active);
        }
        active.lastActivityAt = now;
        active.hadReport = true;
        active.verdicts.record(info.checkReport.verdicts);
        if (info.checkReport.finished) {
          finishCheck(key, "done", now, info.checkReport.unkept);
        }
        return;
      }

      // `check_mind` is tracked directly where `checkMindOutside` settles.
      if (info.tool === "check_mind") return;

      // Reading a button-asked check request belongs to that check_run, not a Q&A request burst.
      if (info.tool === "read_request" && info.askedCheckHolds) return;

      // Pure search/read/cite/analysis calls while an outside check is running with no separate
      // request burst open belong to that check, not a separate Q&A request.
      if (
        !bursts.has(info.pairingId) &&
        hasActiveCheck(info.pairingId) &&
        CHECK_HELPER_TOOLS.has(info.tool)
      ) {
        return;
      }

      // A fresh `read_request` marks the start of a new asked request for this pairing.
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
          timer: null,
        };
        bursts.set(info.pairingId, burst);
      } else {
        burst.program = program;
        burst.lastEndedAt = Math.max(burst.lastEndedAt, now);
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

    /** Called when an `askedChecks` ask expires or stops on repeated refusals. */
    onAskedCheckEnded(
      pairingId: string,
      mindId: string,
      reason: "timeout" | "refused" | undefined,
      unkept = 0,
    ): void {
      // Normal completion emits from `report_check` with its final verdicts; only abnormal ends flush here.
      if (!reason) return;
      const key = checkKey(pairingId, mindId);
      if (!checks.has(key)) return;
      finishCheck(key, "failed", options.now(), unkept);
    },

    /** Called when a pairing's last outside MCP connection closes or the pairing disconnects. */
    onPairingIdle(pairingId: string): void {
      flushBurst(pairingId);
      for (const [key, active] of [...checks.entries()]) {
        if (active.pairingId !== pairingId) continue;
        // Button-asked checks stay open while the ask still stands (agent may reconnect).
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

    flushAll(): void {
      for (const pairingId of [...bursts.keys()]) flushBurst(pairingId);
      for (const [key, active] of [...checks.entries()]) {
        finishCheck(
          key,
          active.hadReport || active.nothingLeft ? "done" : "failed",
          active.lastActivityAt,
        );
      }
    },
  };
}

export type OutsideAiUsageTracker = ReturnType<typeof createOutsideAiUsageTracker>;
