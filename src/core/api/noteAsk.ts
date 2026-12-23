import type { NoteConversationClientId } from "../agents/clientDefinitions";
import type { NoteQuestion } from "../agents/noteAskOptions";
import type { NoteRequestPurpose } from "../agents/noteAskPurpose";
import type { NoteComposedRequest, NoteQuoteCheck } from "../agents/noteAskRestoreTypes";
import type { NoteActionLibrary, NoteStep } from "../agents/noteStep";
import type { NoteDoing } from "../noteDoingTypes";
import type { AgentClientId } from "./agents";
import type { HandedFile } from "./canvases";
import type { SearchScope } from "./comparison";
import type { Citation } from "./figures";
import type {
  NoteChangeApplied,
  NoteFixRequest,
  NoteReviseProposal,
  NoteSelectionBlock,
  NoteTurnChange,
  NoteTurnProblem,
  NoteTurnReading,
  ProgramQuiet,
} from "./noteCheckEvents";
import type { AgentToolName } from "./noteTurns";

/**
 * When a tool ask card targets IncarnaMind's own MCP server with a known Tool name (#4850),
 * carries the Tool and its resolved target so the card uses plain words matching the step list.
 * Never set for another server or an unknown tool name.
 */
export interface NoteActionOurTool {
  tool: AgentToolName;
  /** Resolved target Note id when this Tool targets a specific Note (#4850). */
  mindId?: string;
  /** True when the target Note is the Note the request belongs to (checked against the Note in front). */
  thisNote?: true;
  /** Resolved target Document id(s) when this Tool targets specific Documents (#4887). */
  documentIds?: readonly string[];
  /** Target Note title, Document name, file name, or search query. */
  target?: string;
  /** Number of additional Documents beyond `target` when reading several Documents (#4862). */
  more?: number;
}

/**
 * What the User's own AI does, or asks to do, with a tool of its own in a Note's conversation
 * (#3653): a command; a file it writes anew, changes or reads (`value` its path, from the
 * conversation's folder when `inFolder`); a web page it opens (`host` its site) or a web search;
 * a tool of a server the User set up in it; a skill of the User's; any other tool, by name.
 */
export interface NoteAction {
  kind:
    | "command"
    | "write"
    | "change"
    | "read"
    | "find"
    | "list"
    | "web"
    | "search"
    | "tool"
    | "skill"
    | "other";
  /** Exactly what it would run, write, read, open or search, or the tool's or skill's name: whole. */
  value: string;
  /** For a file: it is in the conversation's own folder. */
  inFolder?: boolean;
  /** For a file search or listing (`find` / `list`): resolved target path and query kept apart. */
  path?: string;
  query?: string;
  /** For a Codex `find` / `list` step: the shell command shown when the step is opened. */
  command?: string;
  /**
   * For a `find` or `list` step inside the conversation's mirrored Library files (#4392): the
   * Library-facing name(s) shown on the closed row while `value` / `command` keep the raw details.
   */
  library?: NoteActionLibrary;
  /** For a web page, or a command that would reach a site: the site. */
  host?: string;
  /** For a command: the folder it runs in, where that isn't the conversation's own. */
  folder?: string;
  /** For a tool: the server it is on, and the input it would send, one row per field. */
  server?: string;
  input?: { name: string; value: string }[];
  /** Present only for a known IncarnaMind Tool on IncarnaMind's own run server (#4850). */
  ourTool?: NoteActionOurTool;
  /**
   * For a file it writes or changes: a new file, a whole file written again, or lines changed, in
   * `count` lines; a text changed everywhere it appears; a notebook's cell added, written again, or
   * deleted. `count` is 0 where it says nothing.
   */
  size?: {
    kind: "new" | "whole" | "changes" | "everywhere" | "cellNew" | "cellWhole" | "cellGone";
    count: number;
  };
  /** For a change: the lines taken out ("- ") and put in ("+ "). */
  change?: string;
  /** For a file it writes: what it writes, whole. */
  content?: string;
  /**
   * For a file, or a command that names one: the command-line AI that reads it as its own, which
   * may not be the one asking (Claude Code's CLAUDE.md, .claude/ and .mcp.json; Codex's .codex/,
   * .agents/ and its own home; OpenCode's opencode.json, .opencode/, config folder and opencode.db).
   */
  steers?: NoteConversationClientId | "gemini-shared";
  /** For a file: where it really leads can't be told (a loop of links, say), so it is asked about. */
  unsure?: true;
  /** For a command: it keeps running in the background, or runs outside the AI's own sandbox. */
  background?: true;
  unsandboxed?: true;
  /** For kind `"other"`: the program is asking the User a direct question rather than running a tool. */
  question?: true;
  /** For a command: what the AI says it does, in its own words, as its own prompt shows them. */
  description?: string;
  /** For a command: why the AI says it asks, in its own words. */
  reason?: string;
  /** The program asked to run a step without sending what it would run or its arguments. */
  noDetail?: true;
}

/**
 * Where an answer the AI suggests keeps what it allows: until the request ends; in the AI's own
 * settings in the conversation's folder, which is the conversation's own; or in the User's own
 * settings for it, wherever it runs.
 */
export type NoteKept = "request" | "conversation" | "everywhere";

/**
 * What a rule the AI suggests covers: commands that start with `start`, one exact command, pages
 * on a site, one tool of a server, web searches, reading or changing the files in a folder (`""`:
 * the conversation's own), changing one file; or a rule the card can't say in plain words, as it is.
 */
export type NoteRule =
  | { kind: "commands"; start: string }
  | { kind: "command"; value: string }
  | { kind: "site"; host: string }
  | { kind: "tool"; tool: string; server: string }
  | { kind: "searches" }
  | { kind: "files"; change: boolean; folder: string }
  | { kind: "file"; path: string }
  | { kind: "rule"; rule: string };

/**
 * An answer the AI's own question suggests, as it gave it (#3653): rules it won't ask about again,
 * a mode of its own, folders it then works in; or another change to its settings, as it is.
 */
export type NoteSuggested =
  | { kind: "rules"; kept: NoteKept; rules: NoteRule[] }
  | { kind: "mode"; kept: NoteKept; mode: string }
  /** Folders as `files` names them, `""` the conversation's own. */
  | { kind: "folders"; kept: NoteKept; folders: string[] }
  | { kind: "other"; kept: NoteKept; text: string };

/**
 * A Citation in a reply at a Note's foot, as IncarnaMind gave it: its Document's name, its quote,
 * and the Citation a Note would hold, found in that Document now: its card, and the place to open
 * it at, a Transcript's being its line's time (`{ kind: "time", from, to, speaker? }`, ms into the
 * call).
 */
export interface NoteCitation {
  token: string;
  documentName: string;
  quote: string;
  citation: Citation;
}

export interface NoteTurnLimit {
  kind?: "plan" | "key";
  resetsAt?: string;
}

/** One request in a conversation with the User's own AI and how it went (ADR-0034, #3731). */
export interface NoteTurn {
  id: string;
  /** The Note this request was asked from. */
  mindId: string;
  /** Its current title, or its title when asked if deleted since. */
  mindTitle: string;
  /** True when that Note is no longer live. */
  mindDeleted: boolean;
  /** What the User typed, and the words selected then ("" for none). */
  request: string;
  quote: string;
  /** The agent's last words. */
  reply: string;
  /**
   * "held": sent while another request ran, and held by IncarnaMind until that reply ends: the User
   * may still send it at once, change it or discard it (#3765). "waiting": sent at once into the
   * request running (or still being prepared), and not yet taken by its AI. "unsent": it could
   * never be sent (its run failed, IncarnaMind quit, the AI went), so it never reached the AI.
   */
  outcome: "working" | "landed" | "stopped" | "failed" | "held" | "waiting" | "unsent";
  problem: NoteTurnProblem | null;
  /** ISO 8601, UTC. */
  at: string;
  /**
   * The reply's Citations IncarnaMind verified for this connection, each by its token; a `[cite:…]`
   * in the reply that isn't here is not one of them, and is not shown as a Citation.
   */
  citations: NoteCitation[];
  /**
   * The Yjs document update of this reply once checked, holding its Blocks, Citations, `ClaimCheck`
   * marks and `MindCheckRun` (#3889). Null before the reply has been checked.
   */
  checkDoc: Uint8Array | null;
  /** While it works: what its AI asks now and waits on, oldest first (#3653). */
  questions: NoteQuestion[];
  /** What its AI asked and waited on when IncarnaMind closed: none of it ran (#3653). */
  closed: NoteAction[];
  /**
   * The AI's own mode for this request, as it named it (#3653): "auto" and "bypassPermissions"
   * ask nothing. Null when it named none.
   */
  mode: string | null;
  /** Paragraphs changed at once in `mindId` by this turn (#3731). */
  changedCount: number;
  /** Every Note created or changed by this turn (own Note and others), persisted across reloads. */
  noteChanges?: NoteTurnChange[];
  /** Its AI ended it at a question it was told no to: what it asked didn't run (#3653). */
  endedAtAsk?: true;
  /** Persisted steps of the run, in order, so closing or restarting keeps them (#3977). */
  steps?: NoteStep[];
  /** Active working time in milliseconds (excluding time waiting on User questions), or null before #3977. */
  workedMs?: number | null;
  /** True Document reading count and per-Document breakdown for this turn (#3977). */
  reading?: NoteTurnReading | null;
  pairingId?: string;
  client?: AgentClientId;
  agent?: string;
  /** The model id the program reported for this turn, or null if unreported / pre-#4303. */
  model?: string | null;
  limit?: NoteTurnLimit;
  versions?: { found: string; lowest: string };
  /** Explicit purpose recorded when the request was sent (#4267). */
  purpose?: NoteRequestPurpose;
  /** Structured Fix request persisted so Not sent / interrupted turns resend through the fix path (#822). */
  fix?: NoteFixRequest;
  /** Structured composed request persisted so Not sent / interrupted turns resend whole (#822). */
  composed?: NoteComposedRequest;
  /** True when the turn originated from a Fix or citation-update action (#822). */
  fixAsk?: true;
  /** Waiting proposal being revised by a Change Card follow-up, carried across resends (#822). */
  reviseProposal?: NoteReviseProposal;
  /** Quote-gating record carried across resends when structured Fix/composed data is absent (#822). */
  quoteCheck?: NoteQuoteCheck;
  seenAt?: string | null;
}

export interface NoteUnseenTurn {
  conversationId: string;
  turnId: string;
  mindId: string;
  mindTitle: string;
  pairingId: string;
  agent: string;
  client?: AgentClientId;
  state: "landed" | "stopped" | "failed";
  request: string;
  quote: string;
  purpose?: NoteRequestPurpose;
  fix?: NoteFixRequest;
  composed?: NoteComposedRequest;
  fixAsk?: true;
  reviseProposal?: NoteReviseProposal;
  quoteCheck?: NoteQuoteCheck;
  reply: string;
  newest?: string;
  problem: NoteTurnProblem | null;
  limit?: NoteTurnLimit;
  versions?: { found: string; lowest: string };
  changed: number;
  waiting: { mindId: string; title: string; count: number }[];
  made: { mindId: string; title: string }[];
  endedAtAsk?: true;
  at: string;
}

/**
 * A request at a Note's foot, as it goes: what the agent is doing (`doing`, from IncarnaMind's
 * record of its Tool calls), then how it ended. `applied`: the changes in the Note asked from that
 * apply at once, for the window that asked to apply with Undo; `waiting`: changes elsewhere that
 * wait; `made`: Notes it wrote; `fresh`: the Note's earlier conversation was gone and this one is new.
 */
export interface NoteTurnEvent {
  conversationId: string;
  mindId: string;
  turnId: string;
  pairingId: string;
  state: "working" | "landed" | "stopped" | "failed";
  /** What it is doing now, as the line above the input says it; null before its first step. */
  doing: NoteDoing | null;
  problem: NoteTurnProblem | null;
  limit?: NoteTurnLimit;
  /** The program's own sentence for a problem with no words of ours (#4995): never kept. */
  said?: string;
  versions?: { found: string; lowest: string };
  /** The AI's reply, as Markdown: whole at the end, and as it is written while it writes. */
  reply: string;
  /**
   * At the end of a reply that joins the words of several results (work in the background, #3897),
   * the last result's: the line above the input shows them (#3947).
   */
  newest?: string;
  /** When the request was sent, ISO 8601 UTC: the line counts the seconds from it. */
  startedAt: string;
  applied: NoteChangeApplied[];
  waiting: { mindId: string; title: string; count: number }[];
  /** The Notes it wrote, to open from the line. */
  made: { mindId: string; title: string }[];
  /** Every Note created or changed by this turn so far, deduplicated one per Note. */
  noteChanges?: NoteTurnChange[];
  fresh: boolean;
  /**
   * The Note's conversation began before its AI kept its own abilities, so this request began a
   * new one, which can use them (#3653).
   */
  renewed: boolean;
  /** While it works: the AI has sent nothing for a while, and no call of it runs here. */
  quiet: ProgramQuiet;
  /** The model the run answers on, as its start names it ("claude-haiku-5-5"); null until it starts. */
  model: string | null;
  /** Each step so far, in order: the AI's own lines and each Tool call, as they happened. */
  steps: NoteStep[];
  /** How many Documents its searches found and its reads reached, for "Reading 3 of 10". */
  documentsFound: number;
  /** What its AI asks now and waits on, oldest first; the card shows the first (#3653). */
  questions: NoteQuestion[];
  /** The AI's own mode, as it named it; null until it does (#3653). */
  mode: string | null;
  /** No earlier request of the conversation ran in `mode`. */
  modeNew: boolean;
  /**
   * The requests sent into this run while it goes that its AI hasn't taken yet, by their turns' ids,
   * oldest first (#3765): while there are any, the run goes on after this request ends.
   */
  queued: string[];
  /** Ended at a question it was told no to: what it asked didn't run (#3653). */
  endedAtAsk?: true;
  /** The messages the User sent meanwhile that IncarnaMind holds for the Note, oldest first (#3765). */
  held: string[];
  /**
   * The window that asked, by its own id, which applies the request's changes in the Note asked
   * from once it ends; null once that window is gone, or when none was named (#3901).
   */
  askedIn: string | null;
  /** Verified Citations in a landed reply; empty while working or for replies with none (#3889). */
  citations: NoteCitation[];
  /** Persisted check document for this reply once checked; null until checked (#3889). */
  checkDoc: Uint8Array | null;
  /** Active working time in milliseconds once the turn ends (#3977). */
  workedMs?: number;
  /** True Document reading count and breakdown once the turn ends (#3977). */
  reading?: NoteTurnReading | null;
}

/**
 * A held message's editor (#3765): opened, the message isn't sent until it closes; closed with
 * Cancel, the message stays as it was; with Save, it takes the new words. Closed in every window
 * while no request of the Note runs, the oldest held is sent at once.
 */
export type NoteHeldEdit = { kind: "open" } | { kind: "cancel" } | { kind: "save"; words: string };

/** A held message's editor opened or closed in one window (#3765). */
export interface NoteHeldEditInput {
  conversationId: string;
  turnId: string;
  /** The window's own id: the message waits for its editor in each window it is open in. */
  clientId: string;
  edit: NoteHeldEdit;
}

/** A file an agent's call saved in the Output location: where it is, and its name. */
export interface AgentSavedFile {
  path: string;
  name: string;
}

/** A file an agent's call handed over to the Library, with its Document, check Note and status (#3653). */
export interface AgentHandedFileInfo {
  fileId: string;
  documentId: string | null;
  mindId: string | null;
  kind: HandedFile["kind"];
  title: string;
  version: number;
  status: "checked" | "running" | "not-checked";
  why: string | null;
}

/** A model the User's own AI offers, as it lists them itself (#3677). */
export interface NoteModel {
  value: string;
  resolvedModel: string;
  displayName: string;
  description: string;
}

/**
 * The AI's own permission modes the input offers (#3765), as Claude Code names them: asking before
 * it acts, except to read, and acting on its own behind its safety check.
 */
export const NOTE_MODES = ["default", "auto"] as const;

export type NoteMode = (typeof NOTE_MODES)[number];

/** A request the User typed at the foot of a Note, for their own command-line AI (ADR-0034). */
export interface NoteRequestInput {
  mindId: string;
  /** What they typed. */
  words: string;
  /** The words selected, as they read: the request's context. Absent: the whole Note. */
  quote?: string;
  selection?: NoteSelectionBlock[];
  /** With nothing selected, the opening words of the paragraph the cursor is in: where to write. */
  caret?: string;
  /** The agent to ask; absent: the first that can run in the background. */
  pairingId?: string;
  /** Explicit purpose carried from the control that sent the request (#4267). */
  purpose?: NoteRequestPurpose;
  /** One of the values `noteModels` gave, or the request is refused; absent: the agent's own default. */
  model?: string;
  /**
   * The conversation to continue; null starts a fresh conversation; absent continues the newest
   * conversation that touched `mindId` or starts one (#3731).
   */
  conversationId?: string | null;
  /** True when the User explicitly sends into a running conversation while viewing another Note (#3731). */
  intoRunning?: boolean;
  /** Permission mode chosen on a blank conversation before its first turn (#3731). */
  mode?: NoteMode;
  /** Optional explicit Document/Folder selection asked about in this request (#3977). */
  scope?: SearchScope;
  /**
   * The asking window's own id: that window applies the request's changes in the Note asked from
   * once it ends, and every other window draws them as written meanwhile (#3901).
   */
  clientId?: string;
  /** True when the request came from "Ask your AI to fix" on a check result (#4048). */
  fixAsk?: boolean;
  /** Structured fix sentences gated against the resolved pairing's reach and Folder walls (#4059). */
  fix?: NoteFixRequest;
  /** Structured app-composed request built whole in the core instead of measured against the typed limit (#822). */
  composed?: NoteComposedRequest;
  /** Waiting proposal being revised from its Change Card (#3655). */
  reviseProposal?: NoteReviseProposal;
  /** Quote-gating record kept after editing a held Fix or reading a damaged/legacy row (#822). */
  quoteCheck?: NoteQuoteCheck;
  /** Existing Not sent turn id being resent, so an unshared refusal updates that row in place (#822). */
  replacingTurnId?: string;
}

/** Where a request is being typed: its Note, conversation and agent, as a request names them. */
export type NoteTypedInput = Pick<NoteRequestInput, "mindId" | "conversationId" | "pairingId">;
