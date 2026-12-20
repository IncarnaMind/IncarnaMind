import type { AgentHandedFileInfo, AgentSavedFile, Effect, NoteReadBatch } from "../../api";
import type { CheckReportUsage } from "../../ownAiUsage";
import type { AgentCanvasListed } from "../canvases";
import type { RulesDeliveryOutcome } from "../checkRulesPaging";
import type { ToldVersionsState } from "../namedNotePlaces";
import type { JudgingRules } from "../ownCheck";
import type { RunCallDeclaredScope, RunCallRead } from "../readCoverage";
import type { ResultBound } from "../resultBound";
import type { ReadCursor } from "../runCallTypes";
import type { HeldPassageIdentity } from "../sessionPassages";
import type { AgentToldCitations } from "./readTypes";

export interface AgentMindList {
  folders: {
    id: string;
    name: string;
    /** Its names from the outermost Folder the agent reaches it in, when that is another (#3394). */
    path?: string;
    /** How many Documents are filed in it, not in the Folders inside it, each listed apart. */
    documents: number;
    /**
     * How many parts `read_passages` reads them in, by `folderId` and `part` (#3970), holding the
     * Documents read so far; none when none is read yet, when there is too much to read whole, or
     * once the Folders listed before it took all the text a listing weighs.
     */
    parts?: number;
    /** With `parts`: their whole text's size in tokens, by the estimate. */
    tokens?: number;
    /** The plan those parts are read from, with `cited`, when there are two or more (#3970). */
    plan?: string;
    /** Why there are no `parts` though Documents are read: too much to count, or the listing ran out of room (#3970). */
    noParts?: string;
    /** Its Documents not read, still being read, failed or with no text, and how many were. */
    unread?: string;
    /** Its Documents by name, the first `MAX_LISTED_DOCUMENTS`: never their text (#3363, #3364). */
    documentList: { id: string; name: string; kind: string; notRead?: string }[];
    /** When it holds more Documents than are listed: `after` to list the next of them (#3989). */
    documentsAfter?: string;
    /**
     * `yours`: this agent wrote it, so its changes there apply at once (#3371). `meeting` or
     * `voiceMemo`: the Note holds one, whose Transcript is listed only here (#3384).
     */
    minds: {
      id: string;
      title: string;
      updatedAt: string;
      yours?: true;
      meeting?: AgentHeldCall;
      voiceMemo?: AgentHeldCall;
    }[];
    /** The Canvases in it the agent reaches (#3406), when there are any. */
    canvases?: AgentCanvasListed[];
  }[];
  /** How to read Folders that carry `parts` and `plan`, when any listed Folder does (#3970). */
  reading?: string;
  /** As `AgentSearchResult.notShared`. */
  notShared?: string;
  /** As `AgentSearchResult.examplesNote`. */
  examplesNote?: string;
  /** When not every Note fits (#3941): how many older ones are left, and the call that lists them. */
  left?: string;
}

/** A Meeting or voice memo a Note holds, as `list_minds` marks the Note (#3384). */
export interface AgentHeldCall {
  /** When it started, as Answers give a call's date to a model; null when that isn't known. */
  started: string | null;
  /** Its Transcript's documentId, to search and read as any Document. */
  transcript: string;
}

/** One change an agent proposes, for the paragraph `read_mind` named. */
export interface AgentChange {
  /** "¶3" rewrites or takes out ¶3; "¶3+" adds after ¶3; "¶+" adds after the change before. */
  paragraph: string;
  /** The new text, as Markdown, cited only with IncarnaMind's tokens. */
  text?: string;
  /** Take the paragraph out, with "¶n". */
  remove?: boolean;
  /** Update the sentence: the paragraph's words this rewrite replaces (#4637). */
  replaces?: string;
}

export interface AgentProposeInput {
  mindId: string;
  /** `version` from `read_mind` with `named` or the last `propose_changes`; omit only for a first add into an empty Note. */
  version?: string;
  changes: AgentChange[];
}

export interface AgentStartWritingInput {
  mindId: string;
  /** One insertion place ending in `+` (`¶0+`, `¶end+`, `¶3+`, or `¶+`). */
  paragraph: string;
  /** `version` from `read_mind` with `named` or the last `propose_changes`; omit only for a first add into an empty Note. */
  version?: string;
}

export interface AgentStartWritingResult {
  message: string;
}

export interface AgentProposed extends AgentToldCitations {
  mindId: string;
  /**
   * "applied": the changes are in the Note, one step the User can undo: at once in a Note this
   * agent wrote (#3371), once the request ends in the Note it was asked from (ADR-0034);
   * "waiting": they wait for the User to accept or reject.
   */
  status: "applied" | "waiting";
  /** How many of its changes wait for the User in the Note; 0 once they applied. */
  waiting: number;
  /** How many changes wait for the User in the Note in all, this agent's and any before them. */
  waitingInNote: number;
  /** What a next change is built on; the Note's text isn't sent back (#3941): `read_mind` reads it. */
  version: string;
  /** What the change took out beyond the names it gave: a table with its rows, or paragraphs (#4033). */
  removed?: string;
  /** Paragraph names this call wrote, as stretches (e.g. "¶12 to ¶19"), or waiting notice (#4033). */
  wrote?: string;
  /** Plain-language note when opening `¶+` landed at the end because the last call was a read (#4033). */
  placed?: string;
  /** Headings and tables this call wrote, in the named read's form, at most 12 (#4033). */
  outline?: string[];
  /** Present when more than 12 headings/tables were written, saying the total and how to read the rest (#4033). */
  outlineLeft?: string;
  /** The last paragraph's name in this version (e.g. "¶7"), or null when the Note has none (#3941). */
  lastParagraph: string | null;
  /** Sentences of the text with no Citation in them, each named by its paragraph, at most `MAX_UNCITED`. */
  uncited: string[];
  /** Each picture or chart that isn't in the Note, and why: the Note has a line saying so (#3413). */
  refused: VisualLeftOut[];
  /**
   * In a Note this agent wrote, how many of its sentences hold no check result now, and that
   * `check_mind_yourself` gives them (#3378); null when none do, and in any other Note.
   */
  next: string | null;
  /** In the Note the User asked from at its foot, why a change waits for them: it goes beyond their selection. */
  why?: string;
  /** Shown when Documents in the asked set were not yet read in full (#3977). */
  unreadDocuments?: string;
  /** In a conversation, when no follow-up work remains, tells the AI the write is done (#4213). */
  done?: string;
  /** Who changed other parts of the Note since the version the call named, when someone did (#4392). */
  elsewhere?: string;
  /** Once, when a Block this agent's last write removed came back for the User's typing (#4632). */
  kept?: string;
}

export interface AgentCreateInput {
  /** The Note's name. */
  title: string;
  /** Its text, as Markdown, cited with `[cite:passageId: exact quote]` or IncarnaMind's tokens. */
  markdown: string;
  /**
   * The Folder to make it in, of the pairing's, or `NOT_IN_A_FOLDER_ID` for none; may be left
   * out when it has one Folder, or none and reads the Documents in no Folder.
   */
  folderId?: string;
}

export interface AgentCreated extends AgentToldCitations {
  mindId: string;
  title: string;
  folder: string;
  /** Sentences of the text with no Citation in them, at most `MAX_UNCITED`. */
  uncited: string[];
  /** Each picture or chart that isn't in the Note, and why: the Note has a line saying so (#3413). */
  refused: VisualLeftOut[];
  /** How many of its sentences hold no check result, and whether they wait for the User (#3576). */
  next: string | null;
  /** Shown when Documents in the asked set were not yet read in full (#3977). */
  unreadDocuments?: string;
  /** In a conversation, when no follow-up work remains, tells the AI the write is done (#4392). */
  done?: string;
}

/** A picture or chart an agent wrote that isn't in the Note: what it wrote, and why, in words. */
export interface VisualLeftOut {
  item: string;
  reason: string;
}

/** A pairing allowed to call now. */
export interface AdmittedPairing {
  id: string;
  name: string;
  folderIds: string[];
  /** When the User connected it: no Note it wrote is older. */
  createdAt: string;
  /** The User let it propose changes to the Notes in its Folders. */
  propose: boolean;
}

/**
 * The versions of a Note a pairing was told, newest last, and its settled version (`settledOf`)
 * right after the pairing's last change: a change built on one it was told is placed by the Blocks
 * it named then while the Note's words stand as they were, and is refused for its true cause once
 * they don't (#3917).
 */
export type ToldVersions = ToldVersionsState;

export interface ChangeCounts {
  changed: number;
  added: number;
  removed: number;
  tables: number;
  tablesRemoved: number;
}

/** What a call returns, with what its activity row says of it. */
export interface Done<T> {
  result: T;
  count: number | null;
  documentIds: string[];
  /** Extra Document ids whose names, excerpts or check reasons appeared in the result (#4050). */
  disclosedDocumentIds?: string[];
  /** True when a shown result rested on an unknown read set (safe side under a wall, #4050). */
  readsUnknown?: boolean;
  effects?: Effect[];
  /** True when the Tool returned a structured failure report instead of throwing (#4213). */
  failed?: true;
  /** The request the call read (`read_request`). */
  requestId?: string;
  /** What its activity line says, when only the call knows (`read_request`: the names it gave). */
  summary?: string;
  /** The file it saved in the Output location, for the step a Note's conversation shows (#3751). */
  saved?: AgentSavedFile;
  /** A check's rules this result gave, or its rules alone with no sentence beside them (#3948). */
  rules?: RulesDeliveryOutcome<JudgingRules>;
  /** Full Passages delivered by this call, recorded per Check session only when intact (#4036). */
  heldPassages?: readonly HeldPassageIdentity[];
  /** The file it handed over to the Library, for the step a Note's conversation shows (#3653). */
  handed?: AgentHandedFileInfo;
  /** Bounded Document names and total count for a multi-Document read step (#3977). */
  readBatch?: NoteReadBatch;
  /** Continuation and restart cursors for a `read_passages` call, used if delivery is cut (#3948). */
  readCursor?: ReadCursor;
  /** `check_mind_yourself` found no unchecked sentences left to judge. */
  nothingLeft?: true;
  /** Exact Document coverage delivered by read Tools during this call (#3977). */
  reads?: readonly RunCallRead[];
  /** Confirmed Folder or Document list declared by the AI through this call (#3977). */
  declared?: RunCallDeclaredScope;
  /** True when a multi-purpose Tool (`run_analysis`, `list_minds`) actually touched Documents (#3977). */
  touchedDocuments?: boolean;
  /** Proposal request id, counts, and touched Block ids of a `propose_changes` call, for Note cards and Open. */
  changeRequest?: string;
  heldRequests?: { request: string; count: number }[];
  changeCounts?: ChangeCounts;
  changeFilled?: true;
  blockIds?: string[];
  /** Published or updated Canvas id and version (`publish_canvas`, `update_canvas`). */
  canvasId?: string;
  canvasVersion?: number;
  /** Saved or handed agent file id and version (`save_as_word`, `hand_over_file`). */
  fileId?: string;
  fileVersion?: number;
  /** The bound its result is fitted to, when not the connection's own: a part's (#3970). */
  bound?: ResultBound;
  checkReport?: CheckReportUsage;
  usageMeta?: {
    mindId?: string | null;
    isContinuation?: boolean;
    askedCheckHolds?: boolean;
    fixAskMindId?: string | null;
  };
}

/** The examples a connection reads because the User asked it in them (#3791). */
export interface Lent {
  mindIds: ReadonlySet<string>;
  documentIds: readonly string[];
}
