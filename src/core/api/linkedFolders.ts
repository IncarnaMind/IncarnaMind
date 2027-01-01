import type { TurnPlace } from "./citationBasics";

/**
 * A folder inside a Linked folder, as it is on disk (CONTEXT.md), or the
 * Linked folder itself. Folders follow the disk: the User doesn't create,
 * rename or move them in IncarnaMind.
 */
export interface Folder {
  /**
   * Derived from its Linked folder and `relativePath`, so the same folder has
   * the same id at every scan. A folder renamed on disk is a new Folder.
   */
  id: string;
  /** The folder's name on disk. */
  name: string;
  /** The Folder this one is in, or null for a Linked folder's own Folder. */
  parentId: string | null;
  linkedFolderId: string;
  /** Relative to the Linked folder, "/" between names: "" for the Linked folder itself. */
  relativePath: string;
  /** ISO 8601, UTC. */
  createdAt: string;
  /** ISO 8601, UTC. */
  updatedAt: string;
}

/**
 * How the sidebar shows a Linked folder: "tree", with its folders as
 * Folders, or "flat", every Document in one list. Flat suits folders such as
 * Zotero's storage, where nearly every folder holds one file.
 */
export type LinkedFolderLayout = "tree" | "flat";

/**
 * - "scanning": being compared with the index, or indexed for the first time.
 * - "watching": up to date, and watched for changes while the app runs.
 * - "paused": the User paused it: nothing in it is read or processed until resumed.
 * - "unavailable": the folder can't be reached (an unplugged drive, an
 *   unmounted share). Its Documents stay searchable; it is checked again later.
 */
export type LinkedFolderStatus = "scanning" | "watching" | "paused" | "unavailable";

/**
 * Why the system won't let IncarnaMind read a folder that is there: "system", a rule of the system's
 * own (macOS privacy settings, Files and Folders); "permissions", the folder's own file permissions.
 */
export type LinkedFolderNoAccess = "system" | "permissions";

/**
 * The groups that have an example Mind (onboarding, see src/core/examples.ts):
 * "credit", a credit committee paper, is the first-run default (#802); the
 * others are closer to a kind of work (papers, reports, contracts, meetings),
 * and open from the default's banner.
 */
export const EXAMPLE_GROUPS = ["credit", "papers", "reports", "contracts", "meetings"] as const;

export type ExampleGroup = (typeof EXAMPLE_GROUPS)[number];

/**
 * What the User works on, as the first run's setup asks it (#3296): several may be picked, and
 * "other" (Something else) stands alone. Each leads to an example (src/core/workKinds.ts).
 */
export const WORK_KINDS = ["finance", "legal", "research", "reports", "meetings", "other"] as const;

export type WorkKind = (typeof WORK_KINDS)[number];

export const FIRST_RUN_STEPS = ["work", "ai", "meetings"] as const;

export type FirstRunStep = (typeof FIRST_RUN_STEPS)[number];

/**
 * Whether the window opens on the first run's setup (#3296), and, when it does, the order its
 * kinds of work are shown in: picked once per install, Something else last. `picksSent`: this
 * install has sent the picks already, which go once per install. `step` and `work` keep where the
 * User left off if the window closed or the app quit before finishing (#3819).
 */
export type FirstRunSetup =
  | { show: false }
  | {
      show: true;
      workOrder: WorkKind[];
      picksSent: boolean;
      step: FirstRunStep;
      work: WorkKind[];
    };

/**
 * An example Mind (onboarding, see src/core/examples.ts): "Draft: credit
 * committee paper", or one of a group, with its example Documents in their own
 * Linked folder, written in advance so it works before any chat model is set up.
 */
export interface Examples {
  /**
   * Which example this is. "tea": "Where tea comes from", which a first run of
   * an earlier version made; it is shown as the example, and removed, while
   * there is no credit paper, but no longer made (#802).
   */
  group: ExampleGroup | "tea";
  /** Whether this copy of IncarnaMind ships the examples. */
  available: boolean;
  /** The example Mind, while it exists. */
  mindId: string | null;
  /** The Linked folder of the example Documents, while it exists. */
  linkedFolderId: string | null;
  /** The example Answer, written in advance, while the example Mind exists. */
  answerId: string | null;
  more: ExampleGroup[];
}

/**
 * A folder on the User's computer that IncarnaMind keeps in sync, read only:
 * every supported file in it, at any depth, is a Document indexed where it
 * is. Hidden files and folders, .git and node_modules are left out, and cloud
 * placeholders (online-only files) aren't read unless the User asks.
 */
export interface LinkedFolder {
  /** A random UUID generated on this device: the same wherever the folder is (ADR-0020). */
  id: string;
  /** Where it is on this computer: absolute, symbolic links resolved. `locateLinkedFolder` changes it. */
  path: string;
  /** Its own Folder, the root of its Folders. */
  folderId: string;
  status: LinkedFolderStatus;
  /** While it is "unavailable" because IncarnaMind isn't allowed to read it: why. */
  noAccess?: LinkedFolderNoAccess;
  /** "unavailable" because it had files and is there with nothing in it, as a drive that isn't connected leaves it. */
  emptied?: true;
  /** Folders inside it that couldn't be listed: the first's path in it, how many, and their error codes. */
  unreadableFolders?: { first: string; count: number; codes: string[] };
  layout: LinkedFolderLayout;
  progress: {
    /** Supported files in it that are or will be Documents (missing ones and online-only files not counted). */
    files: number;
    /** Of those, the ones processed to the end: ready, with no text, or failed. */
    indexed: number;
  };
  /**
   * Cloud placeholders found in it (iCloud Drive, Dropbox, Google Drive or
   * OneDrive files not downloaded), which aren't indexed: reading one would
   * download it. `downloadOnlineOnlyFiles` downloads and indexes them.
   */
  onlineOnly: { files: number; bytes: number; downloading: boolean };
  /** Files in it in a format IncarnaMind doesn't read (.doc, .xls, .ppt, .wps, .caj…), found at its last look: not Documents (#740). */
  unsupportedFiles: number;
  /** ISO 8601, UTC. */
  createdAt: string;
  /** ISO 8601, UTC. */
  updatedAt: string;
}

/** A file in a Linked folder in a format IncarnaMind doesn't read: it is left out of every search (#740). */
export interface UnsupportedFile {
  /** Absolute. */
  path: string;
  /** The file's name, with its extension. */
  name: string;
  /** Lower case, with the dot: ".xls". */
  extension: string;
  linkedFolderId: string;
  /** The folder it is in, relative to its Linked folder: "" at the top. */
  relativeFolder: string;
}

/**
 * Why a file in a search's scope wasn't read, and what the User can do:
 * - "format": a format not read yet (.doc, .xls, .ppt, .wps, .caj, .eml…): convert it;
 * - "scan": a scan in which text recognition found no text (handwriting, a picture);
 * - "password": password-protected: a PDF is unlocked with its password
 *   (`unlockDocument`, #763); another kind needs its password removed;
 * - "damaged": the file is broken, or couldn't be read;
 * - "not-saved": its text was read but couldn't be saved;
 * - "too-large": too large to open;
 * - "pages": a PDF with page content that couldn't be read;
 * - "parts": read in part (`UnreadFile.parts` says what wasn't): a workbook's hidden sheets or
 *   rows past the reading limit, a text's characters that may not have been read right, a PDF's
 *   attached files, a Word file's embedded ones. The rest of it is searched;
 * - "binary": a text file that holds binary data (#4032);
 * - "misnamed": another kind of file than its name says: rename it to end in `extension`;
 * - "older-office": a Word, Excel or PowerPoint 97–2003 file under a newer one's name
 *   (`extension` is its own: ".doc", ".xls", ".ppt"): save it in the newer format;
 * - "empty": a file with no text in it, of a kind whose text is all there is;
 * - "empty-pictures": a Word file or slides with no text, whose pictures' text isn't read;
 * - "empty-sheets": a workbook none of whose cells has anything in it;
 * - "changed-held", "changed-online", "changed": saved since it was last read, so the text used is
 *   an older one: another program holds it, it is online-only, or it couldn't be read yet.
 */
export type UnreadReason =
  | "format"
  | "scan"
  | "picture"
  | "password"
  | "damaged"
  | "not-saved"
  | "too-large"
  | "pages"
  | "parts"
  | "binary"
  | "misnamed"
  | "older-office"
  | "empty"
  | "empty-pictures"
  | "empty-sheets"
  | "changed-held"
  | "changed-online"
  | "changed";

/** What of a Document wasn't read when the rest was (#740). */
export interface UnreadParts {
  /** Hidden and very hidden sheets left out, by name, in the file's order. */
  hiddenSheets: string[];
  /** Sheets with rows left out at the reading limit: the first row not read, from 1. */
  rowsCut: { sheet: string; from: number }[];
  /** Sheets after the limit was reached, from which nothing was read. */
  sheetsNotRead: string[];
  /** Sheets whose part is missing or broken, so the file may be damaged (#3963). */
  damagedSheets?: string[];
  /** Chart-only sheets from which no text could be taken. */
  chartSheets?: string[];
  /** Formula cells saved with no result that couldn't be worked out. */
  notWorkedFormulas?: number;
  /** Some bytes could not be decoded and became the replacement character (#4032). */
  characters?: true;
  /** The encoding label used when a text file's encoding couldn't be told for sure (#4032). */
  encoding?: string;
  /** Files attached inside a PDF, by name, which aren't read (#4032). */
  attachments?: string[];
  /** Files embedded in a Word file (a workbook, say), by name, which aren't read (#4032). */
  embedded?: string[];
  /** A Word file holds hidden text, which its pages don't show and isn't read (#5198). */
  hiddenText?: true;
  /** A Word file's headers hold words beyond page numbers, dates or the title, left unread. */
  headers?: true;
  /** A Word file's footers hold words beyond page numbers, dates or the title, left unread. */
  footers?: true;
  /** A PowerPoint deck's slide footers hold text, left unread. */
  slideFooters?: true;
}

/** A file in a Search scope that couldn't be read, with why (#740). */
export interface UnreadFile {
  /** The Document's id, or the file's path for a file in a format not read. */
  id: string;
  /** The file's name, with its extension. */
  name: string;
  reason: UnreadReason;
  /** For "format": its extension, lower case with the dot. Null otherwise. */
  extension: string | null;
  /** The Document, or null for a file in a format not read. */
  documentId: string | null;
  /** For "pages": the scanned pages that couldn't be read, from 1; empty when none could be, and for every other reason. */
  pages: number[];
  /** For "pages" with unread PDF form fields, whose marker needs explaining to the model (#1818). */
  forms?: true;
  /** For "pages": true when the PDF still holds searchable Passages from other pages (#3995). */
  partial?: true;
  /** For "parts": what wasn't read; absent for every other reason. */
  parts?: UnreadParts;
  /** True when the Document belongs to a Linked folder (re-read in place when saved, #4032). */
  linked?: true;
}

/**
 * What linking a folder would take, so the User can confirm first: found
 * from the files' metadata, nothing read.
 */
export interface LinkedFolderPreview {
  /** Absolute, symbolic links resolved: the path `addLinkedFolder` would link. */
  path: string;
  /** Supported files that would be indexed now, and their total size in bytes. */
  files: number;
  bytes: number;
  /** Cloud placeholders, left out until the User asks to download them. */
  onlineOnly: { files: number; bytes: number };
  /**
   * Roughly how long reading them takes, in seconds, at the speed files of their kinds were
   * read on this computer. Null until files of each of their kinds have been read here, with
   * the embedding model in use, and when a file's size is far from the sizes read.
   */
  estimatedSeconds: number | null;
  /** The layout it would get. */
  layout: LinkedFolderLayout;
  /** The folder is inside a Linked folder already: linking it adds nothing. Its id, or null. */
  insideLinkedFolderId: string | null;
  /** Linked folders inside it, which linking it would merge into it (their Documents keep their ids). */
  containsLinkedFolderIds: string[];
  /** The Linked folder that can't be reached whose files this folder holds: `locateLinkedFolder` it here instead. Or null. */
  movedLinkedFolderId: string | null;
}

export type SkipReason =
  | "unsupported-type"
  | "unreadable"
  | "in-use"
  | "broken-link"
  | "no-extension"
  | "extension-spaces";

export interface SkippedFile {
  path: string;
  /**
   * "unsupported-type": a kind IncarnaMind doesn't read yet. "unreadable": missing, a folder, or
   * not readable. "in-use": another program holds it, so nobody else can read it (Windows). "broken-link": a link to a file that isn't there. "no-extension": a name with
   * no ending to tell its kind. "extension-spaces": a name with spaces after its ending (#4032).
   */
  reason: SkipReason;
}

/** Where `addDocuments` and `addLinkedFolder` put the Documents they add. */
export interface AddDocumentsOptions {
  /**
   * The Folder they were dropped on: each new Document is filed there as the
   * User's choice, and Organize suggests only its Tags. Omitted: Organize
   * suggests their Folders.
   */
  groupId?: string;
}

/** How `addLinkedFolder` links a folder. */
export interface LinkFolderOptions extends AddDocumentsOptions {
  /**
   * An existing Folder to bind to it rather than making one, as Undo of a link that merged this
   * folder puts its own Folder back. A Folder gone since is ignored.
   */
  rebind?: string;
}

/**
 * How `searchPassages` finds Passages (ADR-0009):
 * - "keyword": FTS5 over the words of each Passage and its Document's name,
 *   ranked by BM25. Finds nothing without a word in common.
 * - "vector": the current embedding model's vectors (see `EmbeddingSettings`),
 *   by cosine similarity. Always ranks every Passage embedded with that model,
 *   however unrelated; Passages embedded with another model are never compared.
 *   Refused while embeddings are off.
 * - "hybrid": both, each list's top 50 fused by reciprocal rank fusion
 *   (k = 60); a Passage with no vector yet counts its keyword rank for both
 *   lists. Keyword only while embeddings are off (the default), and until the
 *   embedding model is ready.
 */
export type SearchMode = "hybrid" | "keyword" | "vector";

/**
 * Where a search on this computer stands among the Folder walls (#1934), judged by ids alone: a
 * turn's Note or conversation, or a recorded Question's id, whose Note, Folder and deleted state
 * the core reads itself (#2451). An unknown id, or a Question whose Folder isn't recorded, reads
 * nothing.
 */
export type PassageSearchPlace =
  | ({ kind: "turn" } & TurnPlace)
  | {
      kind: "asked";
      /** The recorded Question's id; the core reads its Note, Folder and deleted state itself. */
      questionId: string;
    };

export interface PassageSearchResult {
  passageId: string;
  documentId: string;
  documentName: string;
  /**
   * The first Unit the Passage covers, from 1: a PDF's page, a deck's slide,
   * otherwise a Unit's number (see src/shared/units.ts). Null only for
   * Passages built before Units, of a TXT or Markdown file.
   */
  pageFrom: number | null;
  /** The last Unit the Passage covers. A Passage can cross from one Unit to the next. */
  pageTo: number | null;
  /** The Passage's position in its Document, from 0. */
  position: number;
  text: string;
}
