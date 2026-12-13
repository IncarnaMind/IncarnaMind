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
