/**
 * Renderer paths for Note conversation request lengths (#822):
 * - App-composed requests (searchWebWithOwnAi, sendCardFollowUp wrapper, meetingWriteNotesRequest,
 *   selectedForRequest quote) always fit within MAX_NOTE_ASK_CHARS.
 * - User-typed controls (ComposerAskAgent, HomeAsk, ChangeCardFollowUp, EditField) show the limit
 *   inline before sending and keep the User's text intact.
 * - A length refusal (error.noteAsk.tooLong) is never logged as an uncaught window error.
 */
import { type Editor, getSchema } from "@tiptap/core";
import { EditorState, TextSelection } from "@tiptap/pm/state";
import { DOMParser } from "linkedom";
import type { ComponentType } from "react";
import { beforeEach, describe, expect, test, vi } from "vitest";
import {
  type AgentPairing,
  ALL_SHARED_ID,
  type NoteRequestInput,
  type NoteRequestStart,
} from "../../src/core/api";
import { InvalidInputError } from "../../src/core/errors";
import { errorForWindow } from "../../src/shared/errorWording";
import { translate } from "../../src/shared/i18n";
import { MAX_NOTE_ASK_CHARS } from "../../src/shared/noteAsk";

const page = new DOMParser().parseFromString("<html><body></body></html>", "text/html");
Object.assign(page, { oninput: null });
const view = page.defaultView;

const claude: AgentPairing = {
  id: "pair-1",
  name: "Claude Code",
  client: "claude-code",
  folderIds: [ALL_SHARED_ID],
  propose: true,
  lastUsedAt: null,
  createdAt: "2026-12-15T00:00:00.000Z",
};

const bridge = {
  asked: [] as NoteRequestInput[],
  createdMinds: 0,
  askInNote: vi.fn(async (input: NoteRequestInput): Promise<NoteRequestStart> => {
    bridge.asked.push(input);
    return {
      kind: "started",
      pairing: claude,
      conversationId: "conv-1",
      turnId: "turn-1",
    };
  }),
  createMind: vi.fn(async () => {
    bridge.createdMinds += 1;
    return { id: `mind-new-${bridge.createdMinds}`, title: "", autoTitle: "" };
  }),
  deleteMind: vi.fn(async () => undefined),
  deletePermanently: vi.fn(async () => undefined),
  listNoteAgents: vi.fn(async () => [claude]),
  listAgentsToAsk: vi.fn(async () => [claude]),
  ownAiRunsHere: vi.fn(async () => ["claude-code"]),
  listApprovalRequests: vi.fn(async () => []),
  listConversations: vi.fn(async () => []),
  listNoteConversations: vi.fn(async () => []),
  listChatProviders: vi.fn(async () => []),
  getAgents: vi.fn(async () => ({ enabled: true, pairings: [claude] })),
  noteTurnNow: vi.fn(async () => null),
  noteRunningTurns: vi.fn(async () => []),
  noteConversations: vi.fn(async () => []),
  noteTurns: vi.fn(async () => []),
  getSettings: vi.fn(async () => ({ language: "en" })),
  on: vi.fn(() => () => undefined),
};

const logError = vi.fn();
const methods = new Proxy(bridge, {
  get: (each, name) =>
    name in each
      ? each[name as keyof typeof each]
      : () => Promise.resolve(typeof name === "string" && name.startsWith("list") ? [] : undefined),
});
Object.assign(view, { incarnamind: methods, incarnamindFiles: { logError } });

for (const [name, value] of Object.entries({
  window: view,
  document: page,
  Node: view.Node,
  Element: view.Element,
  HTMLElement: view.HTMLElement,
  HTMLInputElement: view.HTMLInputElement,
  HTMLTextAreaElement: view.HTMLTextAreaElement,
  Event: view.Event,
  KeyboardEvent: view.KeyboardEvent,
  MouseEvent: view.MouseEvent,
  MutationObserver: view.MutationObserver,
  requestAnimationFrame: (): number => 0,
  cancelAnimationFrame: (): void => undefined,
  ResizeObserver: class {
    observe() {}
    disconnect() {}
  },
  navigator: { languages: ["en-US"], platform: "MacIntel", userAgent: "node" },
  IS_REACT_ACT_ENVIRONMENT: true,
  incarnamind: methods,
  incarnamindFiles: { logError },
})) {
  vi.stubGlobal(name, value);
}

const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { installErrorLog } = await import("../../src/renderer/src/errorLog");
const { useNotices } = await import("../../src/renderer/src/notices");
const { useAppStore } = await import("../../src/renderer/src/store");
const { searchWebWithOwnAi, sendInNote } = await import("../../src/renderer/src/askAboutNote");
const { askFromSelection, selectedForRequest, useNoteAsks, useNoteColumns } = await import(
  "../../src/renderer/src/ownAiInNote"
);
const { useComposer } = await import("../../src/renderer/src/composer");
const { sendCardFollowUp, useCardFollowUps } = await import(
  "../../src/renderer/src/editor/changeCardFollowUp"
);
const { meetingWriteNotesRequest } = await import("../../src/renderer/src/writeMeetingNotes");
const { noteExtensions } = await import("../../src/renderer/src/editor/noteSchema");
const { preloadAgentsToAsk } = await import("../../src/renderer/src/askYourAi");

const composerAskPath = "../../src/renderer/src/editor/ComposerAskAgent.tsx";
const {
  ComposerAskAgent,
  askFromComposer,
}: {
  ComposerAskAgent: ComponentType<{
    agents: readonly AgentPairing[];
    draftKey: string;
    mindId: string | null;
    scope: { folderIds: string[]; tagIds: string[]; documentIds: string[] };
  }>;
  askFromComposer(
    agent: AgentPairing,
    at: {
      draftKey: string;
      mindId: string | null;
      scope: { folderIds: string[]; tagIds: string[]; documentIds: string[] };
      openChat: boolean;
    },
  ): Promise<void>;
} = await import(composerAskPath);

const cardFollowUpRowPath = "../../src/renderer/src/editor/CardFollowUpRow.tsx";
const {
  ChangeCardFollowUp,
}: {
  ChangeCardFollowUp: ComponentType<{
    mindId: string;
    card: { id: string; ids: readonly string[]; request: string };
    summary: string;
    agent: string;
    pairingId: string;
    followUp: {
      phase: "sending" | "waiting" | "working" | "failed";
      agent: string;
      problem: string | null;
    } | null;
    onClose(): void;
  }>;
} = await import(cardFollowUpRowPath);

const homeAskPath = "../../src/renderer/src/components/home/HomeAsk.tsx";
const { HomeAsk }: { HomeAsk: ComponentType<{ starting: boolean; empty: boolean }> } = await import(
  homeAskPath
);

const editFieldPath = "../../src/renderer/src/editor/EditField.tsx";
const {
  EditField,
}: {
  EditField: ComponentType<{
    editor: Editor;
    edit: { mindId: string; send(editor: Editor, instruction: string): void };
    field: ReturnType<typeof import("../../src/renderer/src/editor/useEditField").useEditField>;
    keys: string;
    onLeave(): void;
    onHandOff(): void;
  }>;
} = await import(editFieldPath);
const { useEditField } = await import("../../src/renderer/src/editor/useEditField");

installErrorLog();

const tEn = (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) =>
  translate("en", key, params);

function setLanguage(lang: "en" | "zh-CN") {
  useAppStore.setState({
    settings: { ...(useAppStore.getState().settings ?? {}), language: lang } as never,
    library: { groups: [], documentWalls: {}, assignments: [] } as never,
    documents: [],
    minds: [],
  });
}

async function mount(element: ReturnType<typeof createElement>) {
  const container = page.createElement("div", {});
  page.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(element);
  });
  return {
    container,
    unmount: async () => {
      await act(async () => {
        root.unmount();
      });
      container.remove();
    },
  };
}

function pressEnter(el: Element) {
  const event = Object.assign(new view.Event("keydown", { bubbles: true, cancelable: true }), {
    key: "Enter",
    shiftKey: false,
    altKey: false,
    metaKey: false,
    isComposing: false,
  });
  el.dispatchEvent(event);
}

function setControlValue(el: Element, value: string) {
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value")?.set;
  if (setter) setter.call(el, value);
  else (el as HTMLInputElement).value = value;
  el.dispatchEvent(new view.Event("input", { bubbles: true }));
}

beforeEach(async () => {
  bridge.asked = [];
  bridge.createdMinds = 0;
  bridge.askInNote.mockReset().mockImplementation(async (input: NoteRequestInput) => {
    bridge.asked.push(input);
    return {
      kind: "started",
      pairing: claude,
      conversationId: "conv-1",
      turnId: "turn-1",
    };
  });
  bridge.createMind.mockClear();
  bridge.listNoteAgents.mockResolvedValue([claude]);
  bridge.listAgentsToAsk.mockResolvedValue([claude]);
  logError.mockReset();
  useNotices.setState({ errors: [], confirmation: null });
  useCardFollowUps.setState({ byKey: {} });
  useNoteAsks.setState({
    byConversation: {},
    pendingByPairing: {},
    endedByTurn: {},
    lastByMind: {},
  });
  useNoteColumns.setState({
    activeByPairing: {},
    seeded: {},
    draftByMind: {},
    selectedPairingByMind: {},
  });
  setLanguage("en");
  await preloadAgentsToAsk("mind-1");
  await preloadAgentsToAsk(null);
});

describe("App-composed requests fit within 4,000 characters (#822)", () => {
  // protects=searchWebWithOwnAi bounds a 6,000-character table/paragraph sentence to MAX_NOTE_ASK_CHARS in EN and ZH (#822); fails_when=searchWebWithOwnAi sends an unbounded sentence longer than 4,000 characters
  test("searchWebWithOwnAi clips a 6,000-character sentence cleanly in English and Chinese", async () => {
    const longEn = `Consolidated table row: ${"Q1 segment revenue $42.5M margin 18.2%; ".repeat(160)}`;
    expect(longEn.length).toBeGreaterThan(6000);
    await searchWebWithOwnAi("mind-1", longEn);
    expect(bridge.asked).toHaveLength(1);
    expect(bridge.asked[0]?.words.length).toBeLessThanOrEqual(MAX_NOTE_ASK_CHARS);
    expect(bridge.asked[0]?.words).toContain("…");

    setLanguage("zh-CN");
    const longZh = `合并财务附表行：${"第一季度地区营收四千二百万元毛利率十八点二百分比；".repeat(300)}`;
    expect(longZh.length).toBeGreaterThan(6000);
    await searchWebWithOwnAi("mind-1", longZh);
    expect(bridge.asked).toHaveLength(2);
    expect(bridge.asked[1]?.words.length).toBeLessThanOrEqual(MAX_NOTE_ASK_CHARS);
    expect(bridge.asked[1]?.words).toContain("…");
  });

  // protects=sendCardFollowUp bounds app-composed card summary and quote so neither pushes a valid user follow-up over MAX_NOTE_ASK_CHARS (#822); fails_when=a long Change Card summary or a near-limit user follow-up exceeds 4,000 characters in askInNote
  test("sendCardFollowUp fits a long Change Card summary and a 3,990-character user follow-up", async () => {
    const hugeSummary = `Replace paragraph: ${"audited regional revenue detail ".repeat(150)}`;
    expect(hugeSummary.length).toBeGreaterThan(4500);
    const ok1 = await sendCardFollowUp({
      mindId: "mind-1",
      card: { id: "card-1", ids: ["prop-1"], request: "req-1" },
      summary: hugeSummary,
      agent: "Claude Code",
      pairingId: "pair-1",
      typed: "Keep the dates exact.",
      t: tEn,
    });
    expect(ok1).toBe(true);
    expect(bridge.asked[0]?.words.length).toBeLessThanOrEqual(MAX_NOTE_ASK_CHARS);
    expect(bridge.asked[0]?.words).toContain("Keep the dates exact.");
    expect((bridge.asked[0]?.quote ?? "").length).toBeLessThanOrEqual(MAX_NOTE_ASK_CHARS);

    const nearLimit = "k".repeat(MAX_NOTE_ASK_CHARS - 10);
    const ok2 = await sendCardFollowUp({
      mindId: "mind-1",
      card: { id: "card-2", ids: ["prop-2"], request: "req-2" },
      summary: "Replace one sentence with a tighter summary of Q4 revenue",
      agent: "Claude Code",
      pairingId: "pair-1",
      typed: nearLimit,
      t: tEn,
    });
    expect(ok2).toBe(true);
    expect(bridge.asked[1]?.words.length).toBeLessThanOrEqual(MAX_NOTE_ASK_CHARS);
    expect(bridge.asked[1]?.words).toContain(nearLimit);
    expect((bridge.asked[1]?.quote ?? "").length).toBeLessThanOrEqual(MAX_NOTE_ASK_CHARS);
  });

  // protects=selectedForRequest clips a 6,000-character selection cleanly with ellipsis without splitting a UTF-16 surrogate pair (#822); fails_when=selectedForRequest silently slices at 4,000 or leaves an unpaired high surrogate
  test("selectedForRequest clips a 6,000-character paragraph with ellipsis and surrogate safety", () => {
    const schema = getSchema(noteExtensions());
    const text = `${"a".repeat(MAX_NOTE_ASK_CHARS - 2)}😀${"b".repeat(2500)}`;
    const doc = schema.node("doc", null, [
      schema.node("paragraph", { id: "b1" }, [schema.text(text)]),
    ]);
    const state = EditorState.create({
      doc,
      selection: TextSelection.create(doc, 1, 1 + text.length),
    });
    const selected = selectedForRequest(state);
    expect(selected).not.toBeNull();
    expect(selected?.quote.length).toBeLessThanOrEqual(MAX_NOTE_ASK_CHARS);
    expect(selected?.quote.endsWith("…")).toBe(true);
    // No unpaired high surrogate right before the ellipsis.
    const beforeEllipsis = selected?.quote.charCodeAt((selected?.quote.length ?? 2) - 2) ?? 0;
    expect(beforeEllipsis >= 0xd800 && beforeEllipsis <= 0xdbff).toBe(false);
  });

  // protects=meetingWriteNotesRequest bounds an extreme template name to MAX_NOTE_ASK_CHARS (#822); fails_when=a huge template name overflows 4,000 characters
  test("meetingWriteNotesRequest stays within 4,000 characters even for an extreme template name", () => {
    const words = meetingWriteNotesRequest(
      { kind: "meeting", writeupTemplateId: "tpl-1" },
      [
        {
          id: "tpl-1",
          name: "Executive Board Briefing ".repeat(200),
          meetingTemplate: true,
          enabled: true,
        } as never,
      ],
      tEn,
    );
    expect(words.length).toBeLessThanOrEqual(MAX_NOTE_ASK_CHARS);
  });
});

describe("User-typed controls say the limit before sending and keep the text (#822)", () => {
  // protects=ComposerAskAgent warns before sending >4,000 chars into a Note conversation and keeps draft.text (#822); fails_when=ComposerAskAgent sends >4,000 chars into askInNote or omits the limit notice
  test("ComposerAskAgent says the limit before sending, does not send, and keeps typed text", async () => {
    const tooLong = "x".repeat(MAX_NOTE_ASK_CHARS + 50);
    useComposer.getState().update("mind-1", { text: tooLong, scope: null });
    const mounted = await mount(
      createElement(ComposerAskAgent, {
        agents: [claude],
        draftKey: "mind-1",
        mindId: "mind-1",
        scope: { folderIds: [], tagIds: [], documentIds: [] },
      }),
    );
    try {
      const alert = mounted.container.querySelector('[data-testid="composer-ask-too-long"]');
      expect(alert).not.toBeNull();
      expect(alert?.textContent).toContain("4,000");

      await askFromComposer(claude, {
        draftKey: "mind-1",
        mindId: "mind-1",
        scope: { folderIds: [], tagIds: [], documentIds: [] },
        openChat: false,
      });
      expect(bridge.askInNote).not.toHaveBeenCalled();
      expect(useComposer.getState().draft("mind-1").text).toBe(tooLong);
      expect(logError).not.toHaveBeenCalled();
    } finally {
      await mounted.unmount();
    }
  });

  // protects=ChangeCardFollowUp shows the limit inline before sending >4,000 chars, disables Send, keeps typed text, and never calls askInNote (#822); fails_when=over-length text is sent or lost
  test("ChangeCardFollowUp says the limit before sending, disables Send, and keeps typed text", async () => {
    const tooLong = "y".repeat(MAX_NOTE_ASK_CHARS + 25);
    const mounted = await mount(
      createElement(ChangeCardFollowUp, {
        mindId: "mind-1",
        card: { id: "card-1", ids: ["prop-1"], request: "req-1" },
        summary: "Edit paragraph",
        agent: "Claude Code",
        pairingId: "pair-1",
        followUp: null,
        onClose: () => undefined,
      }),
    );
    try {
      const input = mounted.container.querySelector('[data-testid="change-card-followup-input"]');
      expect(input).not.toBeNull();
      if (!input) return;
      await act(async () => {
        setControlValue(input, tooLong);
      });
      const alert = mounted.container.querySelector(
        '[data-testid="change-card-followup-too-long"]',
      );
      expect(alert).not.toBeNull();
      expect(alert?.textContent).toContain("4,000");
      const sendBtn = mounted.container.querySelector(
        '[data-testid="change-card-followup-send"]',
      ) as HTMLButtonElement;
      expect(sendBtn.disabled).toBe(true);

      await act(async () => {
        pressEnter(input);
      });
      expect(bridge.askInNote).not.toHaveBeenCalled();
      expect((input as HTMLInputElement).value).toBe(tooLong);
      expect(logError).not.toHaveBeenCalled();
    } finally {
      await mounted.unmount();
    }
  });

  // protects=HomeAsk shows the limit inline before sending >4,000 chars, disables Send, creates no temp Note, and keeps typed text (#822); fails_when=HomeAsk creates a Note and sends >4,000 chars to askInNote
  test("HomeAsk says the limit before sending, creates no Note, and keeps typed text", async () => {
    await preloadAgentsToAsk(null);
    const tooLong = "z".repeat(MAX_NOTE_ASK_CHARS + 40);
    const mounted = await mount(createElement(HomeAsk, { starting: false, empty: false }));
    try {
      const input = mounted.container.querySelector('[data-testid="home-ask-input"]');
      expect(input).not.toBeNull();
      if (!input) return;
      await act(async () => {
        setControlValue(input, tooLong);
      });
      const alert = mounted.container.querySelector('[data-testid="home-ask-too-long"]');
      expect(alert).not.toBeNull();
      expect(alert?.textContent).toContain("4,000");
      const sendBtn = mounted.container.querySelector(
        '[data-testid="home-ask-send"]',
      ) as HTMLButtonElement;
      expect(sendBtn.disabled).toBe(true);

      await act(async () => {
        pressEnter(input);
      });
      expect(bridge.createMind).not.toHaveBeenCalled();
      expect(bridge.askInNote).not.toHaveBeenCalled();
      expect((input as HTMLTextAreaElement).value).toBe(tooLong);
      expect(logError).not.toHaveBeenCalled();
    } finally {
      await mounted.unmount();
    }
  });

  // protects=EditField in own-AI Note mode says the limit before sending >4,000 chars and keeps typed text instead of closing and clearing (#822); fails_when=EditField sends >4,000 chars or clears the instruction
  test("EditField says the limit before sending and keeps typed text in own-AI Note mode", async () => {
    const schema = getSchema(noteExtensions());
    const doc = schema.node("doc", null, [
      schema.node("paragraph", { id: "b1" }, [schema.text("Short selected sentence.")]),
    ]);
    const state = EditorState.create({
      doc,
      selection: TextSelection.create(doc, 1, 20),
    });
    const fakeEditor = {
      state,
      isDestroyed: false,
      view: { dispatch: vi.fn(), nodeDOM: () => null },
      commands: { setTextSelection: vi.fn() },
    } as unknown as Editor;
    const sendSpy = vi.fn();
    const hideSpy = vi.fn();
    const Harness = () => {
      const edit = { mindId: "mind-1", send: sendSpy };
      const field = useEditField(fakeEditor, edit, hideSpy);
      return createElement(EditField, {
        editor: fakeEditor,
        edit,
        field,
        keys: "⌘E",
        onLeave: () => undefined,
        onHandOff: () => undefined,
      });
    };
    const mounted = await mount(createElement(Harness));
    try {
      const tooLong = "e".repeat(MAX_NOTE_ASK_CHARS + 10);
      const input = mounted.container.querySelector('[data-testid="selection-edit-field"]');
      expect(input).not.toBeNull();
      if (!input) return;
      await act(async () => {
        setControlValue(input, tooLong);
      });
      const alert = mounted.container.querySelector('[data-testid="selection-edit-too-long"]');
      expect(alert).not.toBeNull();
      expect(alert?.textContent).toContain("4,000");

      await act(async () => {
        pressEnter(input);
      });
      expect(sendSpy).not.toHaveBeenCalled();
      expect(hideSpy).not.toHaveBeenCalled();
      expect((input as HTMLInputElement).value).toBe(tooLong);
      expect(logError).not.toHaveBeenCalled();
    } finally {
      await mounted.unmount();
    }
  });
});

describe("Length refusals are not logged as uncaught window errors (#822)", () => {
  // protects=a core:askInNote error.noteAsk.tooLong refusal shown via sendInNote is never logged as window.uncaught (#822); fails_when=files.logError is called for an error.noteAsk.tooLong notice
  test("sendInNote refusal with IPC-wrapped error.noteAsk.tooLong shows one notice and never logs window.uncaught", async () => {
    const coreError = new InvalidInputError({
      key: "error.noteAsk.tooLong",
      values: { max: MAX_NOTE_ASK_CHARS },
    });
    const carried = errorForWindow(coreError) as Error;
    const ipcWrapped = new Error(
      `Error invoking remote method 'core:askInNote': ${carried.name}: ${carried.message}`,
    );
    bridge.askInNote.mockRejectedValueOnce(ipcWrapped);

    const went = await sendInNote(
      "mind-1",
      { words: "a".repeat(MAX_NOTE_ASK_CHARS + 5), quote: "", selection: null },
      async () => false,
    );
    expect(went).toBe(false);
    expect(useNotices.getState().errors).toHaveLength(1);
    expect(useNotices.getState().errors[0]?.wording?.key).toBe("error.noteAsk.tooLong");
    expect(logError).not.toHaveBeenCalled();
  });

  // protects=askFromSelection catches core.askInNote errors cleanly instead of rejecting unhandled (#822); fails_when=askFromSelection lets a core error escape as an unhandled rejection
  test("askFromSelection catches a core refusal without throwing an unhandled rejection", async () => {
    const schema = getSchema(noteExtensions());
    const doc = schema.node("doc", null, [
      schema.node("paragraph", { id: "b1" }, [schema.text("Selected sentence.")]),
    ]);
    const state = EditorState.create({
      doc,
      selection: TextSelection.create(doc, 1, 10),
    });
    bridge.askInNote.mockRejectedValueOnce(
      new InvalidInputError({ key: "error.noteAsk.tooLong", values: { max: MAX_NOTE_ASK_CHARS } }),
    );
    const result = await askFromSelection(state, "mind-1", "x".repeat(MAX_NOTE_ASK_CHARS + 5));
    expect(result).toBe("problem");
    expect(useNotices.getState().errors).toHaveLength(1);
    expect(logError).not.toHaveBeenCalled();
  });
});
