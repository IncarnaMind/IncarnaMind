import type { OwnAiProgress } from "../adapters";
import type { AgentToolName, NoteDoing, NoteStep } from "../api";
import type { ActiveCall } from "./ownAiTurnState";

type CallStep = Extract<NoteStep, { kind: "call" }>;
type ReasoningStep = Extract<NoteStep, { kind: "reasoning" }>;
type OwnStep = Extract<NoteStep, { kind: "own" }>;

/** Builds the `analysisPhase` callback for a `run_analysis` call in a Note conversation (#4213). */
export function analysisPhaseHandler(
  tool: AgentToolName,
  active: ActiveCall,
  step: CallStep,
  update: () => void,
): ((phase: "starting" | "running" | "still-starting" | "busy") => void) | undefined {
  if (tool !== "run_analysis") return undefined;
  return (phase) => {
    if (phase === "starting") {
      active.startingPython = true;
      step.startingPython = true;
    } else {
      delete active.startingPython;
      delete step.startingPython;
      if (phase === "still-starting") step.stillStarting = true;
      if (phase === "busy") step.pythonBusy = true;
    }
    update();
  };
}

/** Builds the live `NoteDoing` entry for an active server call. */
export function activeCallDoing(runningCall: ActiveCall, count: number): NoteDoing {
  return {
    kind: "call",
    tool: runningCall.tool,
    summary: runningCall.summary,
    count,
    ...(runningCall.documentIds &&
      runningCall.documentIds.length > 0 && { documentIds: runningCall.documentIds }),
    ...(runningCall.startingPython && { startingPython: true as const }),
  };
}

export function createNoteRunSteps() {
  const calls = new Map<string, { step: CallStep; steps: NoteStep[] }>();
  const recorded = new WeakSet<CallStep>();
  const runningOnServer = new WeakSet<CallStep>();
  const thoughts = new Map<string, ReasoningStep>();
  const titleOnly = new WeakSet<NoteStep>();
  const startedAt = new WeakMap<NoteStep, number>();
  const beginTiming = (step: NoteStep, reset = false) => {
    if (reset || !startedAt.has(step)) startedAt.set(step, performance.now());
  };
  const endTiming = (step: NoteStep) => {
    if (step.kind === "said" || step.kind === "reasoning" || step.durationMs !== undefined) return;
    const from = startedAt.get(step);
    if (from === undefined) return;
    step.durationMs = Math.max(0, Math.round(performance.now() - from));
  };
  const discardCall = (steps: NoteStep[], step: CallStep) => {
    const at = steps.indexOf(step);
    if (at !== -1) steps.splice(at, 1);
    if (step.id !== undefined) calls.delete(step.id);
  };

  return {
    discardCall,
    beginTiming,
    endTiming,
    /** What a call that has told only its title so far says of its row. */
    titled(step: OwnStep, progress: Extract<OwnAiProgress, { kind: "own" }>) {
      if (step.going && step.action.kind === "other") titleOnly.add(step);
      if (progress.state !== "going") {
        endTiming(step);
        delete step.going;
      }
      if (progress.state === "failed") step.failed = true;
      if (progress.output !== undefined) step.output = progress.output;
    },
    classified(step: NoteStep) {
      titleOnly.delete(step);
    },
    dropTitled(steps: NoteStep[], step: OwnStep): boolean {
      if (!titleOnly.has(step)) return false;
      titleOnly.delete(step);
      const at = steps.indexOf(step);
      if (at !== -1) steps.splice(at, 1);
      return true;
    },
    thought(steps: NoteStep[], progress: Extract<OwnAiProgress, { kind: "thinking" }>) {
      const { id, text, startedAt, completedAt } = progress;
      if (id === undefined) return;
      let step = thoughts.get(id);
      if (!step) {
        step = { kind: "reasoning", id, text: "", ...(startedAt !== undefined && { startedAt }) };
        thoughts.set(id, step);
        steps.push(step);
      }
      if (text !== undefined) step.text = text;
      if (completedAt !== undefined) {
        step.completedAt ??= completedAt;
        delete step.going;
      } else if (step.completedAt === undefined) {
        step.going = true;
      }
    },
    streamedCall(steps: NoteStep[], id: string, tool: AgentToolName) {
      let step = calls.get(id)?.step;
      if (!step) {
        step = steps.find(
          (each): each is CallStep =>
            each.kind === "call" && each.tool === tool && each.id === undefined && !!each.going,
        ) ?? { kind: "call", tool, summary: "", going: true };
        if (step.id === undefined && !steps.includes(step)) steps.push(step);
        beginTiming(step);
        step.id = id;
        calls.set(id, { step, steps });
      }
      return step;
    },
    startedCall(steps: NoteStep[], tool: AgentToolName) {
      const preview = steps.find(
        (step): step is CallStep =>
          step.kind === "call" && step.tool === tool && !!step.going && !runningOnServer.has(step),
      );
      if (preview) {
        runningOnServer.add(preview);
        beginTiming(preview);
        return preview;
      }
      const step: CallStep = { kind: "call", tool, summary: "", going: true };
      runningOnServer.add(step);
      beginTiming(step);
      steps.push(step);
      return step;
    },
    recordedCall(steps: NoteStep[], result: CallStep, started?: CallStep) {
      const candidates = steps.filter(
        (step): step is CallStep =>
          step.kind === "call" && step.tool === result.tool && !recorded.has(step),
      );
      const documents = result.documentIds ?? (result.documentId ? [result.documentId] : []);
      const step =
        started ??
        candidates.find(
          (each) =>
            documents.length > 0 &&
            each.documentIds?.length === documents.length &&
            documents.every((id) => each.documentIds?.includes(id)),
        ) ??
        candidates.find((each) => each.summary !== "" && each.summary === result.summary) ??
        candidates.find((each) => each.summary === "") ??
        (candidates.length === 1 ? candidates[0] : undefined);
      if (step) {
        const { stillStarting, pythonBusy } = step;
        delete step.documentIds;
        delete step.startingPython;
        Object.assign(step, result);
        if (stillStarting || pythonBusy) {
          if (stillStarting) step.stillStarting = true;
          if (pythonBusy) step.pythonBusy = true;
          delete step.done;
        }
        if (step.durationMs === undefined) endTiming(step);
        delete step.going;
        recorded.add(step);
      } else {
        recorded.add(result);
        steps.push(result);
      }
      return step ?? result;
    },
    finishCall(id: string, failed: boolean) {
      const entry = calls.get(id);
      if (!entry) return undefined;
      const { step, steps } = entry;
      if (step.tool === "check_this_note" && step.check?.state === "checking") {
        return steps;
      }
      if (!failed && !recorded.has(step)) {
        if (!runningOnServer.has(step)) {
          discardCall(steps, step);
        }
        return steps;
      }
      if (failed && step.done === undefined) step.done = false;
      endTiming(step);
      delete step.startingPython;
      delete step.going;
      return steps;
    },
    finishOwn(step: OwnStep, failed: boolean) {
      const notRun =
        step.by === "deny" ||
        step.by === "refused" ||
        step.by === "stopped" ||
        step.by === "closed";
      if (!notRun) endTiming(step);
      delete step.going;
      if (failed && !notRun) step.failed = true;
    },
    hasRecordedCall(steps: readonly NoteStep[], tool: AgentToolName) {
      return steps.some((step) => step.kind === "call" && step.tool === tool && recorded.has(step));
    },
    settle(steps: NoteStep[], as: "stopped" | "failed" = "stopped") {
      for (const step of [...steps]) {
        if (step.kind === "call" && step.tool === "hand_over_file" && !recorded.has(step)) {
          discardCall(steps, step);
          continue;
        }
        // A call known only by its title may never have run.
        if (step.kind === "own" && step.going && titleOnly.has(step)) {
          steps.splice(steps.indexOf(step), 1);
          continue;
        }
        if (step.kind === "reasoning" && step.going) {
          step.completedAt = Date.now();
          delete step.going;
        }
        if ((step.kind === "call" || step.kind === "libraryIndex") && step.going) {
          if (
            step.kind === "call" &&
            step.tool === "check_this_note" &&
            step.check?.state === "checking"
          ) {
            continue;
          }
          endTiming(step);
          if (step.kind === "call") delete step.startingPython;
          if (as === "failed") {
            if (step.done === undefined) step.done = false;
          } else {
            step.stopped = true;
          }
          delete step.going;
        }
        if (step.kind === "own" && step.going) {
          if (as === "failed") {
            if (
              step.by !== "deny" &&
              step.by !== "refused" &&
              step.by !== "stopped" &&
              step.by !== "closed"
            ) {
              endTiming(step);
              step.failed = true;
            }
          } else {
            if (
              step.by !== "deny" &&
              step.by !== "refused" &&
              step.by !== "stopped" &&
              step.by !== "closed"
            ) {
              endTiming(step);
            }
            step.stopped = true;
          }
          delete step.going;
        }
      }
    },
  };
}
