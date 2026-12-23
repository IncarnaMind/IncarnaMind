import type { AgentPairing, NoteCheckStep, NoteCheckStepProblem, NoteStep } from "../api";
import { isRecord } from "../errors";
import type { Database } from "../storage";
import type { OwnAiNoteCheck, OwnAiNoteCheckEnd } from "./ownRunPrompts";
import { parseTurnSteps, persistedStepsOf } from "./persistedSteps";

type CallStep = Extract<NoteStep, { kind: "call" }>;

const CHECK_STEP_STATES = new Set<string>([
  "checking",
  "checked",
  "stopped",
  "failed",
  "unavailable",
]);
const CHECK_STEP_PROBLEMS = new Set<string>([
  "signed-out",
  "too-old",
  "no-answer",
  "plan-limit",
  "billing",
  "org-plan-off",
  "timeout",
  "no-new-results",
  "stalled",
  "compaction",
  "no-marks",
  "isolation",
  "access",
  "beyond-reach",
  "reading",
  "no-documents",
  "local-mode",
  "taken-back",
  "outside",
  "unreadable",
  "service",
  "offline",
  "certificate",
  "safety",
  "refused",
  "evidence-unkept",
  "disk-full",
  "partly-checked",
  "changed",
  "too-much",
  "tools-unavailable",
  "check-unsupported",
  "managed-settings",
  "settings-unreadable",
  "settings-invalid",
  "bad-config",
  "missing",
  "unreachable",
  "newer-version",
  "failed",
  "user",
  "app-closed",
]);

export function parseCheckStep(raw: unknown): NoteCheckStep | undefined {
  if (!isRecord(raw) || typeof raw.state !== "string" || !CHECK_STEP_STATES.has(raw.state)) {
    return undefined;
  }
  const checkedBy =
    typeof raw.checkedBy === "string" && raw.checkedBy !== "" ? raw.checkedBy : undefined;
  const agent = typeof raw.agent === "string" && raw.agent !== "" ? raw.agent : undefined;
  const problem =
    typeof raw.problem === "string" && CHECK_STEP_PROBLEMS.has(raw.problem)
      ? (raw.problem as NoteCheckStepProblem)
      : undefined;
  const versions =
    isRecord(raw.versions) &&
    typeof raw.versions.found === "string" &&
    typeof raw.versions.lowest === "string"
      ? { found: raw.versions.found, lowest: raw.versions.lowest }
      : undefined;
  return {
    state: raw.state as NoteCheckStep["state"],
    ...(checkedBy && { checkedBy }),
    ...(raw.joined === true && { joined: true as const }),
    ...(raw.partly === true && { partly: true as const }),
    ...(problem && { problem }),
    ...(agent && { agent }),
    ...(versions && { versions }),
  };
}

export function checkedByOf(
  checker: AgentPairing | undefined,
  conversationPairing: Pick<AgentPairing, "id" | "name">,
): string | undefined {
  if (!checker) return undefined;
  return checker.id !== conversationPairing.id && checker.name !== conversationPairing.name
    ? checker.name
    : undefined;
}

export function checkingStepOf(
  checker: AgentPairing | undefined,
  conversationPairing: Pick<AgentPairing, "id" | "name">,
): NoteCheckStep {
  const checkedBy = checkedByOf(checker, conversationPairing);
  return { state: "checking", ...(checkedBy && { checkedBy }) };
}

export function checkStepFromOutcome(
  outcome: OwnAiNoteCheckEnd,
  conversationPairing: Pick<AgentPairing, "id" | "name">,
  fallbackChecker: AgentPairing | undefined,
  { landed, left }: { landed: boolean; left(): number },
): NoteCheckStep {
  if (
    outcome.kind === "link" ||
    (outcome.kind === "problem" &&
      (outcome.problem === "check-unsupported" || outcome.problem === "managed-settings"))
  ) {
    return { state: "unavailable" };
  }
  if (outcome.kind === "stopped") {
    const checkedBy = checkedByOf(fallbackChecker, conversationPairing);
    return {
      state: "stopped",
      problem: "user",
      ...(checkedBy && { checkedBy }),
      ...(fallbackChecker && { agent: fallbackChecker.name }),
    };
  }
  if (outcome.kind === "problem") {
    const checkedBy = checkedByOf(outcome.pairing, conversationPairing);
    return {
      state: "failed",
      problem: outcome.problem,
      agent: outcome.pairing.name,
      ...(checkedBy && { checkedBy }),
      ...(outcome.versions && { versions: outcome.versions }),
    };
  }
  const checkedBy = checkedByOf(outcome.pairing, conversationPairing);
  if (outcome.end.outcome === "landed") {
    return {
      state: "checked",
      ...(checkedBy && { checkedBy }),
      ...(left() > 0 && { partly: true as const }),
    };
  }
  if (outcome.end.outcome === "stopped") {
    return {
      state: "stopped",
      problem: outcome.end.problem ?? "user",
      agent: outcome.pairing.name,
      ...(checkedBy && { checkedBy }),
      ...((landed || outcome.end.marked) && { partly: true as const }),
    };
  }
  return {
    state: "failed",
    problem: outcome.end.problem ?? "failed",
    agent: outcome.pairing.name,
    ...(checkedBy && { checkedBy }),
    ...(outcome.end.marked && { partly: true as const }),
  };
}

export function applyCheckStep(step: CallStep, check: NoteCheckStep): void {
  step.check = check;
  if (check.state === "checking") {
    step.going = true;
    delete step.stopped;
    delete step.done;
    return;
  }
  delete step.going;
  if (check.state === "checked") {
    delete step.stopped;
    delete step.done;
    return;
  }
  if (check.state === "stopped") {
    step.stopped = true;
    delete step.done;
    return;
  }
  delete step.stopped;
  step.done = false;
}

/**
 * Whether a queued request's captured `checkAtSend` can still stand for `check_this_note` (#4138):
 * joins a Check that is still running, reuses one that landed when the Note has nothing left to
 * judge, and starts fresh after an edit in between or after a stopped/failed Check.
 */
export function canReuseCheckAtSend(
  check: OwnAiNoteCheck,
  mindId: string,
  toJudge?: (mindId: string) => number,
): boolean {
  const settled = check.settled();
  if (!settled) return true;
  if (settled.kind !== "complete" || settled.end.outcome !== "landed") return false;
  return (toJudge?.(mindId) ?? 0) === 0;
}

export function updatePersistedTurnSteps(
  db: Database,
  turnId: string,
  steps: readonly NoteStep[],
  stoppedTurn: boolean,
  now: string,
): boolean {
  const updated = db.get<{ id: string }>(
    `UPDATE own_ai_turns
     SET steps = ?, updated_at = ?
     WHERE id = ? AND deleted_at IS NULL
       AND EXISTS (
         SELECT 1 FROM own_ai_conversations c
         WHERE c.id = own_ai_turns.conversation_id AND c.deleted_at IS NULL
       )
     RETURNING id`,
    [JSON.stringify(persistedStepsOf(steps, stoppedTurn)), now, turnId],
  );
  return updated !== undefined;
}

/** Settles any `check_this_note` step still marked checking when IncarnaMind last closed (#4138). */
export function settleCheckingStepsOnStartup(db: Database, now: string): void {
  const rows = db.all<{ id: string; outcome: string; steps: string }>(
    `SELECT id, outcome, steps FROM own_ai_turns
     WHERE deleted_at IS NULL AND steps LIKE '%"check_this_note"%' AND steps LIKE '%"checking"%'`,
  );
  for (const row of rows) {
    const steps = parseTurnSteps(row.steps);
    let changed = false;
    for (const step of steps) {
      if (
        step.kind === "call" &&
        step.tool === "check_this_note" &&
        step.check?.state === "checking"
      ) {
        const { joined: _joined, ...check } = step.check;
        applyCheckStep(step, { ...check, state: "stopped", problem: "app-closed" });
        changed = true;
      }
    }
    if (changed) {
      updatePersistedTurnSteps(db, row.id, steps, row.outcome === "stopped", now);
    }
  }
}
