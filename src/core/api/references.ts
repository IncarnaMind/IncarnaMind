import type { CitationStyleId } from "../../shared/citationStyles";
import type { RestatedQuote } from "../../shared/restated";
import type { Language } from "../language";
import type { CitationCheck, CitationCheckReason } from "./citationBasics";
import type {
  CitationLocation,
  CitationToRecheck,
  DocumentFailure,
  DocumentKind,
  DocumentScanProgress,
  DocumentStatus,
} from "./citations";
import type {
  DocumentFileStatus,
  DocumentTag,
  DocumentYourNote,
  FileProperties,
  OwnFile,
  TranscriptSpeakers,
  WebPageInfo,
} from "./documents";
import type { SkippedFile, UnreadParts } from "./linkedFolders";
import type { ExternalService } from "./providers";
import type { DocumentFoundSource } from "./sourceDiscovery";
import type {
  ReferenceField,
  ReferenceLookupFailureReason,
  ReferenceRecord,
  WebPageFailure,
} from "./webSources";
import type { OfficeConversionProblem } from "./wordImport";

export interface RecheckCitationInput extends CitationToRecheck {
  /**
   * The Note the Citation is in, or going into; null for one shown in no Note (the Document's
   * viewer, or an Answer that names its conversation below), which is read as browsing is unless
   * a conversation is given too. A Document kept inside a walled Folder isn't read again for a
   * Note outside it: the check it was made with stands (#1934). Never left out.
   */
  mindId: string | null;
  /**
   * The conversation the Citation is in, when it is in an Answer: one shown with no Note reads
   * as browsing only when this is null too, so a Document kept inside a walled Folder the
   * conversation is outside isn't read again (#2782). Absent or null for a Citation in a Note
   * or in a Document's viewer.
   */
  conversationId?: string | null;
  /**
   * Also where the quote stands in the current version when it isn't at its cited Units
   * (`CitationRecheck.elsewhere`, #3041). That reads the whole version, so only what shows the
   * line asks: a Citation's card that is open, or the viewer. The answer comes once it is read.
   */
  lookElsewhere?: boolean;
}

/** A Citation a Canvas's marker opens, as checked against its Document now (#3406). */
export interface CanvasCitationPlace {
  documentId: string;
  quote: string;
  pageFrom: number | null;
  pageTo: number | null;
  location: CitationLocation | null;
  contentHash: string;
  check: Exclude<CitationCheck, "checking">;
  checkReason: CitationCheckReason | null;
  /** Its number on the Canvas, as its marker shows it. */
  number: number;
}

/** One Citation as a style needs it: the Document it cites, and where. */
export interface CitedWork {
  documentId: string | null;
  /** The Document's name when it was cited, which still names a Document deleted since. */
  documentName: string | null;
  location: CitationLocation | null;
  /**
   * The version quoted (`CitationAttributes.contentHash`): a web page's tells the day that
   * version was fetched, which styles print as "accessed". Left out, a web page has no such day.
   */
  contentHash?: string | null;
}

/**
 * Citations next to each other in the text, which a style writes as one:
 * "(Bowler et al., 2010; Oke, 1982)" or "[1, 3]". One Citation on its own is a cluster too.
 */
export interface CitationCluster {
  works: CitedWork[];
}

export interface CitationFormatRequest {
  style: CitationStyleId;
  /** In the order they appear in the Mind. */
  clusters: CitationCluster[];
  /**
   * The language of the Mind's text, which a style with no language of its own formats in:
   * Chinese terms for a Chinese Mind. English when left out.
   */
  language?: Language;
}

/** A Citation's place, as its saved page is found (#133): where it stood in the version it quotes. */
export interface ReadCitedPageInput {
  documentId: string;
  /** The version cited: the SHA-256 of its file, as a Citation stores it. */
  contentHash: string;
  /** The cited Units, from 1; null for a Citation made before Units. */
  pageFrom: number | null;
  /** The last cited Unit; null for the same Unit as `pageFrom`. */
  pageTo: number | null;
  /** Where in its Document it points, which says what the page shows; null for a Citation made before Locations. */
  location: CitationLocation | null;
}

/** A line of a Transcript by its times, in ms, and who the file says spoke it. */
export interface TranscriptLinePlace {
  from: number;
  to: number;
  speaker: string | null;
}

/**
 * How a Transcript stands to its earlier versions (#5048): each line a Meeting records makes a new
 * one, and what was quoted of an earlier one stands while the quoted lines are in this one as they were.
 */
export interface TranscriptVersions {
  /** Whether its Meeting is recording or paused, so lines are still added to it. */
  recording: boolean;
  /** The earlier versions whose text is kept, each with those of its lines this one no longer has. */
  earlier: readonly { contentHash: string; gone: readonly TranscriptLinePlace[] }[];
}

export interface Document {
  /** A random UUID generated on this device. */
  id: string;
  /** The display name. It starts as the file name without its extension and can be renamed. */
  name: string;
  kind: DocumentKind;
  /**
   * The version whose text is indexed: the SHA-256 of the file's bytes as
   * they were read, in hex. When the file changes, the new version is
   * processed, and this changes once its text is indexed (not if it fails:
   * see `DocumentStatus`). A file found at a
   * new path with the hash of a Document whose file went is that Document,
   * moved. The same content at two paths is two Documents.
   */
  contentHash: string;
  /** Its other versions that read the same as this one: what was found in them still stands. */
  readAlike?: readonly string[];
  /** A Transcript's own: see `TranscriptVersions`. */
  transcript?: TranscriptVersions;
  /** Quotes of it that stand elsewhere, or read otherwise, since the same file was read again. */
  restated?: readonly RestatedQuote[];
  /**
   * The file, where the User keeps it on this computer: an absolute path.
   * IncarnaMind never changes the file. A web page's is its snapshot, in the
   * data folder. Not what the Document is known by (ADR-0020): that is its
   * Linked folder and its path inside it, its place in the data folder, or,
   * for a file added on its own, its id; so it can be elsewhere on another
   * computer, or after its Linked folder is located somewhere else.
   */
  path: string;
  /** Where the file is: see `DocumentFileStatus`. */
  fileStatus: DocumentFileStatus;
  /**
   * With `fileStatus` "unavailable", for a file that is there: "held" while another program keeps
   * everybody else from reading it (Windows), "refused" when it can't be opened for another
   * reason. Absent when its place can't be reached.
   */
  fileBlocked?: "held" | "refused";
  /**
   * Its file is IncarnaMind's own, inside the data folder: a saved web page's
   * snapshot, or a Meeting's Transcript. It is not a file the User keeps on
   * this computer, so it has no path to show and no app to open it in (#763).
   */
  keptByApp: boolean;
  /** The Linked folder the file is in, or null for a file added on its own ("Other Documents"). */
  linkedFolderId: string | null;
  /** In bytes. */
  size: number;
  /** PDFs only, once their text has been extracted. */
  pageCount: number | null;
  status: DocumentStatus;
  /** While `status` is "embedding": the share of its Passages embedded so far, from 0 to 1. Null otherwise. */
  progress: number | null;
  /**
   * While `status` is "extracting" and its scanned pages are read (#397): how far that is.
   * While "queued" after its scanned pages were found, waiting its turn to be read beside the
   * other Documents (#1502): how many there are. Null otherwise.
   */
  scan: DocumentScanProgress | null;
  /**
   * While it can be used and its scanned pages are still read (#3289): the pages left, and
   * `waiting` when none is being read now (the reader isn't ready, its Linked folder is paused, or
   * other scans are read first). Absent otherwise; `scan` says how far the reading is.
   */
  stillReading?: { pages: number[]; waiting: boolean };
  /** Set when `status` is "failed": why the latest version read failed. */
  failure: DocumentFailure | null;
  /**
   * What of it wasn't read when the rest was (#740): a workbook's hidden sheets and the sheets
   * the reading limit cut short. Null when all of it was, and for every other kind.
   */
  unreadParts: UnreadParts | null;
  /**
   * Its stored `unreadParts` couldn't be read (damaged data): what it left unread is unknown,
   * never taken for everything read. The unread list says so, and the log names the Document.
   */
  unreadPartsUnknown: boolean;
  /**
   * A workbook is read with its hidden and very hidden sheets (#740), because the User asked,
   * so the viewer shows them too and every version read after keeps reading them.
   */
  readHiddenSheets: boolean;
  /**
   * The Folder its file is in: the Linked folder's own Folder, or one inside
   * it. Null for a file added on its own.
   */
  folderId: string | null;
  /** The Tags on the Document, in Tag name order (ignoring case). */
  tags: DocumentTag[];
  /**
   * When the Document itself was created, as its file tells, for the
   * Library's year: the creation date in its metadata (a PDF's Info
   * dictionary or XMP, the core properties of a Word, PowerPoint or Excel
   * file), or else the latest year written in its first Unit. Never a
   * modification date. ISO 8601 at the precision the file gives, with the
   * offset from UTC it gives, so its first four characters are the year:
   * "2019-03-04T10:30:00+01:00", "2019-03-04", or "2019" from text. Null if
   * nothing gives one from 1900 to this year, or until it is read: as the
   * Document is processed, or for one indexed before dates were read, once,
   * in the background. Not to be confused with `createdAt`.
   */
  creationDate: string | null;
  /**
   * When the file was last modified, as the file system says, as last seen
   * when it was indexed or its folder rescanned. ISO 8601, UTC. Null for a
   * Document with no file of its own, and until a scan has seen it.
   */
  modifiedAt: string | null;
  /**
   * When the file was created, as the file system says on this computer: copying or downloading
   * a file changes it. ISO 8601, UTC. Null where the file system gives none, and until a scan has
   * seen the file.
   */
  fileCreatedAt: string | null;
  /**
   * What the file records about itself (#2458): its own dates and author, as distinct from what
   * the Document's text says and from the times this computer keeps. Null until the file has
   * been read for them, when they couldn't be read, and for a file IncarnaMind keeps itself (a
   * web page, a Transcript).
   */
  properties: FileProperties | null;
  /** The web address a page saved as a file names as its own (#5152). */
  savedFrom?: string | null;
  /**
   * The Document's own title (#213), for when its file name is machine-made
   * (a UUID, "Untitled"): the title in its properties, else its first
   * heading, else its first line. Null if it has none, or until it is read.
   */
  title: string | null;
  /** A web page's address and what it says of itself; null for a file. */
  web: WebPageInfo | null;
  /**
   * What a Citation of it needs to say (#286): its reference record, read
   * from its file and edited by the User. Null until its file has been read.
   */
  reference: ReferenceRecord | null;
  /**
   * Set when IncarnaMind wrote the Document's file (#80): see `OwnFile`.
   * Null for the User's own files, and for the sources IncarnaMind saves
   * (web pages, Transcripts), which count as evidence as usual.
   */
  ownFile: OwnFile | null;
  /**
   * The User counts it as evidence for the checks of a file that shares much of its text, which
   * leave out what the User checked (`EvidenceExclusion`, "shared-text"). Never set with `ownFile`,
   * which says so itself.
   */
  counted?: true;
  /**
   * Set when the Document is a copy IncarnaMind converted from another file
   * with the User's own LibreOffice (#762): that file's name, with its
   * extension ("Report.doc"). The original is never changed. Null otherwise.
   */
  convertedFrom: string | null;
  /**
   * The User keeps it as their own workings: a spreadsheet of figures copied from a
   * report, with their own ratios. Answers search and read it to understand a Question but
   * never cite it, and checks never use it as evidence (`setNotCited`). A file an outside agent
   * handed over (`HandedFile`) is Not cited from its first version, and isn't searched or read by
   * anything but the User's own search until they cite it again (#3492).
   */
  notCited: boolean;
  /** Where its text came from, when Find sources added it (#296); null for any other Document. */
  found: DocumentFoundSource | null;
  /**
   * Set when the Document is a snapshot of a Mind, marked "Your note" (#335): the
   * Mind it was taken from, and when it was last taken. It is a copy, never a live
   * link, so edits to the Mind don't change what its Citations quote.
   */
  yourNote: DocumentYourNote | null;
  /**
   * Set when the Document is a Meeting's Transcript (#2528): the Note it belongs to. It goes
   * where the Note goes, into its Folder, behind its wall and to Recently deleted, and has no
   * Folder, Tags or row of its own: it is reached through its Note. Null for every other
   * Document, a .vtt the User added among them.
   */
  meetingMindId: string | null;
  /**
   * Who's who in a Meeting's Transcript (#138); null until the speaker pass tells its voices
   * apart (#2839), or the User names or moves a Speaker.
   */
  speakers: TranscriptSpeakers | null;
  /**
   * The Mind this file was last imported as, still there (#720): the User's working copy of
   * it, which is never cited. Null for a file never imported.
   */
  importedAs: string | null;
  /**
   * The agent that handed over the file this Document holds (`HandedFile`, #3412), as the User had
   * named its pairing then; null for every other Document. Such a Document is Not cited until the
   * User cites it, and no source until then (#3492).
   */
  handedBy: string | null;
  /**
   * The agent that cited this file by its path, from outside the Library (#3509), as the User had
   * named its pairing then; null for every other Document. Such a Document is in no Folder and no
   * source: it is evidence only for the sentences that cite it.
   */
  citedBy: string | null;
  /**
   * Encoding label used when a text, Markdown, CSV or HTML Document's Passages were built
   * (#4032), so the viewer decodes the file identically. Null for other kinds, before processing,
   * or when read by an older build (or kept on upgrade), in which case the viewer decodes as
   * before.
   */
  textEncoding: string | null;
  /** True when this Markdown Document lives inside an Obsidian vault (a Linked folder with `.obsidian`, #576). */
  obsidianVault?: true;
  /** Front matter aliases (`alias` / `aliases`) of an Obsidian vault note (#576). */
  aliases?: readonly string[];
  /** When the Document was added to IncarnaMind. ISO 8601, UTC. */
  createdAt: string;
  /** ISO 8601, UTC. */
  updatedAt: string;
}

/** A Mind's snapshot as a source, just saved (#335). */
export interface MindSourceSaved extends Document {
  /** How many Blocks the User left out of what an AI is given, which the snapshot doesn't hold (ADR-0022). */
  leftOut: number;
}

/** What taking a new snapshot of a Mind changed, and what Undo puts back (#335). */
export interface MindSourceUpdate {
  document: Document;
  /** The snapshot text before this update. */
  previousText: string;
  /** When that earlier snapshot was taken, ISO 8601, UTC. */
  previousSnapshotAt: string;
  /** The snapshot text this update wrote, which Redo writes again. */
  snapshotText: string;
  /** When this snapshot was taken, ISO 8601, UTC. */
  snapshotAt: string;
  /** As `MindSourceSaved.leftOut`. */
  leftOut: number;
}

/** What converting a file to the format IncarnaMind reads did (#762). */
export type OfficeConversionResult =
  | {
      /** The copy was added: a Document of its own, which says which file it came from. */
      outcome: "added";
      document: Document;
    }
  | { outcome: "problem"; problem: OfficeConversionProblem };

/** What saving a web page, or fetching it again, came to. */
export type WebPageResult =
  | {
      outcome: "saved";
      document: Document;
      /** The address was saved already: `saveWebPage` returns its Document as it is. */
      existing: boolean;
      /**
       * `saveWebPage` only: the page was saved, but not into `folderId`, which gained a wall
       * meanwhile, so it is in the Library outside it (#2250).
       */
      notFiled?: true;
    }
  | { outcome: "failed"; address: string; failure: WebPageFailure };

/** What Look up came to. */
export type ReferenceLookupResult =
  | {
      outcome: "filled";
      /** The Document, its record filled. */
      document: Document;
      /** The fields filled, which were empty: none if the service had nothing new. */
      filled: ReferenceField[];
      /** Where the record came from. */
      service: ExternalService;
    }
  | {
      outcome: "failed";
      reason: ReferenceLookupFailureReason;
      /** Technical detail in English, for logs and tooltips. */
      message: string;
    };

/** What adding a found work came to. */
export type AddFoundSourceResult =
  | {
      outcome: "document";
      /** The Document, being processed; or the one added before (`existing`). */
      document: Document;
      existing: boolean;
    }
  | {
      outcome: "reference";
      /** The reference record kept, with no Document. */
      recordId: string;
      /** Why no Document: "closed", no open full text; "download-failed", no open copy could be had. */
      reason: "closed" | "download-failed";
      /** For the User's browser: the open copy that couldn't be had, else the work's page at its publisher. */
      landingUrl: string | null;
      existing: boolean;
    }
  | {
      outcome: "failed";
      /**
       * "local-mode": nothing may be sent; "declined": the provider isn't allowed; "not-found": search
       * again; "rate-limited": the provider asked to slow down, try later; "needs-key" and
       * "key-rejected": the provider works only with the User's own key, and none is set or it was refused.
       */
      reason:
        | "local-mode"
        | "declined"
        | "not-found"
        | "rate-limited"
        | "needs-key"
        | "key-rejected";
      /** Technical detail in English, for logs and tooltips. */
      message: string;
    };

/** What `addImportedReferenceFiles` added. */
export interface ReferenceFilesResult {
  /** The Documents added or found, each with its reference record. */
  documents: Document[];
  /** Files that couldn't be added. */
  skipped: SkippedFile[];
}

/** A Document that took a file added since as its new version (`makeNewVersion`). */
export interface NewVersionMade {
  document: Document;
  /** The Document the add had made of the file, deleted: taking it back restores it. */
  addedId: string;
  /** The file the Document was before. */
  before: string;
  /** The Document is one the User checked, not only one that checks' results rest on. */
  checked: boolean;
}
