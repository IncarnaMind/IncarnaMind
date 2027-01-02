import type { RowLocation } from "../../shared/rowsCited";
import type {
  AnnotationAnchor,
  AnnotationColour,
  AnnotationSource,
  AskedPick,
  AskedPictureData,
  AskedTable,
  CitationCheck,
  CitationCheckReason,
  CitationKeptInside,
  DeletedKind,
  LibrarySource,
  MaybeArea,
  QuotedName,
  QuotedWords,
} from "./citationBasics";
import type { FilePropertyName } from "./documents";

/** At most this many groups sit side by side. */
export const MAX_TAB_GROUPS = 3;

/** What a tab shows. All (`library`) and Home have one tab per window. */
export type TabItem =
  | { kind: "mind"; mindId: string }
  | { kind: "figures"; mindId: string }
  | { kind: "library" }
  | { kind: "home" }
  | { kind: "document"; documentId: string }
  | { kind: "canvas"; canvasId: string };

/**
 * Where a Citation's page is opened from (#2270): inside the assistant, where the User is reading,
 * or the Note and what acts beside it (its Citations, cards, tabs and commands).
 */
export type CitedOrigin = "note" | "assistant";

/**
 * Where the assistant sits (#253): docked on the window's right, left or
 * bottom edge, beside the card, or floating over it.
 */
export type AssistantDock = "right" | "left" | "bottom" | "float";

/** A window's corner: a floating assistant keeps its distance to the one nearest it. */
export type AssistantCorner = "top-left" | "top-right" | "bottom-left" | "bottom-right";

/** A floating assistant's size and place, in CSS pixels. */
export interface AssistantFloat {
  width: number;
  height: number;
  /** The window's corner nearest to it. */
  corner: AssistantCorner;
  /** From the corner's side of the window (its left or right edge) to the box's. */
  x: number;
  /** From the corner's top or bottom edge of the window to the box's. */
  y: number;
}

/**
 * The User's choices for the assistant, kept with the window's layout. A side
 * dock shows at the bottom while the window is narrow, without changing `dock`.
 */
export interface AssistantPlace {
  dock: AssistantDock;
  /** Folded: a 44px rail on a side, or only its header at the bottom or floating. */
  folded: boolean;
  /**
   * Who folded or unfolded it last (#3373): "user", the User themselves, whose choice then holds;
   * "agent", the app, folding it for a User whose own AI is connected and who set up no model.
   * Absent for neither, as in a layout kept before this was.
   */
  foldedBy?: "user" | "agent" | null;
  /** A side dock's width, in CSS pixels. */
  width: number;
  /** A bottom dock's height, in CSS pixels. */
  height: number;
  /** The divider was sized by hand, even if it landed on the default height. */
  heightChosen?: boolean;
  float: AssistantFloat;
}

/** A new window's assistant: docked on the right, at its default sizes (#253). */
export const DEFAULT_ASSISTANT: AssistantPlace = {
  dock: "right",
  folded: false,
  width: 320,
  height: 300,
  float: { width: 380, height: 520, corner: "top-right", x: 24, y: 56 },
};

/**
 * Where `open` puts what it opens:
 * - "place" (the default): revealed where it is open, else a new tab in the focused group;
 * - "side": in the group right of `from` (the focused group by default), made if
 *   there are fewer than three, else the one to its left; revealed instead if it
 *   is open in another group than `from`;
 * - "beside": revealed where it is open, else in the focused group if that shows a
 *   Document, Home or All, else to the side of it (Documents opened from a list);
 * - "group": a new tab in that group (the focused one by default), before `before`
 *   (at the end for null; after the active tab when left out);
 * - "replace": replaces that tab in place with a fresh tab holding the item,
 *   unless the item is already open in another tab, which is revealed instead
 *   while the replaced tab leaves.
 */
export type OpenWhere =
  | { in: "place" }
  | { in: "side"; from?: string }
  | { in: "beside" }
  | { in: "group"; groupId?: string; before?: string | null }
  | { in: "replace"; tabId: string };

/**
 * The kinds of Document (ADR-0011): files of PDF, plain text, Markdown, Word
 * (.docx), PowerPoint (.pptx), Excel (.xlsx) and CSV, pictures (read as a
 * scanned page is, #762), RTF and HTML files (#762), web pages saved by
 * their address (#261), and Transcripts, WebVTT files (#136).
 */
export type DocumentKind =
  | "pdf"
  | "text"
  | "markdown"
  | "docx"
  | "pptx"
  | "xlsx"
  | "csv"
  | "image"
  | "rtf"
  | "html"
  | "web"
  | "transcript";

/**
 * Where a Document is in processing: "queued", then "extracting" its text,
 * then "ready": its Passages are in the keyword index, and search finds them.
 * Embeddings are off by default; while the User has them on, a Document is
 * "embedding" its Passages with the embedding model (the built-in one unless
 * the User chose another) between "extracting" and "ready". Documents are
 * embedded one at a time: one waiting its turn is "queued" again. Before the
 * model has been downloaded, or while the chosen provider can't be used, a
 * Document waits after extracting as "waiting-for-model", and carries on by
 * itself once it can; keyword search already finds its Passages. Turning
 * embeddings on, or switching the model, takes every Document without the
 * model's vectors through "embedding" (see `EmbeddingRebuild`).
 * The other end states are "failed" (see `failure`) and "no-text": the file
 * has no text to extract, e.g. a scan without a text layer. When a new
 * version of a file fails (a sync client wrote it half-way, it is corrupt),
 * the last good version stays indexed: its text is still searched and read,
 * `contentHash` is still its, and the Document is "failed" until a later
 * change of the file, or a retry, is read.
 */
export type DocumentStatus =
  | "queued"
  | "extracting"
  | "waiting-for-model"
  | "embedding"
  | "ready"
  | "failed"
  | "no-text";

export type DocumentFailureReason =
  /** The file isn't valid: a broken PDF or Office file. */
  | "unreadable"
  /** A text file (or one named as one) holds binary data, not text (#4032). */
  | "binary"
  /**
   * Its content is plainly another kind of file than its name says (#4032): a PDF named `.md`, a
   * Word 97–2003 file named `.docx`. `DocumentFailure.contentKind` says which. It isn't read as
   * its name's kind, nor as its own.
   */
  | "misnamed"
  | "password-protected"
  /**
   * A file too large to read: a text, Markdown or subtitle file over 150 MB, an HTML file over
   * 64 MB, a Word, PowerPoint or Excel file over 500 MB, with a part that inflates past 64 MB,
   * or with parts that inflate past 1 GB together. `DocumentFailure.limit` names the limit when it
   * is the file's own size.
   */
  | "too-large"
  /**
   * A picture whose bytes aren't a kind IncarnaMind reads, or whose size can't
   * be read: Retry would fail again, so it has no Retry (#762).
   */
  | "picture-unreadable"
  /**
   * No longer given: a file that has gone is a "missing" Document (see
   * `DocumentFileStatus`), not a failed one. Kept so older data still reads.
   */
  | "file-missing"
  /** Anything else, e.g. the processing worker crashed. */
  | "processing-error"
  /**
   * Scanned pages couldn't be read (#397): the text recognition model
   * couldn't be downloaded or failed on them. The pages that were read are
   * searched; Retry reads the others.
   */
  | "pages-unread"
  | "forms-unread"
  /**
   * The app stopped while it was being read, not closed in good order: it
   * isn't read again by itself, as it could stop the app again. Retry reads it.
   */
  | "app-stopped";

/**
 * What a file's first bytes say it is, where that can differ from its name (#4032): a PDF, a
 * Word, Excel or PowerPoint file, an RTF file, or a Word, Excel or PowerPoint 97–2003 file.
 */
export type ContentKind = "pdf" | "docx" | "xlsx" | "pptx" | "rtf" | "doc" | "xls" | "ppt";

export interface DocumentFailure {
  reason: DocumentFailureReason;
  /** Technical detail in English, for logs and tooltips. */
  message: string;
  /** "pages-unread": the scanned pages that couldn't be read, from 1; empty when none could be. */
  pages?: number[];
  /** "misnamed": what the file really is. */
  contentKind?: ContentKind;
  /**
   * "too-large": the limit on the file's own size it is over, in megabytes. Absent when a part, or
   * parts together, went past theirs: that number isn't one the file's size shows.
   */
  limit?: number;
}

/** Where reading a PDF's scanned pages, or a saved web page's pictures, is while it is processed. */
export interface DocumentScanProgress {
  /** How many of its pages are scans to read, or of a saved web page's pictures. */
  pages: number;
  /** How many of them are read so far. */
  read: number;
  of: "scanned-pages" | "pictures";
}

export interface DeletedItem {
  kind: DeletedKind;
  id: string;
  /** Its name when deleted. May be empty for a Mind: the UI shows "Untitled". */
  name: string;
  /** ISO 8601, UTC. */
  deletedAt: string;
  /** A Document's kind; null for the others. */
  documentKind: DocumentKind | null;
  /**
   * The in-app Folder (`LibraryGroup`) a Mind, conversation, Document or Canvas was in, or null:
   * none, and for the others. One deleted after it still counts, until that Folder is deleted
   * permanently.
   */
  groupId: string | null;
  /** A Document's Linked folder, or null: a file added on its own, and for the others. */
  linkedFolderId: string | null;
  /**
   * A Note's Meeting, when it keeps its recording or its Transcript here with the Note: both go
   * when the Note is deleted permanently (#1253). Absent for the others.
   */
  meeting?: { recording: boolean; transcript: boolean };
}

/**
 * One fact of the Library a check can cite (#2525). Every count is of the Documents, Folders,
 * Tags or notes the check's scope sees; "notes" leaves out the note being checked; "shared" is how
 * many names more than one Document shares.
 */
export type LibraryFact =
  | { kind: "documents"; count: number }
  | { kind: "shared"; count: number }
  | { kind: "folder"; name: string; count: number }
  | { kind: "unfiled"; count: number }
  | { kind: "format"; format: DocumentKind; count: number }
  | { kind: "name"; name: string; count: number }
  | { kind: "folders"; count: number }
  | { kind: "tags"; count: number }
  | { kind: "tag"; name: string; count: number }
  | { kind: "notes"; count: number }
  | { kind: "note"; name: string };

export type CitationLocation =
  | ({ kind: "screen"; at: string; screen: string; from: number; to: number } & MaybeArea)
  | ({
      kind: "page";
      from: number;
      to: number;
      printed?: { from: string; to: string };
      /** The printed line on the first printed page and on the last (#1709). */
      lines?: { from: number; to: number };
      comment?: { author: string | null };
    } & MaybeArea)
  | ({ kind: "slide"; from: number; to: number; comment?: { author: string | null } } & MaybeArea)
  | (RowLocation & MaybeArea)
  | ({ kind: "lines"; from: number; to: number } & MaybeArea)
  | ({ kind: "time"; from: number; to: number; speaker?: string } & MaybeArea)
  | ({
      kind: "section";
      heading: string | null;
      start?: boolean;
      notes?: boolean;
      comment?: { author: string | null; cell?: string };
      paragraphs?: { from: number; to: number };
      /** A web page's picture the quote was read from, numbered in the page from 1. */
      figure?: number;
    } & MaybeArea)
  /**
   * The file's own properties, not its text (#2458): a check's evidence for a sentence about the
   * file itself. `value` is the property as the file gives it: an ISO 8601 date, the author, a
   * count, the size in bytes, or the name.
   */
  | ({ kind: "properties"; property: FilePropertyName; value: string } & MaybeArea)
  /**
   * The Library's own facts, not a Document's text (#2525): a check's evidence for a sentence
   * about the Library itself, as the check's scope saw it, Folder walls applied.
   */
  | ({ kind: "library"; source: LibrarySource; fact: LibraryFact } & MaybeArea);

/**
 * A Citation checked again against its Document's current version: the
 * attributes to store on its node in place of the old ones. The quote is
 * checked in its cited Units in the current version. A quote elsewhere never
 * changes the Citation's Unit bounds; a whole-Document Citation stays whole.
 */
export interface CitationRecheck {
  check: Exclude<CitationCheck, "checking">;
  checkReason: CitationCheckReason | null;
  /** The unsure words of a scanned page the quote covers (#535); absent when it covers none. */
  unsure?: string[];
  /** The version checked: the Document's current `contentHash`; null when it can't be checked. */
  contentHash: string | null;
  /** A Passage of the current version that holds the Units, or null. */
  passageId: string | null;
  pageFrom: number | null;
  pageTo: number | null;
  location: CitationLocation | null;
  /** The Document is a snapshot of the User's own note: when it was taken (#335). */
  yourNoteAt?: string;
  /**
   * Asked with the version the Citation quotes, which is no longer the current one: its check
   * in that version, at the Units it cites (ADR-0017's amendment); null once that version's
   * text is no longer kept.
   */
  inQuotedVersion?: Pick<CitationRecheck, "check" | "checkReason" | "unsure"> | null;
  /**
   * Asked with the version the Citation quotes, which is no longer the current one, and the
   * quote isn't in the current one as cited: its words as they changed at its place; null
   * when nothing there is like them any more.
   */
  changed?: ChangedQuote | null;
  /**
   * Asked with the version the Citation quotes, which is no longer the current one: the current
   * version is a Transcript's that holds every line of that one as it was, with only lines added
   * after them, as a meeting's Transcript grows while it records (#3762). Its quote is found at
   * its place, so the Citation stands as cited. Absent otherwise.
   */
  grew?: true;
  /**
   * Its quote isn't at its cited Units in the current version: where the whole quote stands in
   * that version instead (#3041), matched as the check matches it. `location` is null when it
   * stands in more than one place, or in one wider than a Citation's Units. Null when it is
   * nowhere in it. Beside the check, never in place of it: the check stays not found, and the
   * Citation keeps its Units.
   */
  elsewhere?: { location: CitationLocation | null } | null;
}

/** A Citation's quote as its words changed in its Document's current version (#99). */
export interface ChangedQuote {
  /** From the quote to the words at its place now, in order: kept, taken out or put in. */
  parts: { kind: "same" | "removed" | "added"; text: string }[];
  /** The words at its place now, cited in the current version: what Update the sentence… cites. */
  now: CitedSelection;
}

/** A Citation of what the User selected: the attributes to store on its node, and its quote. */
export interface CitedSelection extends CitationRecheck {
  /** The words selected, read as words, without a running header or footer selected with them. */
  quote: string;
}

/** What looking for a Citation again for a Note or conversation came to: checked, or kept inside a wall. */
export type RecheckResult = CitationRecheck | CitationKeptInside;

/**
 * A highlight on a Document, with the note the User wrote under it (#327): its
 * quote and Location (ADR-0011), as a Citation's are, so it can be searched
 * and cited, and the file's own annotations read when a PDF is added.
 */
export interface Annotation {
  /** A random UUID generated on this device. */
  id: string;
  documentId: string;
  /** The Document's name now, for a list that shows more than one Document's. */
  documentName: string;
  /** The version its quote was placed in; a Document at another version re-anchors it once. */
  contentHash: string | null;
  /** The Passage a Citation of it points at. */
  passageId: string | null;
  source: AnnotationSource;
  colour: AnnotationColour;
  /** The words highlighted, read as words, as its Citation quotes them. */
  quote: string;
  /** The User's note about them; null when they wrote none. */
  note: string | null;
  pageFrom: number | null;
  pageTo: number | null;
  /** Its Location in the Document's own units, stored so its label reads after the Document is gone. */
  location: CitationLocation | null;
  /** As its Citation's check stood when it was made or last re-anchored. */
  check: CitationCheck;
  checkReason: CitationCheckReason | null;
  /**
   * The selection it was made from; for an annotation read from a file, the file's own words and
   * the words around them, so a new version finds them again.
   */
  anchor: AnnotationAnchor | null;
  /** A file annotation's author, as the file says; null for the User's own. */
  author: string | null;
  /** Its words aren't in the Document's current version: kept in the list, saying so. */
  missing: boolean;
  createdAt: string;
  updatedAt: string;
}

/** One Document's annotations, for Collect into a Mind. */
export interface AnnotationGroup {
  documentId: string;
  documentName: string;
  /** In page order, then the order they were made. */
  annotations: Annotation[];
}

/** A Passage found for a piece of the User's own writing (`findPassages`, #281). */
export interface FoundPassage {
  passageId: string;
  documentId: string;
  documentName: string;
  documentKind: DocumentKind;
  /** The Units it covers; null for a whole TXT or Markdown file stored before Units. */
  pageFrom: number | null;
  pageTo: number | null;
  /** Where it is, for its label ("p. 11", "§ History", "rows 40–44"); null as for `pageFrom`. */
  location: CitationLocation | null;
  text: string;
  /** The sentence `citePassage` would store: the one holding most of the searched words. */
  quote: string;
  /** Its Document is the User's own workings: shown to the User, never cited without their say. */
  notCited: boolean;
  /**
   * How relevant the reranker found it, when search reranked it (see
   * `WindowedPassage.relevance`), or null.
   */
  relevance: number | null;
  /**
   * The words of the text searched for (as keyword search reads them, without
   * stopwords) that the Passage holds, each once, in the text's order: how
   * closely it matches, and what a list of results shows in bold.
   */
  matches: string[];
}

/**
 * Words the User selected in a Document to ask about ("Ask about this", #101), as
 * `citeSelection` found them, kept with the Question.
 */
export interface AskedQuote {
  documentId: string;
  /** As the User saw it when they asked: it stays readable once the Document is deleted. */
  documentName: string;
  /** The words, as the Document has them; "" for a figure whose area held no text. */
  quote: string;
  pageFrom: number | null;
  pageTo: number | null;
  location: CitationLocation | null;
  /**
   * What was picked, when it wasn't words (#118): a sheet's cells, a whole slide, or an area of a
   * page. Absent for words.
   */
  pick?: AskedPick;
  /** A sheet range's cells, header first: the chip's preview, Add to note's table and the copied TSV. */
  table?: AskedTable;
  /** An area's picture: shown as the chip's thumbnail, and sent to a model that reads images. */
  picture?: AskedPictureData;
  /** The check its Citation was given when the User picked it: found on its Unit, or a picture's can't check. */
  check?: CitationCheck;
  checkReason?: CitationCheckReason | null;
}

/** The Answer's quoted words, found where they run on past the page the Citation cites (#2504). */
export interface QuotedWordsRunOn {
  /** The page they run on to, as the Document prints it, for the card to name. */
  runsOnTo: CitationLocation;
}

/**
 * What the check of the Answer's quoted words found, stored as one value, so whatever drops or
 * checks the words again drops the run-on page or the name with them.
 */
export type QuotedWordsCheck = QuotedWords | QuotedWordsRunOn | QuotedName;

/**
 * What to re-check a Citation with against its Document's current version
 * (see `CoreApi.recheckCitation`): its Document, cited Units and quote.
 */
/** A Citation to look for again in its Document (see `RecheckCitationInput`). */
export interface CitationToRecheck {
  documentId: string;
  /** The cited Units (pages, slides…), from 1; null for a whole TXT or Markdown file. */
  pageFrom: number | null;
  pageTo: number | null;
  quote: string;
  /** The stored Location: a Transcript recheck stays at these cues, not repeated words elsewhere. */
  location?: CitationLocation | null;
  /**
   * The version the Citation quotes. When the Document has a newer one, the result also says
   * how the Citation stands in this version (`inQuotedVersion`) and how its words changed
   * (`changed`).
   */
  contentHash?: string | null;
  /**
   * The words the Answer put in quotation marks that the Citation's check didn't find (#483):
   * looked for with the quote, so a Citation not found for them stays not found until its cited
   * Units have them (#2612).
   */
  quotedWords?: QuotedWordsCheck | null;
}
