import type { OwnAiProgress } from "../adapters";
import type { AgentToolName, NoteStep } from "../api";

type CallStep = Extract<NoteStep, { kind: "call" }>;
type ReasoningStep = Extract<NoteStep, { kind: "reasoning" }>;

export function createNoteRunSteps() {
  const calls = new Map<string, CallStep>();
  const recorded = new WeakSet<CallStep>();
  const runningOnServer = new WeakSet<CallStep>();
  const thoughts = new Map<string, ReasoningStep>();

  return {
    thought(steps: NoteStep[], progress: Extract<OwnAiProgress, { kind: "thinking" }>) {
      const { id, text = "", startedAt, completedAt } = progress;
      if (id === undefined) return;
      let step = thoughts.get(id);
      if (!step) {
        step = { kind: "reasoning", id, text, ...(startedAt !== undefined && { startedAt }) };
        thoughts.set(id, step);
        steps.push(step);
      }
      step.text = text;
      if (completedAt !== undefined) {
        step.completedAt ??= completedAt;
        delete step.going;
      } else if (step.completedAt === undefined) {
        step.going = true;
      }
    },
    streamedCall(steps: NoteStep[], id: string, tool: AgentToolName) {
      let step = calls.get(id);
      if (!step) {
        step = steps.find(
          (each): each is CallStep =>
            each.kind === "call" && each.tool === tool && each.id === undefined && !!each.going,
        ) ?? { kind: "call", tool, summary: "", going: true };
        if (step.id === undefined && !steps.includes(step)) steps.push(step);
        step.id = id;
        calls.set(id, step);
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
        return undefined;
      }
      const step: CallStep = { kind: "call", tool, summary: "", going: true };
      runningOnServer.add(step);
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
        Object.assign(step, result);
        delete step.going;
        delete step.inputLength;
        recorded.add(step);
      } else {
        recorded.add(result);
        steps.push(result);
      }
    },
    settle(steps: NoteStep[]) {
      for (const step of steps) {
        if (step.kind === "reasoning" && step.going) {
          step.completedAt = Date.now();
          delete step.going;
        }
        if ((step.kind === "call" || step.kind === "own") && step.going) {
          step.stopped = true;
          delete step.going;
        }
      }
    },
  };
}
