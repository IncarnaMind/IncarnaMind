import type { OwnAiProgress } from "../core/adapters";
import type { NoteAction } from "../core/api";
import { object } from "./agentCommand";
import { toolOutput } from "./toolOutput";

/** What a finished ACP call returned, from wherever the program put it. */
export function acpToolOutput(call: Record<string, unknown>): string {
  const raw = object(call.rawOutput);
  return (
    toolOutput(call.content) ||
    toolOutput(call.rawOutput) ||
    toolOutput([{ text: raw.stdout }, { text: raw.stderr }])
  );
}

/** The rows of calls that have told only a title so far, which says nothing of what they do. */
export function createAcpTitlePreviews(publish: ((step: OwnAiProgress) => void) | undefined) {
  const titles = new Map<string, NoteAction>();
  return {
    started(id: string, title: string) {
      if (title === "" || titles.has(id)) return;
      const action: NoteAction = { kind: "other", value: title };
      titles.set(id, action);
      publish?.({ kind: "own", id, action, state: "going", preview: true });
    },
    /** Drops a preview whose call turned out to be one of IncarnaMind's own Tools. */
    drop(id: string) {
      const action = titles.get(id);
      if (!action) return;
      titles.delete(id);
      publish?.({ kind: "own", id, action, state: "dropped", preview: true });
    },
    /** Lets the call's title go, and gives ways to drop or finish its row where no other step does. */
    ended(id: string) {
      const action = titles.get(id);
      titles.delete(id);
      return {
        drop: () => {
          if (!action) return;
          publish?.({ kind: "own", id, action, state: "dropped", preview: true });
        },
        finish: (state: "done" | "failed", output: string) => {
          if (!action) return;
          publish?.({
            kind: "own",
            id,
            action,
            state,
            preview: true,
            ...(output && { output }),
          });
        },
      };
    },
    clear: () => titles.clear(),
  };
}

export interface AcpOwnStepFlags {
  conversationOnly?: boolean;
  search?: boolean;
}

/** Tracks classified ACP own steps and publishes their progress with conversation-only and search flags. */
export function createAcpOwnSteps(publish: ((step: OwnAiProgress) => void) | undefined) {
  const steps = new Map<
    string,
    { action: NoteAction; conversationOnly: boolean; search: boolean }
  >();
  const emit = (
    id: string,
    action: NoteAction,
    state: "going" | "done" | "failed" | "refused",
    output: string,
    conversationOnly: boolean,
    search: boolean,
  ) => {
    publish?.({
      kind: "own",
      id,
      action,
      state,
      ...(output && { output }),
      ...(conversationOnly && { conversationOnly: true as const }),
      ...(search && { search: true as const }),
    });
  };
  return {
    has: (id: string) => steps.has(id),
    clear: () => steps.clear(),
    start(id: string, action: NoteAction, flags: AcpOwnStepFlags = {}) {
      const conversationOnly = flags.conversationOnly === true;
      const search = flags.search === true;
      steps.set(id, { action, conversationOnly, search });
      emit(id, action, "going", "", conversationOnly, search);
    },
    recordAsk(id: string, action: NoteAction, search: boolean) {
      const existing = steps.get(id);
      if (existing) {
        steps.set(id, { ...existing, action, search: existing.search || search });
        return;
      }
      steps.set(id, { action, conversationOnly: false, search });
      emit(id, action, "going", "", false, search);
    },
    refuse(id: string, fallback: NoteAction, search: boolean) {
      const existing = steps.get(id);
      emit(
        id,
        existing?.action ?? fallback,
        "refused",
        "",
        false,
        Boolean(existing?.search || search),
      );
    },
    finishExisting(
      id: string,
      transform: (action: NoteAction) => NoteAction,
      state: "done" | "failed",
      output: string,
      search: boolean,
    ): boolean {
      const existing = steps.get(id);
      if (!existing) return false;
      steps.delete(id);
      emit(
        id,
        transform(existing.action),
        state,
        output,
        existing.conversationOnly,
        existing.search || search,
      );
      return true;
    },
    finishOne(
      id: string,
      action: NoteAction,
      state: "done" | "failed",
      output: string,
      flags: AcpOwnStepFlags = {},
    ) {
      emit(id, action, state, output, flags.conversationOnly === true, flags.search === true);
    },
    finishMatching(predicate: (id: string) => boolean, state: "done" | "failed") {
      for (const [id, entry] of [...steps.entries()]) {
        if (!predicate(id)) continue;
        steps.delete(id);
        emit(id, entry.action, state, "", entry.conversationOnly, entry.search);
      }
    },
  };
}
