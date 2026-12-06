import type { OwnAiProgress } from "../core/adapters";
import { object } from "./agentCommand";
import { createStreamedThinking } from "./streamedThinking";
import { toolOutput } from "./toolOutput";

const text = (value: unknown) => (typeof value === "string" ? value : "");

export function createCodexStepPreviews(progress: ((step: OwnAiProgress) => void) | undefined) {
  const thinking = createStreamedThinking(progress);
  const rawThought = createStreamedThinking(progress);
  const rawReasoning = new Set<string>();
  const commandOutputs = new Map<string, string>();

  const finishThinking = () => {
    thinking.finishOpen();
    rawThought.finishOpen();
  };

  return {
    startThinking(id: string) {
      if (id !== "") thinking.start(id);
    },
    finishThinking,
    finishReasoning(id: string, item: Record<string, unknown>) {
      const summary = Array.isArray(item.summary) ? item.summary.map(text).join("\n") : "";
      const content = Array.isArray(item.content) ? item.content.map(text).join("\n") : "";
      (rawReasoning.delete(id) ? rawThought : thinking).finish(id, content || summary);
    },
    appendReasoning(id: string, raw: boolean, delta: string) {
      if (id === "") return;
      if (raw) {
        if (!rawReasoning.has(id)) {
          rawReasoning.add(id);
          thinking.forget(id);
        }
        rawThought.append(id, delta);
      } else if (!rawReasoning.has(id)) {
        thinking.append(id, delta);
      }
    },
    appendOutput(id: string, delta: string) {
      if (id !== "") commandOutputs.set(id, toolOutput((commandOutputs.get(id) ?? "") + delta));
    },
    takeOutput(id: string, item: Record<string, unknown>) {
      const streamed = commandOutputs.get(id);
      commandOutputs.delete(id);
      return (
        toolOutput(item.aggregatedOutput) ||
        toolOutput(object(item.error).message) ||
        toolOutput(object(item.result).content) ||
        toolOutput(item.contentItems) ||
        toolOutput(streamed) ||
        toolOutput(
          Array.isArray(item.changes)
            ? item.changes.map((change) => ({ text: object(change).diff }))
            : undefined,
        )
      );
    },
    reset() {
      finishThinking();
      rawReasoning.clear();
      commandOutputs.clear();
    },
  };
}
