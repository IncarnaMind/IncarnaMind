import type { TagColour } from "../../shared/tagColours";
import type { Anchor, UnitLabel } from "../../shared/units";
import type { TagKind } from "../tags/kinds";
import type {
  ReferenceFields,
  SourceAccess,
  SourceLicence,
  SourceProviderOutcome,
  SourceVersion,
} from "./webSources";

/** A work Find sources found: a paper now; later a law, a filing or a label. */
export interface FoundSource {
  /**
   * Its identity across providers, for `addFoundSource`: "doi:10.1038/…", else
   * "arxiv:1706.03762", "pmid:36970624" or "openalex:W4362665266".
   */
  key: string;
  /** Its reference record, as the providers give it. */
  fields: ReferenceFields;
  /** The providers that found it, best first. */
  foundBy: { id: string; name: string }[];
  /** How many works cite it, when a provider counts them. */
  citedBy: number | null;
  /**
   * The date of the version described, ISO 8601 at the precision known: what
   * a Document added from it holds, as laws and preprints change.
   */
  versionDate: string | null;
  access: SourceAccess;
  /** Its page at its publisher or registry, for "Get the PDF…" in the User's browser. */
  landingUrl: string | null;
  /** What the source says about relying on it, when it says (openFDA's disclaimer); shown with the result. */
  notice: string | null;
  /** Its text is an unofficial compilation (the eCFR), not the official edition: the result says so. */
  unofficial: boolean;
  /** Already in the Library: as a Document, or as a reference record without one. */
  inLibrary: { documentId: string | null; recordId: string } | null;
}

export type FindSourcesResult =
  | {
      outcome: "found";
      /** Best first: found by more providers, and higher in each, ranks higher. */
      works: FoundSource[];
      /** Each provider asked, in the order asked. */
      providers: SourceProviderOutcome[];
    }
  /** "Keep everything on this computer" is on: nothing was sent. */
  | { outcome: "local-mode" };

export interface AddFoundSourceInput {
  /** `FoundSource.key`, from a search this session. */
  key: string;
  /** The Folder to add it to; Not in a Folder when null or left out. */
  folderId?: string | null;
}

/** An entry of a reference export that couldn't be imported. The rest of the file still is. */
export interface ReferenceImportProblem {
  /** The entry's cite key or id, else its place in the file ("line 12", "item 3"). */
  label: string;
  /** "broken": it is cut off or not valid. "no-title": it has no title. "not-a-reference": it isn't an item. */
  reason: "broken" | "no-title" | "not-a-reference";
}

/** One reference of an export, and what the import did with it. */
export interface ReferenceImportEntry {
  /** Its reference record. */
  recordId: string;
  title: string;
  /** The Document it was matched to, or null: kept as a record with no Document yet. */
  documentId: string | null;
  /** How it was matched: its DOI, its arXiv id, or its title with the year and first author. */
  matchedBy: "doi" | "arxiv" | "title" | null;
  /** "added": a new record. "updated": an existing one gained or changed fields. "unchanged": it had all of this already. */
  change: "added" | "updated" | "unchanged";
}

/** What `importReferences` came to. */
export type ReferenceImportResult =
  | {
      outcome: "imported";
      /** For `undoReferenceImport` and `addImportedReferenceFiles`. */
      importId: string;
      format: "csl-json" | "bibtex" | "ris";
      /** References read, with duplicates in the file merged into one. */
      total: number;
      /** Matched to a Document. */
      matched: number;
      /** Kept as records with no Document yet. */
      unmatched: number;
      /** Records made or changed; the rest were already as the file has them. */
      changed: number;
      /** Duplicates in the file that were merged into another reference. */
      merged: number;
      problems: ReferenceImportProblem[];
      entries: ReferenceImportEntry[];
      /** Files the export attaches to unmatched references that exist on this computer and can be added as Documents. */
      files: number;
    }
  | {
      outcome: "failed";
      /**
       * "unreadable": the file can't be read. "too-large": over 50 MB.
       * "unknown-format": it isn't CSL JSON, BibTeX or RIS. "empty": it holds no references.
       */
      reason: "unreadable" | "too-large" | "unknown-format" | "empty";
      /** Technical detail in English, for logs and tooltips. */
      message: string;
    };

/** Where a Document Find sources added came from: what its text is, and when it was fetched. */
export interface DocumentFoundSource {
  /** The provider whose open copy it is. */
  provider: { id: string; name: string };
  /** The address its text was fetched from. */
  address: string;
  licence: SourceLicence | null;
  version: SourceVersion | null;
  /** The date of the version its text is, ISO 8601 at the precision known. */
  versionDate: string | null;
  /** When it was fetched. ISO 8601, UTC. */
  fetchedAt: string;
}

export interface ListDocumentsOptions {
  /** Only Documents in this Folder. Omitted: every Document, in a Folder or not. */
  folderId?: string;
  /** With `folderId`, also Documents in its sub-Folders, at any depth. Defaults to false. */
  includeSubfolders?: boolean;
  /** Only Documents that carry this Tag. Combines with `folderId`: both must match. */
  tagId?: string;
  /**
   * Only the Documents of this Linked folder, or, with null, only the files
   * added on their own (the sidebar's "Other Documents"). Omitted: all.
   */
  linkedFolderId?: string | null;
}

/** A version of a Document to read the kept text of (see `CoreApi.readVersionText`). */
export interface ReadVersionTextInput {
  documentId: string;
  /** The version cited: the SHA-256 of its file, as a Citation stores it. */
  contentHash: string;
  /**
   * The cited Units, from 1; both null for every Unit kept (a whole TXT or
   * Markdown file cited before Units).
   */
  pageFrom: number | null;
  pageTo: number | null;
}

/**
 * The scanned pages of a Document's current version (#397): the text read
 * from each page's picture, and where each of its lines is on the page
 * (`Anchor.quad`), so the viewer can lay the text over the picture and wash
 * a quote there.
 */
export interface ScannedText {
  documentId: string;
  contentHash: string;
  pages: {
    page: number;
    text: string;
    label: UnitLabel | null;
    anchors: Anchor[];
    /** The words a quote may have misread, as spans into `text` (#535). */
    unsure: [number, number][];
  }[];
}

/**
 * Where a Citation's quote was read from a scan (#397), for its card: the
 * words the text recognition wasn't sure of within it, as the page's text has
 * them, in order (empty when it was sure of every one).
 */
export interface ScannedQuote {
  unsure: string[];
  from: "scan" | "picture";
}

/** A Citation's quote, as `readScannedQuote` looks it up: its Document, version, Units and quote. */
export interface ScannedQuoteInput {
  documentId: string;
  /** The version it quotes; null for a Citation that doesn't say (the current one is read). */
  contentHash: string | null;
  pageFrom: number | null;
  pageTo: number | null;
  quote: string;
}

/**
 * A label with a short description that Documents can carry. IncarnaMind
 * applies Tags automatically, choosing them by their names and descriptions,
 * and the User can add or remove them.
 */
export interface Tag {
  /** A random UUID generated on this device. */
  id: string;
  /** Never empty; unique among Tags, ignoring case. */
  name: string;
  /** What the Tag means, for the User and for automatic tagging. May be empty. */
  description: string;
  /** Created on first run as one of the preset Tags, rather than by the User. Editing one keeps it a preset. */
  preset: boolean;
  /**
   * The kind of Document it is the Tag for (#2339), whose name it shows in the interface's
   * language until the User renames it; null for every other Tag.
   */
  kind: TagKind | null;
  /**
   * The User made it, or changed its name, colour or description; a Tag
   * automatic tagging made, and a preset no one edited, is not. The sidebar
   * lists a Tag with no Documents only when it is the User's.
   */
  madeByUser: boolean;
  /** Its colour, from a small fixed palette (src/shared/tagColours.ts); the User can change it. */
  colour: TagColour;
  /** ISO 8601, UTC. */
  createdAt: string;
  /** ISO 8601, UTC. */
  updatedAt: string;
}

export interface CreateTagInput {
  /** Trimmed; must not be empty, nor another Tag's name (ignoring case). */
  name: string;
  /** Trimmed. Defaults to empty. */
  description?: string;
  /** Defaults to the colour fewest Tags have. */
  colour?: TagColour;
}

/** The fields to change; the others are kept. */
export interface UpdateTagInput {
  name?: string;
  description?: string;
  colour?: TagColour;
}
