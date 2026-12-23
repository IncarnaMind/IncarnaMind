import type { AgentPairing, NoteStep, NoteTurnEvent, NoteTurnStepsEvent } from "../api";
import type { Database } from "../storage";
import { isNewerVersionCheckEnd } from "./newerVersionCheck";
import type { Taken } from "./ownAiTurnState";
import type { OwnAiNoteCheck, OwnAiNoteCheckEnd } from "./ownRunPrompts";
import { USER_STOP } from "./runStop";
import {
  applyCheckStep,
  canReuseCheckAtSend,
  checkingStepOf,
  checkStepFromOutcome,
  updatePersistedTurnSteps,
} from "./wholeCheckStep";

type CallStep = Extract<NoteStep, { kind: "call" }>;

export interface WholeCheckControllerDeps {
  db: Database;
  conversationId: string;
  mindId: string;
  pairing: Pick<AgentPairing, "id" | "name">;
  signal: AbortSignal;
  lifetime: AbortSignal;
  now(): string;
  toJudge?(mindId: string): number;
  checkInProgress?(mindId: string): OwnAiNoteCheck | undefined;
  isCurrent(of: Taken): boolean;
  isDeleting(conversationId: string): boolean;
  heard(): void;
  tellWorking(delay?: number): void;
  shownSteps(steps: readonly NoteStep[], growing: boolean): NoteStep[];
  endTiming(step: NoteStep): void;
  discardCall(steps: NoteStep[], step: CallStep): void;
  lastEnded: Map<string, NoteTurnEvent>;
  stepsChanged?(event: NoteTurnStepsEvent): void;
  changed?(conversationId: string): void;
}

/** Coordinates `check_this_note` step lifecycle, polling deduplication, and post-turn settlement (#4138). */
export function createWholeCheckController(deps: WholeCheckControllerDeps) {
  const publishPostTurnCheckStep = (of: Taken) => {
    if (!of.ended || deps.lifetime.aborted || deps.isDeleting(deps.conversationId)) return;
    if (
      !updatePersistedTurnSteps(deps.db, of.turnId, of.steps, of.endedStopped === true, deps.now())
    ) {
      return;
    }
    const steps = deps.shownSteps(of.steps, false);
    const currentLast = deps.lastEnded.get(deps.conversationId);
    if (currentLast?.turnId === of.turnId) {
      deps.lastEnded.set(deps.conversationId, { ...currentLast, steps });
    }
    deps.stepsChanged?.({
      conversationId: deps.conversationId,
      turnId: of.turnId,
      steps,
    });
    deps.changed?.(deps.conversationId);
  };

  const reuseStep = (of: Taken): CallStep | undefined => {
    if (!of.wholeCheck) return undefined;
    for (const extra of [...of.steps]) {
      if (
        extra.kind === "call" &&
        extra.tool === "check_this_note" &&
        extra !== of.wholeCheck.step &&
        extra.going
      ) {
        deps.discardCall(of.steps, extra);
      }
    }
    return of.wholeCheck.step;
  };

  const checkThisNote = (
    of: Taken,
    start: (mindId: string) => OwnAiNoteCheck,
    step: CallStep,
  ): OwnAiNoteCheck => {
    if (of.wholeCheck) return of.wholeCheck.check;
    const reuse =
      of.checkAtSend && canReuseCheckAtSend(of.checkAtSend, deps.mindId, deps.toJudge)
        ? of.checkAtSend
        : undefined;
    const running = deps.checkInProgress?.(deps.mindId);
    const check = reuse ?? start(deps.mindId);
    const settledNow = check.settled();
    const joined = reuse !== undefined || check === running;
    const landed = () => (check.progress()?.done ?? 0) > 0;
    const showChecking = () =>
      applyCheckStep(step, {
        ...checkingStepOf(check.pairing(), deps.pairing),
        ...(joined && { joined: true as const }),
        ...(landed() && { partly: true as const }),
      });
    const showEnd = (outcome: OwnAiNoteCheckEnd) =>
      applyCheckStep(
        step,
        checkStepFromOutcome(outcome, deps.pairing, check.pairing(), {
          landed: landed(),
          left: () => deps.toJudge?.(deps.mindId) ?? 0,
        }),
      );
    const watched = { check, pending: settledNow === undefined, step };
    of.wholeCheck = watched;
    if (settledNow !== undefined) {
      showEnd(settledNow);
      if (isNewerVersionCheckEnd(settledNow)) of.newerVersion = true;
      if (settledNow.kind === "complete" && settledNow.end.outcome === "landed") {
        of.landedOnNote = "checked";
      }
      return check;
    }
    showChecking();
    const unwatch = check.watch(() => {
      if (!watched.pending || of.wholeCheck !== watched) return;
      const first = landed() && !step.check?.partly;
      if (first) showChecking();
      if (deps.isCurrent(of) && !deps.signal.aborted) {
        deps.heard();
        deps.tellWorking();
      } else if (first) publishPostTurnCheckStep(of);
    });
    const unwatchPairing = check.watchPairing(() => {
      if (!watched.pending || of.wholeCheck !== watched) return;
      showChecking();
      if (deps.isCurrent(of)) deps.tellWorking();
      else publishPostTurnCheckStep(of);
    });
    const onAbort = () => {
      if (!check.userJoined || deps.signal.reason === USER_STOP) check.stop();
    };
    deps.signal.addEventListener("abort", onAbort, { once: true });
    void check.result.then((outcome) => {
      watched.pending = false;
      unwatch();
      unwatchPairing();
      deps.signal.removeEventListener("abort", onAbort);
      showEnd(outcome);
      deps.endTiming(step);
      if (deps.isCurrent(of) && of.wholeCheck === watched) {
        if (isNewerVersionCheckEnd(outcome)) of.newerVersion = true;
        if (outcome.kind === "complete" && outcome.end.outcome === "landed") {
          of.landedOnNote = "checked";
          if (of.activeCalls.length === 0) {
            of.doing = { kind: "landed", what: "checked" };
            deps.tellWorking(0);
          } else {
            deps.tellWorking();
          }
        } else {
          deps.tellWorking();
        }
      } else {
        publishPostTurnCheckStep(of);
      }
    });
    return check;
  };

  const handleHeard = (of: Taken, summary: string, started?: CallStep): boolean => {
    if (!of.wholeCheck) return false;
    if (started && started !== of.wholeCheck.step) {
      deps.discardCall(of.steps, started);
      return true;
    }
    if (of.wholeCheck.step.summary === "" && summary !== "") {
      of.wholeCheck.step.summary = summary;
    }
    if (!of.wholeCheck.pending) {
      deps.endTiming(of.wholeCheck.step);
      deps.tellWorking();
    }
    return true;
  };

  return { checkThisNote, reuseStep, handleHeard };
}
