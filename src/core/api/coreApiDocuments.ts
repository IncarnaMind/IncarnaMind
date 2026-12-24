import type { DrawnPage } from "../../shared/citedPage";
import type {
  AnnotationEdit,
  AnnotationsIn,
  CitedArea,
  CitePassageInput,
  CreateAnnotationInput,
  KeptCitationText,
  SelectedPart,
} from "./citationBasics";
import type {
  Annotation,
  AnnotationGroup,
  CitedSelection,
  FoundPassage,
  RecheckResult,
} from "./citations";
import type { AddedLinkedFolder, SearchScope } from "./comparison";
import type {
  ConnectionTestResult,
  EmbeddingConnectionTestResult,
  EmbeddingSettings,
} from "./consent";
import type {
  DocumentText,
  DocumentVersionText,
  EvidenceSearchResult,
  ResolvedVaultLink,
  TranscriptSpeakers,
  VaultLinkRequest,
} from "./documents";
import type {
  SearchEvidenceOptions,
  UnlockDocumentInput,
  UnlockDocumentResult,
} from "./editActions";
import type { SavedExport } from "./exports";
import type { Citation } from "./figures";
import type {
  ExampleGroup,
  Examples,
  FirstRunSetup,
  FirstRunStep,
  LinkedFolder,
  LinkedFolderLayout,
  LinkedFolderPreview,
  LinkFolderOptions,
  PassageSearchResult,
  UnreadFile,
  WorkKind,
} from "./linkedFolders";
import type { AnnotationMatch } from "./meetings";
import type { FindPassagesInput, SearchPassagesOptions } from "./mindEdits";
import type {
  EmbeddingModelStatus,
  OlderKeyJob,
  RerankSettings,
  SaveEmbeddingProviderInput,
  SaveRerankSettingsInput,
  TestEmbeddingConnectionInput,
  TestRerankConnectionInput,
} from "./providers";
import type {
  AddFoundSourceResult,
  Document,
  NewVersionMade,
  ReadCitedPageInput,
  RecheckCitationInput,
  ReferenceFilesResult,
  ReferenceLookupResult,
} from "./references";
import type {
  AddFoundSourceInput,
  FindSourcesResult,
  ReadVersionTextInput,
  ReferenceImportResult,
  ScannedQuote,
  ScannedQuoteInput,
  ScannedText,
} from "./sourceDiscovery";
import type {
  CheckReferencesResult,
  FindSourcesInput,
  ReferenceField,
  ReferencePatch,
  ReferenceRecord,
  SourceProviderInfo,
} from "./webSources";

export interface DocumentsCoreApi {
  /** Returns the renamed Document. Only its name in IncarnaMind changes, never the file. */
  renameDocument(id: string, name: string): Promise<Document>;
  /**
   * Sets who's who in a Meeting's Transcript (#138), whole: what Undo sets back too. Its file
   * isn't touched. Returns the Document, which "documents.speakersChanged" carries as well, with
   * `notesUnnamed` when the notes written from it couldn't take the names: set again, they do (#5036).
   * InvalidInputError for a Document that isn't a Meeting's Transcript, or names "Me".
   */
  setTranscriptSpeakers(input: {
    documentId: string;
    expectedSpeakers?: TranscriptSpeakers | null;
    expectedContentHash?: string;
    speakers: TranscriptSpeakers;
  }): Promise<Document & { notesUnnamed?: true }>;
  /**
   * Removes a Document from the index: soft-deletes it, its Passages and its
   * Tags, so search ignores them. The file isn't touched. A Document in a
   * Linked folder whose file is still there stays out of the index after
   * later scans, until it is restored, or the Linked folder is removed and
   * linked again.
   */
  deleteDocument(id: string): Promise<void>;
  /** Removes Documents from the index as `deleteDocument` does, all in one step: or none, when one isn't found. */
  deleteDocuments(ids: string[]): Promise<void>;
  /**
   * Processes a Document that failed again, from its file as it is now, e.g.
   * once the User has fixed it. Returns it, queued; "document.status" events
   * report its progress. A last good version it kept stays searched meanwhile. Throws InvalidInputError for a Document that didn't
   * fail, and NotFoundError for an unknown one or one whose file isn't there.
   */
  retryDocument(id: string): Promise<Document>;
  /**
   * Reads a workbook with its hidden and very hidden sheets (`readHidden`, the
   * default), or again without them (`false`), which Undo asks for (#740). The
   * choice is kept for every version after. Returns it, queued;
   * "document.status" events report its progress. Throws InvalidInputError for
   * a Document that isn't a workbook, or one with no hidden sheet left out when
   * asked to read them, and NotFoundError for an unknown one or one whose file
   * isn't there.
   */
  readHiddenSheets(id: string, readHidden?: boolean): Promise<Document>;
  /**
   * Opens a password-protected PDF Document with `password` (#763). When it
   * opens, the password is kept on this device, in the system's keychain, by
   * Document, and the Document is read again with it. "wrong-password" when
   * it doesn't open it: nothing is kept. Throws InvalidInputError for a
   * Document that isn't a PDF, or one that opens without a password, and
   * NotFoundError for an unknown one or one whose file isn't there.
   */
  unlockDocument(input: UnlockDocumentInput): Promise<UnlockDocumentResult>;
  /** Forgets a Document's kept PDF password (#763); its text stays as it was read. */
  forgetDocumentPassword(documentId: string): Promise<void>;
  /**
   * The kept password of a locked PDF Document, for the viewer to open it
   * with and for nothing else; null for any other Document, when none is
   * kept, or when the Document's file isn't being shown (opened with
   * `openDocumentFile` now or in the last few seconds) (#763).
   */
  documentPasswordFor(documentId: string): Promise<string | null>;
  /** The Documents whose PDF password is kept on this device, by id (#763). */
  listDocumentPasswords(): Promise<string[]>;
  /**
   * The text IncarnaMind kept of a Document's current version: what the
   * viewer shows when the file is missing or can't be reached. Throws
   * NotFoundError for an unknown or deleted Document.
   */
  readDocumentText(documentId: string): Promise<DocumentText>;
  /**
   * The text kept of one version of a live Document, its Units `pageFrom` to
   * `pageTo`: the version a Citation was made from, which the viewer shows
   * after the Document changed (#2159). Null when that version's text isn't
   * kept. Throws NotFoundError for an unknown or deleted Document.
   */
  readVersionText(input: ReadVersionTextInput): Promise<DocumentVersionText | null>;
  /**
   * The picture saved of the place a Citation cites, in the version it quotes
   * (#133): how its Location looked, with the text drawn on it, so the viewer
   * shows it as cited after the file changed (#2159). Null when none is saved:
   * the Citation was made before pages were saved, its page couldn't be drawn,
   * or it waits to be. Throws NotFoundError for an unknown or deleted Document.
   */
  readCitedPage(input: ReadCitedPageInput): Promise<DrawnPage | null>;
  /**
   * The scanned pages of a Document's current version, with where their
   * lines are (#397): empty when it has none. Throws NotFoundError for an
   * unknown or deleted Document.
   */
  readScannedText(documentId: string): Promise<ScannedText>;
  /**
   * Whether a Citation's quote was read from a scan (#397), and the words in
   * it the reading wasn't sure of; null when the Units it cites weren't
   * scanned, or its quote isn't in them.
   */
  readScannedQuote(input: ScannedQuoteInput): Promise<ScannedQuote | null>;
  /**
   * Whether a Citation's quote is text a scanner laid, unseen, behind the page's picture (#5038):
   * a PDF's own text, which may not say what the page shows. False when its file can't be read.
   */
  isScannersText(input: ScannedQuoteInput): Promise<boolean>;
  /**
   * A Citation's quote as its Document's text reads it (#905): a word a PDF split at a line end
   * whole again, and a quote that stops at one run to the end of its word. The line breaks the
   * Document's viewer shows as its own (a text file's lines, a transcript's turns) stay (#3587).
   * Null when the quote isn't in the Units it cites, which leaves the quote as it is.
   */
  readableQuote(input: ScannedQuoteInput): Promise<string | null>;
  /** Resolves Obsidian `[[...]]` / `![[...]]` links inside a vault Markdown Document (#576). */
  resolveVaultLinks(
    documentId: string,
    requests: readonly VaultLinkRequest[],
  ): Promise<ResolvedVaultLink[]>;
  /** The built-in text recognition model's download state (#397). */
  getTextRecognitionModel(): Promise<EmbeddingModelStatus>;
  /**
   * Downloads the built-in text recognition model, or tries again after a
   * failure; once it is ready, Documents whose scanned pages couldn't be
   * read are read again. "textRecognitionModel.status" events report progress.
   */
  downloadTextRecognitionModel(): Promise<EmbeddingModelStatus>;
  /**
   * What linking a folder would take (see `LinkedFolderPreview`), from the
   * files' metadata, without reading or changing anything. Throws for a path
   * that isn't a folder.
   */
  previewLinkedFolder(path: string): Promise<LinkedFolderPreview>;
  /**
   * Links a folder: every supported file in it, at any depth, becomes a
   * Document indexed where it is, newest first, and the folder is watched
   * for changes while the app runs. Returns at once, "scanning";
   * "linkedFolders.changed" and "document.status" events report progress.
   * A folder inside a Linked folder is already linked: that Linked folder is
   * returned. Linked folders inside this one are merged into it, their
   * Documents keeping their ids. Files added on their own that are inside it
   * become its Documents. The Documents its first scan adds are one batch.
   * Linking makes a Folder bound to it (#3613), named after it, inside the
   * Folder given (see `AddDocumentsOptions`) or at the top level, and its
   * files are filed in that Folder as they arrive; a merged Linked folder's
   * Folder stays bound to its folder, inside the new one's.
   */
  addLinkedFolder(path: string, options?: LinkFolderOptions): Promise<AddedLinkedFolder>;
  /** The Linked folders, in path order. */
  listLinkedFolders(): Promise<LinkedFolder[]>;
  /**
   * The files in a Search scope that couldn't be read, and why (#740): its
   * Documents with no text, password-protected or damaged, and the files in
   * its Linked folders in a format not read, by file name. A scope of none (null) is every
   * Document. Empty when everything in it was read.
   */
  listUnreadFiles(scope?: SearchScope | null): Promise<UnreadFile[]>;
  /**
   * Points a Linked folder at where it is on this computer now, after it was
   * moved or renamed, or when the data folder is opened on another computer
   * (ADR-0020). Its Documents are looked for at their paths inside it and
   * keep their ids, versions, Tags and Citations: a file with the same size
   * and modified time isn't read, and one with the same content isn't
   * processed again. Returns at once, "scanning". Throws InvalidInputError,
   * changing nothing, for a folder inside or around another Linked folder,
   * one that holds none of its files, or one with a file of it already added
   * on its own.
   */
  locateLinkedFolder(linkedFolderId: string, path: string): Promise<LinkedFolder>;
  /** The User says an `emptied` Linked folder is really empty: its files are missing from now on. */
  confirmLinkedFolderEmpty(linkedFolderId: string): Promise<LinkedFolder>;
  /**
   * Stops syncing a Linked folder and removes its Documents and Folders from
   * the index. Nothing on disk is touched. Of their stored text, only the
   * Units the Citations in Minds point to are kept, so those Citations can
   * still be checked: "keptCitationTexts.changed" reports them. Its Documents
   * in `options.keep` stay, as files added on their own: Undo of a link keeps
   * those that were there before it (#1361).
   */
  removeLinkedFolder(linkedFolderId: string, options?: { keep?: string[] }): Promise<void>;
  /** The text kept of Documents unlinked with their Linked folder, for the Citations that quote it. */
  listKeptCitationTexts(): Promise<KeptCitationText[]>;
  /**
   * Changes fields of a Document's reference record (#286) as the User typed
   * them: each becomes theirs, so reading the file again never replaces it.
   * A field given its value as it is changes nothing. A DOI is kept without
   * "https://doi.org/", and a date as `ReferenceFields.issued` says. Returns
   * the Document; "references.changed" carries it too. Throws
   * InvalidInputError for a field that isn't one, or a value that can't be
   * (a date or a DOI that isn't one), and NotFoundError for an unknown Document.
   */
  updateReference(documentId: string, patch: ReferencePatch): Promise<Document>;
  /**
   * Puts these fields of a Document's reference record back as they were in
   * `before`, a copy of the record from earlier, each with where its value
   * came from: Undo, after `updateReference` or `lookUpReference`. Returns
   * the Document; "references.changed" carries it too.
   */
  restoreReference(
    documentId: string,
    before: ReferenceRecord,
    fields: ReferenceField[],
  ): Promise<Document>;
  /**
   * The User checked what was read from the file (`fieldsToCheck`): each of those fields
   * becomes theirs, as if typed, so reading the file again never replaces it. Undo is
   * `restoreReference` with the record from before. Returns the Document; "references.changed"
   * carries it too.
   */
  confirmReference(documentId: string): Promise<Document>;
  /**
   * Look up (#286): fetches the record for the Document's DOI from Crossref,
   * or for its arXiv id (from an arXiv address) from arXiv, and fills its
   * empty fields with it, leaving every other field that has a value. The
   * type is the one exception: one read from the file is only a guess from a
   * DOI or an arXiv id, so the service's replaces it, unless the User chose
   * it. Only the identifier is sent, after the User has allowed the "reference-lookup"
   * flow to that service (asked once); never in local mode. Only when the
   * User asks: nothing looks up by itself.
   */
  lookUpReference(documentId: string): Promise<ReferenceLookupResult>;
  /**
   * Looks up each entry of a Mind's reference list in Crossref, by its DOI,
   * else as written; then in OpenAlex when Crossref has no record of it or
   * only one that differs; an arXiv number on arXiv. Calling it is the
   * consent to the "reference-check" flow (ADR-0022); in local mode every
   * entry is "not-checked". One check of a Mind at a time. Answers are kept:
   * a found record for good, and a miss or a failure too, so an ordinary
   * check sends nothing more; `again` asks about every kept miss and failure
   * again.
   */
  checkReferences(mindId: string, options?: { again?: boolean }): Promise<CheckReferencesResult>;
  /** Stops a Mind's `checkReferences`: it gives "cancelled". Stopping none does nothing. */
  stopReferenceCheck(mindId: string): Promise<void>;
  /**
   * Imports the references in a CSL JSON, BibTeX or RIS file (#287), from
   * Zotero, EndNote, Mendeley and others. The format is read from what is in
   * the file. Each reference is matched to a Document by DOI, then arXiv id,
   * then title with the year and first author, and written into its reference
   * record, or into a record with no Document yet if none matches. Fields
   * the User edited, or that Look up filled, are never replaced; importing
   * again updates instead of repeating. An entry that can't be read is
   * reported and the rest are imported. Reads the file only: nothing is sent.
   * "references.importProgress" reports how far it is.
   */
  importReferences(path: string): Promise<ReferenceImportResult>;
  /** Takes an import back: its new records go, and the fields it wrote, unless the User has edited them since. */
  undoReferenceImport(importId: string): Promise<void>;
  /**
   * Adds the attached files an import found for its unmatched references
   * (`ReferenceImportResult.files`) as Documents, each taking its reference's record.
   */
  addImportedReferenceFiles(importId: string): Promise<ReferenceFilesResult>;
  /** The references kept with no Document yet, oldest first. */
  listUnmatchedReferences(): Promise<ReferenceRecord[]>;
  /**
   * Adds a file as a Document and gives it a reference record that has none
   * (`listUnmatchedReferences`): "Add the PDF…". Returns the Document.
   */
  addReferenceFile(recordId: string, path: string): Promise<Document>;
  /** The Source providers Find sources can ask, each with the User's consent decision (#296). */
  listSourceProviders(): Promise<SourceProviderInfo[]>;
  /**
   * Sets, or with null removes, the User's own key for a provider that takes
   * one (openFDA's, GovInfo's). It is kept only in the keychain, sent only to that
   * provider in a header, and never given back. Throws InvalidInputError for
   * a provider that takes none, and SecretStorageError when it can't be kept.
   */
  setSourceProviderKey(providerId: string, key: string | null): Promise<void>;
  /**
   * Find sources (#296): searches the providers asked (every one that
   * searches, by default) for works, and merges what they find, best first.
   * An identifier (a DOI, an arXiv ID, a PubMed ID) is looked up instead.
   * Each provider is sent only the query and its filters, after the User has
   * allowed the "find-sources" flow to it (asked once; a provider declined
   * is skipped, and says so); nothing at all in local mode. The same search
   * again soon after is answered from what was found, without asking again.
   * Throws InvalidInputError for an empty query or a year that can't be one.
   */
  findSources(input: FindSourcesInput): Promise<FindSourcesResult>;
  /**
   * Adds a found work (by its key, from a search this session) to the
   * Library, in the Folder given: its open full text, downloaded (only an
   * open-access copy, never from behind a paywall) and processed into a
   * Document with its reference record filled; or, with no open copy, its
   * reference record alone. A work added before gives what it was added as.
   * A download goes to the provider that gives the copy only once the User
   * has allowed it; nothing in local mode.
   */
  addFoundSource(input: AddFoundSourceInput): Promise<AddFoundSourceResult>;
  /** An example Mind and its Documents, if made (see `Examples`); the credit paper by default. */
  getExamples(group?: ExampleGroup): Promise<Examples>;
  /**
   * Whether a Document is one of the examples' (see `Examples`): read with them,
   * and left out of the User's own Folders, Tags and search (#1942).
   */
  isExampleDocument(documentId: string): Promise<boolean>;
  /**
   * On a first run (no Mind yet, examples never offered before), makes the
   * examples, once. Returns them, or null when nothing was made.
   */
  offerExamples(): Promise<Examples | null>;
  /**
   * Whether the window opens on the first run's setup (#3296): on a fresh profile only (the
   * examples ship and were never offered, no Note, never opened before, the setup never finished),
   * where the host offers it. Asking consumes nothing: a setup left halfway shows again.
   */
  firstRunSetup(): Promise<FirstRunSetup>;
  /**
   * Remembers the step and Your work picks of an unfinished first-run setup (#3819), so closing
   * the window or quitting and reopening returns to the same step with the picks kept.
   */
  saveFirstRunProgress(progress: { step: FirstRunStep; work: readonly WorkKind[] }): Promise<void>;
  /**
   * Ends the first run's setup, finished or skipped through (#3296): keeps what the User works on
   * (`DeviceSettings.work`), never shows the setup again, and makes the example of each pick, the
   * first pick's first, which it returns (null when this copy ships none). Nothing picked makes
   * the credit paper, as Something else does.
   */
  finishFirstRunSetup(work: readonly WorkKind[]): Promise<Examples | null>;
  /**
   * Sends the first run's picks as one usage event, `work_picked` (#3296): the User pressed "Send
   * and continue", which allows this event alone, so it goes even while usage data is off and turns
   * nothing on. Never in Local mode, and never from a copy that can't send usage data. Resolves to
   * whether it was sent.
   */
  sendWorkPicked(work: readonly WorkKind[]): Promise<boolean>;
  /**
   * Makes the example Mind and its Documents (copies of the shipped files in
   * the data folder, linked), or returns them if they exist. Its Citations
   * are checked once the Documents have been read, and so are its draft's
   * checks, already made. "examples.changed" follows. The credit paper by default.
   */
  createExamples(group?: ExampleGroup): Promise<Examples>;
  /** Deletes the example Mind, and unlinks the example Documents and deletes their copies. */
  removeExamples(group?: ExampleGroup): Promise<void>;
  /**
   * Brings back an example removed in this session, as Undo does: the same Mind
   * from Recently deleted, and its Documents as the same Documents with their
   * files copied again, so its Citations still open them. The credit paper by default.
   */
  restoreExamples(group?: ExampleGroup): Promise<Examples>;
  /** Shows a Linked folder as a tree of Folders or as a flat list. Returns it. */
  setLinkedFolderLayout(linkedFolderId: string, layout: LinkedFolderLayout): Promise<LinkedFolder>;
  /**
   * Pauses a Linked folder's indexing: nothing in it is read, extracted or
   * embedded until it is resumed, which scans it again. Returns it.
   */
  setLinkedFolderPaused(linkedFolderId: string, paused: boolean): Promise<LinkedFolder>;
  /**
   * Downloads the Linked folder's online-only files (reading one makes its
   * sync service download it) and indexes them. Returns at once.
   */
  downloadOnlineOnlyFiles(linkedFolderId: string): Promise<LinkedFolder>;
  /**
   * Checks a Citation again against its Document's current version (see
   * `CitationRecheck`), e.g. after the Document changed; given the version it
   * quotes, in that version too. Nothing is stored: the editor writes the
   * result onto the Citation's node.
   */
  recheckCitation(input: RecheckCitationInput): Promise<RecheckResult>;
  /**
   * Cites words the User selected in a Document's viewer (#101), given in the
   * order selected, one part for each Unit: checked against the current
   * version's text of those Units only, never found somewhere else, and kept
   * there when it isn't found. With no Unit known, it is cited only where
   * the Document has the words in one place. Given an `area` (#118), the
   * Citation points at that region of the Unit; with no words in it, the
   * region is cited as a picture, which can't be checked.
   */
  citeSelection(input: {
    documentId: string;
    parts: SelectedPart[];
    /** The Note the Citation is for: refused from a Document behind a Folder wall it is outside. */
    mindId?: string;
    area?: CitedArea;
    /** The Unit the area is on, when its text found no place there: a picture of that page or slide. */
    unit?: number | null;
    /**
     * The Document's words just before and after the area (#118), where the view doesn't know its
     * Unit: a picture's place is the Unit that holds them, never the Document's first Unit.
     */
    around?: { before?: string; after?: string };
  }): Promise<CitedSelection>;
  /**
   * Highlights words the User selected in a Document (#327), as `citeSelection`
   * cites them, with an optional note under them. Refused, as `citeSelection`
   * refuses. Its quote holds the words as its Citation quotes them, so Add to
   * note and Collect into a Mind can cite it.
   */
  createAnnotation(input: CreateAnnotationInput): Promise<Annotation>;
  /**
   * A Document's annotations, newest first: the User's and those read from a
   * PDF file. One whose Document has a new version is re-anchored by its quote
   * first, and says "missing" when its words are gone.
   */
  listAnnotations(documentId: string): Promise<Annotation[]>;
  /** Annotations to collect: a Document's, a Folder's, or one colour's, grouped by Document in page order. */
  annotationsIn(input: AnnotationsIn): Promise<AnnotationGroup[]>;
  /** How many annotations each of the User's Documents has, by Document id; Documents with none are left out. */
  annotationCounts(): Promise<Record<string, number>>;
  /** Changes an annotation's note or colour. */
  updateAnnotation(id: string, edit: AnnotationEdit): Promise<Annotation>;
  /** Deletes an annotation, softly: `restoreAnnotation` takes it back. */
  deleteAnnotation(id: string): Promise<Annotation>;
  /** Takes back a delete. */
  restoreAnnotation(id: string): Promise<Annotation>;
  /**
   * Searches the User's annotations for those whose quote and note hold every word, best match
   * first (#327): what ⌘K finds by. `limit` defaults to 50.
   */
  searchAnnotations(query: string, options?: { limit?: number }): Promise<AnnotationMatch[]>;
  /**
   * A Document's annotations as Markdown — each quote, its note and its
   * Location — saved in the Output location, as an export is (#327).
   */
  saveAnnotationsExport(documentId: string): Promise<SavedExport | { status: "empty" }>;
  /**
   * Searches the Passages of live Documents, best match first: hybrid
   * (keyword and vector) search by default, which is keyword search while
   * embeddings are off, over every Document or only the given ones. A
   * "vector" search throws EmbeddingModelNotReadyError while the embedding
   * model isn't ready, and InvalidInputError while embeddings are off.
   */
  searchPassages(query: string, options?: SearchPassagesOptions): Promise<PassageSearchResult[]>;
  /**
   * The Passages a piece of the User's own writing is about (#281), best first:
   * the document-search Tool as Answers use it — keyword search, then the
   * reranker while it is on (ADR-0009) — over a Search scope and on the
   * Mind's side of a Folder wall. Cite… in a Note shows them, each with the
   * words it matches.
   */
  findPassages(input: FindPassagesInput): Promise<FoundPassage[]>;
  /**
   * A Citation of the words of a Passage that best match `text` (#281): its
   * sentence holding most of the text's words, or the Passage's whole text
   * when none does, checked at once as `citeSelection` checks a selection.
   * Null for a Passage that no longer exists, and for one of the User's own
   * workings, which is never cited without their say.
   */
  citePassage(input: CitePassageInput): Promise<Citation | null>;
  /**
   * Searches as a check or a comparison table does (#80): as the search Tool
   * searches for an Answer, reranked as the User chose, but without the
   * Documents a check leaves out of its evidence (see `EvidenceExclusion`).
   * Those that match are named in `excluded`, with where, so the result can
   * say so and offer Count it.
   */
  searchEvidence(query: string, options?: SearchEvidenceOptions): Promise<EvidenceSearchResult>;
  /**
   * Counts a Document IncarnaMind wrote, or one the User checked that shares much of a checked
   * file's text, as evidence from now on ("Count it"), or, with false, leaves it out again: its
   * Undo, and its menu. Returns it, and "document.status" says so.
   */
  setCountedAsEvidence(documentId: string, counted: boolean): Promise<Document>;
  /**
   * The Document an added file may be the corrected draft of (#5011): one the User checked, of the
   * same kind, that shares its text as "shared-text" says (`EvidenceExclusion`), the closest of
   * several. Null for none, for a file in a Linked folder, where both files stay, and for one with
   * a check of its own.
   */
  olderVersionOf(documentId: string): Promise<Document | null>;
  /**
   * Makes an added file the new version of a Document, in place of the Document the add made: it
   * keeps its id, Folder, Tags and the results of the lines that didn't change. InvalidInputError
   * when it can't be.
   */
  makeNewVersion(input: { documentId: string; addedId: string }): Promise<NewVersionMade>;
  /** Undoes `makeNewVersion`: both Documents are back on their own files. InvalidInputError when the older file is gone. */
  takeBackNewVersion(
    made: Omit<NewVersionMade, "document" | "checked"> & { documentId: string },
  ): Promise<void>;
  /**
   * Keeps a Document as the User's own workings, or with false cites it as any
   * Document again (see `Document.notCited`): its Undo, and its menu. Returns
   * it, and "document.status" says so.
   */
  setNotCited(documentId: string, notCited: boolean): Promise<Document>;
  /** The built-in embedding model and its download. */
  getEmbeddingModel(): Promise<EmbeddingModelStatus>;
  /**
   * Starts downloading the built-in embedding model, or tries again after a
   * failure, resuming what was already downloaded. Returns at once;
   * "embeddingModel.status" events report progress. The core also starts the
   * download by itself as soon as a Document needs the model: only while the
   * built-in model is on, never while embeddings are off.
   */
  downloadEmbeddingModel(): Promise<EmbeddingModelStatus>;
  /** The embedding model document search uses ("off" by default), local mode, and any rebuild under way. */
  getEmbeddingSettings(): Promise<EmbeddingSettings>;
  /**
   * Turns embeddings on with an embedding model, switches to another one (its
   * key goes to the keychain, never the database), or turns them off ("off":
   * any key is deleted, vectors already made stay stored, unused, and every
   * Document is ready once its keyword index is). A cloud provider's
   * "embeddings" flow needs consent first: if the User declines, nothing
   * changes. Turning them on, or a different model, means every Document
   * without its vectors is embedded: each goes back to "embedding", and
   * "embedding.changed" events report the rebuild. Saving the same model
   * again (e.g. with a new key) re-embeds nothing. Refused for a cloud
   * provider while local mode is on.
   */
  saveEmbeddingProvider(input: SaveEmbeddingProviderInput): Promise<EmbeddingSettings>;
  /**
   * Keeps the model that still answers searches, instead of the one the switch `switchId` names
   * (`EmbeddingRebuild.switchId`) builds. Chooses no service, so it allows nothing the User took
   * back; does nothing once that switch is over or `canRevert` is false. Gives the settings as they
   * are then.
   */
  cancelEmbeddingSwitch(switchId: string): Promise<EmbeddingSettings>;
  /**
   * Embeds one fixed text, nothing of the User's. A cloud provider's
   * "embeddings" flow needs consent first, as for a chat provider's test.
   */
  testEmbeddingConnection(
    input: TestEmbeddingConnectionInput,
  ): Promise<EmbeddingConnectionTestResult>;
  /** Tries the embedding provider again after an error: Documents waiting for it carry on. */
  retryEmbedding(): Promise<EmbeddingSettings>;
  /**
   * Turns local mode ("keep everything on this computer") on or off on this
   * device. Turning it on switches a cloud embedding provider back to the
   * built-in model, which embeds every Document again (an embedding provider
   * on this computer, e.g. Ollama, is kept), and pauses a reranking service
   * (the built-in reranking model carries on). Questions are then asked only of a
   * model on this computer: a cloud model is refused before anything is sent, and
   * an Answer streaming to one is stopped.
   */
  setLocalOnly(enabled: boolean): Promise<EmbeddingSettings>;
  /** Rerank on this device: the built-in model (the default), a Cohere or Voyage key, or off. */
  getRerankSettings(): Promise<RerankSettings>;
  /**
   * Starts the built-in reranking model's download, or tries it again after
   * a failure. It also starts by itself when the first Documents are ready
   * to search, while the built-in model is chosen. "rerank.changed" events
   * report its progress.
   */
  downloadRerankingModel(): Promise<RerankSettings>;
  /**
   * Sets up rerank, or changes it: from then on document search reranks its
   * candidates. For a service, the "rerank" flow to it needs consent first:
   * if the User declines, nothing changes, and the key goes to the keychain.
   * "built-in" needs neither: it starts downloading the built-in model (or
   * tries again after a failed download); "rerank.changed" events report
   * its progress.
   */
  saveRerankSettings(input: SaveRerankSettingsInput): Promise<RerankSettings>;
  /** Turns reranking off on this device and removes a service's key: search keeps its own order. The built-in model's files are kept. */
  removeRerankSettings(): Promise<RerankSettings>;
  /**
   * The jobs that still send with a key typed for them before keys were one per company (#2835),
   * where it isn't the account's key: Document search ("embeddings") and Best results first
   * ("rerank").
   */
  getOlderKeys(): Promise<OlderKeyJob[]>;
  /** Deletes `job`'s older key, so it uses the company's account key from now on. */
  switchToAccountKey(job: OlderKeyJob): Promise<void>;
  /**
   * Reranks two fixed texts against a fixed query, nothing of the User's,
   * with the given service settings or the saved ones. The "rerank" flow
   * needs consent first. Not for the built-in model.
   */
  testRerankConnection(input?: TestRerankConnectionInput): Promise<ConnectionTestResult>;
}

export const documentsCoreApiMethods: Record<keyof DocumentsCoreApi, true> = {
  renameDocument: true,
  setTranscriptSpeakers: true,
  deleteDocument: true,
  deleteDocuments: true,
  retryDocument: true,
  readHiddenSheets: true,
  unlockDocument: true,
  forgetDocumentPassword: true,
  documentPasswordFor: true,
  listDocumentPasswords: true,
  readDocumentText: true,
  readVersionText: true,
  readCitedPage: true,
  readScannedText: true,
  readScannedQuote: true,
  isScannersText: true,
  readableQuote: true,
  resolveVaultLinks: true,
  getTextRecognitionModel: true,
  downloadTextRecognitionModel: true,
  previewLinkedFolder: true,
  addLinkedFolder: true,
  listLinkedFolders: true,
  listUnreadFiles: true,
  locateLinkedFolder: true,
  confirmLinkedFolderEmpty: true,
  removeLinkedFolder: true,
  listKeptCitationTexts: true,
  updateReference: true,
  restoreReference: true,
  confirmReference: true,
  lookUpReference: true,
  checkReferences: true,
  stopReferenceCheck: true,
  importReferences: true,
  undoReferenceImport: true,
  addImportedReferenceFiles: true,
  listUnmatchedReferences: true,
  addReferenceFile: true,
  listSourceProviders: true,
  setSourceProviderKey: true,
  findSources: true,
  addFoundSource: true,
  getExamples: true,
  isExampleDocument: true,
  offerExamples: true,
  firstRunSetup: true,
  saveFirstRunProgress: true,
  finishFirstRunSetup: true,
  sendWorkPicked: true,
  createExamples: true,
  removeExamples: true,
  restoreExamples: true,
  setLinkedFolderLayout: true,
  setLinkedFolderPaused: true,
  downloadOnlineOnlyFiles: true,
  recheckCitation: true,
  citeSelection: true,
  createAnnotation: true,
  listAnnotations: true,
  annotationsIn: true,
  annotationCounts: true,
  updateAnnotation: true,
  deleteAnnotation: true,
  restoreAnnotation: true,
  searchAnnotations: true,
  saveAnnotationsExport: true,
  searchPassages: true,
  findPassages: true,
  citePassage: true,
  searchEvidence: true,
  setCountedAsEvidence: true,
  olderVersionOf: true,
  makeNewVersion: true,
  takeBackNewVersion: true,
  setNotCited: true,
  getEmbeddingModel: true,
  downloadEmbeddingModel: true,
  getEmbeddingSettings: true,
  saveEmbeddingProvider: true,
  cancelEmbeddingSwitch: true,
  testEmbeddingConnection: true,
  retryEmbedding: true,
  setLocalOnly: true,
  getRerankSettings: true,
  downloadRerankingModel: true,
  saveRerankSettings: true,
  removeRerankSettings: true,
  getOlderKeys: true,
  switchToAccountKey: true,
  testRerankConnection: true,
};
