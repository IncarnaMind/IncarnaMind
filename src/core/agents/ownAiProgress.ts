import type { OwnAiEnd, OwnAiModel } from "../adapters";
import type { NoteAction, OwnAiDraftChangeDelta } from "../api";

/**
 * What a run is doing, as its stream says while it goes: the words it writes to the User (between
 * its Tool calls, or its reply as it comes), Tool call updates and reasoning as it arrives; and,
 * at most about once a second, that something came at all.
 * Between "compacting" and "compacted", Claude Code condenses its conversation, saying nothing.
 */
export type OwnAiProgress =
  | { kind: "heard" }
  | { kind: "compacting" }
  | { kind: "compacted" }
  | { kind: "said"; text: string }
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
  /** The Passage of the quote a call of IncarnaMind's server is writing, as it streams (#3677). */
  | { kind: "quoting"; passageId: string }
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
  | { kind: "outside" }
  /** IncarnaMind removed autorun files (hooks/extensions) from the conversation folder before start (#4049). */
  | { kind: "removedAutorun"; paths: readonly string[]; omitted?: number; failedPath?: string };

/**
 * Whether a run's step comes only once the agent has begun its session, and so keeps it: its
 * models, its mode and a word that something came are told before that too.
 */
export const PROGRESS_BEGUN: Record<OwnAiProgress["kind"], boolean> = {
  heard: false,
  models: false,
  mode: false,
  modeRefused: false,
  model: true,
  thinking: true,
  said: true,
  tool: true,
  writing: true,
  draft: true,
  draftEnd: false,
  quoting: true,
  own: true,
  compacting: true,
  compacted: true,
  taken: true,
  answered: true,
  background: true,
  outside: true,
  removedAutorun: false,
};

/**
 * Only these progress kinds — plus `tool` / `writing` naming one of `AGENT_TOOLS` — keep a
 * conversation's read set known (#4050). Any own step, background task, `outside` step, other
 * tool name, or unseen kind flips the conversation unknown permanently.
 */
export const ALLOWED_CONVERSATION_PROGRESS: ReadonlySet<OwnAiProgress["kind"]> = new Set([
  "heard",
  "taken",
  "answered",
  "compacting",
  "compacted",
  "models",
  "modeRefused",
  "mode",
  "model",
  "said",
  "thinking",
  "quoting",
  "draft",
  "draftEnd",
  "removedAutorun",
]);
