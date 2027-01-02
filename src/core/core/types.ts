import type { CanvasStorageDelta, CanvasStorageOutcome } from "../../shared/canvases";
import type { DrawnPage } from "../../shared/citedPage";
import type {
  ChatModelChoice,
  CoreApi,
  CoreApiMethod,
  CoreEventSource,
  DeckEdit,
  DeckUnwritable,
  SavedCanvasExport,
  UnsavedAtEnd,
  Unsubscribe,
} from "../api";
import type { CitedPlace } from "../citedPages";
import type { DataFlowRegistry } from "../consent";
import type { DocumentFile, DocumentImage } from "../documents";
import type { VersionRetention } from "../documents/retention";
import type { AnyEventListener } from "../events";
import type { NetworkTrafficRegistry } from "../privacy";
import type { PreparedChatModel } from "../providers/chat";
import type { HostWindow } from "../windowPresence";

export const DATABASE_FILE = "incarnamind.db";

/** The core as its host sees it: the public interface (methods and events) plus host-only hooks. */
export interface Core extends CoreApi, CoreEventSource {
  /**
   * Opens a Document's file where the User keeps it, for the host to serve
   * to the UI (the desktop app streams it over a custom protocol, so files
   * never cross IPC). The file is checked first, as any opened file is.
   * Only live Documents whose file is there: throws NotFoundError for an
   * unknown or deleted Document, or one whose file is missing or can't be
   * reached (the UI then shows `readDocumentText` instead).
   */
  openDocumentFile(documentId: string, options?: { preview?: boolean }): Promise<DocumentFile>;
  /**
   * Opens a picture a live Markdown Document shows from beside it, by the
   * relative path written in the file ("figures/map.png"), or one a saved web
   * page shows, by its path in the snapshot ("pictures/<hash>.png", #756),
   * for the host to serve to the viewer: only images, only from the file's
   * folder or below it, only those the page's versions show. Throws
   * NotFoundError for anything else.
   */
  openDocumentImage(documentId: string, path: string): Promise<DocumentImage>;
  /**
   * The Canvas a showing's host (`showCanvas`) draws (#3406), while it is live; null for a host
   * minted for none. For the host's guards on the Canvas's session, so not on the bridge.
   */
  canvasShowing(host: string): string | null;
  /** The Canvas and version a showing's host draws, while live; null otherwise. Host-only. */
  canvasShowingFrame(host: string): { canvasId: string; version: number } | null;
  /** Saves PDF or PNG bytes captured from a live Canvas showing in the Output location. Host-only. */
  saveCanvasExportFile(
    canvasId: string,
    format: "pdf" | "png",
    data: Uint8Array,
    options?: { version?: number; clipped?: boolean },
  ): Promise<SavedCanvasExport>;
  /**
   * What a showing's address answers at `path` (#3406): its version's HTML at "/", and its files
   * by name; null for anything else. For the host's scheme handler, so not on the bridge.
   */
  serveCanvas(host: string, path: string): Promise<{ bytes: Uint8Array; type: string } | null>;
  /**
   * Applies a validated batch of `localStorage` changes from a live writable Canvas showing; null
   * for an earlier version, an unseen showing or a Canvas gone since. Host-only, not on the bridge.
   */
  writeCanvasStorage(host: string, delta: CanvasStorageDelta): CanvasStorageOutcome | null;
  /**
   * Rewrites the keyword rows of Documents an older version indexed, one
   * Document per transaction, on the Document-processing worker and never on
   * this thread (#2042). The host calls it once the first window is up, so a
   * start never waits for it; a Document that another upgrade rule reads is
   * left to that read. Calling it again while it runs does nothing.
   */
  upgradeKeywordIndex(): void;
  /**
   * Fingerprints the text of Documents stored before an older version kept fingerprints, so a
   * check can tell a copy of the file it checks by its text (#2216): one Document a turn, on
   * this thread. The host calls it once the first window is up; a check started before it is
   * done waits for it. Settles when every Document is fingerprinted, or the fill stops on an
   * error, which it reports. Called again while it runs, it gives the same promise.
   */
  fillTextFingerprints(): Promise<void>;
  /**
   * The number a workbook's cell stores when its shown text isn't that
   * number written plainly (0.04213 for "4.2%"), from the Document's
   * current version; null when it shows its number plainly, isn't a number,
   * or isn't there, and for a CSV. `sheet` is the sheet's name (null for a
   * CSV). For the Tools that calculate over cells, so not on the bridge.
   * Throws NotFoundError for an unknown or deleted Document.
   */
  readCellNumber(documentId: string, sheet: string | null, ref: string): number | null;
  /**
   * Opens a live Document's file, where it is, in the default app for its
   * type, through the `shell` adapter; a web page opens live, at its
   * address, through the `browser` adapter. Throws NotFoundError as
   * `openDocumentFile` does. A file an agent handed over opens where the agent keeps it, as long
   * as it holds what its Document does, never IncarnaMind's copy of it (#5002).
   */
  openDocumentInApp(documentId: string): Promise<void>;
  /**
   * Shows the item an app link names in front (#3534, ADR-0033), as what an agent makes opens, or,
   * before the first window has loaded, keeps it for that window (`takeLinked`): true when it is
   * there, false for any other link or an item that isn't, which shows nothing.
   */
  showLinked(link: string): boolean;
  /**
   * Shows a live Document's file selected in the system's file manager,
   * through the `shell` adapter. Throws NotFoundError as `openDocumentFile` does.
   */
  showDocumentInFolder(documentId: string): Promise<void>;
  /**
   * Shows a file IncarnaMind saved since it started (e.g. by
   * `saveMindExport`) selected in the system's file manager, through the
   * `shell` adapter. Throws NotFoundError for any other path.
   */
  showSavedFile(path: string): Promise<void>;
  /**
   * Save recording… (#687): writes a Meeting's audio as one WAV file at `path`, which the host's
   * save dialog gave. Not while it records; NotFoundError when it has no audio, or its audio is
   * deleted while it is written, which then leaves nothing at `path`.
   */
  writeMeetingRecording(meetingId: string, path: string): Promise<void>;
  /**
   * Opens a file IncarnaMind saved since it started in the default app for its
   * type, through the `shell` adapter. Throws NotFoundError for any other path.
   */
  openSavedFile(path: string): Promise<void>;
  /**
   * Reconciles every Linked folder and single file with the disk now, and
   * resolves once that, and any change already reported, has been taken in.
   */
  reconcileDocuments(): Promise<void>;
  /** The computer is about to sleep: a Meeting recording saves what it has and stops capturing. */
  systemSleeping(): void;
  /**
   * The system ends the session and the process with it, with no quit (Windows): the changes that
   * wait are stored at once, a Meeting recording saves what it has, as before a sleep, a file being
   * read is left to go on at the next start, and it says how many changes still wait and where, for
   * the host to record. Never throws.
   */
  sessionEnding(): UnsavedAtEnd;
  /** Resolves once every hand edit of a deck being written now is written; null while none is. */
  writingDecks(): Promise<void> | null;
  /** The hand edits of decks that wait to be saved: the quit asks about them with unsaved Notes. */
  deckChangesWaiting(): DeckUnwritable[];
  /**
   * Saves a waiting change as a copy, as `saveDeckCopy` does, but never asks the User anything:
   * where it would, it fails at once (the quit, which may have no window to ask in).
   */
  saveDeckCopyUnasked(sittingId: string): Promise<DeckEdit>;
  /** Drops a closed window's saved layout while another window stays open (#3937). */
  dropLayout(windowId: string): void;
  /** The computer woke: a Meeting the sleep stopped records again, the sleep marked as a gap. */
  systemAwake(): void;
  /** Re-checks watched Linked folders and single-file folders for any missed OS watch events (#4407). */
  checkWatchedFolders(): void;
  /**
   * One of the host's windows makes this call. The host says so before every call it serves,
   * naming the window by a key of its own: that is how the core learns which window holds what.
   */
  windowCalled(window: HostWindow, method: CoreApiMethod, input: unknown): void;
  /**
   * That window closed or crashed: the commands it was asked to run and hasn't answered weren't
   * done (#1421), a Note it kept for a Check that hasn't run is free (#2240), and a column
   * change no longer waits for it. Never throws.
   */
  windowGone(window: HostWindow): void;
  /**
   * That window's page started again: as `windowGone`, except that it keeps its place among the
   * windows a column change waits for. Never throws.
   */
  windowReloaded(window: HostWindow): void;
  /** Every event the core emits, for the host to forward to the UI. */
  onAnyEvent(listener: AnyEventListener): Unsubscribe;
  /** Every external data flow. Core modules register theirs here; consent covers each one. */
  readonly dataFlows: DataFlowRegistry;
  /**
   * Network traffic that carries no User content, for the Privacy page. Core
   * modules and the host (e.g. its update check) register theirs here.
   */
  readonly networkTraffic: NetworkTrafficRegistry;
  /**
   * The versions of Documents that core features other than Citations still
   * need (#79): a check result's evidence, a saved page, an unfinished Task's
   * sources, a Checkpoint's Citations. A retained version keeps its text when
   * its file changes, and its Units retained when its Linked folder is
   * unlinked, as a quoted one does. Once its last owner releases it, and no
   * Citation quotes it, it goes at the next start.
   */
  readonly retention: VersionRetention;
  /**
   * A Citation's cited page, saved when the Citation was made (#133): how its
   * Location looked in the version it quotes, with the text drawn on it, for
   * exports such as the source pack (#134). It is there after the file
   * changed or went. Null when none is saved: the Citation was made before
   * pages were saved, its page couldn't be drawn, or it waits to be.
   */
  citedPageImage(citation: CitedPlace): Promise<DrawnPage | null>;
  /**
   * For Answers (#29): the default chat model (or the one given), once Questions
   * can be asked and the User has accepted its data flow. Throws otherwise.
   */
  prepareChatModel(choice?: ChatModelChoice): Promise<PreparedChatModel>;
  /**
   * Stops new conversation-file layouts and resolves once the work on those files still running
   * has finished, removals included (#1741); null when none runs. Call before `close`.
   */
  closingFiles(): Promise<void> | null;
  /** Marks the conversations whose files `closingFiles` left unfinished, for the next start to remove. */
  markFilesUnfinished(): Promise<void>;
  /** Stops in-flight work, waits for it to settle, closes the database and drops all listeners. Safe to call twice. */
  close(): Promise<void>;
}
