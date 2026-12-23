import type { OwnAiEnd, OwnAiFailure, OwnAiLimit, OwnAiModel } from "../adapters";
import type { NoteAction, OwnAiDraftChangeDelta } from "../api";

export interface OwnAiFailedEnd {
  kind: "failed";
  reason: OwnAiFailure;
  limit?: OwnAiLimit;
  /**
   * The program's own sentence, for a reason with no words of ours (#4995): one line the host has
   * cleaned of what it may quote of the User's, for the screen alone and never kept.
   */
  said?: string;
  handOnQueued?: true;
}

/**
 * What a run is doing, as its stream says while it goes: the words it writes to the User (between
 * its Tool calls, or its reply as it comes), Tool call updates and reasoning as it arrives; and,
 * at most about once a second, that something came at all.
 * Between "compacting" and "compacted", Claude Code condenses its conversation, saying nothing.
 */
export type OwnAiProgress =
  | { kind: "heard" }
  /** The program can't reach its AI service and tries again (`now`), or reached it after that. */
  | { kind: "unreached"; now: boolean }
  | { kind: "compacting" }
  | { kind: "compacted" }
  | { kind: "said"; text: string; delta?: string; partId?: string }
  /** A call of IncarnaMind's server as it starts, receives input or ends. */
  | {
      kind: "tool";
      name: string;
      id?: string;
      input?: Record<string, unknown>;
      done?: true;
      failed?: true;
    }
  /**
   * The AI thinks. `text`: the summary of its thinking so far, in its own words, where the agent
   * gives one (#3677); "" as a new stretch of thinking begins.
   */
  | { kind: "thinking"; text?: string; id?: string; startedAt?: number; completedAt?: number }
  /** The paragraph a call of IncarnaMind's server writing into a Note is at, as it streams (#3677). */
  | { kind: "writing"; tool: string; text: string }
  /** Incremental `propose_changes` text streamed directly into the Note render layer (#4046). */
  | {
      kind: "draft";
      callId: string;
      mindId: string;
      version?: string;
      changes: readonly OwnAiDraftChangeDelta[];
    }
  /** Ends a streamed draft whose call stopped before executing (#4046). */
  | { kind: "draftEnd"; callId: string }
  /** The model the run answers on, as its start names it. */
  | { kind: "model"; model: string }
  /** The models the agent offers, as it answered `listModels` before the prompt went. */
  | { kind: "models"; models: OwnAiModel[] }
  /**
   * A step of a run with its own abilities (#3653), by the id its stream gives the call: begun,
   * ended, ended with an error, or asked about in a way IncarnaMind can't show, and so denied.
   */
  | {
      kind: "own";
      id: string;
      action: NoteAction;
      preview?: true;
      state: "going" | "done" | "failed" | "refused" | "dropped";
      output?: string;
      /** True when IncarnaMind's per-program exempt list treats this tool as reading nothing outside the conversation (#4050). */
      conversationOnly?: true;
      /** True for a file search or folder listing: never maps to a Document read (#4392). */
      search?: true;
    }
  /** The agent's own permission mode, as it names it at its start and as it changes. */
  | { kind: "mode"; mode: string }
  /** The agent refused to switch to `mode`, by its own code for why (#3765). */
  | { kind: "modeRefused"; mode: string; reason: string }
  /**
   * The agent took a request sent while the run goes, by the id it was sent with (#3765): what the
   * run does from now on is for that request.
   */
  | { kind: "taken"; id: string }
  /**
   * A request of the run ended before the last did (#3765), and the agent goes on to one it hasn't
   * taken yet; `run` resolves with the last.
   */
  | { kind: "answered"; end: OwnAiEnd }
  /**
   * The AI answered, and the run reads on while work it put in the background still runs (#3903):
   * `reply`, the request's words so far.
   */
  | { kind: "background"; reply: string }
  /**
   * A tool call, subagent, or item outside IncarnaMind's own Tools that didn't map to a shown
   * `own` step (#4050): marks the conversation's read set unknown without altering its step list.
   */
  | { kind: "outside" };
