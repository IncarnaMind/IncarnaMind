import type { AgentToolName, NoteAction, NoteReadBatch } from "./api";

/**
 * What the active request in a Note's conversation is doing right now: a Tool call, a step of the
 * AI's own, writing a change or a new Note, checking a quote, checking a Note, streaming the
 * AI's own words to the User, thinking, compacting, or waiting on background work.
 */
export type NoteDoing =
  | {
      kind: "call";
      tool: AgentToolName;
      summary: string;
      count: number;
      documentIds?: readonly string[];
      readBatch?: NoteReadBatch;
      startingPython?: true;
    }
  /** A step with a tool of its own (#3653). */
  | { kind: "own"; action: NoteAction }
  | { kind: "said"; text: string }
  /** `summary`: what the AI said of its thinking so far, where its agent gives it (#3677). */
  | { kind: "thinking"; summary?: string }
  /** The paragraph a change or a new Note is at, as the AI writes it (#3677). */
  | { kind: "writing"; tool: AgentToolName; text: string }
  /** The Document of the quote the AI is writing, by its name (#3677). */
  | { kind: "quoting"; document: string }
  /** Checking a Note's sentences, counting across hand-overs (#4057). */
  | { kind: "checking"; done: number; total: number }
  /** The write or check result is already on the Note while the AI finishes its closing line (#4213). */
  | { kind: "landed"; what: "written" | "checked" }
  | { kind: "compacting" }
  /** Reading the conversation's mirrored Library index file (#4392). */
  | { kind: "libraryIndex" }
  /**
   * It answered with `reply`, and waits on work it put in the background (#3903): `command`, that
   * work is a command it started so.
   */
  | { kind: "background"; reply: string; command: boolean };
