import type { UnitKind, UnitLabel } from "../../shared/units";
import type { DeletedRef } from "./citationBasics";
import type { PassageSearchResult } from "./linkedFolders";
import type { Tag } from "./sourceDiscovery";
import type { WebPageLookFailure } from "./webSources";

/** Who put a Tag on a Document: automatic tagging, or the User. */
export type TagSource = "automatic" | "user";

/** A Tag on a Document. */
export interface DocumentTag {
  tagId: string;
  /**
   * "automatic": automatic tagging applied it, and a re-tag may take it away.
   * "user": the User added it; automatic tagging never changes it.
   */
  source: TagSource;
  /**
   * How likely automatic tagging found it that the Tag applies, from 0 to 1,
   * when its tagger says (Jev does). Null for the chat model and for the User's Tags.
   */
  confidence: number | null;
  /**
   * Automatic tagging wasn't sure (Jev's probability fell in the review band),
   * so the Tag is applied and marked for the User to check: `addDocumentTag`
   * confirms it, making it theirs, and `removeDocumentTag` takes it off.
   */
  needsReview: boolean;
}

/**
 * Where a Document's file is (ADR-0010), separately from `status`:
 * - "available": at its path, as last seen.
 * - "missing": gone from its path, and no file elsewhere matched it as moved.
 *   Its Linked folder (or, for a file added on its own, the folder it was in)
 *   is still there. It keeps its text, Passages, Tags and Citations, but new
 *   searches leave it out. If the file comes back, it isn't missing any more.
 * - "unavailable": can't be reached right now: its Linked folder (an
 *   unplugged drive, an unmounted share), or the folder a single file was in,
 *   is gone, or the file can't be read. It stays searchable from its stored
 *   text; only opening the file fails. Checked again later.
 */
export type DocumentFileStatus = "available" | "missing" | "unavailable";

/** A Document that is a snapshot of a Mind, the User's own record ("Your note", #335). */
export interface DocumentYourNote {
  /** The Mind the snapshot was taken from. */
  mindId: string;
  /** When the snapshot was last taken, ISO 8601, UTC: what its Citation is dated. */
  snapshotAt: string;
}

/** Where the User split a Transcript's line (#138). */
export interface TranscriptSplit {
  text: string;
  /** In order: where each part after the first starts, in UTF-16 code units, and in ms. */
  parts: { at: number; ms: number }[];
}

/**
 * Who's who in a Meeting's Transcript (#138), kept apart from its file, which neither a name nor
 * the speaker pass rewrites (#2839): so no Citation of it is checked again, and every one shows
 * who said its line as it is now.
 * A line is known by its start and the label its file gives it ("Me", "Them", "Speaker ?",
 * "Speaker 2"), which is what a Citation of it stores.
 * - `labels`: the name the User gave a Speaker, by label. "Me" is the User and has none.
 * - `lines`: a line given to another Speaker, by the speaker pass or the User, by `lineKey` of the
 *   line as its file has it: that Speaker's label, "Me", one the file gives, or a "Speaker N" made
 *   for a new Speaker.
 */
export interface TranscriptSpeakers {
  labels: Record<string, string>;
  lines: Record<string, string>;
  /**
   * Lines the User split in two or more (#138), by `lineKey` of the line as its file has it: its
   * text, which the split holds to (a file whose line reads otherwise leaves it unsplit), and
   * where each later part starts in that text and in time. Each later part is a line of its own
   * in `lines`, by its start and the file's label.
   */
  splits?: Record<string, TranscriptSplit>;
}

/**
 * A file's own properties as it records them (#2458), each null when it records none or what it
 * records can't be read: a date software writes when it has none (1 January 1980) counts as none.
 * Dates are ISO 8601 at the precision and with the offset the file gives.
 */
export interface FileProperties {
  /** An Office file's dcterms:created; a PDF's CreationDate, from its Info dictionary, else its XMP. */
  created: string | null;
  /** An Office file's dcterms:modified; a PDF's ModDate, from its Info dictionary, else its XMP. */
  modified: string | null;
  /** An Office file's dc:creator; a PDF's Author, from its Info dictionary, else its XMP. */
  author: string | null;
  /**
   * A workbook's sheets as its xl/workbook.xml lists them, the hidden ones among them: a sheet
   * with nothing in it has no Units, so the Units can't count them. Null for any other kind.
   */
  sheets: { count: number; hidden: number } | null;
}

/** A Document property a check can cite (#2458). */
export const filePropertyNames = [
  "created",
  "modified",
  "author",
  "pages",
  "slides",
  "sheets",
  "size",
  "name",
] as const;

export type FilePropertyName = (typeof filePropertyNames)[number];

/** What IncarnaMind writes that checks leave out of their evidence (#80): a Mind's export, or a source pack. */
export const ownFileKinds = ["export", "source-pack"] as const;

export type OwnFileKind = (typeof ownFileKinds)[number];

/**
 * A Document whose file IncarnaMind wrote (#80): an export or a source pack
 * it saved, found by the file's content fingerprint, e.g. once saved into a
 * Linked folder. It stays one when the User edits the file, since what it
 * says still came from the Mind. Checks and comparison tables leave it out of
 * their evidence, so a note can't support itself, unless the User counts it
 * ("Count it"), its Folder counts IncarnaMind's files (`LibraryGroup.countsOwnFiles`),
 * or Settings does (`UserSettings.leaveOutOwnFiles` off). Ordinary Answers search it as usual.
 */
export interface OwnFile {
  kind: OwnFileKind;
  /** The User counts it as evidence all the same, until they take that back (`setCountedAsEvidence`). */
  counted: boolean;
}

/**
 * Why a check leaves a Document out of its evidence (#80):
 * - "own-file": IncarnaMind wrote it (see `OwnFile`). Counting it lets it count.
 * - "own-workings": the User keeps it as their own workings (`Document.notCited`).
 *   Never evidence, counted or not, until the User cites it again.
 * - "checked-document": it is the document being checked, an earlier version
 *   of it, or a copy of either (the same content fingerprint, at any path).
 *   Never evidence for that check.
 * - "same-text": its text holds nearly all of the text of the document being
 *   checked or an earlier version of it, whatever its format (#2216). Never
 *   evidence for that check.
 */
export type EvidenceExclusion =
  | "own-file"
  | "own-workings"
  | "own-note"
  | "checked-document"
  | "same-text";

/** The document a check verifies (#97, #110): it, its earlier versions and their copies are never its evidence. */
export interface CheckedDocument {
  /** Its Documents. */
  documentIds?: string[];
  /** The content fingerprints (SHA-256, hex) of a checked file that isn't a Document, e.g. an imported .docx. */
  contentHashes?: string[];
  /**
   * Minds whose own snapshots are never evidence for this check (#335): a
   * Mind's note can't support itself.
   */
  ownNoteMindIds?: string[];
}

/** A Document a check left out of its evidence, where it matched: a result names it, never hides it. */
export interface ExcludedEvidence {
  documentId: string;
  documentName: string;
  reason: EvidenceExclusion;
  /** Its Passages that matched, in reading order: where it would have been evidence. */
  passages: PassageSearchResult[];
}

/** What a check's search found (`searchEvidence`). */
export interface EvidenceSearchResult {
  /** The evidence: what the search Tool gives an Answer, from the Documents a check may use. */
  passages: PassageSearchResult[];
  /** The Documents left out that matched too, the best first. */
  excluded: ExcludedEvidence[];
}

export type WebPageOrigin = "user" | "search";

/** What `saveWebPage` takes. */
export interface SaveWebPageInput {
  /** An http or https address; one without a scheme ("example.com/page") is read as https. */
  address: string;
  /** The page's HTML, when the caller has it already (a page open in the app): nothing is fetched. */
  html?: string;
  /** The Library Folder to file a new Document in; none or null: Unsorted. */
  folderId?: string | null;
  /**
   * Keep the page as it looks too (see `WebPageLook`), whose full load may
   * reach the other sites the page draws from. Absent: as
   * `UserSettings.keepWebPageLook` says. Ignored with `html`.
   */
  keepLook?: boolean;
  /**
   * Local mode is on and the User let this one page be fetched ("Fetch this
   * page once"): without it, an address that isn't saved yet isn't fetched in
   * Local mode, and the result says why ("local-mode"). It doesn't turn Local
   * mode off.
   */
  localModeOnce?: boolean;
}

/** What `fetchWebPageAgain` takes besides the Document. */
export interface FetchWebPageAgainOptions {
  /** As `SaveWebPageInput.localModeOnce`. */
  localModeOnce?: boolean;
}

/**
 * A web page's version kept as it looks: a PDF of the page as a browser
 * showed it, made once, in the background, in a hidden page that reaches
 * only the public internet (src/main/pageLook.ts).
 * - "saving": being made.
 * - "saved": made at `savedAt` (ISO 8601, UTC), served at
 *   `documentImageUrl(documentId, path)`.
 * - "failed": it couldn't be made.
 */
export type WebPageLook =
  | { status: "saving" }
  | { status: "saved"; savedAt: string; path: string }
  | { status: "failed"; failure: WebPageLookFailure };

/**
 * A web page saved as a Document (#261): its snapshot is the Document's file,
 * kept in the data folder, and each fetch that changed it is a new version.
 */
export interface WebPageInfo {
  /** The address it was saved from: http or https, without a fragment. */
  address: string;
  /**
   * Who saved it: "user" (Add a web page, Save page, a source the User chose to add) or "search"
   * (read by an Answer's web search). A page from before this was kept reads as "search" until
   * the User saves its address again.
   */
  origin: WebPageOrigin;
  /** The site's name, as the page gives it, else its host. */
  siteName: string;
  author: string | null;
  /** When the page says it was published, as it gives it; null if it doesn't. */
  published: string | null;
  /** When it was last fetched. ISO 8601, UTC. */
  fetchedAt: string;
  /** When each version kept was last fetched, for the Citations that quote an older one. */
  versions: { contentHash: string; fetchedAt: string }[];
  /**
   * The article's pictures the last fetch didn't keep because of the caps
   * (#756): over 60, over 5 MB, or past 25 MB for the page.
   */
  picturesLeftOut: number;
  /** The last fetch kept as it looks; null when it wasn't asked to be. */
  look: WebPageLook | null;
}

/** How a Document carried a Tag before a change, for `revertDocumentTags`. */
export interface TagLinkState {
  documentId: string;
  tagId: string;
  /** As `Document.tags` listed it, or null: the Document didn't carry the Tag. */
  link: Pick<DocumentTag, "source" | "confidence" | "needsReview"> | null;
  /**
   * With `link` null: whether the User had taken the Tag off, so automatic tagging left it
   * off. False forgets a removal recorded since; left out, every removal stays.
   */
  removedByUser?: boolean;
}

export interface RestoreRef extends DeletedRef {
  /** Tag links to put back as they were with it: what `mergeTags` changed in the other Tag. */
  links?: TagLinkState[];
}

export interface TagMerge {
  /** The Tag merged into; it is the User's from the merge on. */
  tag: Tag;
  /**
   * Restoring it undoes the merge: the merged Tag comes back, and both Tags' links are as they
   * were. `restore`'s `tagSources` puts back whether the Tag merged into was the User's.
   */
  merged: RestoreRef;
  /** Whether the Tag merged into was the User's before the merge made it so. */
  keptMadeByUserBefore: boolean;
}

/** The text IncarnaMind kept of a Document's current version, Unit by Unit. */
export interface DocumentText {
  documentId: string;
  /** The version the text is of. */
  contentHash: string;
  fileStatus: DocumentFileStatus;
  /**
   * Its Units (pages, slides, sections, blocks of rows or lines) in order,
   * `page` being the Unit's number, from 1. Empty if no text is indexed.
   */
  pages: { page: number; text: string; kind: UnitKind; label: UnitLabel | null }[];
}

/**
 * The immediately preceding readable version of a Word Document (#1259): present only when an
 * earlier version's Word package or stored text is still readable on this computer.
 */
export interface EarlierWordVersion {
  contentHash: string;
  draftNumber: number;
  currentDraftNumber: number;
  earlierAt: string;
  currentAt: string;
}

/**
 * The text kept of one version of a Document, and when it was made: the
 * version a Citation was made from, which the viewer shows after the
 * Document changed (#2159).
 */
export interface DocumentVersionText {
  documentId: string;
  contentHash: string;
  /**
   * When that version was made: a saved page's fetch of it, else its file's
   * last change, in ISO 8601 UTC. The view of it says "As cited, {date}".
   */
  versionAt: string;
  /** Its Units, `page` from 1, as `DocumentText.pages`. */
  pages: DocumentText["pages"];
}

/** One Obsidian wikilink or embed (`[[target#subpath]]` / `![[target]]`) to resolve in a vault (#576). */
export interface VaultLinkRequest {
  target: string;
  subpath?: string;
  embed?: boolean;
}

/** How one Obsidian wikilink or embed resolved inside the Document's vault (#576). */
export type ResolvedVaultLink =
  | { kind: "document"; documentId: string; heading?: string; page?: number }
  /** `picture` is what `openDocumentImage` opens it by. */
  | { kind: "image"; picture: string }
  | { kind: "unresolved" };
