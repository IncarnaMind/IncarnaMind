import { DOMParser } from "linkedom";
import { act, type ComponentType, createElement, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import * as Y from "yjs";
import type {
  AgentSettings,
  Document,
  DocumentGroupAssignment,
  LibraryGroup,
  Mind,
  SearchScope,
} from "../../src/core/api";
import { mindScopeOf, setMindScope } from "../../src/shared/mindScope";
import { NO_SCOPE } from "../../src/shared/searchScope";

const page = new DOMParser().parseFromString(
  "<html><head></head><body></body></html>",
  "text/html",
);
Object.defineProperty(page, "styleSheets", { value: [] });
const view = page.defaultView;
Object.assign(view.HTMLElement.prototype, {
  getClientRects: () => [{ width: 100, height: 20 }],
  setSelectionRange: () => undefined,
  scrollIntoView: () => undefined,
});

const listeners = new Map<string, Set<(payload: unknown) => void>>();
const baseAgentSettings = (conversationFiles: boolean): AgentSettings => ({
  enabled: true,
  paused: null,
  pairings: [],
  skills: [],
  skillsOutOfDate: [],
  awaitingInstall: [],
  shimsOutOfDate: [],
  ...(conversationFiles && { conversationFiles: true }),
});
let agentSettings: AgentSettings = baseAgentSettings(true);

const emit = (channel: string, payload: unknown) => {
  for (const listener of listeners.get(channel) ?? []) listener(payload);
};

const bridge = {
  on: (channel: string, listener: (payload: unknown) => void) => {
    const set = listeners.get(channel) ?? new Set();
    set.add(listener);
    listeners.set(channel, set);
    return () => set.delete(listener);
  },
  getAgents: async () => agentSettings,
  listApprovalRequests: async () => [],
  listUserQuestions: async () => [],
  listAgentsToAsk: async () => [],
  listNoteAgents: async () => [],
  noteConversations: async () => [],
  noteRunningTurns: async () => [],
  noteUnseenTurns: async () => [],
  noteTurnNow: async () => null,
  latestNoteConversation: async () => null,
  noteModels: async () => ({
    pairingId: null,
    client: null,
    models: [],
    chosenModel: null,
    mode: null,
    chosen: null,
    refused: false,
    offeredModes: [],
  }),
  listTagDocuments: async () => [],
};

const methods = new Proxy(bridge, {
  get: (each, name) =>
    name in each ? each[name as keyof typeof each] : () => Promise.resolve(undefined),
});

Object.assign(view, {
  incarnamind: methods,
  incarnamindFiles: methods,
  reportError: () => undefined,
  ResizeObserver: class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
});

for (const [key, value] of Object.entries({
  document: page,
  window: view,
  HTMLElement: view.HTMLElement,
  HTMLTextAreaElement: view.HTMLTextAreaElement,
  Element: view.Element,
  Event: view.Event,
  CustomEvent: view.CustomEvent,
  Node: view.Node,
  ResizeObserver: view.ResizeObserver,
  navigator: { languages: ["en-US"], language: "en-US", userAgent: "mac" },
  getComputedStyle: () => ({ paddingTop: "0px", paddingBottom: "0px", maxHeight: "none" }),
  requestAnimationFrame: (cb: () => void) => setTimeout(cb, 0),
  cancelAnimationFrame: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
  IS_REACT_ACT_ENVIRONMENT: true,
})) {
  Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
}

const { useAppStore } = await import("../../src/renderer/src/store");
const askScopeChipsPath = "../../src/renderer/src/components/AskScopeChips.tsx";
const { useNoteScopeControl } = (await import(/* @vite-ignore */ askScopeChipsPath)) as {
  useNoteScopeControl: (
    doc: Y.Doc | undefined,
    folderId: string | null | undefined,
    mindId?: string,
  ) => {
    scope: SearchScope | null;
    allScopeFallback: { label: string; title: string } | undefined;
    onScopeChange: ((next: SearchScope | null) => void) | undefined;
    walledFolderId: string | null;
  };
};
const noteAskInputPath = "../../src/renderer/src/components/noteAsk/NoteAskInput.tsx";
const { NoteAskInput } = (await import(/* @vite-ignore */ noteAskInputPath)) as {
  NoteAskInput: ComponentType<Record<string, unknown>>;
};

const makeGroup = (id: string, name: string, extra: Partial<LibraryGroup> = {}): LibraryGroup => ({
  id,
  name,
  description: "",
  parentId: null,
  countsOwnFiles: false,
  boundFolderId: null,
  keepInside: false,
  createdAt: "2026-11-22T09:00:00.000Z",
  updatedAt: "2026-11-22T09:00:00.000Z",
  ...extra,
});

const makeDoc = (id: string, name: string, extra: Partial<Document> = {}): Document =>
  ({
    id,
    name,
    kind: "text",
    contentHash: `hash-${id}`,
    path: `/docs/${name}`,
    fileStatus: "available",
    keptByApp: false,
    linkedFolderId: null,
    size: 100,
    pageCount: 1,
    status: "ready",
    progress: null,
    scan: null,
    failure: null,
    unreadParts: null,
    unreadPartsUnknown: false,
    readHiddenSheets: false,
    folderId: null,
    tags: [],
    tagging: "tagged",
    taggingError: null,
    creationDate: null,
    modifiedAt: null,
    fileCreatedAt: null,
    createdAt: "2026-11-22T09:00:00.000Z",
    updatedAt: "2026-11-22T09:00:00.000Z",
    ...extra,
  }) as Document;

const makeMind = (id: string, title: string, folderId: string | null): Mind => ({
  id,
  title,
  autoTitle: "",
  folderId,
  createdAt: "2026-11-22T09:00:00.000Z",
  updatedAt: "2026-11-22T09:00:00.000Z",
  kind: "note",
});

const makeAssignment = (documentId: string, groupId: string): DocumentGroupAssignment => ({
  documentId,
  groupId,
  source: "user",
  status: "classified",
  error: null,
  model: null,
});

function BoxHarness({
  mindId,
  doc,
  folderId,
}: {
  mindId: string;
  doc: Y.Doc;
  folderId: string | null;
}) {
  const carry = useRef(null);
  const scope = useNoteScopeControl(doc, folderId, mindId);
  return createElement(NoteAskInput, {
    mindId,
    conversationId: null,
    noteTitle: "Note",
    quote: null,
    onWholeNote: () => undefined,
    words: "",
    onWords: () => undefined,
    onSend: () => undefined,
    onStop: () => undefined,
    working: false,
    workingMindId: null,
    canStop: false,
    carry,
    onKeyDown: () => undefined,
    scope: scope.scope,
    allScopeFallback: scope.allScopeFallback,
    onScopeChange: scope.onScopeChange,
    walledFolderId: scope.walledFolderId,
  });
}

let host: HTMLElement | null = null;
let root: Root | null = null;

async function setConversationFiles(enabled: boolean) {
  agentSettings = baseAgentSettings(enabled);
  await act(async () => {
    emit("agents.changed", agentSettings);
    await Promise.resolve();
  });
}

async function mountBox(mindId: string, doc: Y.Doc, folderId: string | null) {
  if (root) {
    await act(async () => {
      root?.unmount();
    });
  }
  host?.remove();
  const container = page.createElement("div", undefined) as HTMLElement;
  host = container;
  page.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(createElement(BoxHarness, { mindId, doc, folderId }));
    await Promise.resolve();
  });
  await act(async () => {
    await Promise.resolve();
  });
}

afterEach(async () => {
  if (root) {
    await act(async () => {
      root?.unmount();
    });
    root = null;
  }
  host?.remove();
  host = null;
});

function seedStore(options: { language: "en" | "zh-CN"; withWall: boolean }) {
  const folderA = makeGroup("folder-a", "Project A");
  const folderB = makeGroup("folder-b", "Project B");
  const emptyFolder = makeGroup("folder-empty", "Empty Folder");
  const wall = makeGroup("folder-wall", "Client Wall", { keepInside: true });
  const wallSub = makeGroup("folder-wall-sub", "Wall Sub", { parentId: wall.id });
  const groups = options.withWall
    ? [folderA, folderB, emptyFolder, wall, wallSub]
    : [folderA, folderB, emptyFolder];

  const docA = makeDoc("doc-a", "AlphaSpec.txt");
  const docB = makeDoc("doc-b", "BetaSpec.txt");
  const docWall = makeDoc("doc-wall", "WallBrief.txt");
  const transcript = makeDoc("doc-transcript", "Harbour Standup", {
    meetingMindId: "mind-meeting",
  });
  const documents = options.withWall ? [docA, docB, docWall, transcript] : [docA, docB, transcript];

  const assignments = options.withWall
    ? [
        makeAssignment(docA.id, folderA.id),
        makeAssignment(docB.id, folderB.id),
        makeAssignment(docWall.id, wall.id),
      ]
    : [makeAssignment(docA.id, folderA.id), makeAssignment(docB.id, folderB.id)];

  const prevSettings = useAppStore.getState().settings;
  useAppStore.setState({
    settings: prevSettings
      ? { ...prevSettings, language: options.language }
      : ({ language: options.language } as NonNullable<typeof prevSettings>),
    documents,
    folders: [],
    linkedFolders: [],
    tags: [],
    minds: [
      makeMind("mind-a", "Note A", folderA.id),
      makeMind("mind-empty", "Empty Note", emptyFolder.id),
      makeMind("mind-top", "Top Note", null),
      makeMind("mind-wall", "Wall Note", wall.id),
      makeMind("mind-wall-sub", "Wall Sub Note", wallSub.id),
      makeMind("mind-meeting", "Harbour Standup", null),
      makeMind("mind-docs", "Chosen Docs Note", null),
      makeMind("mind-saved", "Saved Folder Note", folderA.id),
    ],
    library: {
      groups,
      deletedGroups: [],
      assignments,
      settings: {
        classifier: { kind: "automatic" },
        organizeWith: null,
        automatic: false,
        taggingStopped: [],
      },
      asksFor: [],
      reviewCount: 0,
    },
  });
}

describe("NoteAskInput scope chip matches effective scope (#4392)", () => {
  for (const language of ["en", "zh-CN"] as const) {
    it(`renders all 8 scope states and remove/narrow transitions in ${language}`, async () => {
      await setConversationFiles(true);
      seedStore({ language, withWall: false });

      const chip = () => host?.querySelector('[data-testid="note-ask-scope-chip"]');
      const removeBtn = () =>
        host?.querySelector('[data-testid="note-ask-scope-remove"]') as HTMLButtonElement | null;

      // 1. Note in Folder with Documents
      const docFolder = new Y.Doc();
      await mountBox("mind-a", docFolder, "folder-a");
      expect(chip()?.textContent).toBe("Project A");
      expect(chip()?.getAttribute("data-scope-kind")).toBe("folder");
      expect(chip()?.hasAttribute("data-walled")).toBe(false);
      expect(chip()?.getAttribute("title")).toBe(
        language === "zh-CN"
          ? "文件夹“Project A”，包括其中的子文件夹"
          : "Folder “Project A”, with its sub-Folders",
      );
      expect(removeBtn()).not.toBeNull();

      // Removing chip widens to All Documents and persists NO_SCOPE on the Note
      await act(async () => {
        removeBtn()?.click();
        await Promise.resolve();
      });
      expect(mindScopeOf(docFolder)).toEqual(NO_SCOPE);
      expect(chip()?.getAttribute("data-scope-kind")).toBe("all");
      expect(chip()?.textContent).toBe(language === "zh-CN" ? "全部文档" : "All Documents");
      expect(removeBtn()).toBeNull();

      // Narrowing scope to a single Document updates the chip immediately
      await act(async () => {
        setMindScope(docFolder, { folderIds: [], tagIds: [], documentIds: ["doc-a"] });
        await Promise.resolve();
      });
      expect(chip()?.getAttribute("data-scope-kind")).toBe("document");
      expect(chip()?.textContent).toBe("AlphaSpec.txt");
      expect(removeBtn()).not.toBeNull();

      // 2. Note in empty Folder (no walled Folder in Library)
      await mountBox("mind-empty", new Y.Doc(), "folder-empty");
      expect(chip()?.getAttribute("data-scope-kind")).toBe("all");
      expect(chip()?.textContent).toBe(language === "zh-CN" ? "全部文档" : "All Documents");
      expect(chip()?.getAttribute("title")).toBe(
        language === "zh-CN"
          ? "“Empty Folder”中还没有文档，因此搜索全部文档。"
          : "“Empty Folder” has no Documents yet, so all your Documents are searched.",
      );
      expect(removeBtn()).toBeNull();

      // 3. Note at top level (no walled Folder in Library)
      await mountBox("mind-top", new Y.Doc(), null);
      expect(chip()?.getAttribute("data-scope-kind")).toBe("all");
      expect(chip()?.textContent).toBe(language === "zh-CN" ? "全部文档" : "All Documents");
      expect(chip()?.getAttribute("title")).toBe(
        language === "zh-CN" ? "搜索全部文档" : "Searches All Documents",
      );
      expect(removeBtn()).toBeNull();

      // 6. Unfiled meeting Note -> own Transcript chip; removing widens to All Documents (not snapping back)
      const docMeeting = new Y.Doc();
      await mountBox("mind-meeting", docMeeting, null);
      expect(chip()?.getAttribute("data-scope-kind")).toBe("document");
      expect(chip()?.textContent).toBe("Harbour Standup");
      expect(removeBtn()).not.toBeNull();
      await act(async () => {
        removeBtn()?.click();
        await Promise.resolve();
      });
      expect(mindScopeOf(docMeeting)).toEqual(NO_SCOPE);
      expect(chip()?.getAttribute("data-scope-kind")).toBe("all");
      expect(chip()?.textContent).toBe(language === "zh-CN" ? "全部文档" : "All Documents");
      expect(removeBtn()).toBeNull();

      // 7. Note made from chosen Documents [doc-a, doc-b]
      const docChosen = new Y.Doc();
      setMindScope(docChosen, { folderIds: [], tagIds: [], documentIds: ["doc-a", "doc-b"] });
      await mountBox("mind-docs", docChosen, null);
      expect(chip()?.getAttribute("data-scope-kind")).toBe("documents");
      expect(chip()?.textContent).toBe(language === "zh-CN" ? "2 个文档" : "2 Documents");
      expect(chip()?.getAttribute("title")).toBe(
        language === "zh-CN" ? "AlphaSpec.txt、BetaSpec.txt" : "AlphaSpec.txt, BetaSpec.txt",
      );
      expect(removeBtn()).not.toBeNull();

      // 8. Note with saved Folder scope [folder-b] while filed in folder-a
      const docSaved = new Y.Doc();
      setMindScope(docSaved, { folderIds: ["folder-b"], tagIds: [], documentIds: [] });
      await mountBox("mind-saved", docSaved, "folder-a");
      expect(chip()?.getAttribute("data-scope-kind")).toBe("folder");
      expect(chip()?.textContent).toBe("Project B");
      expect(removeBtn()).not.toBeNull();

      // Now add a walled Folder to check cases 4, 5, and left-out count on All Documents
      seedStore({ language, withWall: true });

      // 4. Note in walled Folder
      await mountBox("mind-wall", new Y.Doc(), "folder-wall");
      expect(chip()?.getAttribute("data-scope-kind")).toBe("folder");
      expect(chip()?.textContent).toBe("Client Wall");
      expect(chip()?.hasAttribute("data-walled")).toBe(true);
      expect(chip()?.getAttribute("title")).toBe(
        language === "zh-CN"
          ? "“Client Wall”只在本文件夹内工作"
          : "Folder “Client Wall” keeps its work inside it",
      );
      expect(removeBtn()).toBeNull();

      // 5. Note in sub-Folder of walled Folder -> shows walled Folder chip without remove button
      await mountBox("mind-wall-sub", new Y.Doc(), "folder-wall-sub");
      expect(chip()?.getAttribute("data-scope-kind")).toBe("folder");
      expect(chip()?.textContent).toBe("Client Wall");
      expect(chip()?.hasAttribute("data-walled")).toBe(true);
      expect(removeBtn()).toBeNull();

      // Top-level Note when a walled Folder exists shows "All Documents · 1 Folder left out"
      await mountBox("mind-top", new Y.Doc(), null);
      expect(chip()?.getAttribute("data-scope-kind")).toBe("all");
      expect(chip()?.textContent).toBe(
        language === "zh-CN" ? "全部文档 · 已排除 1 个文件夹" : "All Documents · 1 Folder left out",
      );
    });
  }

  it("keeps the Note box unchanged (no default chip) when the conversation-files switch is off", async () => {
    await setConversationFiles(false);
    seedStore({ language: "en", withWall: true });

    const chip = () => host?.querySelector('[data-testid="note-ask-scope-chip"]');

    // Default Folder Note shows no chip when switch is off
    await mountBox("mind-a", new Y.Doc(), "folder-a");
    expect(chip()).toBeNull();

    // Top-level Note shows no chip when switch is off
    await mountBox("mind-top", new Y.Doc(), null);
    expect(chip()).toBeNull();

    // Walled Folder Note shows no chip when switch is off
    await mountBox("mind-wall", new Y.Doc(), "folder-wall");
    expect(chip()).toBeNull();

    // Saved scope still shows its chip when switch is off (existing main behaviour)
    const docSaved = new Y.Doc();
    setMindScope(docSaved, { folderIds: ["folder-b"], tagIds: [], documentIds: [] });
    await mountBox("mind-saved", docSaved, "folder-a");
    expect(chip()?.textContent).toBe("Project B");
  });
});
