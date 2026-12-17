import { readFileSync } from "node:fs";
import { resolve } from "node:path";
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
import { NO_SCOPE, splitDocumentMiddle } from "../../src/shared/searchScope";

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
  countScopeDocuments: async () => 3,
  checkReach: async (): Promise<{ agent: string; documents: number } | null> => checkReach,
};
let checkReach: { agent: string; documents: number } | null = null;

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
    quote: "",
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
  await mountBoxWith(createElement(BoxHarness, { mindId, doc, folderId }));
}

async function mountBoxWith(element: ReturnType<typeof createElement>) {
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
    root?.render(element);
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

  // protects=with the conversation-files switch off, no default scope chip shows, saved outside scopes are not clamped, × on meeting/example Notes preserves null, and live agents.changed toggles the guard (#4392); fails_when=any files-path guard in useNoteScopeControl or useConversationFilesEnabled is removed
  it("keeps the Note box unchanged (no default chip) when the conversation-files switch is off", async () => {
    await setConversationFiles(false);
    seedStore({ language: "en", withWall: true });
    const exampleDoc = makeDoc("doc-example", "ExampleGuide.txt", {
      linkedFolderId: "linked-examples",
    });
    useAppStore.setState((prev) => ({
      documents: [...prev.documents, exampleDoc],
      minds: [...prev.minds, makeMind("mind-example", "Example Note", null)],
      examples: {
        group: "credit",
        available: true,
        mindId: "mind-example",
        linkedFolderId: "linked-examples",
        answerId: null,
        more: [],
      },
    }));

    const chip = () => host?.querySelector('[data-testid="note-ask-scope-chip"]');
    const removeBtn = () =>
      host?.querySelector('[data-testid="note-ask-scope-remove"]') as HTMLButtonElement | null;

    // Default Folder Note shows no chip when switch is off
    await mountBox("mind-a", new Y.Doc(), "folder-a");
    expect(chip()).toBeNull();

    // Top-level Note shows no chip when switch is off
    await mountBox("mind-top", new Y.Doc(), null);
    expect(chip()).toBeNull();

    // Walled Folder Note shows no chip when switch is off
    await mountBox("mind-wall", new Y.Doc(), "folder-wall");
    expect(chip()).toBeNull();

    // Unfiled meeting Note and lent example Note show no chip when switch is off
    await mountBox("mind-meeting", new Y.Doc(), null);
    expect(chip()).toBeNull();
    await mountBox("mind-example", new Y.Doc(), null);
    expect(chip()).toBeNull();

    // Walled Note with saved outside Folder shows saved scope (unclamped) when switch is off
    const docWallOutside = new Y.Doc();
    setMindScope(docWallOutside, { folderIds: ["folder-b"], tagIds: [], documentIds: [] });
    await mountBox("mind-wall", docWallOutside, "folder-wall");
    expect(chip()?.textContent).toBe("Project B");

    // Clicking × on a lent example Note with saved scope saves null (not NO_SCOPE) when switch is off
    const docExampleSaved = new Y.Doc();
    setMindScope(docExampleSaved, { folderIds: ["folder-b"], tagIds: [], documentIds: [] });
    await mountBox("mind-example", docExampleSaved, null);
    await act(async () => {
      removeBtn()?.click();
    });
    expect(mindScopeOf(docExampleSaved)).toBeNull();

    // Saved scope still shows its chip when switch is off (existing main behaviour)
    const docSaved = new Y.Doc();
    setMindScope(docSaved, { folderIds: ["folder-b"], tagIds: [], documentIds: [] });
    await mountBox("mind-saved", docSaved, "folder-a");
    expect(chip()?.textContent).toBe("Project B");

    // Live agents.changed toggles the scope chip on and back off while mounted
    await mountBox("mind-a", new Y.Doc(), "folder-a");
    expect(chip()).toBeNull();
    await setConversationFiles(true);
    expect(chip()?.textContent).toBe("Project A");
    await setConversationFiles(false);
    expect(chip()).toBeNull();
  });

  // protects=saved scopes crossing a work wall clamp in both directions without rewriting Y.Doc, and a walled child Folder's Documents do not count as held by its unwalled parent (#4392); fails_when=walled Folder name leaks outside the wall, outside scope shows behind a wall, or Y.Doc is mutated on render
  it("clamps saved scopes across walls without rewriting saved scope and excludes nested walls from parent counts", async () => {
    await setConversationFiles(true);
    seedStore({ language: "en", withWall: true });
    const chip = () => host?.querySelector('[data-testid="note-ask-scope-chip"]');
    const removeBtn = () =>
      host?.querySelector('[data-testid="note-ask-scope-remove"]') as HTMLButtonElement | null;

    // Direction 1: Note behind wall with saved outside Folder "Project B" -> shows "Client Wall" with no cross; saved Y.Doc untouched.
    const walledDoc = new Y.Doc();
    const outsideScope = { folderIds: ["folder-b"], tagIds: [], documentIds: [] };
    setMindScope(walledDoc, outsideScope);
    await mountBox("mind-wall-moved", walledDoc, "folder-wall");
    expect(chip()?.textContent).toBe("Client Wall");
    expect(chip()?.hasAttribute("data-walled")).toBe(true);
    expect(removeBtn()).toBeNull();
    expect(mindScopeOf(walledDoc)).toEqual(outsideScope);

    // Direction 2: Outside Note (in Project A and at top level) with saved walled sub-Folder "Wall Sub" -> never shows "Wall Sub"; saved Y.Doc untouched.
    const movedOutDoc = new Y.Doc();
    const walledSubScope = { folderIds: ["folder-wall-sub"], tagIds: [], documentIds: [] };
    setMindScope(movedOutDoc, walledSubScope);
    await mountBox("mind-moved-out-a", movedOutDoc, "folder-a");
    expect(chip()?.textContent).toBe("Project A");
    expect(chip()?.textContent).not.toContain("Wall Sub");
    expect(mindScopeOf(movedOutDoc)).toEqual(walledSubScope);

    await mountBox("mind-moved-out-top", movedOutDoc, null);
    expect(chip()?.getAttribute("data-scope-kind")).toBe("all");
    expect(chip()?.textContent).toBe("All Documents · 1 Folder left out");
    expect(chip()?.textContent).not.toContain("Wall Sub");
    expect(mindScopeOf(movedOutDoc)).toEqual(walledSubScope);

    // Nested wall inside an unwalled parent Folder: parent holds no un-walled Documents -> falls back to All Documents.
    useAppStore.setState((prev) => ({
      ...prev,
      library: prev.library
        ? {
            ...prev.library,
            groups: [
              ...prev.library.groups,
              {
                id: "folder-outer",
                name: "Outer",
                description: "",
                parentId: null,
                keepInside: false,
                countsOwnFiles: false,
                boundFolderId: null,
                createdAt: "2026-01-01T00:00:00.000Z",
                updatedAt: "2026-01-01T00:00:00.000Z",
              },
              {
                id: "folder-inner-wall",
                name: "Inner Wall",
                description: "",
                parentId: "folder-outer",
                keepInside: true,
                countsOwnFiles: false,
                boundFolderId: null,
                createdAt: "2026-01-01T00:00:00.000Z",
                updatedAt: "2026-01-01T00:00:00.000Z",
              },
            ],
            assignments: [
              ...prev.library.assignments,
              makeAssignment("doc-in-inner-wall", "folder-inner-wall"),
            ],
            documentWalls: {
              ...(prev.library.documentWalls ?? {}),
              "doc-in-inner-wall": { wallId: "folder-inner-wall", byUser: true },
            },
          }
        : prev.library,
      documents: [
        ...prev.documents,
        {
          id: "doc-in-inner-wall",
          name: "Secret.pdf",
          kind: "pdf" as const,
          status: "ready" as const,
          fileStatus: "ok" as const,
          folderId: null,
          linkedFolderId: null,
          meetingMindId: null,
          tags: [],
        } as unknown as (typeof prev.documents)[number],
      ],
    }));
    await mountBox("mind-outer", new Y.Doc(), "folder-outer");
    expect(chip()?.getAttribute("data-scope-kind")).toBe("all");
  });

  // protects=with switch off, clicking × preserves main's exact saved values across all states; with switch on, clicking × saves values where box, library/, and claimScope agree (#4392); fails_when=switch-off mutates saved scope differently from main or walled sub-Folder saves null instead of NO_SCOPE
  it("pins exact saved values on × click with switch off (exact main) and switch on (agreeing with claimScope)", async () => {
    const removeBtn = () =>
      host?.querySelector('[data-testid="note-ask-scope-remove"]') as HTMLButtonElement | null;
    const chip = () => host?.querySelector('[data-testid="note-ask-scope-chip"]');

    // Switch OFF: exact main behaviour (chosenScope(NO_SCOPE, folder)) for every state.
    await setConversationFiles(false);
    seedStore({ language: "en", withWall: true });

    const offMeetingDoc = new Y.Doc();
    setMindScope(offMeetingDoc, { folderIds: ["folder-b"], tagIds: [], documentIds: [] });
    await mountBox("mind-meeting", offMeetingDoc, null);
    await act(async () => {
      removeBtn()?.click();
    });
    expect(mindScopeOf(offMeetingDoc)).toBeNull();

    const offWalledDoc = new Y.Doc();
    setMindScope(offWalledDoc, { folderIds: ["folder-wall-sub"], tagIds: [], documentIds: [] });
    await mountBox("mind-wall", offWalledDoc, "folder-wall");
    await act(async () => {
      removeBtn()?.click();
    });
    expect(mindScopeOf(offWalledDoc)).toEqual({ folderIds: [], tagIds: [], documentIds: [] });

    const offFolderDoc = new Y.Doc();
    setMindScope(offFolderDoc, { folderIds: ["folder-b"], tagIds: [], documentIds: [] });
    await mountBox("mind-a", offFolderDoc, "folder-a");
    await act(async () => {
      removeBtn()?.click();
    });
    expect(mindScopeOf(offFolderDoc)).toEqual({ folderIds: [], tagIds: [], documentIds: [] });

    // Switch ON: walled sub-Folder Note with saved sub-Folder scope saves NO_SCOPE so box, library/, and claimScope all resolve to Client Wall.
    await setConversationFiles(true);
    const onWalledSubDoc = new Y.Doc();
    setMindScope(onWalledSubDoc, { folderIds: ["folder-wall-sub"], tagIds: [], documentIds: [] });
    await mountBox("mind-wall-sub", onWalledSubDoc, "folder-wall-sub");
    expect(chip()?.textContent).toBe("Wall Sub");
    await act(async () => {
      removeBtn()?.click();
    });
    expect(mindScopeOf(onWalledSubDoc)).toEqual({ folderIds: [], tagIds: [], documentIds: [] });
    expect(chip()?.textContent).toBe("Client Wall");
    expect(chip()?.hasAttribute("data-walled")).toBe(true);
    expect(removeBtn()).toBeNull();

    // Switch ON: top-level non-meeting Note with saved scope saves null -> All Documents.
    const onTopDoc = new Y.Doc();
    setMindScope(onTopDoc, { folderIds: ["folder-b"], tagIds: [], documentIds: [] });
    await mountBox("mind-top", onTopDoc, null);
    await act(async () => {
      removeBtn()?.click();
    });
    expect(mindScopeOf(onTopDoc)).toBeNull();
    expect(chip()?.getAttribute("data-scope-kind")).toBe("all");

    // Switch ON: unfiled meeting Note saves NO_SCOPE so box, library/, and claimScope all widen to All Documents.
    const onMeetingDoc = new Y.Doc();
    await mountBox("mind-meeting", onMeetingDoc, null);
    await act(async () => {
      removeBtn()?.click();
    });
    expect(mindScopeOf(onMeetingDoc)).toEqual({ folderIds: [], tagIds: [], documentIds: [] });
    expect(chip()?.getAttribute("data-scope-kind")).toBe("all");
  });

  // protects=scope chip splits left-out suffix as non-shrinking and middle-truncates long Document names while keeping endings and full tooltips (#4392); fails_when=left-out suffix lacks non-shrinking span or Document name does not preserve its ending
  it("keeps left-out suffix non-shrinking and middle-splits long Document names in en and zh-CN", async () => {
    await setConversationFiles(true);
    const chip = () => host?.querySelector('[data-testid="note-ask-scope-chip"]');

    for (const language of ["en", "zh-CN"] as const) {
      seedStore({ language, withWall: true });
      await mountBox("mind-top", new Y.Doc(), null);
      expect(chip()?.querySelector(".note-ask-scope-name")?.textContent).toBe(
        language === "zh-CN" ? "全部文档" : "All Documents",
      );
      expect(chip()?.querySelector(".note-ask-scope-noun")?.textContent).toBe(
        language === "zh-CN" ? "文件夹" : "Folder ",
      );
      expect(chip()?.textContent).toBe(
        language === "zh-CN" ? "全部文档 · 已排除 1 个文件夹" : "All Documents · 1 Folder left out",
      );
      expect(chip()?.getAttribute("title")).toBe(
        language === "zh-CN" ? "全部文档 · 已排除 1 个文件夹" : "All Documents · 1 Folder left out",
      );
    }

    // Long Document name middle-splits while keeping ending; short Document and Folder do not middle-split.
    seedStore({ language: "en", withWall: false });
    useAppStore.setState((prev) => ({
      ...prev,
      documents: [
        ...prev.documents,
        {
          id: "doc-long-en",
          name: "Annual Maritime Operations and Port Expansion Report 2026.pdf",
          kind: "pdf" as const,
          status: "ready" as const,
          fileStatus: "ok" as const,
          folderId: null,
          linkedFolderId: null,
          meetingMindId: null,
          tags: [],
        } as unknown as (typeof prev.documents)[number],
        {
          id: "doc-long-zh",
          name: "2026年第一季度港口与航运运营综合评估报告终稿.pdf",
          kind: "pdf" as const,
          status: "ready" as const,
          fileStatus: "ok" as const,
          folderId: null,
          linkedFolderId: null,
          meetingMindId: null,
          tags: [],
        } as unknown as (typeof prev.documents)[number],
        {
          id: "doc-short",
          name: "Memo.pdf",
          kind: "pdf" as const,
          status: "ready" as const,
          fileStatus: "ok" as const,
          folderId: null,
          linkedFolderId: null,
          meetingMindId: null,
          tags: [],
        } as unknown as (typeof prev.documents)[number],
      ],
    }));

    const docLongEn = new Y.Doc();
    setMindScope(docLongEn, { folderIds: [], tagIds: [], documentIds: ["doc-long-en"] });
    await mountBox("mind-long-en", docLongEn, null);
    expect(chip()?.textContent).toBe(
      "Annual Maritime Operations and Port Expansion Report 2026.pdf",
    );
    expect(chip()?.querySelector(".note-ask-scope-tail")?.textContent).toContain("2026.pdf");

    const docLongZh = new Y.Doc();
    setMindScope(docLongZh, { folderIds: [], tagIds: [], documentIds: ["doc-long-zh"] });
    await mountBox("mind-long-zh", docLongZh, null);
    expect(chip()?.textContent).toBe("2026年第一季度港口与航运运营综合评估报告终稿.pdf");
    expect(chip()?.querySelector(".note-ask-scope-tail")?.textContent).toContain("终稿.pdf");

    const docShort = new Y.Doc();
    setMindScope(docShort, { folderIds: [], tagIds: [], documentIds: ["doc-short"] });
    await mountBox("mind-short", docShort, null);
    expect(chip()?.textContent).toBe("Memo.pdf");
    expect(chip()?.querySelector(".note-ask-scope-tail")).toBeNull();

    await mountBox("mind-a", new Y.Doc(), "folder-a");
    expect(chip()?.querySelector(".note-ask-scope-tail")).toBeNull();

    // Long Folder names also middle-split to preserve their ending (#4392).
    useAppStore.setState((prev) => ({
      ...prev,
      library: prev.library
        ? {
            ...prev.library,
            groups: [
              ...prev.library.groups,
              makeGroup("folder-long", "Maritime Logistics and Port Operations Review 2026"),
            ],
            assignments: [
              ...prev.library.assignments,
              makeAssignment("doc-long-en", "folder-long"),
            ],
          }
        : prev.library,
    }));
    await mountBox("mind-long-folder", new Y.Doc(), "folder-long");
    expect(chip()?.textContent).toBe("Maritime Logistics and Port Operations Review 2026");
    expect(chip()?.querySelector(".note-ask-scope-tail")?.textContent).toContain("2026");
  });

  // protects=the Note box row gives way in strict order (program to mark alone -> Note to 8-letter floor -> Folder/Document to 6-letter+ending floor -> model to first-word/6-letter floor -> Note icon alone) while keeping <=12-letter scope names and fixed words whole and preserving the Working-in exception (#4392, #4442); fails_when=a later step shrinks before an earlier step reaches its floor, a name drops below its floor, a <=12-letter Folder/Document name cuts, fixed scope words shrink, or Working-in loses its main-branch exception
  it("computes the strict six-step give-way order with readable character floors", async () => {
    const { computeNoteAskUnderFit } = await import(
      "../../src/renderer/src/components/noteAsk/noteAskUnderFit"
    );

    function mockRow(opts: {
      avail: number;
      noteText: string;
      noteWidth: number;
      scopeText?: string;
      scopeTail?: string;
      scopeNoun?: string;
      scopeNounWidth?: number;
      scopeWidth?: number;
      scopeNameWidth?: number;
      scopeFixed?: boolean;
      agentName: number;
      agentButton?: boolean;
      modelText: string;
      modelNameWidth: number;
      modelButton?: boolean;
      mode: number;
      working?: boolean;
    }) {
      const setRect = (el: HTMLElement, width: number, scrollWidth = width) => {
        Object.defineProperty(el, "getBoundingClientRect", {
          configurable: true,
          value: () => ({ width, height: 24, top: 0, bottom: 24, left: 0, right: width }),
        });
        Object.defineProperty(el, "clientWidth", { configurable: true, value: width });
        Object.defineProperty(el, "scrollWidth", { configurable: true, value: scrollWidth });
      };
      const row = document.createElement("div");
      row.className = "note-ask-under";
      setRect(row, opts.avail);
      const about = document.createElement("div");
      about.className = opts.working
        ? "note-ask-input-about note-ask-input-about--working"
        : "note-ask-input-about";
      const note = document.createElement(opts.working ? "button" : "span");
      note.dataset.testid = opts.working ? "note-ask-working-note" : "note-ask-note-chip";
      const noteText = document.createElement("span");
      noteText.className = "truncate";
      noteText.textContent = opts.noteText;
      setRect(noteText, opts.noteWidth - 39, opts.noteWidth - 39);
      note.appendChild(noteText);
      setRect(note, opts.noteWidth);
      about.appendChild(note);

      if (opts.scopeWidth !== undefined) {
        const scope = document.createElement("span");
        scope.dataset.testid = "note-ask-scope-chip";
        if (opts.scopeFixed) scope.setAttribute("data-scope-fixed", "");
        const scopeName = document.createElement("span");
        scopeName.className = "note-ask-scope-name";
        scopeName.textContent = opts.scopeText ?? "";
        const sName = opts.scopeNameWidth ?? opts.scopeWidth - 40;
        setRect(scopeName, sName, sName);
        scope.appendChild(scopeName);
        if (opts.scopeTail) {
          const tail = document.createElement("span");
          tail.className = "note-ask-scope-tail";
          tail.textContent = opts.scopeTail;
          setRect(tail, 60, 60);
          scope.appendChild(tail);
        }
        if (opts.scopeNoun) {
          const noun = document.createElement("span");
          noun.className = "note-ask-scope-noun";
          noun.textContent = opts.scopeNoun;
          const nw = opts.scopeNounWidth ?? 54;
          setRect(noun, nw, nw);
          scope.appendChild(noun);
        }
        setRect(scope, opts.scopeWidth);
        about.appendChild(scope);
      }
      row.appendChild(about);

      const agent = document.createElement(opts.agentButton ? "button" : "span");
      agent.className = "note-ask-agent";
      const mark = document.createElement("span");
      mark.className = "note-ask-agent-mark";
      setRect(mark, 14);
      const agentName = document.createElement("span");
      agentName.className = "note-ask-model-name";
      setRect(agentName, opts.agentName, opts.agentName);
      agent.append(mark, agentName);
      row.appendChild(agent);

      const model = document.createElement(opts.modelButton ? "button" : "span");
      model.dataset.testid = opts.modelButton ? "note-ask-model" : "note-ask-model-only";
      const modelName = document.createElement("span");
      modelName.className = "note-ask-model-name";
      modelName.textContent = opts.modelText;
      setRect(modelName, opts.modelNameWidth, opts.modelNameWidth);
      model.appendChild(modelName);
      row.appendChild(model);

      const mode = document.createElement("button");
      mode.dataset.testid = "note-ask-mode-choice";
      setRect(mode, opts.mode);
      row.appendChild(mode);
      return row;
    }

    // Long Note + long Folder + long single-word model ("gemini-4-neon"):
    // transitions strictly full -> agent-mark -> cut-note -> cut-scope -> cut-model -> note-icon.
    const longBase = {
      noteText: "Harbour quarterly summary",
      noteWidth: 210,
      scopeText: "Maritime Logistics and Port Operations R",
      scopeTail: "eview 2026",
      scopeWidth: 340,
      scopeNameWidth: 240,
      scopeFixed: false,
      agentName: 80,
      modelText: "gemini-4-neon",
      modelNameWidth: 104,
      mode: 88,
    };
    expect(computeNoteAskUnderFit(mockRow({ ...longBase, avail: 920 })).fit).toBe("full");
    expect(computeNoteAskUnderFit(mockRow({ ...longBase, avail: 780 })).fit).toBe("agent-mark");
    expect(computeNoteAskUnderFit(mockRow({ ...longBase, avail: 700 })).fit).toBe("cut-note");
    expect(computeNoteAskUnderFit(mockRow({ ...longBase, avail: 560 })).fit).toBe("cut-scope");
    expect(computeNoteAskUnderFit(mockRow({ ...longBase, avail: 440 })).fit).toBe("cut-model");
    const iconStep = computeNoteAskUnderFit(mockRow({ ...longBase, avail: 370 }));
    expect(iconStep.fit).toBe("note-icon");
    expect(iconStep.noteMinPx).toBeGreaterThan(39);
    expect(iconStep.scopeMinPx).toBeGreaterThan(100);
    expect(iconStep.modelMinPx).toBeGreaterThan(40);

    // 98-char Note title with no scope chip and Sonnet 5.5 (main's e2e/noteAsk.spec.ts:401):
    // Note cuts down to its floor first while Sonnet 5.5 stays whole at 1440 and 900.
    const longTitleNoScope = {
      noteText:
        "Harbour interviews: what the pilots, the deckhands and the commuters said about the 07:40 crossing",
      noteWidth: 610,
      agentName: 80,
      modelText: "Sonnet 5.5",
      modelNameWidth: 74,
      modelButton: true,
      mode: 88,
    };
    expect(computeNoteAskUnderFit(mockRow({ ...longTitleNoScope, avail: 656 })).fit).toBe(
      "cut-note",
    );
    expect(computeNoteAskUnderFit(mockRow({ ...longTitleNoScope, avail: 520 })).fit).toBe(
      "cut-note",
    );

    // Folder name <= 12 letters ("Project A", 9 chars) stays whole: skips cut-scope cleanly.
    const shortFolder = {
      noteText: "Quarterly Maritime Operations and Berth Allocation Review Notes",
      noteWidth: 420,
      scopeText: "Project A",
      scopeWidth: 104,
      scopeNameWidth: 64,
      scopeFixed: false,
      agentName: 80,
      modelText: "Sonnet 5.5",
      modelNameWidth: 74,
      mode: 88,
    };
    expect(computeNoteAskUnderFit(mockRow({ ...shortFolder, avail: 500 })).fit).toBe("cut-note");
    const shortFolderTight = computeNoteAskUnderFit(mockRow({ ...shortFolder, avail: 380 }));
    expect(shortFolderTight.fit).toBe("cut-model");
    expect(shortFolderTight.scopeMinPx).toBe(104);
    expect(computeNoteAskUnderFit(mockRow({ ...shortFolder, avail: 345 })).fit).toBe("note-icon");

    // Fixed scope ("All Documents · 1 Folder left out"): skips cut-scope, cuts note -> model -> note-icon.
    const fixedBase = {
      noteText: "Top level note",
      noteWidth: 132,
      scopeText: "All Documents · 1 Folder left out",
      scopeWidth: 257,
      scopeFixed: true,
      agentName: 80,
      modelText: "Sonnet 5.5",
      modelNameWidth: 74,
      mode: 88,
    };
    expect(computeNoteAskUnderFit(mockRow({ ...fixedBase, avail: 680 })).fit).toBe("full");
    expect(computeNoteAskUnderFit(mockRow({ ...fixedBase, avail: 600 })).fit).toBe("agent-mark");
    expect(computeNoteAskUnderFit(mockRow({ ...fixedBase, avail: 565 })).fit).toBe("cut-note");
    expect(computeNoteAskUnderFit(mockRow({ ...fixedBase, avail: 545 })).fit).toBe("cut-model");
    expect(computeNoteAskUnderFit(mockRow({ ...fixedBase, avail: 520 })).fit).toBe("note-icon");

    // zh-CN Note and Folder names compute floors in CJK character units, not ASCII pixels.
    const zhRow = computeNoteAskUnderFit(
      mockRow({
        avail: 535,
        noteText: "港口季度运营会议纪要与排班汇总",
        noteWidth: 235,
        scopeText: "海事物流与港口运营年",
        scopeTail: "度复盘报告",
        scopeWidth: 235,
        scopeNameWidth: 130,
        agentName: 80,
        modelText: "Sonnet 5.5",
        modelNameWidth: 74,
        mode: 62,
      }),
    );
    expect(zhRow.fit).toBe("cut-scope");
    // 8 CJK chars out of 15 + ellipsis is roughly 60% of the Note name width + 39px chrome.
    expect(zhRow.noteMinPx).toBeGreaterThan(130);
    // 6 CJK chars out of 10 + ellipsis + 105px chrome (icon, 5-char tail, ×).
    expect(zhRow.scopeMinPx).toBeGreaterThan(175);

    // Working-in chip stays on one row while its minimum fits, and splits to two rows when too narrow.
    expect(
      computeNoteAskUnderFit(
        mockRow({
          ...longTitleNoScope,
          noteText:
            "Working in “Harbour interviews: what the pilots, the deckhands and the commuters said”",
          avail: 420,
          working: true,
        }),
      ),
    ).toMatchObject({ rows: 1, fit: null });
    expect(
      computeNoteAskUnderFit(
        mockRow({
          ...longTitleNoScope,
          noteText: "Working in “Harbour crossings review 2025”",
          noteWidth: 260,
          avail: 240,
          mode: 132,
          agentButton: true,
          working: true,
        }),
      ),
    ).toMatchObject({ rows: 2, r1: "full" });

    // When the five floors do not fit with a scope chip (e.g. meeting Note at 900 px),
    // splits into two rows and restores full readable names on each row (no scope-start step).
    const meetingRow = mockRow({
      avail: 350,
      noteText: "Meeting 2026-12-16 06:09",
      noteWidth: 200,
      scopeText: "Transcript · Meeting 2026-",
      scopeTail: "12-16 06:09",
      scopeWidth: 310,
      scopeNameWidth: 160,
      agentName: 80,
      modelText: "Sonnet 5.5",
      modelNameWidth: 74,
      modelButton: true,
      mode: 92,
    });
    const meetingTwoRows = computeNoteAskUnderFit(meetingRow);
    expect(meetingTwoRows.rows).toBe(2);
    expect(meetingTwoRows.r1).toBe("cut-scope");
    expect(meetingTwoRows.r2).toBe("full");

    // Two-row Row 1 last step (scope-short): drops the left-out noun at 328 px (avail 278 px),
    // and stays stable on re-measure with zero oscillation.
    const leftOutRow = mockRow({
      avail: 278,
      noteText: "Top level note",
      noteWidth: 132,
      scopeText: "All Documents",
      scopeNoun: "Folders ",
      scopeNounWidth: 54,
      scopeWidth: 260,
      scopeFixed: true,
      agentName: 80,
      agentButton: true,
      modelText: "Sonnet 5.5",
      modelNameWidth: 74,
      modelButton: true,
      mode: 132,
    });
    const shortRes = computeNoteAskUnderFit(leftOutRow);
    expect(shortRes.rows).toBe(2);
    expect(shortRes.r1).toBe("scope-short");
    expect(shortRes.r2).toBe("agent-mark");
    leftOutRow.dataset.rows = "2";
    leftOutRow.dataset.fitR1 = "scope-short";
    const nounEl = leftOutRow.querySelector<HTMLElement>(".note-ask-scope-noun");
    const scopeEl = leftOutRow.querySelector<HTMLElement>('[data-testid="note-ask-scope-chip"]');
    if (nounEl && scopeEl) {
      Object.defineProperty(nounEl, "getBoundingClientRect", {
        configurable: true,
        value: () => ({ width: 0, height: 0, top: 0, bottom: 0, left: 0, right: 0 }),
      });
      Object.defineProperty(scopeEl, "getBoundingClientRect", {
        configurable: true,
        value: () => ({ width: 206, height: 24, top: 0, bottom: 24, left: 0, right: 206 }),
      });
    }
    expect(computeNoteAskUnderFit(leftOutRow)).toMatchObject({
      rows: 2,
      r1: "scope-short",
      r2: "agent-mark",
    });

    // Row 2 last step (model-arrow): only when 2 programs + longest mode still exceed row 2;
    // single model with no menu (note-ask-model-only) has no arrow and keeps its floor.
    const tightRow2Btn = computeNoteAskUnderFit(
      mockRow({
        avail: 230,
        noteText: "Top level note",
        noteWidth: 132,
        scopeText: "All Documents",
        scopeWidth: 128,
        scopeFixed: true,
        agentName: 80,
        agentButton: true,
        modelText: "LongNameModel 5.5",
        modelNameWidth: 130,
        modelButton: true,
        mode: 132,
      }),
    );
    expect(tightRow2Btn.rows).toBe(2);
    expect(tightRow2Btn.r2).toBe("model-arrow");

    const tightRow2Only = computeNoteAskUnderFit(
      mockRow({
        avail: 230,
        noteText: "Top level note",
        noteWidth: 132,
        scopeText: "All Documents",
        scopeWidth: 128,
        scopeFixed: true,
        agentName: 80,
        agentButton: true,
        modelText: "LongNameModel 5.5",
        modelNameWidth: 130,
        modelButton: false,
        mode: 132,
      }),
    );
    expect(tightRow2Only.rows).toBe(2);
    expect(tightRow2Only.r2).toBe("cut-model");

    // Exhaustive width sweep from 320 px to 900 px in steps of 1 px across EN and zh-CN with
    // realistic fractional pixel widths (subpixel text, chrome, noun, and mode widths): gives
    // exactly one answer per width (zero flips on re-measure and identical going down 900->320 vs
    // up 320->900 on a persistent row), nothing overflows, and at most 2 rows (#4392).
    const fractionalCases = [
      {
        name: "en-long-doc-fractional",
        noteText: "Harbour quarterly summary",
        noteChrome: 36.4,
        noteNameWidth: 168.3,
        scopeText: "Annual Maritime Operations and Port Expansion Re",
        scopeTail: "port 2026.pdf",
        scopeChrome: 129.6,
        scopeNameWidth: 240.3,
        scopeFixed: false,
        agentName: 82.4,
        modelText: "gemini-4-neon",
        modelNameWidth: 104.3,
        mode: 132.4,
      },
      {
        name: "en-two-left-out-fractional",
        noteText: "Top level note",
        noteChrome: 36.4,
        noteNameWidth: 95.8,
        scopeText: "All Documents",
        scopeNoun: "Folders ",
        scopeNounWidth: 53.3,
        scopeWidth: 259.6,
        scopeFixed: true,
        agentName: 82.4,
        modelText: "Sonnet 5.5",
        modelNameWidth: 74.3,
        mode: 132.4,
      },
      {
        name: "zh-two-left-out-fractional",
        noteText: "顶层工作笔记标题",
        noteChrome: 36.4,
        noteNameWidth: 115.7,
        scopeText: "全部文档",
        scopeNoun: "文件夹",
        scopeNounWidth: 41.3,
        scopeWidth: 233.6,
        scopeFixed: true,
        agentName: 82.4,
        modelText: "Sonnet 5.5",
        modelNameWidth: 74.3,
        mode: 113.6,
      },
      {
        name: "zh-long-doc-fractional",
        noteText: "港口季度运营会议纪要与排班汇总",
        noteChrome: 36.4,
        noteNameWidth: 203.3,
        scopeText: "2026年第一季度港口与航运运营综合评估",
        scopeTail: "报告终稿.pdf",
        scopeChrome: 129.4,
        scopeNameWidth: 210.3,
        scopeFixed: false,
        agentName: 82.4,
        modelText: "gemini-4-neon",
        modelNameWidth: 104.3,
        mode: 113.6,
      },
    ];

    const setElRect = (el: HTMLElement, width: number, scrollWidth = Math.round(width)) => {
      Object.defineProperty(el, "getBoundingClientRect", {
        configurable: true,
        value: () => ({ width, height: 24, top: 0, bottom: 24, left: 0, right: width }),
      });
      Object.defineProperty(el, "clientWidth", { configurable: true, value: Math.round(width) });
      Object.defineProperty(el, "scrollWidth", { configurable: true, value: scrollWidth });
    };

    for (const fc of fractionalCases) {
      for (const agentButton of [false, true]) {
        const noteFull = fc.noteChrome + fc.noteNameWidth;
        const scopeFull = fc.scopeWidth ?? (fc.scopeChrome ?? 0) + (fc.scopeNameWidth ?? 0);
        const row = mockRow({
          avail: 900 - 50.4,
          noteText: fc.noteText,
          noteWidth: noteFull,
          scopeText: fc.scopeText,
          scopeTail: fc.scopeTail,
          scopeNoun: fc.scopeNoun,
          scopeNounWidth: fc.scopeNounWidth,
          scopeWidth: scopeFull,
          scopeNameWidth: fc.scopeNameWidth,
          scopeFixed: fc.scopeFixed,
          agentName: fc.agentName,
          agentButton,
          modelText: fc.modelText,
          modelNameWidth: fc.modelNameWidth,
          modelButton: true,
          mode: fc.mode,
        });
        const noteEl = row.querySelector<HTMLElement>('[data-testid="note-ask-note-chip"]');
        const noteTextEl = noteEl?.querySelector<HTMLElement>(".truncate") ?? null;
        const scopeEl = row.querySelector<HTMLElement>('[data-testid="note-ask-scope-chip"]');
        const scopeNameEl = scopeEl?.querySelector<HTMLElement>(".note-ask-scope-name") ?? null;
        const nounEl = scopeEl?.querySelector<HTMLElement>(".note-ask-scope-noun") ?? null;

        const applySimulatedLayout = (
          res: ReturnType<typeof computeNoteAskUnderFit>,
          availFloat: number,
        ) => {
          if (res.rows === 2) row.dataset.rows = "2";
          else delete row.dataset.rows;
          if (res.fit) row.dataset.fit = res.fit;
          else delete row.dataset.fit;
          if (res.trim) row.dataset.fitTrim = res.trim;
          else delete row.dataset.fitTrim;
          if (res.r1) row.dataset.fitR1 = res.r1;
          else delete row.dataset.fitR1;
          if (res.r1Trim) row.dataset.fitR1Trim = res.r1Trim;
          else delete row.dataset.fitR1Trim;
          if (res.r2) row.dataset.fitR2 = res.r2;
          else delete row.dataset.fitR2;
          setElRect(row, availFloat);

          const inIcon =
            res.fit === "note-icon" ||
            res.fit === "model-arrow" ||
            res.r1 === "note-icon" ||
            res.r1 === "scope-short";
          const noteShrunk = res.fit === "cut-note" || res.r1 === "cut-note";
          if (noteEl && noteTextEl) {
            if (inIcon) {
              setElRect(noteEl, 24);
              setElRect(noteTextEl, 0, Math.ceil(fc.noteNameWidth));
            } else if (noteShrunk) {
              const shrunkName = Math.max(40, fc.noteNameWidth - 39.6);
              setElRect(noteEl, fc.noteChrome + shrunkName);
              setElRect(noteTextEl, shrunkName, Math.ceil(fc.noteNameWidth));
            } else {
              setElRect(noteEl, noteFull);
              setElRect(noteTextEl, fc.noteNameWidth, Math.round(fc.noteNameWidth));
            }
          }

          if (scopeEl) {
            if (fc.scopeFixed && nounEl && fc.scopeNounWidth !== undefined) {
              if (res.r1 === "scope-short") {
                setElRect(nounEl, 0, 0);
                setElRect(scopeEl, scopeFull - fc.scopeNounWidth);
              } else {
                setElRect(nounEl, fc.scopeNounWidth);
                setElRect(scopeEl, scopeFull);
              }
            } else if (
              scopeNameEl &&
              fc.scopeNameWidth !== undefined &&
              fc.scopeChrome !== undefined
            ) {
              const scopeShrunk =
                res.fit === "cut-scope" ||
                res.fit === "cut-model" ||
                (res.fit === "note-icon" && (res.trim === "scope" || res.trim === "model")) ||
                res.r1 === "cut-scope" ||
                (res.r1 === "note-icon" && res.r1Trim === "scope");
              if (scopeShrunk) {
                const shrunkName = Math.max(40, fc.scopeNameWidth - 49.5);
                setElRect(scopeEl, fc.scopeChrome + shrunkName);
                setElRect(scopeNameEl, shrunkName, Math.ceil(fc.scopeNameWidth));
              } else {
                setElRect(scopeEl, scopeFull);
                setElRect(scopeNameEl, fc.scopeNameWidth, Math.round(fc.scopeNameWidth));
              }
            }
          }
        };

        const downByWidth = new Map<number, ReturnType<typeof computeNoteAskUnderFit>>();
        for (let colWidth = 900; colWidth >= 320; colWidth -= 1) {
          const availFloat = colWidth - 50.4;
          setElRect(row, availFloat);
          const first = computeNoteAskUnderFit(row);
          applySimulatedLayout(first, availFloat);
          const second = computeNoteAskUnderFit(row);
          expect(second, `${fc.name} prog=${agentButton ? 2 : 1} down col=${colWidth}`).toEqual(
            first,
          );
          downByWidth.set(colWidth, first);
        }
        for (let colWidth = 320; colWidth <= 900; colWidth += 1) {
          const availFloat = colWidth - 50.4;
          setElRect(row, availFloat);
          const up = computeNoteAskUnderFit(row);
          applySimulatedLayout(up, availFloat);
          const upAgain = computeNoteAskUnderFit(row);
          expect(
            upAgain,
            `${fc.name} prog=${agentButton ? 2 : 1} up-settle col=${colWidth}`,
          ).toEqual(up);
          expect(up, `${fc.name} prog=${agentButton ? 2 : 1} up==down col=${colWidth}`).toEqual(
            downByWidth.get(colWidth),
          );
        }
      }
    }

    // Exhaustive width sweep from 328 px to 760 px in steps of 8 px across EN and zh-CN,
    // no scope / All Documents / 2 Folders left out / long Document / meeting Note,
    // 1 and 2 programs, shortest and longest mode: nothing overflows, nothing below floor,
    // at most 2 rows, no scope always stays on 1 row, and zero oscillation at every width.
    const sweepCases = [
      {
        name: "en-no-scope",
        noteText: "Harbour crossings review 2025",
        noteWidth: 225,
        agentName: 82,
        modelText: "Sonnet 5.5",
        modelNameWidth: 74,
        modes: [92, 132],
      },
      {
        name: "en-all-docs",
        noteText: "Top level note",
        noteWidth: 132,
        scopeText: "All Documents",
        scopeWidth: 128,
        scopeFixed: true,
        agentName: 82,
        modelText: "Sonnet 5.5",
        modelNameWidth: 74,
        modes: [92, 132],
      },
      {
        name: "en-two-left-out",
        noteText: "Top level note",
        noteWidth: 132,
        scopeText: "All Documents",
        scopeNoun: "Folders ",
        scopeNounWidth: 54,
        scopeWidth: 260,
        scopeFixed: true,
        agentName: 82,
        modelText: "Sonnet 5.5",
        modelNameWidth: 74,
        modes: [92, 132],
      },
      {
        name: "en-long-doc",
        noteText: "Harbour quarterly summary",
        noteWidth: 205,
        scopeText: "Annual Maritime Operations and Port Expansion Re",
        scopeTail: "port 2026.pdf",
        scopeWidth: 370,
        scopeNameWidth: 240,
        scopeFixed: false,
        agentName: 82,
        modelText: "gemini-4-neon",
        modelNameWidth: 104,
        modes: [92, 132],
      },
      {
        name: "en-meeting",
        noteText: "Meeting 2026-12-16 06:09",
        noteWidth: 196,
        scopeText: "Transcript · Meeting 2026-",
        scopeTail: "12-16 06:09",
        scopeWidth: 300,
        scopeNameWidth: 155,
        scopeFixed: false,
        agentName: 82,
        modelText: "Sonnet 5.5",
        modelNameWidth: 74,
        modes: [92, 132],
      },
      {
        name: "zh-no-scope",
        noteText: "港口季度运营会议纪要与排班汇总",
        noteWidth: 240,
        agentName: 82,
        modelText: "Sonnet 5.5",
        modelNameWidth: 74,
        modes: [72, 114],
      },
      {
        name: "zh-all-docs",
        noteText: "顶层工作笔记标题",
        noteWidth: 152,
        scopeText: "全部文档",
        scopeWidth: 94,
        scopeFixed: true,
        agentName: 82,
        modelText: "Sonnet 5.5",
        modelNameWidth: 74,
        modes: [72, 114],
      },
      {
        name: "zh-two-left-out",
        noteText: "顶层工作笔记标题",
        noteWidth: 152,
        scopeText: "全部文档",
        scopeNoun: "文件夹",
        scopeNounWidth: 42,
        scopeWidth: 234,
        scopeFixed: true,
        agentName: 82,
        modelText: "Sonnet 5.5",
        modelNameWidth: 74,
        modes: [72, 114],
      },
      {
        name: "zh-long-doc",
        noteText: "港口季度运营会议纪要与排班汇总",
        noteWidth: 240,
        scopeText: "2026年第一季度港口与航运运营综合评估",
        scopeTail: "报告终稿.pdf",
        scopeWidth: 340,
        scopeNameWidth: 210,
        scopeFixed: false,
        agentName: 82,
        modelText: "gemini-4-neon",
        modelNameWidth: 104,
        modes: [72, 114],
      },
    ];

    for (const sc of sweepCases) {
      const hasScope = sc.scopeWidth !== undefined;
      for (const agentButton of [false, true]) {
        for (const mode of sc.modes) {
          for (let colWidth = 328; colWidth <= 760; colWidth += 8) {
            const avail = colWidth - 50; // 24 column pad + 2 border + 24 under pad
            const row = mockRow({
              avail,
              noteText: sc.noteText,
              noteWidth: sc.noteWidth,
              scopeText: sc.scopeText,
              scopeTail: sc.scopeTail,
              scopeNoun: sc.scopeNoun,
              scopeNounWidth: sc.scopeNounWidth,
              scopeWidth: sc.scopeWidth,
              scopeNameWidth: sc.scopeNameWidth,
              scopeFixed: sc.scopeFixed,
              agentName: sc.agentName,
              agentButton,
              modelText: sc.modelText,
              modelNameWidth: sc.modelNameWidth,
              modelButton: true,
              mode,
            });
            const res = computeNoteAskUnderFit(row);
            const tag = `${sc.name} prog=${agentButton ? 2 : 1} mode=${mode} col=${colWidth}`;
            expect(res.rows <= 2, `${tag} at most 2 rows`).toBe(true);
            if (!hasScope) expect(res.rows, `${tag} no scope stays 1 row`).toBe(1);

            const agentMark = 14 + (agentButton ? 14 : 0);
            const agentFull = 14 + 2 + sc.agentName + 2 + 12;
            const modelFull = sc.modelNameWidth + 14;
            const modelArrow = 12;
            const modelMin = res.modelMinPx ?? modelFull;
            const noteMin = res.noteMinPx ?? sc.noteWidth;
            const scopeFull = sc.scopeWidth ?? 0;
            const scopeMin = res.scopeMinPx ?? scopeFull;
            const scopeShort = sc.scopeNounWidth ? scopeFull - sc.scopeNounWidth : scopeFull;

            if (res.rows === 1) {
              const gaps = 3 * 4 + (hasScope ? 6 : 0);
              const noteW =
                res.fit === "note-icon" || res.fit === "model-arrow"
                  ? 24
                  : res.fit === "cut-note" || res.fit === "cut-scope" || res.fit === "cut-model"
                    ? noteMin
                    : sc.noteWidth;
              const scopeW =
                res.fit === "cut-scope" ||
                res.fit === "cut-model" ||
                (res.fit === "note-icon" && (res.trim === "scope" || res.trim === "model"))
                  ? scopeMin
                  : scopeFull;
              const agentW = res.fit === "full" ? agentFull : agentMark;
              const modelW =
                res.fit === "model-arrow"
                  ? modelArrow
                  : res.fit === "cut-model" || (res.fit === "note-icon" && res.trim === "model")
                    ? modelMin
                    : modelFull;
              expect(
                noteW + scopeW + agentW + modelW + gaps + mode,
                `${tag} fits 1 row`,
              ).toBeLessThanOrEqual(avail);
            } else {
              const r1NoteW =
                res.r1 === "note-icon" || res.r1 === "scope-short"
                  ? 24
                  : res.r1 === "cut-note" || res.r1 === "cut-scope"
                    ? noteMin
                    : sc.noteWidth;
              const r1ScopeW =
                res.r1 === "scope-short"
                  ? scopeShort
                  : res.r1 === "cut-scope" || (res.r1 === "note-icon" && res.r1Trim === "scope")
                    ? scopeMin
                    : scopeFull;
              expect(r1NoteW + r1ScopeW + 6, `${tag} fits row 1`).toBeLessThanOrEqual(avail);
              const r2AgentW = res.r2 === "full" ? agentFull : agentMark;
              const r2ModelW =
                res.r2 === "model-arrow"
                  ? modelArrow
                  : res.r2 === "cut-model"
                    ? modelMin
                    : modelFull;
              expect(r2AgentW + r2ModelW + 8 + mode, `${tag} fits row 2`).toBeLessThanOrEqual(
                avail,
              );
            }

            // Re-evaluating with the chosen dataset applied must never flip rows or steps.
            if (res.rows === 2) row.dataset.rows = "2";
            if (res.fit) row.dataset.fit = res.fit;
            if (res.r1) row.dataset.fitR1 = res.r1;
            if (res.r2) row.dataset.fitR2 = res.r2;
            if (res.r1 === "scope-short") {
              const nEl = row.querySelector<HTMLElement>(".note-ask-scope-noun");
              const sEl = row.querySelector<HTMLElement>('[data-testid="note-ask-scope-chip"]');
              if (nEl && sEl) {
                Object.defineProperty(nEl, "getBoundingClientRect", {
                  configurable: true,
                  value: () => ({ width: 0, height: 0, top: 0, bottom: 0, left: 0, right: 0 }),
                });
                Object.defineProperty(sEl, "getBoundingClientRect", {
                  configurable: true,
                  value: () => ({
                    width: scopeShort,
                    height: 24,
                    top: 0,
                    bottom: 24,
                    left: 0,
                    right: scopeShort,
                  }),
                });
              }
            }
            const again = computeNoteAskUnderFit(row);
            expect(again, `${tag} stable on re-measure`).toEqual(res);
          }
        }
      }
    }
  });

  // protects=a single Folder or Document whose middle-cut boundary falls on a space ("Harbour Standup") keeps that space visible inside the inline-flex chip instead of collapsing it to "HarbourStandup"; fails_when=.note-ask-scope-name uses white-space: nowrap
  it("preserves a trailing space at the middle-cut boundary in NoteScopeChip and styles.css", async () => {
    expect(splitDocumentMiddle("Harbour Standup")).toEqual({
      head: "Harbour ",
      tail: "Standup",
    });

    await setConversationFiles(true);
    const folder = makeGroup("g-space", "Harbour Standup");
    const doc = makeDoc("d-space", "Notes");
    const mind = makeMind("m-space", "Space Note", folder.id);
    useAppStore.setState({
      documents: [doc],
      minds: [mind],
      folders: [],
      linkedFolders: [],
      tags: [],
      library: {
        groups: [folder],
        deletedGroups: [],
        assignments: [makeAssignment(doc.id, folder.id)],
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
    const ydoc = new Y.Doc();
    await mountBox(mind.id, ydoc, folder.id);
    const nameEl = host?.querySelector(".note-ask-scope-name");
    const tailEl = host?.querySelector(".note-ask-scope-tail");
    expect(nameEl?.textContent).toBe("Harbour ");
    expect(tailEl?.textContent).toBe("Standup");

    const css = readFileSync(resolve(process.cwd(), "src/renderer/src/styles.css"), "utf8");
    const rule = css.match(/\.note-ask-scope-name\s*\{([^}]*)\}/);
    expect(rule?.[1]).toMatch(/white-space:\s*pre\b/);
    expect(rule?.[1]).not.toMatch(/white-space:\s*nowrap\b/);
  });

  // protects=a chosen Document no check can search is counted on the chip (#4292): "· N deleted" only while every missing one is deleted, otherwise "· N not read" for all, the title naming them; fails_when=a blank, unreadable or walled Document reads as searched
  for (const language of ["en", "zh-CN"] as const) {
    it(`counts chosen Documents a check can't search as not read in ${language} (#4292)`, async () => {
      await setConversationFiles(false);
      seedStore({ language, withWall: true });
      const blank = makeDoc("doc-blank", "Blank.txt", { status: "no-text" });
      useAppStore.setState((prev) => ({ documents: [...prev.documents, blank] }));
      const chip = async (documentIds: string[]) => {
        const ydoc = new Y.Doc();
        setMindScope(ydoc, { folderIds: [], tagIds: [], documentIds });
        await mountBox("mind-top", ydoc, null);
        const el = host?.querySelector('[data-testid="note-ask-scope-chip"]');
        return { label: el?.textContent ?? "", title: el?.getAttribute("title") ?? "" };
      };
      const zh = language === "zh-CN";
      expect((await chip(["doc-a", "doc-gone"])).label).toMatch(
        zh ? /· 1 项已删除$/ : /· 1 deleted$/,
      );
      const mixed = await chip(["doc-a", "doc-blank", "doc-wall", "doc-gone"]);
      expect(mixed.label).toMatch(zh ? /· 3 个未读$/ : /· 3 not read$/);
      expect(mixed.title).toContain(
        zh
          ? "未读取：“Blank.txt”、“WallBrief.txt”、“已删除的文档”"
          : "Not read: “Blank.txt”, “WallBrief.txt”, “Deleted Document”",
      );
      expect((await chip(["doc-blank", "doc-gone"])).label).toBe(zh ? "2 个未读" : "2 not read");
      expect((await chip(["doc-a", "doc-b"])).label).not.toMatch(/not read|未读/);
      const inWall = new Y.Doc();
      setMindScope(inWall, { folderIds: [], tagIds: [], documentIds: ["doc-wall", "doc-a"] });
      await mountBox("mind-wall", inWall, "folder-wall");
      const walledChip = host?.querySelector('[data-testid="note-ask-scope-chip"]');
      expect(walledChip?.textContent).toMatch(zh ? /· 1 个未读$/ : /· 1 not read$/);
    });
  }

  // protects=a landed check's card names the chosen Documents it couldn't search, in one line, and says nothing when it searched them all (#4292); fails_when=the line reads the User's choice instead of what was searched
  it("names on a check's card the chosen Documents it couldn't search (#4292)", async () => {
    seedStore({ language: "en", withWall: false });
    const { useNotReadLine } = await import("../../src/renderer/src/scopeDocuments");
    const chosen = { folderIds: [], tagIds: [], documentIds: ["doc-a", "doc-b", "doc-gone"] };
    const lineFor = async (searched: string[] | null) => {
      let line: string | null = "unset";
      function Probe() {
        line = useNotReadLine({
          folderId: null,
          widened: false,
          chosen,
          ...(searched && { searched: { ...chosen, documentIds: searched } }),
        });
        return null;
      }
      await mountBoxWith(createElement(Probe));
      return line;
    };
    expect(await lineFor(null)).toBeNull();
    expect(await lineFor(["doc-a", "doc-gone"])).toBe("“BetaSpec.txt” wasn’t read");
    expect(await lineFor(["doc-a"])).toBe("“BetaSpec.txt” and 1 more weren’t read");
  });

  // protects=with no Search scope of its own, a Note checked on an AI that reaches fewer than every Document says so on the Checks card before and after, and a finished check's words come from what it searched, not from what the AI may read now (#4292); fails_when=the card reads "against your 1 Document" or "against all Documents" for that AI, or its finished words change when the AI's reach widens or narrows after the check
  for (const language of ["en", "zh-CN"] as const) {
    it(`says on the Checks card which Documents the AI can read in ${language} (#4292)`, async () => {
      seedStore({ language, withWall: false });
      const { CheckCardHead } = await import("../../src/renderer/src/editor/CheckCardHead");
      const zh = language === "zh-CN";
      const line = async (stage: Record<string, unknown>, checkedBy: string | null = null) => {
        await mountBoxWith(
          createElement(CheckCardHead, {
            stage: stage as never,
            doc: new Y.Doc(),
            mindId: "mind-top",
            checkedBy,
            onNext: () => undefined,
          }),
        );
        await act(async () => {
          await new Promise((resolve) => setTimeout(resolve, 0));
        });
        return host?.querySelector('[data-testid="check-card-line"]')?.textContent ?? "";
      };
      const before = { kind: "not-checked", sentences: 1, inRow: false };
      const clean = { kind: "clean", at: null, sentences: 1 };
      checkReach = { agent: "Claude Code", documents: 1 };
      expect(await line(before)).toContain(
        zh ? "对照 Claude Code 可读取的 1 个文档" : "against the 1 Document Claude Code can read",
      );
      const withinReach = zh
        ? "已对照 Claude Code 可读取的文档核对 1 句。"
        : "1 sentence checked against the Documents Claude Code could read.";
      const acrossAll = zh
        ? "已对照全部文档核对 1 句。"
        : "1 sentence checked against all Documents.";
      expect(await line(clean, "Claude Code")).toContain(withinReach);
      // A finished check says what it searched, whatever the AI may read now.
      checkReach = null;
      expect(await line(clean, "Claude Code")).toContain(withinReach);
      checkReach = { agent: "Claude Code", documents: 1 };
      expect(await line(clean, null)).toContain(acrossAll);
      checkReach = { agent: "Claude Code", documents: 2 };
      expect(await line(before)).toContain(
        zh ? "对照 Claude Code 可读取的 2 个文档" : "against the 2 Documents Claude Code can read",
      );
      checkReach = null;
      expect(await line(before)).toContain(zh ? "对照全部 3 个文档" : "against all 3 Documents");
      expect(await line(clean)).toContain(acrossAll);
    });
  }

  // protects=the Checks card's finished words name the AI whose reach bounded a landed check of a Note with no Search scope, and every Document otherwise (#4292); fails_when=a check that searched every Document, or one bounded by a Search scope, is told as within an AI's reach
  it("names the AI whose reach bounded a Note's landed checks (#4292)", async () => {
    const { checkedWithinReach } = await import("../../src/renderer/src/editor/CheckCardHead");
    const searched = { folderIds: [], tagIds: [], documentIds: ["doc-a"] };
    const claim = (scope: Record<string, unknown>, agent: string | null = "Claude Code") =>
      ({ check: { scope: { folderId: null, widened: false, ...scope }, agent } }) as never;
    expect(checkedWithinReach([claim({}), claim({ searched })])).toBe("Claude Code");
    expect(checkedWithinReach([claim({})])).toBeNull();
    expect(checkedWithinReach([claim({ searched, chosen: searched })])).toBeNull();
    expect(checkedWithinReach([claim({ searched, folderId: "folder-a" })])).toBeNull();
  });

  // protects=useNoteAskUnderFit disconnects both ResizeObserver and MutationObserver when NoteAskInput unmounts; fails_when=unmount cleanup skips disconnecting either observer
  it("disconnects ResizeObserver and MutationObserver when NoteAskInput unmounts", async () => {
    const origRO = globalThis.ResizeObserver;
    const origMO = globalThis.MutationObserver;
    const roObserved: Element[] = [];
    let roDisconnected = 0;
    const moObserved: Node[] = [];
    let moDisconnected = 0;

    class SpyResizeObserver {
      observe(target: Element) {
        roObserved.push(target);
      }
      unobserve() {}
      disconnect() {
        roDisconnected += 1;
      }
    }
    class SpyMutationObserver {
      observe(target: Node) {
        moObserved.push(target);
      }
      disconnect() {
        moDisconnected += 1;
      }
      takeRecords() {
        return [];
      }
    }

    Object.defineProperty(globalThis, "ResizeObserver", {
      value: SpyResizeObserver,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, "MutationObserver", {
      value: SpyMutationObserver,
      configurable: true,
      writable: true,
    });

    try {
      await setConversationFiles(true);
      const folder = makeGroup("g-obs", "Project A");
      const doc = makeDoc("d-obs", "Alpha");
      const mind = makeMind("m-obs", "Obs Note", folder.id);
      useAppStore.setState({
        documents: [doc],
        minds: [mind],
        folders: [],
        linkedFolders: [],
        tags: [],
        library: {
          groups: [folder],
          deletedGroups: [],
          assignments: [makeAssignment(doc.id, folder.id)],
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
      const ydoc = new Y.Doc();
      await mountBox(mind.id, ydoc, folder.id);
      const under = host?.querySelector('[data-testid="note-ask-under"]');
      expect(under).not.toBeNull();
      expect(roObserved).toContain(under);
      expect(moObserved).toContain(under);
      expect(roDisconnected).toBe(0);
      expect(moDisconnected).toBe(0);

      await act(async () => {
        root?.unmount();
      });
      root = null;

      expect(roDisconnected).toBeGreaterThanOrEqual(1);
      expect(moDisconnected).toBeGreaterThanOrEqual(1);
    } finally {
      Object.defineProperty(globalThis, "ResizeObserver", {
        value: origRO,
        configurable: true,
        writable: true,
      });
      Object.defineProperty(globalThis, "MutationObserver", {
        value: origMO,
        configurable: true,
        writable: true,
      });
    }
  });

  // protects=every control with a remembered width in .note-ask-under (flex scope, fixed scope, walled scope ×, note chip, quote chip, agent, model, mode, working chip) measures from fixed parts or skips caching while capped/starved so changing it at its narrowest and widening never leaves a wrong cached width (#4392); fails_when=measureScope, measureNote, measureAgent, measureModel, measureMode, or measureWorking remembers a capped/starved width or ignores walled/× changes
  it("never remembers a capped or starved width when any part changes at its narrowest then widens (#4392)", async () => {
    const { computeNoteAskUnderFit } = await import(
      "../../src/renderer/src/components/noteAsk/noteAskUnderFit"
    );
    const setRect = (el: HTMLElement, width: number, scrollWidth = width) => {
      Object.defineProperty(el, "getBoundingClientRect", {
        configurable: true,
        value: () => ({ width, height: 24, top: 0, bottom: 24, left: 0, right: width }),
      });
      Object.defineProperty(el, "clientWidth", { configurable: true, value: width });
      Object.defineProperty(el, "scrollWidth", { configurable: true, value: scrollWidth });
    };
    const applyState = (row: HTMLElement, res: ReturnType<typeof computeNoteAskUnderFit>) => {
      if (res.rows === 2) row.dataset.rows = "2";
      else delete row.dataset.rows;
      if (res.fit) row.dataset.fit = res.fit;
      else delete row.dataset.fit;
      if (res.trim) row.dataset.fitTrim = res.trim;
      else delete row.dataset.fitTrim;
      if (res.r1) row.dataset.fitR1 = res.r1;
      else delete row.dataset.fitR1;
      if (res.r1Trim) row.dataset.fitR1Trim = res.r1Trim;
      else delete row.dataset.fitR1Trim;
      if (res.r2) row.dataset.fitR2 = res.r2;
      else delete row.dataset.fitR2;
    };
    const makeBaseRow = (avail: number, opts?: { working?: boolean; quote?: boolean }) => {
      const row = document.createElement("div");
      row.className = "note-ask-under";
      setRect(row, avail);
      const about = document.createElement("div");
      about.className = opts?.working
        ? "note-ask-input-about note-ask-input-about--working"
        : "note-ask-input-about";

      let note: HTMLElement;
      let noteName: HTMLElement;
      let quoteText: HTMLElement | null = null;
      if (opts?.working) {
        note = document.createElement("button");
        note.dataset.testid = "note-ask-working-note";
        noteName = document.createElement("span");
        noteName.className = "truncate";
        noteName.textContent = "Working in “Q1”";
        setRect(noteName, 90, 90);
        note.appendChild(noteName);
        setRect(note, 130);
      } else if (opts?.quote) {
        note = document.createElement("span");
        note.dataset.testid = "note-ask-quote";
        noteName = document.createElement("span");
        noteName.className = "note-ask-chip-name";
        noteName.textContent = "Harbour note";
        setRect(noteName, 80, 80);
        quoteText = document.createElement("span");
        quoteText.className = "note-ask-chip-quote";
        quoteText.textContent = "“Short quote”";
        setRect(quoteText, 90, 90);
        note.append(noteName, quoteText);
        setRect(note, 210);
      } else {
        note = document.createElement("span");
        note.dataset.testid = "note-ask-note-chip";
        noteName = document.createElement("span");
        noteName.className = "truncate";
        noteName.textContent = "Harbour quarterly summary";
        setRect(noteName, 171, 171);
        note.appendChild(noteName);
        setRect(note, 210);
      }
      about.appendChild(note);

      let scope: HTMLElement | null = null;
      let scopeName: HTMLElement | null = null;
      if (!opts?.working) {
        scope = document.createElement("span");
        scope.dataset.testid = "note-ask-scope-chip";
        scopeName = document.createElement("span");
        scopeName.className = "note-ask-scope-name";
        scopeName.textContent = "Q3 plans";
        setRect(scopeName, 50, 50);
        scope.appendChild(scopeName);
        setRect(scope, 107);
        about.appendChild(scope);
      }
      row.appendChild(about);

      const agent = document.createElement("button");
      agent.className = "note-ask-agent";
      const mark = document.createElement("span");
      mark.className = "note-ask-agent-mark";
      setRect(mark, 14);
      const agentName = document.createElement("span");
      agentName.className = "note-ask-model-name";
      agentName.textContent = "Claude Code";
      setRect(agentName, 80, 80);
      agent.append(mark, agentName);
      row.appendChild(agent);

      const model = document.createElement("button");
      model.dataset.testid = "note-ask-model";
      const modelName = document.createElement("span");
      modelName.className = "note-ask-model-name";
      modelName.textContent = "gemini-4-neon";
      setRect(modelName, 104, 104);
      model.appendChild(modelName);
      row.appendChild(model);

      const mode = document.createElement("button");
      mode.dataset.testid = "note-ask-mode-choice";
      mode.dataset.mode = "auto";
      mode.textContent = "Acts";
      setRect(mode, 88);
      row.appendChild(mode);
      return {
        row,
        note,
        noteName,
        quoteText,
        scope,
        scopeName,
        agent,
        agentName,
        model,
        modelName,
        mode,
      };
    };

    const tableCases: { name: string; run: () => void }[] = [
      {
        // Exact reviewer probe: short Folder "Q3 plans" settled in cut-model (capped at 107),
        // swapped on the same span to long Document + tail while capped (name rect 0), then widened.
        name: "scope-flex-capped-probe",
        run: () => {
          const { row, scope, scopeName } = makeBaseRow(420);
          if (!scope || !scopeName) throw new Error("scope missing");
          const initial = computeNoteAskUnderFit(row);
          applyState(row, initial);
          expect(initial.fit).toBe("cut-model");
          expect(initial.scopeMinPx).toBe(107);

          // Swap to long Document while button is still capped at 107 and name gets 0 px.
          scopeName.textContent = "Maritime Logistics and Port Operations R";
          setRect(scopeName, 0, 240);
          const tail = document.createElement("span");
          tail.className = "note-ask-scope-tail";
          tail.textContent = "eview 2026";
          setRect(tail, 60, 60);
          scope.appendChild(tail);
          setRect(scope, 107);
          const whileCapped = computeNoteAskUnderFit(row);
          applyState(row, whileCapped);
          expect(whileCapped.scopeMinPx).toBe(159);

          // Widen to 882 px where natural parts need 887 px (210 + 357 + 110 + 118 + 88 + 18 = 901;
          // check exact boundary: full = 210 + 357 + 110 + 118 + 18 + 88 = 901, agent-mark saves 80).
          setRect(scopeName, 240, 240);
          setRect(scope, 357);
          setRect(row, 882);
          const widened = computeNoteAskUnderFit(row);
          expect(widened.rows).toBe(1);
          expect(widened.fit).toBe("agent-mark");
          expect(widened.scopeMinPx).toBe(159);
        },
      },
      {
        // Styled CSS box parts (padding, gap, icon, tail, ×) measure independently of capped rect,
        // and toggling walled + × without changing text invalidates and updates the width.
        name: "scope-css-fixed-parts-and-walled-toggle",
        run: () => {
          const origGetComputedStyle = globalThis.getComputedStyle;
          Object.defineProperty(globalThis, "getComputedStyle", {
            configurable: true,
            writable: true,
            value: (el: Element) => (el as HTMLElement).style,
          });
          try {
            const { row, scope, scopeName } = makeBaseRow(420);
            if (!scope || !scopeName) throw new Error("scope missing");
            scope.innerHTML = "";
            scope.style.paddingLeft = "9px";
            scope.style.paddingRight = "4px";
            scope.style.columnGap = "5px";
            const icon = document.createElement("span");
            icon.className = "note-ask-chip-icon";
            setRect(icon, 14);
            const wrapper = document.createElement("span");
            wrapper.className = "note-ask-scope-text";
            scopeName.textContent = "Maritime Logistics and Port Operations R";
            setRect(scopeName, 0, 240);
            const tail = document.createElement("span");
            tail.className = "note-ask-scope-tail";
            tail.textContent = "eview 2026";
            setRect(tail, 60, 60);
            wrapper.append(scopeName, tail);
            const remove = document.createElement("button");
            remove.dataset.testid = "note-ask-scope-remove";
            setRect(remove, 18);
            scope.append(icon, wrapper, remove);
            // Even when capped at 90 px with nameRectW = 0, fixed parts give 9+4 + 2*5 + 14 + 18 + 60 = 115.
            setRect(scope, 90);
            const cappedWithX = computeNoteAskUnderFit(row);
            expect(cappedWithX.scopeMinPx).toBe(115 + Math.ceil((240 * 7) / 40));

            // Move into a walled Folder (same text, no ×, padding-right 10): 9+10 + 1*5 + 14 + 60 = 98 (17 px smaller).
            scope.setAttribute("data-walled", "");
            scope.style.paddingRight = "10px";
            remove.remove();
            const walledNoX = computeNoteAskUnderFit(row);
            expect(walledNoX.scopeMinPx).toBe(98 + Math.ceil((240 * 7) / 40));
            expect((cappedWithX.scopeMinPx ?? 0) - (walledNoX.scopeMinPx ?? 0)).toBe(17);
          } finally {
            Object.defineProperty(globalThis, "getComputedStyle", {
              configurable: true,
              writable: true,
              value: origGetComputedStyle,
            });
          }
        },
      },
      {
        name: "scope-fixed-noun-changed-in-scope-short",
        run: () => {
          const { row, scope } = makeBaseRow(260);
          if (!scope) throw new Error("scope missing");
          scope.innerHTML = "";
          scope.setAttribute("data-scope-fixed", "");
          const sName = document.createElement("span");
          sName.className = "note-ask-scope-name";
          sName.textContent = "All Documents · 1 ";
          const noun = document.createElement("span");
          noun.className = "note-ask-scope-noun";
          noun.textContent = "Folder ";
          setRect(noun, 50, 50);
          scope.append(sName, noun);
          setRect(scope, 240);
          const narrow = computeNoteAskUnderFit(row);
          applyState(row, narrow);
          expect(narrow.rows).toBe(2);
          expect(narrow.r1).toBe("scope-short");

          // Change count while in scope-short (noun hidden at 0, scope at short width 210).
          sName.textContent = "All Documents · 2 ";
          noun.textContent = "Folders ";
          setRect(noun, 0, 56);
          setRect(scope, 210);
          computeNoteAskUnderFit(row);

          // Widen to 820: first frame leaves scope-short, then natural full width 280 is measured
          // (not poisoned by the short-state 210+56=266).
          setRect(row, 820);
          applyState(row, computeNoteAskUnderFit(row));
          setRect(noun, 56, 56);
          setRect(scope, 280);
          // 210 + 280 + 110 + 118 + 88 + 18 = 824 > 820 -> must NOT pick "full"
          const widened = computeNoteAskUnderFit(row);
          expect(widened.fit).toBe("agent-mark");
          expect(widened.scopeMinPx).toBe(280);
        },
      },
      {
        name: "note-chip-changed-while-icon-only",
        run: () => {
          const { row, note, noteName } = makeBaseRow(320);
          const narrow = computeNoteAskUnderFit(row);
          applyState(row, narrow);
          expect(narrow.rows).toBe(2);

          // Swap to a much longer Note title while collapsed to icon (24 px, name rect 0).
          noteName.textContent = "Annual Harbour Infrastructure and Capital Plan 2026";
          setRect(note, 24);
          setRect(noteName, 0, 320);
          computeNoteAskUnderFit(row);

          // Widen to 720 where full needs 359 + 107 + 110 + 118 + 88 + 18 = 800 -> agent-mark (720) fits exactly!
          // At 715 (< 720) must drop to cut-note, proving true natural width 359 was measured.
          setRect(note, 359);
          setRect(noteName, 320, 320);
          setRect(row, 715);
          const widened = computeNoteAskUnderFit(row);
          expect(widened.rows).toBe(1);
          expect(widened.fit).toBe("cut-note");
        },
      },
      {
        name: "quote-chip-changed-while-starved",
        run: () => {
          const { row, note, noteName, quoteText } = makeBaseRow(300, { quote: true });
          if (!quoteText) throw new Error("quoteText missing");
          const narrow = computeNoteAskUnderFit(row);
          applyState(row, narrow);
          expect(narrow.rows).toBe(2);

          // Swap to a much longer quote while starved (quote rect 0, capped at 112).
          quoteText.textContent = "“A much longer selected passage from the harbour report”";
          setRect(note, 112);
          setRect(noteName, 80, 80);
          setRect(quoteText, 0, 260);
          computeNoteAskUnderFit(row);

          // Widen to 800: natural quote chip is 380 (chrome 40 + 80 + 260), total 821 > 800 -> agent-mark.
          setRect(note, 380);
          setRect(quoteText, 260, 260);
          setRect(row, 800);
          const widened = computeNoteAskUnderFit(row);
          expect(widened.rows).toBe(1);
          expect(widened.fit).toBe("agent-mark");
        },
      },
      {
        name: "agent-changed-while-mark-only",
        run: () => {
          const { row, agent, agentName } = makeBaseRow(300);
          const narrow = computeNoteAskUnderFit(row);
          applyState(row, narrow);
          expect(narrow.r2).toBe("agent-mark");

          // Swap to a longer AI program name while mark-only (name rect 0, unclipped 140).
          agent.dataset.agentId = "antigravity";
          agentName.textContent = "Google Antigravity";
          setRect(agentName, 0, 140);
          computeNoteAskUnderFit(row);

          // Widen to 680: full needs 210 + 107 + (14+2+140+2+12=170) + 118 + 88 + 18 = 711 > 680 -> agent-mark.
          setRect(agentName, 140, 140);
          setRect(row, 680);
          const widened = computeNoteAskUnderFit(row);
          expect(widened.fit).toBe("agent-mark");
        },
      },
      {
        name: "model-changed-while-arrow-only",
        run: () => {
          const { row, modelName } = makeBaseRow(180);
          const narrow = computeNoteAskUnderFit(row);
          applyState(row, narrow);
          expect(narrow.r2).toBe("model-arrow");

          // Swap to a wider model name while collapsed to arrow (name rect 0, unclipped 180).
          modelName.textContent = "claude-opus-5-5-extended";
          setRect(modelName, 0, 180);
          computeNoteAskUnderFit(row);

          // Widen to 720: full needs 210 + 107 + 110 + (180+14=194) + 88 + 18 = 727 > 720 -> agent-mark.
          setRect(modelName, 180, 180);
          setRect(row, 720);
          const widened = computeNoteAskUnderFit(row);
          expect(widened.fit).toBe("agent-mark");
        },
      },
      {
        name: "mode-changed-while-narrow",
        run: () => {
          const { row, mode } = makeBaseRow(340);
          const narrow = computeNoteAskUnderFit(row);
          applyState(row, narrow);

          // Change mode to a wider label while narrow, then widen to boundary.
          mode.dataset.mode = "ask";
          mode.textContent = "Asks first";
          setRect(mode, 140);
          computeNoteAskUnderFit(row);

          // Full needs 210 + 107 + 110 + 118 + 140 + 18 = 703 > 690 -> agent-mark (would be full with old 88).
          setRect(row, 690);
          const widened = computeNoteAskUnderFit(row);
          expect(widened.fit).toBe("agent-mark");
        },
      },
      {
        name: "working-chip-changed-while-starved",
        run: () => {
          const { row, note, noteName } = makeBaseRow(260, { working: true });
          const narrow = computeNoteAskUnderFit(row);
          applyState(row, narrow);
          expect(narrow.rows).toBe(2);

          // Swap working title while starved (name rect 0, capped width 40).
          noteName.textContent = "Working in “Quarterly Maritime Operations”";
          setRect(note, 40);
          setRect(noteName, 0, 260);
          computeNoteAskUnderFit(row);

          // Widen with true chrome 40 + floor (~104) = 144; at avail = 260 (budget 260-12-88 = 160),
          // 144 + 28 + 14 = 186 > 160 -> stays 2 rows (would wrongly drop to 1 row if cached at 40).
          setRect(note, 300);
          setRect(noteName, 260, 260);
          setRect(row, 260);
          const widened = computeNoteAskUnderFit(row);
          expect(widened.rows).toBe(2);
        },
      },
    ];

    for (const tc of tableCases) {
      tc.run();
    }
  });
});
