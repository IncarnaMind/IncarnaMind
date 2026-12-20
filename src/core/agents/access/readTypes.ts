import type { NoteCitation } from "../../api";
import type { AgentCanvasPublished } from "../canvases";
import type { AgentCitationUnits } from "./citationVersion";

export type { AgentCitationUnits } from "./citationVersion";

export interface AgentSearchInput {
  /** What to look for, in the words a Document would use. */
  query?: string;
  /**
   * Or the words of the sentences to find in every Document in scope (#3970): each sentence that
   * holds one comes back with its handle, grouped by Document.
   */
  phrases?: string[];
  /** Only these of the pairing's Folders; all of them when absent. */
  folderIds?: string[];
  /** Which page of results, from 1. */
  page?: number;
  /** 0-based hit offset to continue from when an earlier page was trimmed to fit (#3941). */
  from?: number;
  /** Prefix each complete sentence with a pairing-scoped `[cite:…]` handle for one-call Note writing (#3753). */
  cited?: boolean;
}

/**
 * A Passage as an agent gets it from a search: compact, and with no Citation, which `cite` makes
 * of the words a claim rests on. A ready one of its best sentence went after claims on other words.
 */
export interface AgentPassage {
  passageId: string;
  documentId: string;
  /** The Document's name. */
  document: string;
  /** Where it is, e.g. "p. 12" or "slide 4"; null when the Document has no such units. */
  location: string | null;
  /** First 16 hex digits of the cited Document version's SHA-256 (`content_hash`) (#406). */
  fingerprint?: string | null;
  /** Unit range as `src/shared/units.ts` counts Units, or null for a pre-Units text file (#406). */
  units?: AgentCitationUnits | null;
  timedText?: string;
  /** The Passage's text, at most `PASSAGE_CHARS` characters around its sentence that best matches. */
  text: string;
  /** In a result for each Document: how many more of its Passages hold a search word (#3989). */
  more?: number;
}

export interface AgentSearchResult {
  passages: AgentPassage[];
  page: number;
  /** There are more results on the next page or from `nextFrom`. */
  more: boolean;
  /** Present when hits on this page didn't fit (#3941): pass as `from` so none are skipped. */
  nextFrom?: number;
  /**
   * What the whole search matched: the Passages whose text holds a word of it, and the Documents
   * whose text or name does (#3989). Absent when there was nothing to search.
   */
  matched?: { passages: number; documents: number };
  /** The words of the search that no Document searched holds (#3989). */
  unmatched?: string[];
  /** Languages of the Documents searched when scope includes another language than the query's (#3989). */
  languages?: string;
  /** In plain words: nothing to search, or a page past the last one (#3989). */
  note?: string;
  /** Present when the User has more than the agent reaches (`holdsMore`): one line, naming nothing. */
  notShared?: string;
  /** Present when built-in example Documents exist in the Library but aren't lent to this connection (#3918). */
  examplesNote?: string;
  /** When not every Passage on this page fits (#3941): how many didn't fit, and how to read them. */
  left?: string;
  /** Present when any Document in the searched scope was read in part (#3962). */
  notRead?: string;
  /** Present when any Document in it has no Passages yet: still being read, failed or no text. */
  unread?: string;
}

export interface AgentReadInput {
  /** Or read a part of the Documents filed in this Folder, as `list_minds` counts its parts (#3970). */
  folderId?: string;
  /** Or read a part of these Documents, in this order (#3970). */
  documentIds?: string[];
  /** Which part of the Folder's or the Documents', from 1. */
  part?: number;
  /** The plan part 1 or `list_minds` gave: each part after the first is read from it (#3970). */
  plan?: string;
  /** Read around this Passage, or a list of Passages (#3989). */
  passageId?: string | string[];
  /** Or read these specific Passages in one bounded call (#3989). */
  passageIds?: string[];
  /** Or read this Document from its start, whole or its first part (`READ_PART_TOKENS`). */
  documentId?: string;
  /** Or read on from this Passage, a part's `next`, in a part as large. */
  from?: string | number;
  /** Passages before `passageId` to read too; more than `MAX_AROUND` reads `MAX_AROUND`. */
  before?: number;
  /** Passages after `passageId` to read too; more than `MAX_AROUND` reads `MAX_AROUND`. */
  after?: number;
  /** Prefix each complete sentence with a pairing-scoped `[cite:…]` handle for one-call Note writing (#3753). */
  cited?: boolean;
}

export interface AgentReadResult {
  documentId: string;
  document: string;
  /** In a part, each Passage's text leaves out what it repeats of the one before it. */
  passages: { passageId: string; location: string | null; text: string; timedText?: string }[];
  /** The Passage before the first one read, to read on backwards; null at the start. */
  previous: string | null;
  /** The Passage after the last one read, to read on; null at the end. */
  next: string | null;
  /**
   * Whether this gives all of the Document, its end, or where the rest is: how many more Passages
   * `next` leads to, which later parts hold it (#3586, #3970).
   */
  state: string;
  /** Present when parts of this Document weren't read for search (#3962). */
  notRead?: string;
  /** Present when not every requested Passage fit in one answer (#3989). */
  left?: string;
}

/** A part of many Documents (#3970). */
export interface AgentPartResult {
  part: number;
  /** How many parts the Documents take: each is asked for by its number. */
  parts: number;
  /** The plan the parts are read from, read in its `cited` whatever a later part asks (#3970). */
  plan: string;
  documents: {
    documentId: string;
    document: string;
    /** Its Passages, in a part of a plan made without `cited`. */
    passages?: AgentReadResult["passages"];
    /**
     * Its text as one, a `[cite:…]` handle before each sentence, in a part of a plan made with
     * `cited`: the handles say which Passage each sentence is in (#3970).
     */
    text?: string;
    /** Where to read on when the part didn't hold all it should of the Document. */
    next?: string;
    /** As a read of one Document says it: all of it, its end, or where the rest is (#3970). */
    state: string;
  }[];
  /**
   * Said when one Document's part was asked with a wider plan that holds it in other parts, or
   * with a plan of other Documents so the part comes from the Document's own plan (#3970).
   */
  alone?: string;
  /** Said when the call's `cited` is not its plan's, whose `cited` the parts come in (#3970). */
  handles?: string;
  /** The Documents this part held as counted that are deleted, moved or not shared since. */
  gone?: string;
  notRead?: string;
  /** The Documents asked for that aren't read, still being read, failed or with no text. */
  unread?: string;
  /** The Documents read, changed or moved since these parts were counted, so not in them (#3970). */
  since?: string;
  /** Their ids, for `read_passages` by `documentIds`. */
  sinceIds?: string[];
  /** Documents split over parts that changed before this part after their earlier parts were read. */
  reread?: string;
  /** Their ids, to read them again by `documentIds` from part 1. */
  rereadIds?: string[];
  /** Remaining Documents of this part that didn't fit the current bound, and how to read them (#3948). */
  more?: string;
  /** Continuation plan handle holding the remaining Documents of this part (#3948). */
  morePlan?: string;
  /** How many parts `morePlan` takes at the current bound (#3948). */
  moreParts?: number;
}

/** A Note's Folder, as the request from the Note's conversation names it (#3970). */
export interface AgentNoteFolderParts {
  folderId: string;
  /** Empty for the Documents in no Folder. */
  name: string;
  documents: number;
  /** Its Documents' whole text; none when they hold more than a plan reads. */
  whole?: {
    parts: number;
    /**
     * All its parts together, by the token estimate: the ceiling the parts are planned on can be
     * twice a model's count, and this is the number a whole read is weighed against (#3970).
     */
    tokens: number;
    /** What its parts are read with, `cited`, when they are more than one. */
    plan?: string;
  };
  /** Its Documents hold more than the Folder's line counts into parts (#3970): they are searched. */
  tooMuch?: true;
  /** Its Documents not read, still being read, failed or with no text. */
  unread?: string;
  /** Document ids named by `unread`, for conversation read-set tracking (#4050). */
  unreadDocumentIds?: readonly string[];
}

/** A sentence a phrase search found, with what a Citation of it needs. */
export interface AgentPhraseSentence {
  /** The `[cite:…]` to put after a claim it supports; none where the Document isn't cited. */
  cite?: string;
  /** The sentence, word for word. */
  quote: string;
  /** Where it is; left out where it is where the sentence before it is. */
  location?: string;
}

/** What a phrase search found in every Document in scope (#3970). */
export interface AgentPhraseResult {
  /** Each phrase, how many Documents hold it and how many don't. */
  phrases: { phrase: string; documents: number; without: number }[];
  documents: {
    documentId: string;
    document: string;
    sentences?: AgentPhraseSentence[];
    /** How many more of its sentences hold a phrase. */
    more?: number;
    /** The phrases none of its sentences holds. */
    missing?: string[];
  }[];
  more: boolean;
  nextFrom?: number;
  notShared?: string;
  examplesNote?: string;
  notRead?: string;
  /** The Documents in scope not read, still being read, failed or with no text, and how many were. */
  unread?: string;
  left?: string;
}

export interface AgentCiteInput {
  /** Each quote from a Passage, or from a file on this computer named by its full path (#3509). */
  citations: { passageId?: string; path?: string; quote: string }[];
}

export interface AgentCited {
  /** The Passage the quote was found in; null for a file's quote not found. */
  passageId: string | null;
  quote: string;
  /** "found": the quote is word for word at that Location. Never a verdict on the claim. */
  check: "found" | "not-found" | "cant-check";
  /** The Citation to write, when found; null otherwise. */
  cite: string | null;
  document: string | null;
  location: string | null;
  /** First 16 hex digits of the cited Document version's SHA-256 (`content_hash`) (#406). */
  fingerprint?: string | null;
  /** Unit range as `src/shared/units.ts` counts Units, or null for a pre-Units text file (#406). */
  units?: AgentCitationUnits | null;
  /** When not found: the Passage's text, to copy the quote from exactly; never a file's. */
  text: string | null;
  /** When not found in a file read in part: which pages, form fields or sheets weren't read (#3995). */
  notRead?: string;
}

export interface AgentCiteResult {
  citations: AgentCited[];
  /** When every quote's answer wouldn't fit in `READ_PART_TOKENS`: how many of the last are left. */
  left?: string;
}

export interface AgentCheckCitationItem {
  /** A Citation token IncarnaMind gave, e.g. "[cite:k3x9a2b7]". */
  cite?: string;
  /** Hex prefix of the cited Document version's SHA-256 (`content_hash`). */
  fingerprint?: string | null;
  /** The cited Unit range, or null for a pre-Units whole text file. */
  units?: AgentCitationUnits | null;
  /** The quote as the note shows it. */
  quote: string;
}

export interface AgentCheckInput {
  /** A draft, with the Citations IncarnaMind gave as they were given. */
  text?: string;
  /** Or a list of Citations from a note to check against their Documents now, at most 200 (#406). */
  citations?: AgentCheckCitationItem[];
  /** Or the Note, Canvas or file a write made, whose Citations that need a look it didn't all list. */
  written?: string;
  /** The first of them to list, as the result before said. */
  from?: number;
}

export interface AgentCheckedCitation {
  cite: string;
  /** "unknown": IncarnaMind never gave this Citation, or not for this agent's Folders. */
  check: "found" | "not-found" | "cant-check" | "unknown";
  document: string | null;
  location: string | null;
  quote: string | null;
  /** The Document changed since it was cited: it was checked against its text now. */
  changed: boolean;
  /** True when the token is known and its kept quote differs from the one given, after normalisation (#406). */
  quoteEdited?: boolean;
  /** First 16 hex digits of the cited Document version's SHA-256 (`content_hash`) (#406). */
  fingerprint?: string | null;
  /** Unit range as `src/shared/units.ts` counts Units, or null for a pre-Units text file (#406). */
  units?: AgentCitationUnits | null;
  /** Current Passage covering the cited Units, when live and known (#406). */
  passageId?: string | null;
  /** Plain-words detail when an inline citation wasn't attached, with Passage text when available (#3753). */
  text?: string;
}

export interface AgentCheckResult {
  citations: AgentCheckedCitation[];
  /** Sentences of the draft with no Citation in them, at most `MAX_UNCITED`. */
  uncited: string[];
  /** How to cite in a chat outside IncarnaMind. */
  forChat: string;
  /** When not every Citation fits in one result (#3941): how many are left, and the call for them. */
  left?: string;
}

/** A Canvas published, its Citations told as a write tells them (#3941): only those not given listed. */
export type AgentCanvasTold = AgentCanvasPublished & Omit<AgentToldCitations, "citations">;

/** What a write says of its Citations (#3941): the found ones counted, the rest listed while they fit. */
export interface AgentToldCitations {
  /** Each Citation that needs a look (not found, unknown, unchecked or not attached), in order. */
  citations: AgentCheckedCitation[];
  /** How many were found in their Documents: nothing to do for those. */
  found: number;
  /** When not all of them fit: how many are left, and the call that lists them. */
  left?: string;
}

export interface AgentShowInput {
  /** A Citation IncarnaMind gave, e.g. "[cite:k3x9a2b7]". */
  cite?: string;
  /** Or, without one, what the agent made to show again (#3534): a Note's id, a handed-over file's or a Canvas's. */
  note?: string;
  file?: string;
  canvas?: string;
}

export interface AgentShown {
  shown: true;
  /** The Citation's Document, or the name of the Note, file or Canvas shown. */
  document: string;
  location: string | null;
}

/** Code to run over a sheet's or CSV file's rows, or the Library's lists, as `run_analysis` takes it. */
export interface AgentAnalysisInput {
  title?: string;
  inputs?: unknown;
  code?: string;
  /** An earlier run's id from `left`, to read more of its report (#3941). */
  runId?: string;
  /** Where to read on from in that run's report. */
  offset?: number;
}

/** Which of the pairing's waiting requests `read_request` reads, or which continuation page (#3941). */
export interface AgentReadRequestInput {
  note?: string;
  requestId?: string;
  from?: number;
}

export interface AgentReadRequest {
  /** The Note it is about; null for a request about no Note, and for the answer that none waits. */
  mindId: string | null;
  title: string;
  /** What the User asked, beyond the line they sent: which Note, which sentences, what to do. */
  request: string;
  /** Present when the request continues on later pages (#3941). */
  requestId?: string;
  /** Next character offset to pass as `from` on `read_request` when more remains (#3941). */
  nextFrom?: number;
  /** How much of the request remains and the `read_request` call that reads it. */
  left?: string;
}

export interface AgentReadNamedRef {
  documentId?: string;
  documentIds?: readonly string[];
  passageId?: string;
  passageIds?: readonly string[];
  folderId?: string;
}

export interface AgentReadNamed {
  readonly items: readonly { readonly id: string; readonly name: string }[];
  readonly folder?: { readonly id: string; readonly name: string };
}

/** A completed Note reply after resolving inline handles and quotes into durable Citation tokens (#3889). */
export interface PersistedReplyCitations {
  reply: string;
  /** Unconfirmed, not-found or cant-check reply Citations stored beside minted tokens. */
  citations: NoteCitation[];
}
