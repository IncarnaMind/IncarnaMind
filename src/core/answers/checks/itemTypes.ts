/** The one Check's public types (#4170), apart from ../../api for its length. */
import type { UnreadPicture } from "../../../shared/verification";
import type {
  AgentPairing,
  ChatModelChoice,
  CitationAttributes,
  FindClaimsResult,
  Mind,
  OwnAiCheckStart,
  VerifyClaimsResult,
  WordRefusalReason,
} from "../../api";

/**
 * Something one Check reads (#4170): a Note; a version of a Document, the current one when
 * `contentHash` is left out; a version of a Canvas; or a reply in a Note's conversation.
 */
export type CheckItem =
  | { kind: "note"; mindId: string }
  | { kind: "file"; documentId: string; contentHash?: string }
  | { kind: "canvas"; canvasId: string; version: number }
  | { kind: "reply"; turnId: string };

/**
 * The text a Canvas shows once its scripts have run, as the window reads it from the page, a line
 * at a time (#4170). `charts`: the charts it draws, whose figures aren't read.
 */
export interface CanvasPageText {
  lines: { text: string; heading: boolean }[];
  charts: number;
}

/** The version of a file or a Canvas a check is of (#4170). */
export type CheckedItemVersion =
  | { kind: "file"; documentId: string; contentHash: string }
  | { kind: "canvas"; canvasId: string; version: number };

export interface CheckItemInput {
  item: CheckItem;
  /** A Canvas's text, to make its version's check of the first time it is checked. */
  page?: CanvasPageText;
  /** Chosen by the caller, so `cancelCheck` can stop the run IncarnaMind's own model makes. */
  requestId?: string;
  /** Check against every Document, not the item's Folder. */
  allDocuments?: boolean;
  /** The model to use; none, or null, the default chat model. */
  model?: ChatModelChoice | null;
  /** The User's own AI to run it on, in place of the first that can. */
  pairingId?: string;
  /** Check every sentence again, even those that already hold a result. */
  again?: boolean;
  /** For a Note: the figures the User asked to check again, which they keep as their view no more. */
  figureIds?: string[];
  /**
   * For a file or a Canvas: besides what is out of date or was never checked, check again the
   * results a Document added or changed since could change (`documentsAddedSinceChecks`).
   */
  added?: boolean;
}

export interface ConfirmCheckQuoteInput {
  /** The file's check, as its check document names it. */
  targetId: string;
  /** The sentence's result in it. */
  checkId: string;
  quote: CitationAttributes;
  /** False takes the User's word back. */
  matches: boolean;
}

/** A large picture that a check which found nothing didn't look at (#5038). */
export interface PictureNotRead extends UnreadPicture {
  documentId: string;
  contentHash: string;
  name: string;
  kind: "pdf" | "pptx" | "docx";
}

/** What making a file's check document did (#4170). */
export type FileCheckMade =
  /** The version's check holds the file's text, a paragraph to a Block: its claims can be checked. */
  | { ok: true; targetId: string; documentId: string }
  /** A workbook's sheet or range holds more typed-in numbers or checkable items than one check takes (#3278, #3920). */
  | { ok: false; reason: "too-many"; typed: number; most: number; kind?: "items" }
  /** The range isn't one ("B2:M40"), or the sheet isn't in the workbook (#3278). */
  | { ok: false; reason: "range" }
  /** The file can't be read, needs a password, or holds no text (a scan nothing could read, a deck of pictures). */
  | { ok: false; reason: "unreadable" | "password-protected" | "no-text" }
  /**
   * The file was saved again since it was read, and what it holds now couldn't be read: another
   * program holds it, it is online-only, or it can't be opened.
   */
  | {
      ok: false;
      reason: "saved-again";
      name: string;
      why: "held" | "online-only" | "refused";
    };

/** What a file's check run did: its claims checked, or why it didn't run. */
export type FileCheckResult =
  | VerifyClaimsResult
  | Exclude<FindClaimsResult, { kind: "found" }>
  | {
      kind: "not-asked";
      reason: "not-ready" | "consent-needed" | "local-mode" | "beyond-reach" | "no-documents";
    }
  /** Only a program that checks in a Note's conversation is set up, which a file has none of (#4343). */
  | ({ kind: "not-asked"; reason: "conversation-only" } & ConversationOnly);

/** The User's program that checks only in a Note's conversation, and the programs that check files. */
export interface ConversationOnly {
  agent: string;
  /** The programs that check files: those installed or seen before, else every one. */
  can: string[];
  /** False when none of `can` is installed or was seen before. */
  installed: boolean;
  /** The file can be checked as a Note made from it (`editFileAsNote`). */
  asNote?: true;
}

/** Options for starting a whole-Note check on the User's own AI. */
export type OwnAiNoteCheckStart = (
  targetId: string,
  pairingId?: string,
  again?: boolean,
  allDocuments?: boolean,
) => Promise<OwnAiCheckStart>;

/** What a press asks for beyond what waits for a result. */
export type AskedOfCheck = Required<Pick<CheckItemInput, "again" | "added" | "allDocuments">>;

/** A check of a whole target that is starting or goes on. */
export interface CheckGoingOn {
  asked: AskedOfCheck;
  ended: Promise<unknown>;
  isStopping?(): boolean;
}

/** How far a run in progress is, over all it was given. */
export interface RunProgress {
  done: number;
  total: number;
}

/** The checks that run now, by target, with how far each says it is. */
export type RunningChecks = ReadonlyMap<string, RunProgress | undefined>;

/** The Check in a Note's conversation, where no program of the User's runs a background Check. */
export interface ConversationChecks {
  /** After the background Check's answer `before`; null when that answer stands. */
  checkWhole(
    mindId: string,
    pairingId: string | undefined,
    again: boolean,
    before: OwnAiCheckStart,
    allDocuments?: boolean,
  ): Promise<OwnAiCheckStart | null>;
  stopWhole(mindId: string, options?: { keepQueued?: boolean }): void;
  runningWhole(): readonly { mindId: string; progress?: RunProgress }[];
  /** The Note's check that starts, waits its turn or runs there. */
  wholeInProgress(mindId: string): CheckGoingOn | undefined;
  /** The installed programs that can check the Note this way. */
  checkers(mindId: string): Promise<AgentPairing[]>;
  conversationOnly(targetId: string, pairingId?: string): Promise<ConversationOnly | null>;
}

/**
 * Who checks an item, as `checkItem` decided (#4170): IncarnaMind's own model when one is set up,
 * else the User's own AI in the background, else the connected AI, asked by the window.
 */
export type CheckItemStart =
  /**
   * IncarnaMind's own model. For a file, `result` once its run ended; a Note's run is the window's
   * to start, with its questions before a paid run (`checkMind`), as is a reply's.
   */
  (
    | { kind: "app"; targetId: string; result: FileCheckResult | null }
    /** The User's own AI, in the background, with nothing opened in its app. */
    | { kind: "own-ai"; targetId: string; start: OwnAiCheckStart }
    /**
     * No model is set up and no AI of the User's runs in the background: the window asks one. For a
     * file, `conversationOnly` when the User's program checks only in a Note's conversation.
     */
    | { kind: "ask"; targetId: string; conversationOnly?: ConversationOnly }
    /** The file's check couldn't be made: nothing was checked. */
    | { kind: "refused"; made: Exclude<FileCheckMade, { ok: true }> }
  ) & {
    /** The version checked, where the file was read again and held another than was shown (#5002). */
    contentHash?: string;
  };

/** Where an item's check stands, as every list shows it (#4170). */
export interface CheckItemState {
  item: CheckItem;
  /** Where its result is kept; null for a file version or a reply never checked. */
  targetId: string | null;
  kind: "not-checked" | "checking" | "checked";
  /** Its claims checked so far, and all of them, while `checking`. */
  done: number;
  total: number;
  /** The sentences a check found that need a look. */
  look: number;
  /** In an uncovered workbook or CSV, cells counted apart as not found in Documents. */
  notFound?: number;
  /** The newest result's time, ISO 8601 UTC. */
  checkedAt: string | null;
  /** Checked in part: sentences still wait for a check that reads them all (#4995). */
  partly?: true;
  /** The results out of date since, by a change to what they rest on; those in `look` not among them. */
  outdated?: number;
}

/** Of the lines that needed a look in the last checked version of a file, what became by this one. */
export interface FixedSince {
  /** Read otherwise now, and supported. */
  fixed: number;
  /** Not in the file any more, with nothing in their place. */
  removed: number;
  /** All that needed a look. */
  of: number;
  /** Need a look now, on a line the earlier version didn't have. */
  added: number;
}

/** A file's or a Canvas's version's check document (#4170). */
export interface CheckDoc {
  targetId: string;
  of: CheckedItemVersion;
  /** The whole Yjs document, as one update. */
  state: Uint8Array;
}

/** A file's or a Canvas's check changed: its results, or the lines it holds (#4170). */
export interface CheckDocChanged {
  targetId: string;
  of: CheckedItemVersion;
}

/** What Edit as a note did (#4956). */
export type EditFileAsNoteResult =
  /** The Note, made now or before; `unplaced` results found no sentence of theirs in it. */
  | { kind: "opened"; mind: Mind; unplaced: number }
  /** The file on disk is no longer the version that was checked. */
  | { kind: "changed" }
  | { kind: "refused"; refusal: WordRefusalReason };
