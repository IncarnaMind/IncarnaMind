/** Names shared by the main process and the preload script for the typed core bridge. */
import type { AudioSource, CoreApiMethod, SavedCanvasExport, UnsavedAtEnd } from "../core/api";
import type { CanvasAsk, CanvasFrameNews } from "./canvases";
import type { MenuCommandId } from "./commands";
import type { DrawnItem } from "./drawnItem";
import type { GeneralHelpKind } from "./meetingHelp";
import type { ConversationAt, PanelCommand, PanelState } from "./meetingPanel";
import type {
  OpenNoteAcceptInput,
  OpenNoteAcceptResult,
  OpenNotePrepareResult,
} from "./openNoteEditor";
import type { PanelName } from "./panels";
import type { GuidePlacement, PermissionGuideState } from "./permissionGuide";
import type { TitleBar } from "./titleBar";

/** The renderer reaches the core as `window.incarnamind`. */
export const BRIDGE_KEY = "incarnamind";

export const channelFor = (method: CoreApiMethod): string => `core:${method}`;

/** The one channel the main process uses to push core events to the renderer: (event name, payload). */
export const EVENT_CHANNEL = "core:event";

/**
 * Answers once the main process serves every channel. The first window's page loads before the
 * core starts (#2104), so the preload holds each call and message until then.
 */
export const SERVED_CHANNEL = "host:served";

/**
 * Helpers the preload script adds next to the core, as `window.incarnamindFiles`.
 * They need Electron (in the renderer's process, or the main process's dialogs
 * and shell), so they aren't part of the core's API.
 */
export const FILES_BRIDGE_KEY = "incarnamindFiles";

/**
 * What ended unexpectedly (`FilesBridge.takeUnexpectedEnd`): the app's last run, with no quit;
 * the last run, ended by the system with `unsaved` changes it couldn't store, in `minds`; or this
 * window's page.
 */
export type UnexpectedEnd =
  | { kind: "app" }
  | { kind: "session"; unsaved: number; minds: UnsavedAtEnd["minds"] }
  | { kind: "window" };

export type SummarySaveState = "clear" | "saving" | "problem";

/** Request from main to a renderer window to coordinate an immediate agent write on a mounted editor (#3839). */
export type OpenNoteWriteRequest =
  | { kind: "prepare"; callId: string; mindId: string }
  | { kind: "verify"; callId: string; mindId: string; token: string }
  | { kind: "cancel"; callId: string; mindId: string; request: string; token: string }
  | ({ kind: "accept"; callId: string } & OpenNoteAcceptInput);

/** Renderer's answer to `OpenNoteWriteRequest` (#3839). */
export type OpenNoteWriteReply =
  | ({ kind: "prepare"; callId: string } & OpenNotePrepareResult)
  | { kind: "verify"; callId: string; ok: boolean }
  | { kind: "accept"; callId: string; result: OpenNoteAcceptResult };

export interface FilesBridge {
  reportSummarySaveState(state: SummarySaveState): void;
  onDiscardSummaryDrafts(listener: () => void): () => void;
  onOpenNoteWriteRequest(listener: (request: OpenNoteWriteRequest) => void): () => void;
  replyOpenNoteWriteRequest(reply: OpenNoteWriteReply): void;
  /** The absolute path of a dropped or picked file, or "" for a file that isn't on disk. */
  pathForFile(file: File): string;
  /**
   * A picture the web engine can't read, as macOS's HEIC, as a PNG of this
   * computer's own decoder (#1937); null where this computer has none, and
   * the picture says it can't be read.
   */
  decodePicture(bytes: Uint8Array): Promise<Uint8Array | null>;
  /**
   * The window's area at `rect`, in the page's own coordinates, as a PNG: the
   * figure the User selected in a Document's viewer (#118).
   */
  captureArea(rect: {
    x: number;
    y: number;
    width: number;
    height: number;
    viewportWidth: number;
    viewportHeight: number;
    devicePixelRatio: number;
  }): Promise<Uint8Array>;
  /** Shows a file IncarnaMind saved (`CoreApi.saveMindExport`), selected in the system's file manager. */
  showSavedFile(path: string): Promise<void>;
  /** Opens a file IncarnaMind saved (`CoreApi.saveMindExport`) in the system's default app for it. */
  openSavedFile(path: string): Promise<void>;
  /**
   * Shows the system's open dialog for the Output location (see
   * `CoreApi.setOutputLocation`), starting at the current one. Resolves with
   * the folder's absolute path, or null if the User cancelled.
   */
  pickOutputLocation(): Promise<string | null>;
  /**
   * Saves the Mind as a .docx where the User chooses, in the system's save dialog: a copy of
   * changes storage refused (#1119). False when they chose nowhere.
   */
  saveMindCopy(mindId: string): Promise<boolean>;
  /**
   * Saves a picture at its own pixels as a PNG where the User chooses, in the system's save
   * dialog, starting with `name` (#2377). False when they chose nowhere.
   */
  savePicture(name: string, bytes: Uint8Array): Promise<boolean>;
  /**
   * Save recording… (#687): the system's save dialog, starting with `name`, then the Meeting's
   * audio written there as one WAV file. False when they chose nowhere.
   */
  saveMeetingRecording(meetingId: string, name: string): Promise<boolean>;
  /** Shows the data folder in the system's file manager, e.g. to back it up. */
  openDataFolder(): Promise<void>;
  /** Shows the data folder's `logs/` in the system's file manager, e.g. to attach the log to a bug report. */
  openLogsFolder(): Promise<void>;
  /**
   * Save a problem report…: the system's save dialog, then one text file of the app's versions,
   * steps and errors, shown in the file manager. False when they chose nowhere.
   */
  saveProblemReport(): Promise<boolean>;
  /**
   * Shows the system's open dialog for a Skill to import: a folder, or a zip
   * file. Resolves with its absolute path, or null if the User cancelled.
   */
  pickSkill(kind: SkillPickKind): Promise<string | null>;
  /**
   * Opens a Document's file, where the User keeps it, in the system's default
   * app for its type. Rejects for a deleted Document, or one whose file is
   * missing or can't be reached.
   */
  openDocumentExternally(documentId: string): Promise<void>;
  /**
   * Shows a Document's file selected in the system's file manager. Rejects
   * as `openDocumentExternally` does.
   */
  showDocumentInFolder(documentId: string): Promise<void>;
  /**
   * Shows the system's open dialog for a folder to link (see
   * `CoreApi.addLinkedFolder`), or, given a Linked folder's id, for where
   * that folder is now (see `CoreApi.locateLinkedFolder`). Resolves with its
   * absolute path, or null if the User cancelled.
   */
  pickLinkedFolder(locating?: string): Promise<string | null>;
  /**
   * Shows the system's open dialog for Documents to add, as a sheet on the
   * window, starting in the folder last picked from (else Downloads).
   * Resolves with their absolute paths, or none if the User cancelled.
   */
  pickDocuments(): Promise<string[]>;
  /**
   * Shows the system's open dialog for Documents to add, or one folder to read
   * where it is (#1942), as a sheet on the window, starting in the folder last
   * picked from. A file and a folder can't be chosen in one sheet on Windows and
   * Linux, where only files are offered: a folder is dropped on the window there.
   */
  pickDocumentsOrFolder(): Promise<{ files: string[]; folders: string[] }>;
  /**
   * Shows the system's open dialog for a reference file to import (CSL JSON,
   * BibTeX or RIS: see `CoreApi.importReferences`), as a sheet on the window,
   * starting in the folder last picked from (else Downloads). Resolves with
   * its absolute path, or null if the User cancelled.
   */
  pickReferenceFile(): Promise<string | null>;
  /**
   * Shows the system's open dialog for a Word file to import as a Mind (see
   * `CoreApi.importWordFile`), as a sheet on the window, starting in the folder
   * last picked from (else Downloads). Resolves with its absolute path, or null
   * if the User cancelled.
   */
  pickWordFile(): Promise<string | null>;
  /**
   * Shows a Linked folder selected in the system's file manager (Finder,
   * Explorer). Rejects for an unknown Linked folder, or one that can't be
   * reached.
   */
  showLinkedFolder(linkedFolderId: string): Promise<void>;
  /** Opens the system's settings where the User lets IncarnaMind read folders (macOS: Files and Folders). */
  openFolderAccessSettings(): Promise<void>;
  /**
   * Whether Chromium's sandbox is off for this app (`--no-sandbox` or
   * `ELECTRON_DISABLE_SANDBOX`), the check Analyses make too: the window says so.
   */
  runsWithoutSandbox(): Promise<boolean>;
  /**
   * How this window's page or the app's last run ended unexpectedly, said once to the window that
   * shows it (#2309): to the first window after a run that crashed, was forced to quit, or was ended
   * by the system before it stored its changes; or to a page loaded again after it crashed. Null
   * otherwise, and on every later ask.
   */
  takeUnexpectedEnd(): Promise<UnexpectedEnd | null>;
  /** Writes an error nothing in the window caught to the log, scrubbed of the User's content. */
  logError(report: RendererErrorReport): void;
  /** Calls `listener` with each command chosen in the application menu. Returns how to stop. */
  onMenuCommand(listener: (command: MenuCommand) => void): () => void;
  /** Opens a new window on Home, on the same Library (#3937). */
  openNewWindow(): Promise<void>;
  /** Tells the application menu whether the sidebar is hidden, so View says "Hide Sidebar" or "Show Sidebar". */
  setSidebarHidden(hidden: boolean): void;
  /**
   * Tells the application menu whether the picture viewer is open, so View's
   * zoom items step aside and its ⌘+, ⌘− and ⌘0 reach the picture (#2377).
   */
  setPictureViewer(open: boolean): void;
  /** Tells the Edit menu where Undo and Redo go now, and what they would take back or do again. */
  setEditMenu(state: EditMenuState): void;
  /** Pastes where the focus is, as Edit › Paste does, for a menu's Paste: the page can't read the clipboard. */
  paste(): void;
  /**
   * The corrections the computer's own spelling checker has for a word, best first, or null when it
   * is spelled right or the checker is off, as on Windows and Linux (ADR-0022).
   */
  spellingOf(word: string): string[] | null;
  /** Adds a word to the computer's own dictionary, so no app marks it as misspelled again. */
  addToDictionary(word: string): void;
  /** The Mind File › Export names: its name, or null when no Mind is open, which disables the item. */
  setExportMenu(mindName: string | null): void;
  /** Whether the examples are removed: Help › Show the examples again appears only then. */
  setExamplesRemoved(removed: boolean): void;
  /** The window's title bar (./titleBar.ts), for the page to keep room for the window's buttons. */
  readonly titleBar: TitleBar;
  /**
   * Calls `listener` with true when the window enters full screen, where
   * macOS hides its traffic lights, and false when it leaves. Returns how to stop.
   */
  onFullScreenChange(listener: (fullScreen: boolean) => void): () => void;
  /**
   * Calls `listener` when a help button's global shortcut is pressed during a call while
   * the floating panel isn't shown: the window asks for that help itself. Returns how to stop.
   */
  onMeetingHelp(listener: (kind: GeneralHelpKind) => void): () => void;
  /**
   * Calls `listener` with what a Canvas this window shows said or did (#3406), as the main process
   * checked it: its height, a Citation it asked to open, a website it tried to open, or that it
   * stopped. Returns how to stop.
   */
  onCanvasFrame(listener: (news: CanvasFrameNews) => void): () => void;
  /**
   * Asks a Canvas this window shows, by its showing's host, for its text, which comes back as news
   * (`onCanvasFrame`), or to bring a sentence into view a moment (#4170). False when it isn't shown.
   */
  askCanvas(host: string, ask: CanvasAsk): Promise<boolean>;
  /** Prints the live Canvas showing at `host` to a PDF and saves it in the Output location. */
  exportCanvasPdf(host: string): Promise<SavedCanvasExport>;
  /** Captures the whole live Canvas showing at `host` at 2x as a PNG in the Output location. */
  exportCanvasPicture(host: string): Promise<SavedCanvasExport>;
  /** Whether no other app holds these keys as its global shortcut, as far as the system says. */
  globalKeysFree(keys: string): Promise<boolean>;
  /**
   * Says which keys the window binds itself, in the form `keysForm` gives. A meeting shortcut the
   * User set to one of them is held only while another app is in front.
   */
  windowKeys(forms: readonly string[]): void;
  /** Shows the floating panel during a call again after the User closed it, or hides it. */
  showMeetingPanel(shown: boolean): void;
  /** Calls `listener` with the floating panel's state, now and when it changes. Returns how to stop. */
  onMeetingPanel(listener: (state: PanelState) => void): () => void;
  /**
   * ⌘K: pins the floating panel's latest suggestion, folds or unfolds the panel, or puts the cursor
   * in its field.
   */
  meetingPanelCommand(command: PanelCommand): void;
  /** Calls `listener` when the floating panel's Set up was clicked: the window shows where a model is chosen. */
  onSetUpModel(listener: () => void): () => void;
  /**
   * Calls `listener` when the floating panel's Open in assistant was clicked: the window shows that
   * conversation in its assistant (#2925). Returns how to stop.
   */
  onOpenConversation(listener: (at: ConversationAt) => void): () => void;
  /**
   * Shows the guide for a permission the User must add by hand in System Settings (#1105), beside
   * it if the screen has room: where it showed, "none" where this system has no such guide.
   */
  showPermissionGuide(source: AudioSource): Promise<GuidePlacement>;
  /** Closes the guide, and the steps in the window. */
  closePermissionGuide(): void;
  /** What stopped a window the last time a tab drew it: drawn again only when the User says so. */
  stoppedItems(): Promise<DrawnItem[]>;
  /** A tab begins to draw this. */
  drawing(item: DrawnItem): void;
  /** Restarts IncarnaMind after the User grants screen/system audio permission (#3756). */
  restartForPermission(): void;
  /** Restarts IncarnaMind, which then offers to restore the Library from its newest good copy. */
  restartToRestore(): void;
  /** Calls `listener` with the guide's state, now and when it changes; null when there is none. Returns how to stop. */
  onPermissionGuide(listener: (state: PermissionGuideState | null) => void): () => void;
  /** Calls `listener` with the update's card, now and when it changes; null when none shows. Returns how to stop. */
  onUpdateOffer(listener: (offer: UpdateOffer | null) => void): () => void;
  /** The card's Restart: quits as quitting does and installs `version`, the one the card shows, if it is still the one ready. */
  restartToUpdate(version: string): void;
  /** The card's Download: opens the new version's page in the browser. */
  openUpdatePage(): void;
}

/**
 * A new version (#1042): "ready" has downloaded and installs on Restart or quit; "download" is out,
 * for a copy that can't install it itself (an unsigned macOS build, the Linux .deb).
 */
export interface UpdateOffer {
  kind: "ready" | "download";
  version: string;
}

/** The command the application menu asks the window to run (see src/main/menu.ts). */
export type MenuCommand = MenuCommandId;

/**
 * What the Edit menu's Undo and Redo show for the window in front: whether the
 * focus is in a field or the note, whose own undo they reach, or neither (`text`
 * null), where they reach the app's changes. `undo` and `redo` name the change
 * each would reach ("Move 3 Documents"; "" for one without a name), or are null
 * when there is none. The window decides where they go when they are chosen.
 */
export interface EditMenuState {
  text: "field" | "note" | null;
  undo: string | null;
  redo: string | null;
}

export type SkillPickKind = "folder" | "zip";

/**
 * An error nothing in the window caught: a thrown error, or a rejected promise nobody handled.
 * Or, with `panel`, one a panel's boundary caught while it drew (#1500): the panel that failed,
 * and React's component stack, the components it was drawing.
 */
export interface RendererErrorReport {
  kind: "error" | "rejection";
  name: string;
  message: string;
  stack: string;
  panel?: PanelName;
  componentStack?: string;
}

/** The main process's channels for the `FilesBridge` methods that need it. */
export const FILES_CHANNELS = {
  showSavedFile: "files:showSavedFile",
  decodePicture: "files:decodePicture",
  captureArea: "files:captureArea",
  openSavedFile: "files:openSavedFile",
  pickOutputLocation: "files:pickOutputLocation",
  saveMindCopy: "files:saveMindCopy",
  savePicture: "files:savePicture",
  saveMeetingRecording: "files:saveMeetingRecording",
  openDataFolder: "files:openDataFolder",
  openLogsFolder: "files:openLogsFolder",
  saveProblemReport: "files:saveProblemReport",
  pickSkill: "files:pickSkill",
  openDocumentExternally: "files:openDocumentExternally",
  showDocumentInFolder: "files:showDocumentInFolder",
  pickLinkedFolder: "files:pickLinkedFolder",
  pickDocuments: "files:pickDocuments",
  pickDocumentsOrFolder: "files:pickDocumentsOrFolder",
  pickReferenceFile: "files:pickReferenceFile",
  pickWordFile: "files:pickWordFile",
  showLinkedFolder: "files:showLinkedFolder",
  openFolderAccessSettings: "files:openFolderAccessSettings",
  runsWithoutSandbox: "files:runsWithoutSandbox",
  takeUnexpectedEnd: "files:takeUnexpectedEnd",
  logError: "files:logError",
  /** From the page: open a new window on Home (#3937). */
  openNewWindow: "app:openNewWindow",
  /** From the page: the sidebar is hidden (true) or shown (false), for the View menu's label. */
  sidebarHidden: "app:sidebarHidden",
  /** From the page: the picture viewer is open (true) or closed (false), for the View menu's zoom items. */
  pictureViewer: "app:pictureViewer",
  /** From the page: where the Edit menu's Undo and Redo go now (`EditMenuState`). */
  editMenu: "app:editMenu",
  summarySaveState: "app:summarySaveState",
  discardSummaryDrafts: "app:discardSummaryDrafts",
  /** From the page: paste where the focus is (`paste`). */
  paste: "app:paste",
  /** From the page: a word for the computer's own dictionary (`addToDictionary`). */
  addToDictionary: "app:addToDictionary",
  exportMenu: "app:exportMenu",
  examplesRemoved: "app:examplesRemoved",
  /** From the main process: a command chosen in the application menu. */
  menuCommand: "app:menuCommand",
  /** From the main process: the window entered (true) or left (false) full screen. */
  fullScreen: "app:fullScreen",
  /** From the main process: a help button's shortcut was pressed with no floating panel shown. */
  meetingHelp: "app:meetingHelp",
  /** From the main process: what a Canvas the window shows said or did (`CanvasFrameNews`). */
  canvasFrame: "app:canvasFrame",
  /** From the page: what it asks of a Canvas it shows (`CanvasAsk`). */
  askCanvas: "app:askCanvas",
  /** From the page: print a live Canvas showing to PDF in the Output location. */
  exportCanvasPdf: "files:exportCanvasPdf",
  /** From the page: capture a live Canvas showing as a 2x full-page PNG in the Output location. */
  exportCanvasPicture: "files:exportCanvasPicture",
  globalKeysFree: "app:globalKeysFree",
  /** From the page: the keys the window binds itself (`windowKeys`). */
  windowKeys: "app:windowKeys",
  /** From the page: show (true) or hide (false) the floating panel. */
  showMeetingPanel: "app:showMeetingPanel",
  /** From the page: what the floating panel's state is now; the main process answers on `meetingPanel`. */
  meetingPanelWanted: "app:meetingPanelWanted",
  /** From the main process: the floating panel's state (`PanelState`). */
  meetingPanel: "app:meetingPanel",
  /** From the page: a `PanelCommand` for the floating panel. */
  meetingPanelCommand: "app:meetingPanelCommand",
  /** From the main process: the floating panel's Set up was clicked. */
  setUpModel: "app:setUpModel",
  /** From the main process: the floating panel's Open in assistant was clicked (`ConversationAt`). */
  openConversation: "app:openConversation",
  /** From the page: show the guide beside System Settings for a source; the main process answers where. */
  showPermissionGuide: "app:showPermissionGuide",
  closePermissionGuide: "app:closePermissionGuide",
  restartForPermission: "app:restartForPermission",
  stoppedItems: "app:stoppedItems",
  drawing: "app:drawing",
  restartToRestore: "app:restartToRestore",
  /** From the page: what the guide's state is now; the main process answers on `permissionGuide`. */
  permissionGuideWanted: "app:permissionGuideWanted",
  /** From the main process: the guide's state (`PermissionGuideState`), or null. */
  permissionGuide: "app:permissionGuide",
  /** From the main process: the update's card (`UpdateOffer`), or null. */
  updateOffer: "app:updateOffer",
  /** From the page: what the update's card is now; the main process answers on `updateOffer`. */
  updateOfferWanted: "app:updateOfferWanted",
  updateRestart: "app:updateRestart",
  updateDownload: "app:updateDownload",
  /** From the main process: prepare or accept an immediate agent write in a mounted Note editor (#3839). */
  openNoteWriteRequest: "app:openNoteWriteRequest",
  /** From the page: answer to `openNoteWriteRequest` (#3839). */
  openNoteWriteReply: "app:openNoteWriteReply",
} as const;
