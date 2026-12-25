import type { CreateMindInput } from "../createMindInput";
import type {
  AssignmentChange,
  AssignmentState,
  LibraryGroup,
  LibraryGroupInput,
  LibrarySnapshot,
} from "../library/types";
import type { RunEstimate } from "./accounts";
import type {
  ApplyAskedChangesInput,
  AskedChangeApplication,
  AskedChangeTransition,
} from "./answerEvents";
import type {
  DeletedAgainRef,
  DeletedRef,
  FolderDeletion,
  RestoreResult,
  TagSourceRevert,
  TurnPlace,
} from "./citationBasics";
import type { AddDocumentsResult } from "./citationRecords";
import type { DeletedItem } from "./citations";
import type {
  ImportWordFileResult,
  MindComparison,
  OpenedMind,
  RestoredCheckpoint,
  SearchScope,
} from "./comparison";
import type {
  AddedToNote,
  AddToNoteInput,
  ClosestMatch,
  Conversation,
  ConversationAnswerInput,
  ConversationContent,
  ConversationMatch,
  DocumentTextMatch,
  ListConversationsOptions,
  MindContentSnapshot,
  MindSnippet,
  MindTextMatch,
  NoteConversation,
  UndoAddToNoteInput,
  UndoAddToNoteResult,
} from "./conversations";
import type { FetchWebPageAgainOptions, RestoreRef, SaveWebPageInput } from "./documents";
import type { LibraryDamage, UnsavedChanges } from "./events";
import type { AddDocumentsOptions } from "./linkedFolders";
import type { LayoutChange, WindowLayout } from "./meetings";
import type {
  ArtifactReference,
  BoundFolderChange,
  Checkpoint,
  CheckpointList,
  CheckpointReason,
  CompareCheckpointsInput,
  FolderMove,
  FolderMoveInput,
  Mind,
  NoteCitations,
  ReferenceTarget,
  RenamedCheckpoint,
  UnboundFolder,
} from "./minds";
import type { NoteConversationMatch } from "./noteCheckEvents";
import type { AgentChangeStep } from "./noteTurns";
import type { Money } from "./providers";
import type {
  Document,
  MindSourceSaved,
  MindSourceUpdate,
  OfficeConversionResult,
  WebPageResult,
} from "./references";
import type { Settings, SettingsPatch } from "./settings";
import type { ListDocumentsOptions } from "./sourceDiscovery";
import type { ImportWordFileInput, WordConversionResult, WordFileCheck } from "./wordImport";

export interface LibraryCoreApi {
  getLibrary(): Promise<LibrarySnapshot>;
  createLibraryGroup(input: LibraryGroupInput): Promise<LibraryGroup>;
  /**
   * Makes a Folder bound to a folder on disk (ADR-0030): `folderId` is a Linked folder's own
   * Folder (`LinkedFolder.folderId`) or one inside it (`listFolders`). The new Folder is named
   * after it, open to work outside it as any new Folder is (#3613); the folder's Documents with no
   * filing of their own are filed in it now, and its new ones as they arrive, and again when it is
   * restored from Recently deleted. One already bound to it is returned as it is, filing nothing.
   * Linking a folder makes its own (`addLinkedFolder`); this files one again after `unbindFolder`.
   */
  createBoundFolder(folderId: string): Promise<BoundFolderChange>;
  /**
   * Takes a Folder off its folder on disk (#3613): each of the folder's Documents still filed in
   * it goes back as `filed` (what binding filed) found it, one filed since to no filing, where a
   * Folder bound further up takes it. The Folder stays, a plain Folder, with whatever else it
   * holds; holding nothing, it goes without passing through Recently deleted. `rebindFolder`
   * puts it back.
   */
  unbindFolder(groupId: string, filed: BoundFolderChange["filed"]): Promise<UnboundFolder>;
  /** Puts back a Folder `unbindFolder` took off its folder, its folder's unfiled Documents in it again. */
  rebindFolder(unbound: UnboundFolder): Promise<BoundFolderChange>;
  updateLibraryGroup(groupId: string, input: LibraryGroupInput): Promise<LibraryGroup>;
  /**
   * Moves Folders in one step: each to its new parent (null: the top level). A Folder moved with
   * one of its own Folders stays where it is, so the tree keeps its shape. Returns the Folders
   * that moved; nothing moves when any of them can't.
   */
  moveLibraryGroups(moves: { id: string; parentId: string | null }[]): Promise<string[]>;
  /**
   * Its Minds, Documents and conversations go to Not in a Folder. Returns what it held,
   * which restoring it puts back.
   */
  deleteLibraryGroup(groupId: string): Promise<FolderDeletion>;
  addLibraryStarterGroups(keys: string[]): Promise<void>;
  /**
   * Files a Document in a Folder, or in none (null), as the User's choice.
   * Returns the change it made, its place before and after, for `restoreAssignment`.
   */
  assignDocumentGroup(documentId: string, groupId: string | null): Promise<AssignmentChange>;
  /**
   * Puts a Document's place back as `before` had it, with who chose it. It goes back only while
   * it still equals what the change left there (`after`); a later move wins and it is left alone.
   * Returns the change it made, its real row before and after, or null when it moved nothing.
   */
  restoreAssignment(
    documentId: string,
    before: AssignmentState,
    after: AssignmentState,
  ): Promise<AssignmentChange | null>;
  /**
   * Moves Minds, Documents and conversations into a Folder, or out of every Folder
   * (null), all or none: an unknown Mind, Document, conversation or Folder changes
   * nothing and throws. A Document's move is the User's choice.
   * Returns where each was, for Undo: each Mind and conversation moved back to its
   * `from`, and each Document's `change` put back with `restoreAssignment`.
   * "minds.changed", "library.assignments" and "conversations.changed" follow, once each.
   */
  moveToFolder(move: FolderMoveInput): Promise<FolderMove>;
  /**
   * Brings back deleted Minds with their content, conversations with their messages,
   * Documents with their Passages, text and Tags, Folders with the Minds, conversations and
   * Documents their deletion took out (those in no Folder since)
   * and Tags with their links, all or none, and sends the events any change sends. With `reopen`,
   * Undo putting the User back where they were, a Mind's tabs, which its delete closed, come back
   * where they were and as they were; without it the window stays as it is, since a restore must
   * not replace the Note the User is in. A Mind comes back with its Meeting, as it was, with its
   * Transcript and its audio, unless the audio's day ended meanwhile (#1253). One not deleted is
   * left as it is. Throws, changing nothing, for one deleted permanently or more than
   * `RECENTLY_DELETED_DAYS` ago, or that can't come back now (its name taken, its Linked folder
   * unlinked). Never touches the User's files.
   */
  restore(
    refs: RestoreRef[],
    options?: {
      reopen?: boolean;
      /** Tags to put back whether they were the User's, for the Undo of a merge. */
      tagSources?: readonly (TagSourceRevert & { tagId: string })[];
    },
  ): Promise<RestoreResult>;
  /**
   * Undoes a Restore: each item goes back to Recently deleted as it was before it came back, with
   * the rows its Restore brought back, deleted at the time it was deleted then, so the Folder it
   * was in and its `RECENTLY_DELETED_DAYS` are as they were. A time outside those days, within a
   * day of their end, or in the future, is taken as now, so it never lands expired and the Redo
   * that follows can't be refused. Sends the events a delete sends.
   */
  deleteAgain(refs: DeletedAgainRef[]): Promise<void>;
  /** What can be restored: the Minds, conversations, Documents, Folders and Tags deleted in the last `RECENTLY_DELETED_DAYS`, newest first. */
  listDeleted(): Promise<DeletedItem[]>;
  /**
   * Drops deleted things' content (a Mind's notes and its Meeting's audio, Transcript and
   * recording details, a conversation's messages and titles, a
   * Document's Passages and text, a Tag's links), keeping each one's id and when it was
   * deleted, so a later sync can pass the
   * deletion on. They can't be restored afterwards. Throws for one not deleted. Never
   * touches the User's files; a copy the old layout made in the data folder (ADR-0010) goes
   * with its Document. Done by itself at start-up `RECENTLY_DELETED_DAYS` after. When a Meeting's
   * file can't be removed yet, the rest is done and it rejects saying so; the file goes at a later
   * start.
   */
  deletePermanently(refs: DeletedRef[]): Promise<void>;
  /** The damage found in the Library's database while the app runs; null for none so far. */
  libraryDamage(): Promise<LibraryDamage | null>;
  /** A call failed on the Library's damaged database: what a restart can put back. */
  libraryDamageFound(): Promise<LibraryDamage>;
  /** Makes a Mind, in a Folder if given (it must exist), and returns it. */
  createMind(input?: CreateMindInput): Promise<Mind>;
  /**
   * Makes a copy of a Mind, "{name} (copy)", with its Blocks, Citations, checks and sign-offs:
   * the copy is the User's own to change, and the Mind it came from is untouched.
   */
  duplicateMind(mindId: string): Promise<Mind>;
  /**
   * Saves a snapshot of a Mind as a Document marked "Your note" (#335), in the
   * Mind's Folder and named after it: its headings and paragraphs are the
   * Document's Locations, so a Citation points at the exact passage. What the User left out of
   * what an AI is given isn't in it (ADR-0022). A Mind
   * with a snapshot already updates it, as `updateMindSourceSnapshot` does.
   */
  saveMindAsSource(mindId: string): Promise<MindSourceSaved>;
  /**
   * Takes a new snapshot of a Mind over its Document's file, so the Document
   * has a new version and old Citations keep the version they quoted (#79).
   * Resolves with the Document and what Undo writes back.
   */
  updateMindSourceSnapshot(mindId: string): Promise<MindSourceUpdate>;
  /**
   * Writes a previous snapshot's text back as the Document's next version:
   * what Undo of `updateMindSourceSnapshot` does (#335). Only the Document's
   * own snapshot can be written this way.
   */
  restoreMindSourceSnapshot(
    documentId: string,
    input: { text: string; snapshotAt: string },
  ): Promise<Document>;
  /**
   * Removes a Mind's snapshot: the Document goes to Recently deleted, where
   * Undo restores it, and Citations to it say its source was removed (#335).
   * The Mind is an ordinary Mind again.
   */
  removeMindSource(mindId: string): Promise<void>;
  /**
   * Reads a Word file for the import screen (#104): whether it can be imported, whose
   * document it looks like, and an earlier draft of it imported into the Folder (none, or
   * null: Not in a Folder). Keeps nothing, and changes nothing.
   */
  checkWordFile(path: string, folderId?: string | null): Promise<WordFileCheck>;
  /**
   * Imports a .docx as a new Mind (#104), titled after the file, keeping a copy of its
   * package in the data folder to export back into (#105), so the file may move or go.
   * A file that can't be imported is refused before any Mind is made. Otherwise the Mind
   * is returned at once and fills in with the file's content, a batch at a time
   * (`WordImportProgress` in its document; an import a quit cut short goes on at the
   * next start). Someone else's document makes every Block third-party text (#78).
   */
  importWordFile(input: ImportWordFileInput): Promise<ImportWordFileResult>;
  /**
   * Adds the original of a Mind imported from Word to the Library, in the Mind's Folder,
   * and links the two, as importing with `addOriginal` does (#720): for when that failed.
   * Returns whether it was added. Throws NotFoundError for an unknown Mind, and
   * InvalidInputError for one not imported from Word.
   */
  addWordOriginal(mindId: string, path: string): Promise<boolean>;
  /**
   * Goes on with an import that has stopped (`WordImportProgress.stopped`), from the copy kept
   * of its file. Nothing for one that is done or going on. Throws NotFoundError for an unknown Mind.
   */
  retryWordImport(mindId: string): Promise<void>;
  /**
   * Leaves a Mind whose import has stopped with what was written of it, to be edited like any
   * other. The User's file isn't touched. Throws NotFoundError for an unknown Mind.
   */
  removeWordImport(mindId: string): Promise<void>;
  /**
   * Converts a .doc to a .docx copy in a private temporary folder, with the
   * LibreOffice on this computer (#104), for the import screen to read: the
   * original is never changed.
   */
  convertWordFile(path: string): Promise<WordConversionResult>;
  /**
   * Removes the temporary `.docx` copy `convertWordFile` made, once the import
   * screen is done with it: it is added to a Mind, or the User cancels. Only a
   * copy the core made can be removed.
   */
  discardWordFile(path: string): Promise<void>;
  /**
   * Whether this computer has LibreOffice (#762): found where it is installed,
   * by its real path, never bundled or downloaded. Cached for the session.
   */
  officeConverter(): Promise<{ available: boolean }>;
  /**
   * Converts a copy of an old Office or WPS file (.doc, .xls, .ppt, .wps, .et,
   * .dps and the like) to .docx, .xlsx or .pptx, headless, with the LibreOffice
   * on this computer, and adds the copy as a Document that says which file it
   * came from (#762). The original is never changed.
   */
  convertWithOffice(path: string): Promise<OfficeConversionResult>;
  /**
   * Shows a file an add skipped in the file manager, so the User can convert it
   * there (#762). Only a file the last add skipped can be shown.
   */
  showSkippedFile(path: string): Promise<void>;
  /**
   * The fonts a Mind imported from Word draws its text in, as its Word look names them
   * (#746), for Get info to say which aren't installed; none for any other Mind. Throws
   * NotFoundError for an unknown Mind.
   */
  wordFonts(mindId: string): Promise<string[]>;
  /** Minds that are not deleted, most recently updated first. Editing a Mind's content updates it. */
  listMinds(): Promise<Mind[]>;
  /**
   * The Notes that cite a Document, each with the Documents it cites (#345), Notes in Recently
   * deleted too: those read since the core started; `"citations.changed"` brings the rest.
   */
  listCitedIn(): Promise<NoteCitations[]>;
  /** Changes a Mind's title (trimmed; empty means "Untitled") and returns the Mind. */
  renameMind(mindId: string, title: string): Promise<Mind>;
  /**
   * Soft-deletes a Mind: it leaves the list, and its rows stay, marked deleted (ADR-0003). Its
   * Meeting goes with it, stopped first if it records, and its Transcript Document and audio stay
   * for `restore` (#1253).
   */
  deleteMind(mindId: string): Promise<void>;
  /**
   * Returns a Mind's content for editing. A client applies `state` to an empty
   * `Y.Doc`, sends its own changes with `applyMindUpdate`, and applies every
   * `"mind.update"` event for the Mind (these include its own changes, which Yjs ignores).
   */
  openMind(mindId: string): Promise<OpenedMind>;
  /**
   * Applies a client's Yjs update to the Mind, pushes it to every client as `"mind.update"`, and
   * stores it. Storage that refuses it doesn't fail the call: the change waits in memory, as
   * `unsavedChanges` says (#1119). Throws `"error.mind.missedChange"` for an update that builds
   * on one the Mind never got: the client sends its whole state then.
   */
  applyMindUpdate(mindId: string, update: Uint8Array): Promise<void>;
  /** Changes to Minds storage refused, kept in memory while the app runs (#1119); null when none. */
  unsavedChanges(): Promise<UnsavedChanges | null>;
  /** Tries now to store the changes `unsavedChanges` names, and says what still waits. */
  saveChangesAgain(): Promise<UnsavedChanges | null>;
  /**
   * How many changes the last run couldn't store before it closed without quitting (a crash, a
   * force-quit), once: later calls give null. 0 when it lost none, or quit; null when it doesn't
   * know, as when the count itself couldn't be written.
   */
  takeLostChanges(): Promise<number | null>;
  /**
   * Tells the core a client stopped editing the Mind, so it can compact the
   * Mind's stored updates and free its memory. Editing the Mind again is fine.
   */
  closeMind(mindId: string): Promise<void>;
  /**
   * Settles what nothing works on any more in the Mind, as opening it does: an Answer left being
   * written, a sentence left being checked. For a client that shows the Mind again from a copy it
   * kept, without opening it again.
   */
  settleUnfinished(mindId: string): Promise<void>;
  /**
   * Saves a Checkpoint of the Mind as it is now (#113), and returns it. Call
   * it just before an AI change goes into the Mind, with why: accepting
   * changes, Regenerate, Enhance, inserting a comparison table ("compare"), or
   * accepting someone else's changes ("others"). The renderer may call it
   * without waiting, right before sending the change: calls are taken in
   * order. When the Mind hasn't changed since its last Checkpoint, deletions
   * included, nothing new is saved and that one is returned; an idle one is
   * kept for good from then on. Its Citations' Document versions keep their
   * text for as long as it is kept. Throws NotFoundError for an unknown or
   * deleted Mind.
   */
  saveCheckpoint(mindId: string, reason: CheckpointReason): Promise<Checkpoint>;
  /** A Mind's Checkpoints, newest first, and which holds it as it is now. */
  listCheckpoints(mindId: string): Promise<CheckpointList>;
  /**
   * Compares a Checkpoint with another one, or with the Mind now, Block by
   * Block and word by word. Throws NotFoundError for a Checkpoint that isn't
   * one of the Mind's, or is no longer kept.
   */
  compareCheckpoints(input: CompareCheckpointsInput): Promise<MindComparison>;
  /**
   * Brings a Checkpoint's Blocks back as a new change to the Mind, after
   * saving one of the Mind as it is ("restore"): nothing is overwritten, and
   * both stay in History. Proposals that were waiting in it don't come back,
   * so it reads as `compareCheckpoints` showed it. Restoring the `before` it
   * returns takes it back.
   * Throws MindReadOnlyError for a Mind a newer version wrote.
   */
  restoreCheckpoint(mindId: string, checkpointId: string): Promise<RestoredCheckpoint>;
  /**
   * Names a Checkpoint, or (null or blank) takes its name off (#1933). A named one is kept for
   * good. Throws NotFoundError for one that isn't the Mind's, or is no longer kept.
   */
  renameCheckpoint(
    mindId: string,
    checkpointId: string,
    name: string | null,
  ): Promise<RenamedCheckpoint>;
  /**
   * How many Documents a Search scope covers that can be searched now; for a
   * scope of none (null), every Document's. 0: the scope holds none (#748).
   */
  countScopeDocuments(scope?: SearchScope | null): Promise<number>;
  /**
   * For the Check of a Note or file with no Search scope of its own, run on the User's AI: that
   * AI's name and how many Documents it may search, when fewer than every Document; else null
   * (#4292).
   */
  checkReach(mindId: string): Promise<{ agent: string; documents: number } | null>;
  /** Stops an Answer of a conversation being written, keeping what it has, or the judgement of its sentences. */
  stopConversationAnswer(input: ConversationAnswerInput): Promise<void>;
  /**
   * Judges again the sentences of an ended Answer whose Citations are not checked (#2311), on the
   * model that wrote it: Check again on such a Citation's card, and Check the rest past a limit.
   * `limit`: the most it may spend, as `estimateAnswerCheck` gave it; the Answer's own limit when
   * left out. Resolves once each has a result.
   */
  checkAnswerAgain(input: ConversationAnswerInput & { limit?: Money }): Promise<void>;
  /**
   * What judging an ended Answer's sentences whose Citations are not checked costs (#2311), about
   * and at most, for Check the rest to say before it spends; null when nothing is left to judge.
   * Sends nothing.
   */
  estimateAnswerCheck(input: ConversationAnswerInput): Promise<RunEstimate | null>;
  /**
   * How many seconds the model of an Answer of a conversation usually takes
   * before its Answers have words, from its latest ones to a Question of the
   * same kind (one that asks to check or calculate, or not); null with too
   * few to say (#899).
   */
  usualAnswerWait(answerId: string): Promise<number | null>;
  /**
   * The conversations that aren't deleted, newest first: all of them, or those of one
   * Folder (`folderId` null: Not in a Folder). Only the assistant's History lists them.
   */
  listConversations(options?: ListConversationsOptions): Promise<Conversation[]>;
  /** A conversation and its messages, in order. Throws for a deleted or unknown one. */
  getConversation(conversationId: string): Promise<ConversationContent>;
  /**
   * The conversations, in every Folder, whose name or messages hold every word of
   * `query` (English and Chinese, as Document search reads them; the last letters of
   * each word may be still to type), newest first, with the messages that match.
   */
  searchConversations(query: string): Promise<ConversationMatch[]>;
  /**
   * ⌘K's "In your conversations": the conversations the sidebar lists that hold every word of
   * `query`, as `searchMinds` reads it, newest first, at most 100. The User's own search: no AI's
   * tool may use it.
   */
  searchNoteConversations(query: string): Promise<NoteConversationMatch[]>;
  /**
   * ⌘K's "In your notes": the Minds, not deleted, whose Blocks hold every word of `query`
   * (English and Chinese, as Document search reads them; the last letters of each word may be
   * still to type), best match first, at most 100. Blocks are searched as they are now: words
   * typed a moment ago are found.
   */
  searchMinds(query: string): Promise<MindTextMatch[]>;
  /**
   * Home's Recent: each Mind's first line of text under its name, as the words typed a moment
   * ago are; Minds with none, or not read yet, are left out.
   */
  listMindSnippets(): Promise<MindSnippet[]>;
  /**
   * Home's Recent: each named Mind's whole Yjs document as stored, the one reader of
   * its health there. Reads only: nothing is settled, compacted or written, and a Mind that
   * isn't there or is deleted is left out.
   */
  readMindContents(mindIds: readonly string[]): Promise<MindContentSnapshot[]>;
  /**
   * ⌘K's "In your Documents" and the Library's search: live Documents whose Passages hold every
   * word of `query`, as `searchMinds` reads it, best match first, one Passage each, at most
   * `limit` (20 unless asked; InvalidInputError outside 1 to 200). Keyword search over the
   * Passage index, whatever the embedding settings.
   */
  searchDocumentText(query: string, options?: { limit?: number }): Promise<DocumentTextMatch[]>;
  /**
   * ⌘K's "Closest matches", for when nothing holds every word of `query`: at most 10 Documents and
   * Notes that hold at least two of them, in their name or text, the most first. Small words
   * ("the", "sent", "给") don't count.
   */
  searchClosest(query: string): Promise<ClosestMatch[]>;
  /**
   * Gives a conversation the title the User typed (trimmed; empty goes back to its own
   * name) and returns it. A name the conversation gives itself never replaces it.
   */
  renameConversation(conversationId: string, title: string): Promise<Conversation>;
  /**
   * Sends a conversation to Recently deleted (`restore` brings it back), stopping an
   * Answer being written in it. Its rows stay, marked deleted (ADR-0003).
   */
  deleteConversation(conversationId: string): Promise<void>;
  /**
   * Where a reference leads now: a link back from a Note to the Answer it came from, or a
   * Block's origin. Restoring what it points into makes it lead there again.
   */
  resolveReference(reference: ArtifactReference): Promise<ReferenceTarget>;
  /** Applies a turn's asked changes without its editor, or null when none remain. */
  applyAskedChanges(input: ApplyAskedChangesInput): Promise<AskedChangeApplication | null>;
  /** Takes back a core-applied change if nothing in its Mind followed it; returns the resulting state, or null when refused. */
  undoAskedChanges(undoId: string): Promise<AskedChangeTransition | null>;
  /** Does a core-applied change again after its Undo, with the same result contract. */
  redoAskedChanges(undoId: string): Promise<AskedChangeTransition | null>;
  /** Lets go of a core-applied change's in-session Review and Undo records. */
  releaseAskedChanges(undoId: string): Promise<void>;
  /**
   * Takes back an outside agent's change to a Note it wrote (#3371), that one and no other: only
   * the Note's last one still done, while the Note is in memory.
   */
  undoAgentChange(step: string): Promise<AgentChangeStep>;
  /** Does an agent's change taken back again: only the Note's last one, before its next change. */
  redoAgentChange(step: string): Promise<AgentChangeStep>;
  /**
   * Hands an outside agent's own-Note change step from core to one window's tab history (#3839).
   * Returns true once, removing it from core's stack; false if another window already claimed it.
   */
  claimAgentChange(step: string): Promise<boolean>;
  /**
   * "Add to note" (#201) into a Mind that isn't open in the editor: Blocks at the
   * end of its note (in place of its empty last line), each Citation in them
   * checked again against its Document, with a link back to the Answer. As
   * `proposed`, they wait as changes to accept or reject. What is added at once
   * goes into the record of AI use; a proposal does once it is accepted. The
   * Mind open in the editor adds at its cursor itself, by the same rules.
   */
  addToNote(input: AddToNoteInput): Promise<AddedToNote>;
  /**
   * Takes the Blocks an "Add to note" put into a Mind back out, with their links back. A Block
   * whose words the User changed since it went in stays, and is counted in `kept`.
   */
  undoAddToNote(input: UndoAddToNoteInput): Promise<UndoAddToNoteResult>;
  /**
   * The Conversation each Mind's Blocks came from, by Mind id, for History's names: read from
   * the links back the Blocks keep, so it covers notes made before this version too.
   */
  listNoteConversations(): Promise<NoteConversation[]>;
  getSettings(): Promise<Settings>;
  /**
   * Changes only the fields given and returns the settings now in effect.
   * Turning `suggestWhileWriting` on (or setting it on again) first asks for
   * consent to the "suggestions" flow when the default chat model sends to a
   * service, again if the User declined it before; if they decline, it stays off.
   */
  updateSettings(patch: SettingsPatch): Promise<Settings>;
  /**
   * A window's tabs and groups, as it left them last time (the app's window
   * is "main"), without the Minds and Documents deleted since.
   */
  getLayout(windowId: string): Promise<WindowLayout>;
  /**
   * Changes a window's tabs and groups, keeps the layout for the next start,
   * and returns it; "layout.changed" follows. Throws InvalidInputError for a
   * change that names a tab or group the window doesn't have, and
   * NotFoundError for a Mind that isn't there.
   */
  changeLayout(windowId: string, change: LayoutChange): Promise<WindowLayout>;
  /**
   * The Notes whose box holds words or a choice for the next Question, in a window, all of them
   * each time: a Note made by New note is never discarded while one is (#1337).
   */
  setNotesInUse(windowId: string, mindIds: string[]): Promise<void>;
  /**
   * Adds PDF, TXT and Markdown files on their own, given their absolute
   * paths. Each is indexed where it is, never copied, and queued for
   * processing; "document.status" events report its progress. A file already
   * indexed at that path gives its Document; a file inside a Linked folder
   * is that Linked folder's Document; a file with the content of a missing
   * Document is that Document, moved. The new Documents are one batch; given
   * a Folder (see `AddDocumentsOptions`), they are filed there.
   */
  addDocuments(paths: string[], options?: AddDocumentsOptions): Promise<AddDocumentsResult>;
  /**
   * Keeps text the User pasted as a Markdown Document, so Answers can cite it.
   * The file is written in the data folder ("Saved text"), never next to the
   * User's files, and added on its own like any file: in no Folder, but in the walled Folder of
   * the Note, or of the conversation with no Note open, it was pasted in (`wallOfTurn`). A name taken
   * already gets a number. Throws InvalidInputError for text with no words, and NotFoundError,
   * saving nothing, once that Note or conversation is deleted.
   */
  saveTextAsDocument(
    input: {
      name: string;
      text: string;
    } & TurnPlace,
  ): Promise<Document>;
  /**
   * The walled Folder a Question asked here would be behind, as Answers judge it (#1934): the
   * Note's, else the conversation's when no Note is open; null outside every wall. What the
   * composer shows and files follows it. Throws NotFoundError once that Note or conversation is
   * deleted.
   */
  wallOfTurn(input: TurnPlace): Promise<string | null>;
  /**
   * Saves a web page as a Document (#261): its readable text, without
   * navigation, ads or scripts, kept as a snapshot that Citations point at
   * and the check reads, named by the page's title. The page is fetched from
   * this computer, with a time and size limit, unless `html` is given (a
   * page the app has open), with its article's pictures. Kept as it
   * looks too, if asked, in the background (`WebPageInfo.look`). An address
   * saved already gives its Document, as it is. "document.status" events
   * report its processing. A page that can't be fetched, or that is mostly
   * not text, isn't saved: the result says why.
   */
  saveWebPage(input: SaveWebPageInput): Promise<WebPageResult>;
  /**
   * Keeps a web page Document's last version as it looks (`WebPageLook`),
   * again after it failed, in the background: the User's click is the
   * consent to its full load. Throws NotFoundError for an unknown Document,
   * and InvalidInputError for one that isn't a web page.
   */
  keepWebPageLook(documentId: string): Promise<Document>;
  /**
   * "Fetch again" on a web page Document: its address is fetched anew, and a
   * page that changed becomes a new version. Citations keep pointing at the
   * version they quote. One that can't be fetched now leaves the Document as
   * it was: the result says why. Throws NotFoundError for an unknown
   * Document, and InvalidInputError for one that isn't a web page. In Local
   * mode nothing is fetched unless `localModeOnce` says the User let it.
   */
  fetchWebPageAgain(documentId: string, options?: FetchWebPageAgainOptions): Promise<WebPageResult>;
  /**
   * Documents that are not deleted, missing ones included, most recently
   * added first. With a Folder, only the Documents in it, and in its
   * sub-Folders if asked; with a Tag, only the Documents carrying it; with a
   * Linked folder (or null), only its Documents (or the files added on their own).
   */
  listDocuments(options?: ListDocumentsOptions): Promise<Document[]>;
}

export const libraryCoreApiMethods: Record<keyof LibraryCoreApi, true> = {
  getLibrary: true,
  createLibraryGroup: true,
  createBoundFolder: true,
  unbindFolder: true,
  rebindFolder: true,
  updateLibraryGroup: true,
  moveLibraryGroups: true,
  deleteLibraryGroup: true,
  addLibraryStarterGroups: true,
  assignDocumentGroup: true,
  restoreAssignment: true,
  moveToFolder: true,
  restore: true,
  deleteAgain: true,
  listDeleted: true,
  deletePermanently: true,
  createMind: true,
  duplicateMind: true,
  saveMindAsSource: true,
  updateMindSourceSnapshot: true,
  restoreMindSourceSnapshot: true,
  removeMindSource: true,
  checkWordFile: true,
  importWordFile: true,
  addWordOriginal: true,
  retryWordImport: true,
  removeWordImport: true,
  convertWordFile: true,
  discardWordFile: true,
  officeConverter: true,
  convertWithOffice: true,
  showSkippedFile: true,
  wordFonts: true,
  listMinds: true,
  listCitedIn: true,
  renameMind: true,
  deleteMind: true,
  openMind: true,
  applyMindUpdate: true,
  unsavedChanges: true,
  saveChangesAgain: true,
  takeLostChanges: true,
  libraryDamage: true,
  libraryDamageFound: true,
  closeMind: true,
  settleUnfinished: true,
  saveCheckpoint: true,
  listCheckpoints: true,
  compareCheckpoints: true,
  restoreCheckpoint: true,
  renameCheckpoint: true,
  countScopeDocuments: true,
  checkReach: true,
  stopConversationAnswer: true,
  checkAnswerAgain: true,
  estimateAnswerCheck: true,
  usualAnswerWait: true,
  listConversations: true,
  getConversation: true,
  searchConversations: true,
  searchNoteConversations: true,
  searchMinds: true,
  listMindSnippets: true,
  readMindContents: true,
  searchDocumentText: true,
  searchClosest: true,
  renameConversation: true,
  deleteConversation: true,
  resolveReference: true,
  applyAskedChanges: true,
  undoAskedChanges: true,
  redoAskedChanges: true,
  releaseAskedChanges: true,
  undoAgentChange: true,
  redoAgentChange: true,
  claimAgentChange: true,
  addToNote: true,
  undoAddToNote: true,
  listNoteConversations: true,
  getSettings: true,
  updateSettings: true,
  getLayout: true,
  changeLayout: true,
  setNotesInUse: true,
  addDocuments: true,
  saveTextAsDocument: true,
  wallOfTurn: true,
  saveWebPage: true,
  keepWebPageLook: true,
  fetchWebPageAgain: true,
  listDocuments: true,
};
