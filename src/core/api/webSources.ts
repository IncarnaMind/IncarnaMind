import type { DataFlowStatus } from "../dataFlowTypes";
import type {
  ExportFile,
  MindExportPreview,
  SavedExport,
  SavedFile,
  SentenceChecksExported,
  SourcesTold,
  UnnamedSources,
} from "./exports";
import type { ExternalService } from "./providers";
import type { WordCellLook, WordParagraphLook, WordRunLook, WordTableLook } from "./wordImport";

/** Lengths are in points and colours hex "RRGGBB"; unset properties are left out. */
export interface WordLook {
  version: number;
  /** The most common run size; null with no text. */
  body: number | null;
  /** The text width on the first page; null when the file doesn't say. */
  width: number | null;
  /** How far apart Word's default tab stops are (`w:defaultTabStop`); null when the file doesn't say. */
  defaultTab: number | null;
  /**
   * In compatibility mode 14 and lower, Word draws a table's left edge its
   * left cell margin into the margin, so the cells' text lines up with the page's.
   */
  tablesHang?: true;
  /**
   * The document grid's line pitch, in points, when the first section puts
   * lines on it (`w:docGrid` of type "lines", "linesAndChars" or
   * "snapToChars"), as Chinese and Japanese files do: each line then takes a
   * whole number of pitches.
   */
  linePitch?: number;
  /** The file's text has Chinese, Japanese or Korean in it, so its East Asian fonts are drawn. */
  eastAsian?: true;
  paragraphs: Record<string, WordParagraphLook>;
  runs: Record<string, WordRunLook>;
  tables: Record<string, WordTableLook>;
  cells: Record<string, WordCellLook>;
}

/**
 * Where a node of a Mind imported from a Word file came from, in the main
 * document part: `p`, the paragraph's `w14:paraId`, when it has one no other
 * paragraph shares; else `n`, the element's place, as in
 * `WordAtomAttributes.source` ("w:p#12", "w:tbl#3"). `f` is the node's
 * fingerprint as imported (`wordFingerprint`): one that differs now was edited.
 */
export interface WordSource {
  n: string;
  p?: string;
  f: string;
}

/**
 * Something exporting a Mind back into its Word file couldn't keep (#105), listed with the saved
 * file (#3305):
 * - "comment": someone's comment on text the User deleted;
 * - "change": someone's tracked change in text the User deleted;
 * - "copy": a copy of something kept from Word, written as its text;
 * - "note": a copy of a note kept as is that holds no text the Note knows, written as an empty footnote;
 * - "edit": an edit next to a field, which is written as it was;
 * - "signature": the file's digital signature, which no longer matches once it changes.
 */
export interface WordExportLoss {
  /** The same for the same thing at the next export, so going ahead applies to what the User saw. */
  key: string;
  kind: "comment" | "change" | "copy" | "note" | "edit" | "signature";
  /** Whose comment or change it is. */
  author: string | null;
  /** Its text, shortened; "" for none. */
  text: string;
}

/** Figures the User corrected in a file's text that it still says elsewhere, and where that is. */
export interface LeftFigures {
  /** Each as it was written: "4.2 million". */
  figures: string[];
  places: (
    | "notes"
    | "header"
    | "footer"
    | "textBox"
    | "control"
    | "table"
    /** What a table's formula worked out before its cells changed. */
    | "total"
    | "chart"
    | "diagram"
    | "footnote"
    | "endnote"
    | "description"
    | "title"
    | "subject"
    | "keywords"
    /** The comments in the file's properties, not those on its pages. */
    | "comments"
  )[];
}

/** What exporting a Mind imported from a Word file does with the original (#105). */
export interface WordExportReport {
  /** What couldn't be kept: the Saved line lists it. */
  notKept: WordExportLoss[];
  /** Parts of the package IncarnaMind doesn't know, kept as they are. */
  unknownParts: string[];
  /** The header and the footer, kept in the file though their Blocks were deleted from the Mind. */
  keptFurniture: ("header" | "footer")[];
  /** The parts, by their names in the package, of the headers and footers `keptFurniture` names. */
  furnitureParts: string[];
  /** The User's edits since the import are in the file as tracked changes. */
  editsTracked?: true;
  /** Absent for none. */
  leftFigures?: LeftFigures;
}

/** A Mind exported as a file, for the host to save where the User chooses. */
export interface MindExport extends MindExportPreview {
  /** The file's contents: UTF-8 text for Markdown and HTML, a ZIP package for .docx, a PDF for PDF and a source pack. */
  data: Uint8Array;
  /**
   * Files the export writes beside its main file, in the same folder: the
   * pictures a Markdown export links (#1937). Empty or absent for a format
   * that holds its pictures itself.
   */
  files?: readonly ExportFile[];
  /** For a Mind imported from a Word file, exported back into it: what it kept and couldn't keep. */
  word: WordExportReport | null;
  sentenceChecks: SentenceChecksExported;
  /** Changes still waiting that a Word file holds as tracked changes. */
  trackedChanges: number;
  /**
   * The Documents whose Bibliography entries are too thin to cite (`BibliographyEntry.needsDetails`),
   * for the result line's count. None in Numbered, which lists Documents by name.
   */
  needsDetails: string[];
  /**
   * The footnotes in the file, for the Saved line (#1945): the User's own and the Citations', a
   * Citation of a source and place already footnoted repeating that footnote (#1381), so five
   * Citations across two pages are 2 footnotes and one beside a footnote the User wrote is 3.
   * A Word file counts the notes its document refers to, an imported file's own included; a PDF
   * counts the notes printed with it. 0 for a format whose line counts none: Markdown, HTML, a
   * share page, a source pack.
   */
  footnotes: number;
  unnamedSources?: UnnamedSources;
  /** What the check comments tell of the User's Documents, and the names they give; absent for nothing. */
  commentsTell?: SourcesTold;
  /** The Documents `unnamedSources` counts, by id, each with the Folder that keeps it. */
  unnamedDocuments?: ReadonlyMap<string, string>;
  /** The comments from an earlier check it was exported without, that the Mind's Word file holds; absent for none. */
  earlierCheckComments?: number;
}

/** What `saveMindExport` did. */
export type SavedMindExport =
  /** Saved, with what it holds, so the result line can say how many quotes weren't found. */
  | ({
      status: "saved";
      file: SavedFile;
      word: WordExportReport | null;
      /**
       * For Word and PDF, whether History kept the Note as it was sent (#1933); false when it
       * couldn't, which the result line says. True for the other formats.
       */
      sentKept: boolean;
      /** Written again beside the file of this name, which the User had changed (#110). */
      changedFile?: string;
    } & Omit<MindExportPreview, "fileName" | "fromWord" | "theirChanges"> &
      Pick<
        MindExport,
        | "sentenceChecks"
        | "trackedChanges"
        | "needsDetails"
        | "citations"
        | "citedDocuments"
        | "citationPlace"
        | "markAiText"
        | "footnotes"
        | "earlierCheckComments"
        | "unnamedSources"
        | "commentsTell"
      >)
  | Exclude<SavedExport, { status: "saved" }>;

/** What `rewriteMindExport` did: as `saveMindExport` says, and once saved, the step its Undo names. */
export type RewrittenMindExport =
  | (Extract<SavedMindExport, { status: "saved" }> & { step: string })
  | Exclude<SavedMindExport, { status: "saved" }>;

/**
 * Why a page's look couldn't be kept: "timed-out", it didn't load in 30
 * seconds; "unreachable", it couldn't be loaded; "too-large", its PDF is over
 * 50 MB; "stopped", IncarnaMind stopped while making it, twice; "local-mode",
 * "Keep everything on this computer" is on, so the page wasn't loaded; "failed",
 * anything else.
 */
export type WebPageLookFailure =
  | "timed-out"
  | "unreachable"
  | "too-large"
  | "stopped"
  | "local-mode"
  | "failed";

/**
 * Why a web page wasn't saved, or wasn't fetched again:
 * - "invalid-address": not an http or https address.
 * - "unreachable": the site couldn't be reached (offline, no such site, a
 *   connection refused or a certificate that isn't valid).
 * - "timed-out": the site took too long to answer.
 * - "not-found": the site has no such page (404, 410).
 * - "needs-sign-in": the page is behind a sign-in (401, 403, a login form).
 * - "too-large": the page is larger than IncarnaMind fetches.
 * - "site-error": the site answered with another error.
 * - "not-a-page": the address is a file (an image, a Word file), not a web page; a PDF is refused so
 *   only where the caller keeps pages alone.
 * - "video": the page is a video, with little text to read.
 * - "not-text": the page has too little text to read, such as an app.
 * - "cookie-notice": what little text the page has is its cookie notice (#5152).
 * - "not-public": the fetcher that reaches only the public internet refused
 *   it: the address is on this computer or a local network, or redirects there.
 * - "too-many-redirects": it redirected more than that fetcher follows.
 * - "not-from-search": web search fetches only the pages its search returned
 *   in the same Answer, and this wasn't one.
 * - "local-mode": "Keep everything on this computer" is on, so nothing was
 *   fetched: the site would have seen the request, and the address can name
 *   a matter. The User can let this one page go (`localModeOnce`).
 * - "kept-inside": the Answer's work stays inside a walled Folder that can't
 *   be found now, so the page wasn't saved anywhere (#1934).
 */
export type WebPageFailureReason =
  | "invalid-address"
  | "unreachable"
  | "timed-out"
  | "not-found"
  | "needs-sign-in"
  | "too-large"
  | "site-error"
  | "not-a-page"
  | "video"
  | "not-text"
  | "cookie-notice"
  | "not-public"
  | "too-many-redirects"
  | "not-from-search"
  | "local-mode"
  | "kept-inside";

export interface WebPageFailure {
  reason: WebPageFailureReason;
  /** Technical detail in English, for logs and tooltips. */
  message: string;
}

/**
 * The kinds of work a reference record describes (#286), by their Citation
 * Style Language names, so citation styles (#289) and CSL JSON (#287, #302)
 * read them as they are: a journal article, a conference paper, a book
 * chapter, a book, a thesis, a report, a web page, a preprint ("article").
 * "document" is Other: nothing more is known.
 */
export const referenceTypes = [
  "article-journal",
  "paper-conference",
  "chapter",
  "book",
  "thesis",
  "report",
  "webpage",
  "article",
  "document",
] as const;

export type ReferenceType = (typeof referenceTypes)[number];

/**
 * A name in a reference record, as CSL JSON writes it: a person's family and
 * given names, or a name kept whole, as written: a Chinese, Japanese or
 * Korean name (family name first, never split as a Western name is) or an
 * organisation.
 */
export type ReferenceName = { family: string; given: string } | { literal: string };

/**
 * A reference record's fields (#286): what a citation style needs to cite a
 * Document. An empty string, or no names, is an empty field.
 */
export interface ReferenceFields {
  type: ReferenceType;
  title: string;
  /** In the order the work gives them; never re-ordered. */
  authors: ReferenceName[];
  /** When it was published, ISO 8601 at the precision known: "2010", "2010-08" or "2010-08-04". */
  issued: string;
  /** Where it was published: the journal, the book a chapter is in, the conference, the website. */
  containerTitle: string;
  volume: string;
  issue: string;
  /** Its pages in that: "456" or "456–470". */
  pages: string;
  publisher: string;
  /** Without "https://doi.org/": "10.1186/1471-2458-10-456". */
  doi: string;
  /** A web page's address, or a preprint's ("https://arxiv.org/abs/1706.03762"). */
  url: string;
  /** What it is written in, as a BCP 47 tag: "en", "zh". */
  language: string;
}

export type ReferenceField = keyof ReferenceFields;

/**
 * Where a field's value came from:
 * - "file": read from the file (its properties, or a DOI or arXiv id in its
 *   first pages). Reading the file again, as a new version is processed,
 *   replaces it.
 * - "lookup": filled by Look up (Crossref or arXiv), into a field that was empty.
 * - "import": from a reference export (Zotero, EndNote, BibTeX, RIS, CSL JSON,
 *   #287). Importing again replaces it; reading the file doesn't. It replaces a
 *   value read from the file, and fills empty fields; Look up's and the User's stay.
 * - "user": the User typed it, or cleared it. Nothing replaces it.
 */
export type ReferenceSource = "file" | "lookup" | "import" | "user";

/** A reference record: a Document's fields as a citation style needs them (#286). */
export interface ReferenceRecord {
  /** A random UUID generated on this device. */
  id: string;
  fields: ReferenceFields;
  /** Where each field's value came from; a field with no value and no source is empty. */
  sources: Partial<Record<ReferenceField, ReferenceSource>>;
  /** When Look up last filled it. ISO 8601, UTC. Null if never. */
  lookedUpAt: string | null;
  /** ISO 8601, UTC. */
  updatedAt: string;
}

/** Fields the User typed: each replaces its value, and is theirs ("user"). "" or no names clears one. */
export type ReferencePatch = Partial<ReferenceFields>;

/**
 * Why Look up didn't fill a reference record:
 * - "no-identifier": it has no DOI, and no arXiv address, to look up.
 * - "local-mode": "Keep everything on this computer" is on.
 * - "declined": the User didn't allow sending the identifier.
 * - "not-found": the service has no record for it.
 * - "unreachable": the service couldn't be reached, or took too long.
 * - "service-error": the service answered with an error, or with something unreadable.
 */
export type ReferenceLookupFailureReason =
  | "no-identifier"
  | "local-mode"
  | "declined"
  | "not-found"
  | "unreachable"
  | "service-error";

/** A service a reference is looked up in. */
export type ReferenceService = "crossref" | "openalex" | "arxiv";

/**
 * How a reference in a Mind's reference list checks, looked up in
 * Crossref, then OpenAlex, and an arXiv number on arXiv:
 * - "found": the work exists, as written;
 * - "mismatch": a record exists, but its title, year or first author differ;
 * - "not-found": the DOI or arXiv number it gives leads nowhere: no agency
 *   registered it, or arXiv has no such preprint;
 * - "not-listed": searched for as written, neither Crossref nor OpenAlex has
 *   a record like it. It may still exist: neither holds every conference
 *   paper, preprint or Chinese journal;
 * - "not-checked": it couldn't be asked about (`ReferenceCheck.reason`).
 */
export type ReferenceCheckMark = "found" | "mismatch" | "not-found" | "not-listed" | "not-checked";

/**
 * Why a reference wasn't checked; "registered-elsewhere": its DOI exists,
 * but another agency than Crossref registered it and OpenAlex has no record
 * of it either, so its details couldn't be compared.
 */
export type ReferenceCheckReason =
  | "local-mode"
  | "declined"
  | "unreachable"
  | "rate-limited"
  | "service-error"
  | "registered-elsewhere";

/** How a reference differs from the record of the work it names. */
export interface ReferenceDifference {
  field: "title" | "authors" | "year";
  /** As the record has it: the authors as "Hochreiter, Schmidhuber". */
  found: string;
  /** As the reference has it, when it can be read alone (its year). */
  cited: string | null;
}

export interface ReferenceCheck {
  /** As written, its white space collapsed. */
  reference: string;
  mark: ReferenceCheckMark;
  /** Whose record it is, which said its identifier leads nowhere, or which couldn't be asked. */
  service: ReferenceService | null;
  /** The record of the work it names; null when none was found, or it wasn't checked. */
  record: {
    title: string;
    authors: ReferenceName[];
    year: number | null;
    doi: string | null;
  } | null;
  /** For "mismatch": how it differs. */
  differences: ReferenceDifference[];
  /** For "not-checked": why. */
  reason: ReferenceCheckReason | null;
  /** "rate-limited": when the service takes requests again, as it said (ISO 8601). */
  resetsAt?: string;
}

export type CheckReferencesResult =
  | {
      kind: "checked";
      /** Each entry of the reference list, in order, with the Block it is in. */
      references: (ReferenceCheck & { blockId: string })[];
    }
  /** The Mind has no reference list: no heading such as "References" or "参考文献". */
  | { kind: "no-references" }
  /** Stopped by `stopReferenceCheck`, or the Mind went. */
  | { kind: "cancelled" };

/**
 * A Source provider (CONTEXT.md): a public service Find sources searches for
 * works to add, as Documents when their full text is open, else as reference
 * records. OpenAlex, arXiv and PubMed search; Crossref looks a DOI up;
 * openFDA, DailyMed and ClinicalTrials.gov find drug labels and trials; the
 * eCFR searches US federal regulations, and GovInfo looks up the US Code and
 * the CFR's official edition by citation.
 */
export interface SourceProviderInfo {
  /**
   * "openalex", "arxiv", "pubmed", "crossref", "openfda", "dailymed",
   * "clinicaltrials", "ecfr", "govinfo". The UI says what each covers and what
   * its records are licensed under (`sources.provider.<id>.about`).
   */
  id: string;
  /** As its operator names it. */
  name: string;
  /** Where searches go: consent is asked per service, once ("find-sources" flow). */
  service: ExternalService;
  /** It searches by words; false for one that only looks a work up by its identifier (Crossref, by DOI). */
  searches: boolean;
  /** The User's decision on sending it searches. */
  consent: DataFlowStatus["consent"];
  /** Where its operator states its terms and limits. */
  termsUrl: string;
  /** Searched when a search names no providers: false for drug labels and trials, which are asked only when chosen. */
  searchedByDefault: boolean;
  /** An optional key of the User's: "none" for a provider that takes none, else whether one is set. The key itself is never given out. */
  key: "none" | "unset" | "set";
  /** It works only with that key (GovInfo): without one it is off, and `keySignUp` is where to get one. */
  keyNeeded: boolean;
  keySignUp: string | null;
}

/**
 * What an Answer's search can ask for besides papers (`find_sources`' `kind`),
 * and the providers each is looked up in. Drug labels, trials and US law
 * aren't searched with a search for papers.
 */
export const SOURCE_KIND_PROVIDERS: Readonly<Record<string, readonly string[]>> = {
  drug_labels: ["openfda", "dailymed"],
  clinical_trials: ["clinicaltrials"],
  us_law: ["ecfr", "govinfo"],
};

/** What Find sources looks for. */
export interface FindSourcesInput {
  /**
   * Words, a title, or an identifier: a DOI, an arXiv ID, a PubMed ID, a
   * label's set id, an NCT number, or a citation ("17 CFR 240.10b-5", "42
   * U.S.C. § 1983").
   */
  query: string;
  /** Only works published in or after this year. */
  fromYear?: number | null;
  /** Only works published in or before this year. */
  toYear?: number | null;
  /** Only works whose full text is open. */
  openAccessOnly?: boolean;
  /** The providers to ask, by id; every one that searches by default (not drug labels or trials), when left out. */
  providers?: string[];
}

/**
 * Why a provider gave no results:
 * - "declined": the User didn't allow sending it searches;
 * - "unreachable": it couldn't be reached, or took too long;
 * - "rate-limited": it asked IncarnaMind to slow down (429), or its free daily allowance is used up;
 * - "service-error": it answered with an error, or with something unreadable;
 * - "needs-key": it works only with the User's own key, and none is set: nothing was sent;
 * - "key-rejected": it didn't accept the User's key.
 */
export type SourceFailureReason =
  | "declined"
  | "unreachable"
  | "rate-limited"
  | "service-error"
  | "needs-key"
  | "key-rejected";

/** How one provider's part of a search went. */
export interface SourceProviderOutcome {
  id: string;
  name: string;
  /** How many works it gave, before they were merged with the others'. */
  count: number;
  /** Null when it answered. */
  failure: { reason: SourceFailureReason; message: string } | null;
}

/** The versions an open full text can be, as repositories label them. */
export type SourceVersion = "published" | "accepted" | "submitted";

/** The licence an open text is under, and whether it allows commercial use. */
export interface SourceLicence {
  /** As the provider writes it, in lower case: "cc-by", "cc-by-nc-nd", "public-domain". */
  id: string;
  /** "CC BY", "CC BY-NC-ND", "CC0"; the id for any other, which the UI names. */
  label: string;
  /** False for a licence that rules out commercial use (an NC licence); null when unknown. */
  commercial: boolean | null;
}

/**
 * How a found work's full text can be had: "open", downloaded and processed
 * into a Document when added (a PDF, text the provider gives by section, or a
 * "web-page" at its publisher's, saved as `saveWebPage` saves one); or
 * "closed" when no open copy is known, so adding keeps its reference record
 * only. Nothing is ever downloaded from behind a paywall.
 */
export type SourceAccess =
  | {
      kind: "open";
      format: "pdf" | "text" | "web-page";
      /** Which version the open copy is: a preprint can differ from what was published. */
      version: SourceVersion | null;
      licence: SourceLicence | null;
    }
  | { kind: "closed" };
