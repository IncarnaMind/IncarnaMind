/**
 * Exposes the core's public interface to the renderer as `window.incarnamind`.
 * Runs sandboxed with context isolation: the renderer gets these functions and
 * nothing else from Node or Electron.
 */
import { contextBridge, ipcRenderer, webFrame, webUtils } from "electron";
import {
  type CoreApi,
  type CoreBridge,
  type CoreEventListener,
  type CoreEventName,
  coreApiMethods,
} from "../core/api";
import {
  BRIDGE_KEY,
  channelFor,
  EVENT_CHANNEL,
  FILES_BRIDGE_KEY,
  FILES_CHANNELS,
  type FilesBridge,
  type MenuCommand,
  type OpenNoteWriteRequest,
  SERVED_CHANNEL,
  type UpdateOffer,
} from "../shared/bridge";
import type { CanvasFrameNews } from "../shared/canvases";
import {
  CITED_PAGE_ARGUMENT,
  CITED_PAGE_BRIDGE_KEY,
  CITED_PAGE_CHANNELS,
  type CitedPageBridge,
} from "../shared/citedPage";
import type { GeneralHelpKind } from "../shared/meetingHelp";
import {
  type ConversationAt,
  type HeldKeys,
  MEETING_PANEL_ARGUMENT,
  MEETING_PANEL_BRIDGE_KEY,
  MEETING_PANEL_CHANNELS,
  type MeetingPanelBridge,
  type PanelCommand,
  type PanelState,
} from "../shared/meetingPanel";
import { NOTE_TURN_STREAM_READY } from "../shared/noteTurnStream";
import {
  PERMISSION_GUIDE_ARGUMENT,
  PERMISSION_GUIDE_BRIDGE_KEY,
  PERMISSION_GUIDE_CHANNELS,
  type PermissionGuideBridge,
  type PermissionGuideState,
} from "../shared/permissionGuide";
import { titleBarOf } from "../shared/titleBar";
import { createServedGate } from "./servedGate";

// Once served, a call goes straight through in the turn it is made: deferring every call by a
// turn moved an Answer's change card as it finished (#2104).
const { invoke, send } = createServedGate(ipcRenderer, SERVED_CHANNEL);

function listen<T>(channel: string, listener: (value: T) => void): () => void {
  const receive = (_event: unknown, value: T) => listener(value);
  ipcRenderer.on(channel, receive);
  return () => {
    ipcRenderer.removeListener(channel, receive);
  };
}

const methods = Object.fromEntries(
  coreApiMethods.map((method) => [
    method,
    (...args: unknown[]) => invoke(channelFor(method), ...args),
  ]),
) as unknown as CoreApi;

// One IPC listener for all core events, fanned out to the renderer's listeners by event name.
const listeners = new Map<string, Set<(payload: unknown) => void>>();
ipcRenderer.on(EVENT_CHANNEL, (_event, name: string, payload: unknown) => {
  for (const listener of listeners.get(name) ?? []) {
    try {
      listener(payload);
    } catch (error) {
      console.error(error);
    }
  }
});

const bridge: CoreBridge = {
  ...methods,
  on<E extends CoreEventName>(event: E, listener: CoreEventListener<E>) {
    let set = listeners.get(event);
    if (!set) {
      set = new Set();
      listeners.set(event, set);
    }
    const entry = listener as (payload: unknown) => void;
    set.add(entry);
    if (event === "agents.noteTurn" && set.size === 1) send(NOTE_TURN_STREAM_READY);
    return () => {
      set.delete(entry);
    };
  },
};

contextBridge.exposeInMainWorld(BRIDGE_KEY, bridge);

const menuListeners = new Set<(command: MenuCommand) => void>();
// A window made for a command, as for Settings with none open, is sent it before it listens (#5185).
let earlyMenuCommand: MenuCommand | null = null;
ipcRenderer.on(FILES_CHANNELS.menuCommand, (_event, command: MenuCommand) => {
  if (menuListeners.size === 0) earlyMenuCommand = command;
  for (const listener of menuListeners) listener(command);
});

// A sandboxed renderer can't see where a dropped or picked file lives; Electron's preload can.
const files: FilesBridge = {
  reportSummarySaveState: (state) => ipcRenderer.send(FILES_CHANNELS.summarySaveState, state),
  onDiscardSummaryDrafts: (listener) => {
    const receive = () => listener();
    ipcRenderer.on(FILES_CHANNELS.discardSummaryDrafts, receive);
    return () => {
      ipcRenderer.removeListener(FILES_CHANNELS.discardSummaryDrafts, receive);
    };
  },
  onOpenNoteWriteRequest: (listener) =>
    listen<OpenNoteWriteRequest>(FILES_CHANNELS.openNoteWriteRequest, listener),
  replyOpenNoteWriteRequest: (reply) => send(FILES_CHANNELS.openNoteWriteReply, reply),
  pathForFile: (file) => webUtils.getPathForFile(file),
  decodePicture: (bytes) => invoke(FILES_CHANNELS.decodePicture, bytes),
  captureArea: (rect) => invoke(FILES_CHANNELS.captureArea, rect),
  showSavedFile: (path) => invoke(FILES_CHANNELS.showSavedFile, path),
  openSavedFile: (path) => invoke(FILES_CHANNELS.openSavedFile, path),
  pickOutputLocation: () => invoke(FILES_CHANNELS.pickOutputLocation),
  saveMindCopy: (mindId) => invoke(FILES_CHANNELS.saveMindCopy, mindId),
  savePicture: (name, bytes) => invoke(FILES_CHANNELS.savePicture, name, bytes),
  saveMeetingRecording: (meetingId, name) =>
    invoke(FILES_CHANNELS.saveMeetingRecording, meetingId, name),
  openDataFolder: () => invoke(FILES_CHANNELS.openDataFolder),
  openLogsFolder: () => invoke(FILES_CHANNELS.openLogsFolder),
  saveProblemReport: () => invoke(FILES_CHANNELS.saveProblemReport),
  pickSkill: (kind) => invoke(FILES_CHANNELS.pickSkill, kind),
  openDocumentExternally: (documentId) => invoke(FILES_CHANNELS.openDocumentExternally, documentId),
  showDocumentInFolder: (documentId) => invoke(FILES_CHANNELS.showDocumentInFolder, documentId),
  pickLinkedFolder: (locating) => invoke(FILES_CHANNELS.pickLinkedFolder, locating),
  pickDocuments: () => invoke(FILES_CHANNELS.pickDocuments),
  pickDocumentsOrFolder: () => invoke(FILES_CHANNELS.pickDocumentsOrFolder),
  pickReferenceFile: () => invoke(FILES_CHANNELS.pickReferenceFile),
  pickWordFile: () => invoke(FILES_CHANNELS.pickWordFile),
  showLinkedFolder: (linkedFolderId) => invoke(FILES_CHANNELS.showLinkedFolder, linkedFolderId),
  openFolderAccessSettings: () => invoke(FILES_CHANNELS.openFolderAccessSettings),
  runsWithoutSandbox: () => invoke(FILES_CHANNELS.runsWithoutSandbox),
  takeUnexpectedEnd: () => invoke(FILES_CHANNELS.takeUnexpectedEnd),
  logError: (report) => send(FILES_CHANNELS.logError, report),
  onMenuCommand: (listener) => {
    menuListeners.add(listener);
    const early = earlyMenuCommand;
    earlyMenuCommand = null;
    if (early) listener(early);
    return () => {
      menuListeners.delete(listener);
    };
  },
  openNewWindow: () => invoke(FILES_CHANNELS.openNewWindow),
  setSidebarHidden: (hidden) => send(FILES_CHANNELS.sidebarHidden, hidden),
  setPictureViewer: (open) => send(FILES_CHANNELS.pictureViewer, open),
  setEditMenu: (state) => send(FILES_CHANNELS.editMenu, state),
  paste: () => send(FILES_CHANNELS.paste),
  spellingOf: (word) =>
    webFrame.isWordMisspelled(word) ? webFrame.getWordSuggestions(word) : null,
  addToDictionary: (word) => send(FILES_CHANNELS.addToDictionary, word),
  setExportMenu: (mindName) => send(FILES_CHANNELS.exportMenu, mindName),
  setExamplesRemoved: (removed) => send(FILES_CHANNELS.examplesRemoved, removed),
  titleBar: titleBarOf(process.platform),
  onFullScreenChange: (listener) => {
    const receive = (_event: unknown, fullScreen: boolean) => listener(fullScreen);
    ipcRenderer.on(FILES_CHANNELS.fullScreen, receive);
    return () => {
      ipcRenderer.removeListener(FILES_CHANNELS.fullScreen, receive);
    };
  },
  onMeetingHelp: (listener) => listen<GeneralHelpKind>(FILES_CHANNELS.meetingHelp, listener),
  onCanvasFrame: (listener) => listen<CanvasFrameNews>(FILES_CHANNELS.canvasFrame, listener),
  askCanvas: (host, ask) => invoke(FILES_CHANNELS.askCanvas, host, ask),
  exportCanvasPdf: (host) => invoke(FILES_CHANNELS.exportCanvasPdf, host),
  exportCanvasPicture: (host) => invoke(FILES_CHANNELS.exportCanvasPicture, host),
  globalKeysFree: (keys) => invoke(FILES_CHANNELS.globalKeysFree, keys),
  windowKeys: (forms) => send(FILES_CHANNELS.windowKeys, forms),
  showMeetingPanel: (shown) => send(FILES_CHANNELS.showMeetingPanel, shown),
  meetingPanelCommand: (command) => send(FILES_CHANNELS.meetingPanelCommand, command),
  onMeetingPanel: (listener) => {
    const stop = listen<PanelState>(FILES_CHANNELS.meetingPanel, listener);
    send(FILES_CHANNELS.meetingPanelWanted);
    return stop;
  },
  onSetUpModel: (listener) => listen<void>(FILES_CHANNELS.setUpModel, () => listener()),
  onOpenConversation: (listener) =>
    listen<ConversationAt>(FILES_CHANNELS.openConversation, listener),
  showPermissionGuide: (source) => invoke(FILES_CHANNELS.showPermissionGuide, source),
  closePermissionGuide: () => send(FILES_CHANNELS.closePermissionGuide),
  stoppedItems: () => invoke(FILES_CHANNELS.stoppedItems),
  drawing: (item) => send(FILES_CHANNELS.drawing, item),
  restartForPermission: () => send(FILES_CHANNELS.restartForPermission),
  restartToRestore: () => send(FILES_CHANNELS.restartToRestore),
  onPermissionGuide: (listener) => {
    const stop = listen<PermissionGuideState | null>(FILES_CHANNELS.permissionGuide, listener);
    send(FILES_CHANNELS.permissionGuideWanted);
    return stop;
  },
  onUpdateOffer: (listener) => {
    const stop = listen<UpdateOffer | null>(FILES_CHANNELS.updateOffer, listener);
    send(FILES_CHANNELS.updateOfferWanted);
    return stop;
  },
  restartToUpdate: (version) => send(FILES_CHANNELS.updateRestart, version),
  openUpdatePage: () => send(FILES_CHANNELS.updateDownload),
};

// The hidden window that draws a cited page (#133) shows the viewer's views, which need the core,
// and says to the main process where it drew the page; it needs none of the file helpers.
if (process.argv.includes(CITED_PAGE_ARGUMENT)) {
  const citedPage: CitedPageBridge = {
    request: () => invoke(CITED_PAGE_CHANNELS.request),
    resize: (height) => invoke(CITED_PAGE_CHANNELS.resize, height),
    drawn: (layout) => send(CITED_PAGE_CHANNELS.drawn, layout),
    failed: (reason) => send(CITED_PAGE_CHANNELS.failed, reason),
  };
  contextBridge.exposeInMainWorld(CITED_PAGE_BRIDGE_KEY, citedPage);
} else {
  contextBridge.exposeInMainWorld(FILES_BRIDGE_KEY, files);
}

// The floating panel during a call has the file helpers too, for the window's error log.
if (process.argv.includes(MEETING_PANEL_ARGUMENT)) {
  const panel: MeetingPanelBridge = {
    resize: (width, height) => send(MEETING_PANEL_CHANNELS.size, width, height),
    close: () => send(MEETING_PANEL_CHANNELS.close),
    setUp: () => send(MEETING_PANEL_CHANNELS.setUp),
    openInAssistant: (at) => send(MEETING_PANEL_CHANNELS.openConversation, at),
    keys: () => invoke(MEETING_PANEL_CHANNELS.keys),
    onKeys: (listener) => listen<HeldKeys>(MEETING_PANEL_CHANNELS.keysChanged, listener),
    onHelp: (listener) => listen<GeneralHelpKind>(MEETING_PANEL_CHANNELS.help, listener),
    state: (state) => send(MEETING_PANEL_CHANNELS.state, state),
    onCommand: (listener) => listen<PanelCommand>(MEETING_PANEL_CHANNELS.command, listener),
    keyboard: (take) => send(MEETING_PANEL_CHANNELS.keyboard, take),
  };
  contextBridge.exposeInMainWorld(MEETING_PANEL_BRIDGE_KEY, panel);
}

// The guide beside System Settings has the file helpers too, for the window's error log.
if (process.argv.includes(PERMISSION_GUIDE_ARGUMENT)) {
  const guide: PermissionGuideBridge = {
    resize: (width, height) => send(PERMISSION_GUIDE_CHANNELS.size, width, height),
    close: () => send(PERMISSION_GUIDE_CHANNELS.close),
    restart: () => send(PERMISSION_GUIDE_CHANNELS.restart),
    state: () => invoke(PERMISSION_GUIDE_CHANNELS.state),
    onState: (listener) =>
      listen<PermissionGuideState | null>(PERMISSION_GUIDE_CHANNELS.state, listener),
  };
  contextBridge.exposeInMainWorld(PERMISSION_GUIDE_BRIDGE_KEY, guide);
}
