import type { CitationForm, CitationStyleId } from "../../shared/citationStyles";
import type { ErrorWording } from "../errors";

/**
 * What a Mind exports to: Markdown, for an archive, or Word (.docx), PDF or HTML, for the
 * deliverable; a source pack, a PDF of the pages the Mind cites (#134); or a web page to share,
 * an HTML file whose readers open each Citation's quote. Formats are listed in the order the
 * options sheet offers them.
 */
export const EXPORT_FORMATS = [
  "docx",
  "pdf",
  "source-pack",
  "html",
  "share-page",
  "markdown",
] as const;

export type ExportFormat = (typeof EXPORT_FORMATS)[number];

/** What a Mind's check record (#738) is saved as: a PDF to file with the work, and a CSV for the User's own records. */
export const CHECK_RECORD_FORMATS = ["pdf", "csv"] as const;

export type CheckRecordFormat = (typeof CHECK_RECORD_FORMATS)[number];

/** A file of the check record that could not be saved, and why (`message` is English; `wording` says it in the interface language). */
export interface CheckRecordFailure {
  format: CheckRecordFormat;
  message: string;
  wording: ErrorWording | null;
}

export interface SharePagePreferences {
  includeQuestions: boolean;
  citationCards: boolean;
  checkedLine: boolean;
}

/**
 * How an export other than Word's shows someone's changes from a Word file
 * still waiting (#734): marked as changes, with who made each and when, or
 * as if every one were accepted. A Word file keeps them as tracked changes.
 */
export type TheirChangesShown = "shown" | "accepted";

/** Where a Word or PDF export puts the Citations of a Mind in the Numbered style: a footnote each, or a list at the end. */
export const CITATION_PLACES = ["footnotes", "list"] as const;

export type CitationPlace = (typeof CITATION_PLACES)[number];

/** What a Word file does with the text IncarnaMind wrote: marks it with a comment, or leaves it out. */
export const MARK_AI_TEXT_CHOICES = ["mark", "leave"] as const;

export type MarkAiTextChoice = (typeof MARK_AI_TEXT_CHOICES)[number];

/**
 * A Word export's own choices (#107). The switches are on until the User turns them off; marking
 * AI text is on until an export writes a file (or the User changes it), and then saved.
 */
export interface WordExportPreferences {
  includeQuestions: boolean;
  trackChanges: boolean;
  markAiText: MarkAiTextChoice | null;
  commentFailedChecks: boolean;
  /**
   * In someone else's file, whether the User's own comments and replies go into the Word
   * file (#328). Chosen in Export options and kept for the Note named by `myCommentsFile`
   * only, so another file starts off. Absent: off there. The User's own Note holds its own
   * choice (`setMyComments`).
   */
  includeMyComments?: boolean;
  /** The Note `includeMyComments` was chosen for (#328): no other Note's export takes it. */
  myCommentsFile?: string;
}

/**
 * The User's export choices (`UserSettings.exportOptions`): the format Export uses, and each
 * format's own options. Markdown, the archive, always keeps the Questions; a source pack has
 * none.
 */
export interface ExportPreferences {
  format: ExportFormat;
  docx: WordExportPreferences;
  pdf: { includeQuestions: boolean };
  html: { includeQuestions: boolean };
  "share-page": SharePagePreferences;
  /** How a PDF, an HTML file or Markdown shows someone's changes still waiting (#734). Absent: shown. */
  theirChanges?: TheirChangesShown;
  /** Where Word and PDF put a Numbered Mind's Citations. Absent until an export writes them: footnotes, and that choice is then saved. */
  citationPlace?: CitationPlace;
}

export interface ExportMindOptions {
  format: ExportFormat;
  /**
   * Whether Questions are exported, marked as Questions. Defaults to true for
   * Markdown, an archive of everything, and to false for .docx, PDF and HTML: the
   * deliverable leaves the working material out. A source pack has no Questions.
   */
  includeQuestions?: boolean;
  /**
   * Word only (#107): for a Mind imported from a Word file, the User's edits
   * since the import go in as tracked changes under their name
   * (`Settings.author`). Changes still waiting to be accepted always go into
   * a Word file as tracked changes by IncarnaMind. Absent: off.
   */
  trackChanges?: boolean;
  /** Word only: AI text gets a comment by IncarnaMind, "Written by IncarnaMind". Absent: off. */
  markAiText?: boolean;
  /** PDF, HTML and Markdown: how someone's changes still waiting are shown (#734). Absent: shown. */
  theirChanges?: TheirChangesShown;
  /**
   * Word and PDF, for a Mind in the Numbered style (another style decides for itself): a footnote
   * for each Citation, or a list of the Documents cited at the end, with `[1]` markers in the text.
   * Absent: footnotes.
   */
  citationPlace?: CitationPlace;
  /**
   * Word only: a Citation whose check failed (its quote wasn't found, or its
   * claim is unsupported or contradicted), and a sentence checked
   * Contradicted, Unsupported or Needs re-check, gets a comment by
   * IncarnaMind saying so. Absent: off. A Mind made by Verify from someone
   * else's file keeps its own choice instead (`setCheckComments`).
   */
  commentFailedChecks?: boolean;
  /**
   * Word only: for a checked Word file (a file check or an earlier check Note), write check
   * comments on sentences that need a look regardless of the Note's own `setCheckComments` flag
   * (#4170).
   */
  checkComments?: boolean;
  /**
   * Word only: the check comments quote and name none of the User's Documents and leave out the
   * AI's reason, which often does. Refused for a Note with Citations, which name them all the
   * same. Absent: off.
   */
  withoutSources?: boolean;
  /**
   * Word only (#328): whether the User's own comments go into the file. The file's own imported
   * comments always do, and in the User's own Note so do their replies to them. Absent: as the
   * Note has it (`setMyComments`), off until chosen.
   */
  includeMyComments?: boolean;
  /**
   * Word only: a copy to hand over, with nobody's comments, the User's edits as plain text and no
   * AI marks, whatever the other choices say. Citations stay, and so do someone else's changes the
   * User hasn't decided on, as tracked changes. Refused for someone else's file.
   */
  cleanCopy?: boolean;
  /**
   * A web page to share only: each Citation's marker opens a card with
   * its quote, the part of its Document around it, and its check. Off, the
   * file is the HTML export. Absent: on.
   */
  citationCards?: boolean;
  /** A web page to share only: its foot says "Citations checked with IncarnaMind". Absent: off. */
  checkedLine?: boolean;
}

/** What exporting a Mind will write, for the User to see before the file is written. */
export interface MindExportPreview {
  /** A file name for the export, from the Mind's title, e.g. "Tides.docx". */
  fileName: string;
  /** The picture files a Markdown export writes beside it, each once, by the names it writes; none for every other format. */
  pictures: readonly string[];
  /**
   * The Citations in the exported text. Each becomes its own footnote, even
   * when several cite the same page.
   */
  citations: number;
  /** The Documents those Citations cite, each counted once. */
  citedDocuments: number;
  /** Whether the Mind's citation style is Numbered, the one whose Citations go where the User chooses. */
  numbered: boolean;
  /**
   * Of those, the ones not shown as "Quote found": the quote wasn't found on
   * the cited pages, or it can't be checked (the pages have no text, or the
   * Document was deleted), or it is still being checked. Their footnotes carry
   * an "[unverified]" marker.
   */
  unverifiedCitations: number;
  /** The Question Blocks in the Mind, whether the export includes them or not. */
  questions: number;
  /** The comparison-table columns a file leaves out, for the app to say so. */
  hiddenColumns: number;
  /** The Mind was imported from a Word file, which a Word export writes back into (#105). */
  fromWord: boolean;
  /** Someone's changes from that Word file still waiting (#734), shown or accepted as `theirChanges` says. */
  theirChanges: number;
  /**
   * Where the file puts its Citations, for the Saved line (#1945): footnotes or a list at the end,
   * for a Numbered Mind with Citations that Word or PDF writes. Null when nothing placed them.
   */
  citationPlace: CitationPlace | null;
  /** Whether a Word file marks the text IncarnaMind wrote (#107), for the Saved line (#1945); null for a format that can't mark it, and for somebody else's file. */
  markAiText: boolean | null;
  /** The Mind was made by Verify from someone else's file (#110): its Word file is named after the original, and its comments are its own choice. */
  othersFile: boolean;
  /** For someone else's file: whether its Word export gets check comments (`setCheckComments`); false otherwise. */
  othersComments: boolean;
  /** The User's own comments and replies in the Note (#328). */
  myComments: number;
  /** Of those, the ones that go into a Word file only if asked: not a reply in the User's own Note to someone's comment. */
  myCommentsOptional: number;
  /** Of `myCommentsOptional`, how many this file leaves out; 0 for a format that writes no comments. */
  myCommentsLeftOut: number;
  /** The User's own Note was told to include them (`setMyComments`). */
  myCommentsIncluded: boolean;
  /** The Note was made from someone else's file: it goes back to them. */
  fromSomeoneElse: boolean;
  /**
   * For a clean copy: whose changes, still waiting, its tracked changes are ("" for a file that
   * names nobody), and how many suggested changes it was written without, none out of date.
   */
  cleanCopy?: { changesBy: string[]; suggestedLeftOut: number };
  /** Comments and replies already in the original Word file, which a Word export always keeps (#3821). */
  fileComments: number;
}

/** The Documents a file leaves unnamed, kept inside a Folder the Note isn't in, for its Saved line. */
export interface UnnamedSources {
  count: number;
  /** Those Folders' names, which are in no file. */
  folders: string[];
}

/** That something sent on says what is in the User's Documents, with the names it gives, each once. */
export interface SourcesTold {
  names: string[];
}

/** A checked file's corrections (`fileCorrections`), and what they tell of the User's Documents. */
export interface FileCorrections {
  text: string;
  tells?: SourcesTold;
}

/** The sentences an export holds whose check isn't good, by result (`MindExport.sentenceChecks`). */
export interface SentenceChecksExported {
  contradicted: number;
  /** Nothing in its scope was about it, as its card says (`saysNotFound`): its comment says Not found. */
  notFound: number;
  unsupported: number;
  needsRecheck: number;
  /** They went into the file as comments: a Word file, with `commentFailedChecks` on. Otherwise they went out unmarked. */
  commented: boolean;
  /** The comments on what needs a look the file holds, on these sentences and on Citations; 0 unless `commented`. */
  comments: number;
}

/** A file an export writes beside its main file, e.g. a picture a Markdown export links (#1937). */
export interface ExportFile {
  name: string;
  data: Uint8Array;
}

export interface SharedDocument {
  documentId: string;
  name: string;
  /** The Citations that cite it. */
  quotes: number;
  /** The page pictures they carry: none for a Document without pages, or whose pages weren't saved. */
  pictures: number;
  /** About what those pictures add to the file, in bytes. */
  pictureBytes: number;
  /** Its Citations' cards stay text, as the User chose (`setSharePageTextOnly`). */
  textOnly: boolean;
}

/** What a Mind's web page to share would hold, for the sheet to show before it is made. */
export interface SharePagePreview {
  /** Every Document the Mind cites, in the order it is first cited. */
  documents: SharedDocument[];
  /** The file's size with every Citation's card as text, in bytes. */
  textBytes: number;
}

/**
 * A run of text a citation style formatted: text with formatting flags, never markup, so
 * nothing from a reference's fields is ever parsed as HTML or XML.
 */
export interface StyledRun {
  text: string;
  italic?: boolean;
  bold?: boolean;
  smallCaps?: boolean;
  underline?: boolean;
  script?: "sup" | "sub";
  link?: string;
}

/** One cluster in the style: its runs, each marked with the work it belongs to. */
export interface FormattedCluster {
  /**
   * Each run's `work` is the index, in the cluster's `works`, of the Citation it writes;
   * none for what the style puts around and between them ("(", "; ", ")"). A style may sort
   * the works, and may write some as part of a range ("[1–3]"), with no run of their own.
   */
  runs: (StyledRun & { work?: number })[];
}

/** One entry of the Bibliography. */
export interface BibliographyEntry {
  /** The Document it lists; null for a Citation's Document deleted since. */
  documentId: string | null;
  /**
   * The Document the Citation names, kept after it leaves the Library: a person's check line
   * belongs to the cited work's own record, never to a live Document.
   */
  workDocumentId: string | null;
  /** The number the style sets apart before the entry ("[1]"), or null. */
  label: StyledRun[] | null;
  runs: StyledRun[];
  /**
   * Its reference record (#286) is too thin to cite well: it has none, or lacks its title,
   * authors or date, so the style printed what little it has.
   */
  needsDetails: boolean;
}

/** A Mind's Citations and Bibliography in a citation style. */
export interface FormattedCitations {
  style: CitationStyleId;
  form: CitationForm;
  /** One per cluster of the request, in its order. */
  clusters: FormattedCluster[];
  /** In the style's order; each cited Document once. */
  bibliography: BibliographyEntry[];
  /** The style hangs its entries: the first line starts further left than the rest. */
  hangingIndent: boolean;
  /** The style isn't in this version: the Mind keeps it, and is formatted as Numbered. */
  unavailable?: true;
}

/** The citation style a Mind is in. */
export interface MindCitationStyle {
  style: CitationStyleId;
  /** The Mind chose it; otherwise it is Numbered, the default. */
  chosen: boolean;
  /**
   * The style new Minds in the Mind's Folder start in: the one last chosen for a Mind there.
   * Null when none was, or the Mind isn't in a Folder.
   */
  folderDefault: CitationStyleId | null;
}

/** What `setMindCitationStyle` changes besides the Mind's own choice. */
export interface SetMindCitationStyleOptions {
  /**
   * The style new Minds in the Mind's Folder start in, exactly (null: none). Left out, a style
   * chosen becomes it, and forgetting the choice leaves it as it is. Undo passes the one before.
   */
  folderDefault?: CitationStyleId | null;
}

/** Whether IncarnaMind may add new files inside a Linked folder, which it otherwise only reads. */
export interface LinkedFolderWriting {
  linkedFolderId: string;
  /** The Linked folder's path. */
  path: string;
  allowed: boolean;
  /** ISO 8601, UTC: when the User last answered. */
  decidedAt: string;
}

/**
 * Where the files IncarnaMind creates go (exports, and later transcripts,
 * saved web pages and what Tasks make): the Output location, and the Linked
 * folders the User has said it may or may not add files to. It never changes,
 * renames or deletes a file that is already there.
 */
export interface OutputSettings {
  /**
   * The folder new files go in, absolute, symbolic links resolved; null until
   * the first save, which takes `suggested` without asking.
   */
  location: string | null;
  /** The default: "IncarnaMind" in the User's Documents folder (文稿 on a Chinese Mac). */
  suggested: string;
  /** The Linked folders the User has answered about, oldest answer first. */
  linkedFolders: LinkedFolderWriting[];
}

/** Why a folder can't take new files: it can't be made (a file is in the way), or IncarnaMind may not write in it. */
export type OutputFolderProblem = "missing" | "not-writable";

/**
 * A save waiting for the User's answer (`respondToFileWrite`), asked once:
 * - "output-location": none is chosen and the default, `suggested`, can't
 *   take new files (`problem`). `setOutputLocation` answers with another
 *   folder; accepting makes the default the Output location all the same.
 * - "linked-folder": the file would go inside a Linked folder. Accepting lets
 *   IncarnaMind add files there from now on; declining stops it, until the
 *   User changes it in Settings (`setLinkedFolderWriting`).
 */
export type FileWriteRequest =
  | {
      requestId: string;
      kind: "output-location";
      suggested: string;
      fileName: string;
      /** Why `suggested` can't take it. */
      problem: OutputFolderProblem;
    }
  | {
      requestId: string;
      kind: "linked-folder";
      linkedFolderId: string;
      linkedFolderPath: string;
      fileName: string;
    };

/** A new file IncarnaMind saved. */
export interface SavedFile {
  /** Absolute. */
  path: string;
  /** Its name: the one asked for, or, when that was taken, the next free one ("Tides 2.docx"). */
  name: string;
  /** The folder it is in, absolute, symbolic links resolved. */
  folder: string;
  /**
   * This save took the default Output location, Documents › IncarnaMind,
   * none being chosen yet: what shows it says where, with a way to change it.
   */
  defaulted: boolean;
  /** The folder is the default Output location, which a line names as this computer names Documents. */
  inDefaultFolder: boolean;
}

/** What saving an export did: a Skill's zip (`saveSkillExport`), and the base of a Mind's. */
export type SavedExport =
  | { status: "saved"; file: SavedFile; unnamedSources?: UnnamedSources }
  /** The User didn't choose where new files go, so nothing was saved. */
  | { status: "cancelled" }
  /** The Output location is inside a Linked folder the User said IncarnaMind may not add files to. */
  | { status: "not-allowed"; linkedFolderId: string; linkedFolderPath: string };

/** What saving a Canvas export did (HTML, PDF or PNG). */
export type SavedCanvasExport =
  | {
      status: "saved";
      file: SavedFile;
      unnamedSources?: UnnamedSources;
      /** HTML export omitted user-entered data held in the Canvas's storage. */
      enteredDataOmitted?: true;
      /** Picture export was cut at Chromium's 16,384 px single-image limit. */
      clipped?: true;
    }
  | Exclude<SavedExport, { status: "saved" }>;

/**
 * What `saveCheckRecord` did. Saved: `file` is the PDF, or the CSV when the PDF could not be made;
 * `withCsv` says the CSV is beside it; each file that failed is in `failures`, and the other was kept.
 * When neither could be saved, it throws the first failure.
 */
export type SavedCheckRecord =
  | {
      status: "saved";
      file: SavedFile;
      withCsv: boolean;
      failures: CheckRecordFailure[];
      unnamedSources?: UnnamedSources;
    }
  | Exclude<SavedExport, { status: "saved" }>;

/** Several Notes to export, one file for each (`exportNotes`). */
export interface NotesExportRequest {
  /** Names this export in its progress and for `stopNotesExport`. */
  exportId: string;
  mindIds: string[];
  format: "docx" | "markdown";
  /** The Folder they are all in, whose name the new folder takes; null for a selection or all Notes. */
  folderId: string | null;
}

/** A Note `exportNotes` couldn't write, and why. */
export interface NoteNotExported {
  mindId: string;
  message: string;
  wording: ErrorWording | null;
}

/** What the files of several Notes say to whoever gets them, summed; each part absent for nothing (#5062). */
export interface NotesExportTold {
  tells?: SourcesTold;
  unnamedSources?: UnnamedSources;
  /** Old figures still in the files, and each such file as the folders it is in, then its name. */
  leftFigures?: { figures: string[]; files: string[][] };
}

/** What `exportNotes` did. Saved: `file` is the new folder, not there when `written` is 0. */
export type SavedNotesExport =
  | ({
      status: "saved";
      file: SavedFile;
      written: number;
      failures: NoteNotExported[];
      /** The User stopped it: the Notes after those written weren't tried. */
      stopped: boolean;
    } & NotesExportTold)
  | Exclude<SavedExport, { status: "saved" }>;
