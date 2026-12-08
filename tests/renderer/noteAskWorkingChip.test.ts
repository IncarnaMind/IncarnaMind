import type { Editor } from "@tiptap/react";
import { DOMParser } from "linkedom";
import { act, type ComponentType, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentPairing, Mind } from "../../src/core/api";

const CLAUDE: AgentPairing = {
  id: "pairing-claude",
  name: "Claude Code",
  folderIds: ["folder-1"],
  client: "claude-code",
  propose: true,
  lastUsedAt: null,
  createdAt: "2026-11-22T09:00:00.000Z",
};

const NOTE_A: Mind = {
  id: "mind-a",
  title: "Ferry log",
  autoTitle: "",
  folderId: "folder-1",
  createdAt: "2026-11-22T09:00:00.000Z",
  updatedAt: "2026-11-22T09:00:00.000Z",
  kind: "note",
};

const NOTE_B: Mind = {
  ...NOTE_A,
  id: "mind-b",
  title: "Harbour brief",
};

const stopped: string[] = [];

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

const bridge = {
  on: () => () => undefined,
  listApprovalRequests: async () => [],
  listUserQuestions: async () => [],
  listAgentsToAsk: async () => [CLAUDE],
  listNoteAgents: async () => [CLAUDE],
  listNoteConversations: async () => [],
  noteConversation: async () => [],
  noteConversations: async () => [],
  noteRunningTurns: async () => [],
  noteTurnsForMind: async () => [],
  noteUnseenTurns: async () => [],
  noteTurnNow: async () => null,
  latestNoteConversation: async () => null,
  noteModels: async () => ({
    pairingId: CLAUDE.id,
    client: "claude-code",
    models: [],
    chosenModel: null,
    mode: null,
    chosen: null,
    refused: false,
    offeredModes: [],
  }),
  ownAiModels: async () => [],
  ownAiRunsHere: async () => ["claude-code"],
  stopInNote: vi.fn(async (key: string) => {
    stopped.push(key);
  }),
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
  localStorage: { getItem: () => null, setItem: () => undefined, removeItem: () => undefined },
  requestAnimationFrame: (cb: () => void) => setTimeout(cb, 0),
  cancelAnimationFrame: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
  IS_REACT_ACT_ENVIRONMENT: true,
})) {
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
}

const { useAppStore } = await import("../../src/renderer/src/store");
const { useNoteAsks, useNoteColumns } = await import("../../src/renderer/src/ownAiInNote");
const { preloadAgentsToAsk } = await import("../../src/renderer/src/askYourAi");
const noteAskPath = "../../src/renderer/src/components/noteAsk/NoteAsk.tsx";
const { NoteAsk } = (await import(/* @vite-ignore */ noteAskPath)) as {
  NoteAsk: ComponentType<{ mindId: string; editor: Editor }>;
};

const workingAsk = (conversationId: string, mindId: string) => ({
  conversationId,
  mindId,
  turnId: `turn-${conversationId}`,
  pairingId: CLAUDE.id,
  agent: CLAUDE.name,
  client: "claude-code" as const,
  state: "working" as const,
  doing: { kind: "thinking" as const },
  startedAt: "2026-11-22T10:00:00.000Z",
  problem: null,
  versions: null,
  reply: "",
  citations: [],
  checkDoc: null,
  applied: [],
  waiting: [],
  made: [],
  fresh: false,
  renewed: false,
  quiet: false,
  model: null,
  steps: [],
  documentsFound: 0,
  questions: [],
  mode: null,
  modeNew: false,
  queued: [],
  held: [],
  askedIn: null,
  changed: 0,
  asked: { words: "Check this Note", quote: "", selection: null, caret: "" },
});

const stubEditor = (): Editor =>
  ({
    state: {
      selection: { empty: true, from: 0, to: 0 },
      doc: { textBetween: () => "" },
    },
    on: () => undefined,
    off: () => undefined,
  }) as unknown as Editor;

describe("NoteAsk working-Note indicator under concurrent runs (#4230)", () => {
  let root: Root | null = null;
  let host: HTMLElement | null = null;

  afterEach(async () => {
    if (root) {
      await act(async () => root?.unmount());
      root = null;
    }
    host?.remove();
    host = null;
    stopped.length = 0;
  });

  // protects=when this Note has its own running conversation and the selected conversation runs in another Note, the Working in chip still names the other Note while Stop targets this Note's run (ADR-0034); fails_when=thisNoteRunningAsk masks the selected run's workingMindId and hides the Working in chip
  it("keeps the Working in chip naming the selected other Note while both Notes run", async () => {
    useAppStore.setState({
      minds: [NOTE_A, NOTE_B],
      settings: {
        ...(useAppStore.getState().settings ?? {}),
        language: "en",
      } as ReturnType<typeof useAppStore.getState>["settings"],
      chatReadiness: { ready: false, reason: "no-provider" },
    });
    await preloadAgentsToAsk(NOTE_A.id);

    useNoteColumns.setState({
      open: false,
      place: "upward",
      activeByPairing: { [CLAUDE.id]: "conv-b" },
      seeded: { [CLAUDE.id]: true },
      draftByMind: {},
    });
    useNoteAsks.setState({
      byConversation: {
        "conv-a": workingAsk("conv-a", NOTE_A.id),
        "conv-b": workingAsk("conv-b", NOTE_B.id),
      },
      pendingByPairing: {},
      lastByMind: {},
      endedByTurn: {},
    });

    const mount = page.createElement("div", {});
    host = mount;
    page.body.append(mount);
    root = createRoot(mount);
    await act(async () => {
      root?.render(createElement(NoteAsk, { mindId: NOTE_A.id, editor: stubEditor() }));
    });
    await act(async () => undefined);

    const chip = mount.querySelector('[data-testid="note-ask-working-note"]');
    expect(chip).not.toBeNull();
    expect(chip?.textContent).toContain("Harbour brief");

    const stopBtn = mount.querySelector('[data-testid="note-ask-stop"]') as HTMLElement | null;
    expect(stopBtn).not.toBeNull();
    await act(async () => {
      stopBtn?.click();
    });
    expect(stopped).toEqual(["conv-a"]);
  });
});
