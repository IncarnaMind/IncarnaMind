import type { NoteStep } from "../agents/noteStep";
import type { NoteWriteProblem } from "../agents/noteWriteProblems";
import type { AGENT_TOOLS, AgentClientId } from "./agents";
import type { HandedFile } from "./canvases";
import type { DocumentPlace } from "./meetings";
import type { NamedChange, RemovedParagraphs } from "./mindEdits";
import type { NoteMode, NoteModel } from "./noteAsk";
import type { Effect } from "./privacy";

/** The models a Note's conversation may run on, and the one its last run named (#3653). */
export interface NoteModels {
  /** The pairing the core selected for this Note or conversation, or null when none is available. */
  pairingId?: string | null;
  /** The selected pairing's client program, or null when none is available. */
  client?: AgentClientId | null;
  models: NoteModel[];
  /** The model chosen by the input for this conversation or blank Note and pairing, or null. */
  chosenModel?: string | null;
  /** As the run named it, e.g. "claude-haiku-5-5"; null until a run in this conversation has. */
  ran: string | null;
  /**
   * The AI's own permission mode the next request starts in (#3765), as it names it ("default",
   * "auto", "plan", …): the one chosen by the input for this conversation, else the one its last
   * request ran in; null until a request has named one.
   */
  mode: string | null;
  /** Whether `mode` was chosen by the input rather than the User's own settings for the AI. */
  chosen: boolean;
  /**
   * True while `mode` is null only because no request has named the AI's own mode since IncarnaMind
   * started, though one did before: the picker shows Your setting (#4392).
   */
  yours?: boolean;
  /** Modes offered in the conversation's mode picker (defaults to `NOTE_MODES`). */
  offeredModes?: readonly NoteMode[];
  /** Why the AI last refused a mode chosen by the input, by its own code; null for none. */
  refused: string | null;
}

/** Incremental change delta parsed from a streamed `propose_changes` call (#4046). */
export interface OwnAiDraftChangeDelta {
  index: number;
  paragraph?: string;
  remove?: boolean;
  textDelta?: string;
}

/** Where a streamed `propose_changes` entry renders inside a Note (#4046). */
export type NoteDraftAnchor =
  | { kind: "top" }
  | { kind: "after"; blockId: string }
  | { kind: "end" }
  | { kind: "replace"; blockId: string };

/** Whether a streamed draft will apply straight into the Note or wait for the User (#4046). */
export type NoteDraftMode = "apply" | "waiting";

/** One change in a live streamed Note draft (#4046). */
export interface NoteDraftPart {
  index: number;
  anchor: NoteDraftAnchor;
  remove: boolean;
  /** Full text so far when returned by `noteDrafts()`; omitted in incremental delta events. */
  text?: string;
  /** Newly arrived decoded characters in an incremental `delta` event. */
  textDelta?: string;
}

/** Full in-memory snapshot of one active streamed draft, for a window or Note opened mid-write (#4046). */
export interface NoteDraftSnapshot {
  draftId: string;
  conversationId: string;
  mindId: string;
  mode: NoteDraftMode;
  revision: number;
  parts: NoteDraftPart[];
}

/** Steps-only update for a turn whose background `check_this_note` settled after the turn ended (#4138). */
export interface NoteTurnStepsEvent {
  conversationId: string;
  turnId: string;
  steps: NoteStep[];
}

/** Live stream update pushed over `"agents.noteDraft"` (#4046). */
export type NoteDraftEvent =
  | {
      kind: "delta";
      draftId: string;
      conversationId: string;
      mindId: string;
      mode: NoteDraftMode;
      revision: number;
      parts: NoteDraftPart[];
    }
  | {
      kind: "landing";
      draftId: string;
      mindId: string;
      requestId: string;
      revision: number;
    }
  | {
      kind: "clear";
      draftId: string;
      mindId: string;
      revision: number;
    };

/**
 * A request the User made of their own AI about a Note (#3419), as IncarnaMind keeps it for that
 * agent: the line typed in the agent's app says what they want, and the agent reads the rest with
 * `read_request`, once.
 */
export interface AgentRequest {
  id: string;
  pairingId: string;
  /** The Note it is about; null for a question about the Documents the User has open (#3533). */
  mindId: string | null;
  /** The sentences a fix names, each with the check result it was asked on; none for any other request. */
  sentences: { sentence: string; checkId: string | null }[];
  /** ISO 8601, UTC. */
  createdAt: string;
  /** When the agent read it; null while it waits. */
  readAt: string | null;
}

/** An outside agent asked IncarnaMind to show one of its Citations (`show_citation`). */
export interface AgentCitationShown extends DocumentPlace {
  documentId: string;
}

export type AgentToolName = (typeof AGENT_TOOLS)[number];

/**
 * Why an outside agent's call was refused or failed:
 * - "unpaired": its token belongs to no pairing (it was disconnected);
 * - "off": connecting agents is turned off;
 * - "local-mode": Local mode pauses outside agents;
 * - "consent": the User's consent to its data flow was revoked;
 * - "no-folders": it has no Folders to read yet;
 * - "outside-scope": what it asked for is outside its Folders;
 * - "not-found": no such Passage, Document, Mind or Citation;
 * - "not-read": the Documents it asked for aren't read yet, failed or have no text (#3970);
 * - "chat-not-ready": `check_mind` needs a model that is set up and allowed;
 * - "read-only": it may read but not propose changes (`AgentPairing.propose`);
 * - "changed": the Note changed since the agent read it, so its paragraphs' names may not hold, or
 *   the Document it reads in parts changed between two of them;
 * - "waiting": a paragraph it names has changes waiting for the User, or is being written;
 * - "invalid": its arguments make no sense;
 * - "no-python": `run_analysis` needs Python, which this computer can't run for IncarnaMind (#3363);
 * - "failed": something went wrong in IncarnaMind (the log says what).
 */
export type AgentProblem =
  | "unpaired"
  | "off"
  | "local-mode"
  | "consent"
  | "no-folders"
  | "outside-scope"
  | "not-found"
  | "not-read"
  | "chat-not-ready"
  | "read-only"
  | "changed"
  | "waiting"
  | "too-many"
  | "invalid"
  | "no-python"
  | "repeated"
  | "files-clear-failed"
  | "failed";

/** One call an outside agent made, as its activity list shows it. */
export interface AgentActivity {
  id: string;
  pairingId: string;
  /** The Tool called, or null for an activity line not tied to a Tool call (e.g. failed file cleanup). */
  tool: AgentToolName | null;
  /** What it asked, to show: the search words, the Question, the quotes it cited; "" for none. */
  summary: string;
  outcome: "done" | "refused" | "failed";
  /** Why it was refused or failed; null when it was done. */
  problem: AgentProblem | null;
  /** A Note write's recovery message, identified without recording the draft or file paths. */
  writeProblem?: NoteWriteProblem;
  /** How many Passages, Citations or Minds it got; null when it got none. */
  count: number | null;
  /** The request a `read_request` call read, as the agent got it (#3419); null for any other call. */
  request: string | null;
  /** The Documents it got text from, by id. */
  documentIds: string[];
  /** What the call did: reading the Documents or a Mind, sending a Question to the chat model. */
  effects: Effect[];
  durationMs: number;
  /** ISO 8601, UTC. */
  at: string;
}

/**
 * A Note an outside agent wrote, or changed at once because it wrote it (#3371), for the windows
 * to bring up and say where the Library's work shows.
 */
export interface AgentNoteChange {
  mindId: string;
  /** The agent, as the User named its pairing. */
  agent: string;
  kind: "wrote" | "changed";
  /** What a change did, as the assistant's changes count it: paragraphs changed, added, and tables. */
  changed: number;
  added: number;
  tables: number;
  /** Whole tables were removed (not only added), so the line says "Changed …". */
  tablesRemoved?: true;
  /** Whole paragraphs a removal took out and nothing else; absent otherwise. */
  removed?: RemovedParagraphs;
  /** The single paragraph changed or added, named by its label or opening words. */
  named?: NamedChange;
  /** Top-level Block where the first change landed, for placing the inline line; null at end. */
  firstBlockId?: string | null;
  /** True when a mounted editor already applied this change onto its own Undo stack (#3839). */
  appliedInEditor?: boolean;
  /** The step of Undo that takes a change back (`undoAgentChange`); null for a Note it wrote or editor-applied change. */
  step: string | null;
}

/**
 * What became of an Undo or Redo of an agent's change (#3371): "done"; "nothing-left", nothing of
 * the change is left to take back or do again, as what it changed was deleted since, so the step is
 * gone; "unavailable", it isn't the Note's last step, or the Note has left memory since.
 */
export type AgentChangeStep = "done" | "nothing-left" | "unavailable";

/** Kind of local AI-made item shown in the Made by AI list. */
export type AiOutputKind = "note" | "canvas" | "word" | "file";

/** The Note's conversation an AI-made item came from. */
export interface AiOutputConversation {
  id: string;
  title: string;
  mindId: string;
}

/** One version's Note-specific provenance. */
export interface AiOutputNoteVersion {
  mindId: string;
  turnId: string;
  created: boolean;
  changedCount: number;
  waitingCount: number;
  firstBlockId: string | null;
  requests: readonly string[];
  hasSnapshot: boolean;
}

/** One version's Canvas-specific provenance. */
export interface AiOutputCanvasVersion {
  canvasId: string;
  versionNumber: number;
}

/** One version's Word or handed-file provenance. */
export interface AiOutputFileVersion {
  fileId: string;
  documentId: string | null;
  fileKind: HandedFile["kind"];
  versionNumber: number;
  size: number;
  savedPath: string | null;
  mindId: string | null;
  needsCheck: boolean;
}

/** One version of an AI-made item, ordered oldest to newest (1-based `version`). */
export interface AiOutputVersion {
  id: string;
  version: number;
  name: string;
  createdAt: string;
  pairingId: string;
  client: AgentClientId | null;
  program: string;
  model: string | null;
  conversation: AiOutputConversation | null;
  turnId: string | null;
  note?: AiOutputNoteVersion;
  canvas?: AiOutputCanvasVersion;
  file?: AiOutputFileVersion;
}

/** One item made or changed by the User's AI (one row per thing, with its versions). */
export interface AiOutput {
  id: string;
  kind: AiOutputKind;
  name: string;
  pairingId: string;
  client: AgentClientId | null;
  program: string;
  model: string | null;
  createdAt: string;
  conversation: AiOutputConversation | null;
  deleted: boolean;
  versions: readonly AiOutputVersion[];
  note?: AiOutputNoteVersion;
  canvas?: {
    canvasId: string;
    version: number;
  };
  file?: {
    fileId: string;
    documentId: string | null;
    fileKind: HandedFile["kind"];
    size: number;
    version: number;
    savedPath: string | null;
    mindId: string | null;
    needsCheck: boolean;
  };
}
