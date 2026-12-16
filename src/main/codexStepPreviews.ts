import type { OwnAiProgress } from "../core/adapters";
import type { NoteAction } from "../core/api";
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

/** Tracks Codex own steps (including multi-action mapped command steps) and emits their progress. */
export function createCodexOwnSteps(progress: ((step: OwnAiProgress) => void) | undefined) {
  const steps = new Map<
    string,
    { entries: readonly { id: string; action: NoteAction }[]; mapped: boolean; search?: true }
  >();
  const entriesFor = (id: string, actions: readonly NoteAction[]) =>
    actions.map((action, index) => ({ id: index === 0 ? id : `${id}:${index}`, action }));

  return {
    start(id: string, actions: readonly NoteAction[], mapped: boolean, search?: true) {
      const entries = entriesFor(id, actions);
      steps.set(id, { entries, mapped, ...(search && { search }) });
      for (const entry of entries) {
        progress?.({
          kind: "own",
          id: entry.id,
          action: entry.action,
          state: "going",
          ...(search && { search: true as const }),
        });
      }
    },
    dropProvisional(id: string) {
      const provisional = steps.get(id);
      if (!provisional?.mapped) return;
      for (const entry of provisional.entries) {
        progress?.({
          kind: "own",
          id: entry.id,
          action: entry.action,
          state: "dropped",
          preview: true,
          ...(provisional.search && { search: true as const }),
        });
      }
    },
    forgetMapped(id: string) {
      if (steps.get(id)?.mapped) steps.delete(id);
    },
    refuse(id: string, fallback: NoteAction) {
      const existing = steps.get(id);
      if (existing && existing.entries.length > 0) {
        for (const entry of existing.entries) {
          progress?.({
            kind: "own",
            id: entry.id,
            action: entry.action,
            state: "refused",
            ...(existing.search && { search: true as const }),
          });
        }
        return;
      }
      progress?.({ kind: "own", id, action: fallback, state: "refused" });
    },
    finishExisting(id: string, failed: boolean, output: string): boolean {
      const existing = steps.get(id);
      if (!existing) return false;
      steps.delete(id);
      for (const entry of existing.entries) {
        progress?.({
          kind: "own",
          id: entry.id,
          action: entry.action,
          state: failed ? "failed" : "done",
          ...(output && { output }),
          ...(existing.search && { search: true as const }),
        });
      }
      return true;
    },
    finishDirect(
      id: string,
      actions: readonly NoteAction[],
      failed: boolean,
      output: string,
      search?: true,
    ) {
      for (const entry of entriesFor(id, actions)) {
        progress?.({
          kind: "own",
          id: entry.id,
          action: entry.action,
          state: failed ? "failed" : "done",
          ...(output && { output }),
          ...(search && { search: true as const }),
        });
      }
    },
  };
}
