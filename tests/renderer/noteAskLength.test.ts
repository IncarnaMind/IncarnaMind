/**
 * Renderer paths for Note conversation request lengths (#822):
 * - App-composed requests send structured data whole without cutting.
 * - Typed text of 20,000 characters is sent; 20,001 shows the inline message and keeps the text in
 *   the Note's box, Home box, Change Card follow-up, Edit field, and Composer ask.
 * - Length and host-bound refusals show plain words once, lose nothing, and are never logged as
 *   uncaught window errors.
 */
import { Editor, getSchema } from "@tiptap/core";
import Collaboration from "@tiptap/extension-collaboration";
import { EditorState, TextSelection } from "@tiptap/pm/state";
import { prosemirrorToYXmlFragment } from "@tiptap/y-tiptap";
import { DOMParser } from "linkedom";
import type { ComponentType } from "react";
import { beforeEach, describe, expect, test, vi } from "vitest";
import * as Y from "yjs";
import {
  type AgentPairing,
  ALL_SHARED_ID,
  GENERATED_MARK,
  MIND_CONTENT_FIELD,
  MIND_SETTINGS_FIELD,
  type NoteRequestInput,
  type NoteRequestStart,
  PROPOSAL_ATTRIBUTE,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
} from "../../src/core/api";
import { InvalidInputError } from "../../src/core/errors";
import { errorForWindow } from "../../src/shared/errorWording";
import { translate } from "../../src/shared/i18n";
import { MAX_NOTE_ASK_CHARS } from "../../src/shared/noteAsk";
import { recordProposalRequest, targetHash } from "../../src/shared/proposals";
import { writeVerification } from "../../src/shared/verification";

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
  discardInNote: vi.fn(async (_conversationId: string, _turnId: string) => true),
  askAgent: vi.fn(
    async (): Promise<{ kind: "opened" } | { kind: "copy"; text: string }> => ({ kind: "opened" }),
  ),
  handedFileOf: vi.fn(async () => null as unknown),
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
  noteUnseenTurns: vi.fn(async () => []),
  noteConversations: vi.fn(async () => []),
  noteTurns: vi.fn(async () => []),
  noteModels: vi.fn(async () => ({
    models: [],
    chosenModel: null,
    pairingId: "pair-1",
    client: "claude-code",
    mode: null,
    chosen: false,
    refused: false,
    offeredModes: [],
  })),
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

const { act, createElement, useRef, useState } = await import("react");
const { createRoot } = await import("react-dom/client");
const { installErrorLog } = await import("../../src/renderer/src/errorLog");
const { useNotices } = await import("../../src/renderer/src/notices");
const { useAppStore } = await import("../../src/renderer/src/store");
const { searchWebWithOwnAi, sendInNote } = await import("../../src/renderer/src/askAboutNote");
const { askAgainInNote, askFromSelection, selectedForRequest, useNoteAsks, useNoteColumns } =
  await import("../../src/renderer/src/ownAiInNote");
const { explainSelection } = await import("../../src/renderer/src/editor/explainSelection");
const { requestEdit } = await import("../../src/renderer/src/editWithAi");
const { useHandedFile } = await import("../../src/renderer/src/handedFiles");
const { sendCardFollowUp, useCardFollowUps } = await import(
  "../../src/renderer/src/editor/changeCardFollowUp"
);
const { meetingWriteNotesRequest } = await import("../../src/renderer/src/writeMeetingNotes");
const { noteExtensions } = await import("../../src/renderer/src/editor/noteSchema");
const { ClaimChecks, shownClaims } = await import("../../src/renderer/src/editor/claimChecks");
const { ProposalReview, resolveInEditor } = await import(
  "../../src/renderer/src/editor/proposalReview"
);
const { askedSentences, keepAsView } = await import("../../src/renderer/src/unsupportedFixes");
const { preloadAgentsToAsk } = await import("../../src/renderer/src/askYourAi");

const noteAskPath = "../../src/renderer/src/components/noteAsk/NoteAsk.tsx";
const {
  NoteAsk,
}: {
  NoteAsk: ComponentType<{ mindId: string; editor: Editor; doc?: Y.Doc }>;
} = await import(noteAskPath);

const noteAskInputPath = "../../src/renderer/src/components/noteAsk/NoteAskInput.tsx";
const {
  NoteAskInput,
}: {
  NoteAskInput: ComponentType<Record<string, unknown>>;
} = await import(noteAskInputPath);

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

const { setHomeAskScope, useHomeView } = await import("../../src/renderer/src/home");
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

const askAgentAllPath = "../../src/renderer/src/editor/AskAgentAll.tsx";
const {
  AskAgentAllButton,
  useAskAll,
}: {
  AskAgentAllButton: ComponentType<{
    editor: Editor;
    mindId: string;
    ask: { agent: AgentPairing; count: number };
    primary: boolean;
    disabled: boolean;
    corrections?: boolean;
    onAsked(): void;
  }>;
  useAskAll(
    editor: Editor,
    mindId: string,
    editable: boolean,
    least?: number,
  ): { agent: AgentPairing; count: number } | null;
} = await import(askAgentAllPath);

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
  const container: HTMLDivElement = page.createElement("div", {});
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

function ipcWrap(error: InvalidInputError): Error {
  const carried = errorForWindow(error) as Error;
  return new Error(
    `Error invoking remote method 'core:askInNote': ${carried.name}: ${carried.message}`,
  );
}

beforeEach(async () => {
  useHomeView.setState(useHomeView.getInitialState());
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
  bridge.askAgent.mockReset().mockResolvedValue({ kind: "opened" });
  bridge.handedFileOf.mockReset().mockResolvedValue(null);
  bridge.ownAiRunsHere.mockReset().mockResolvedValue(["claude-code"]);
  bridge.listNoteAgents.mockReset().mockResolvedValue([claude]);
  bridge.listAgentsToAsk.mockReset().mockResolvedValue([claude]);
  logError.mockReset();
  useNotices.setState({ errors: [], confirmation: null });
  useCardFollowUps.setState({ byKey: {} });
  useNoteAsks.setState({
    byConversation: {},
    pendingByPairing: {},
    endedByTurn: {},
    lastByMind: {},
    unseenTurns: [],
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

describe("App-composed requests send structured data whole without cutting (#822)", () => {
  // protects=searchWebWithOwnAi passes a 5,000-character sentence whole as structured data in EN and ZH (#822); fails_when=the sentence is cut or sent without composed payload
  test("searchWebWithOwnAi sends a 5,000-character sentence whole in English and Chinese", async () => {
    const longEn = `ROW-START ${"Q1 segment revenue $42.5M margin 18.2%; ".repeat(130)}ROW-END`;
    expect(longEn.length).toBeGreaterThan(5000);
    await searchWebWithOwnAi("mind-1", longEn);
    expect(bridge.asked).toHaveLength(1);
    expect(bridge.asked[0]?.composed).toEqual({
      kind: "web-search",
      sentence: longEn,
      language: "en",
    });
    expect(bridge.asked[0]?.words).toContain(longEn);

    setLanguage("zh-CN");
    const longZh = `表格起始：${"第一季度地区营收四千二百万元毛利率十八点二百分比；".repeat(220)}表格结尾`;
    expect(longZh.length).toBeGreaterThan(5000);
    await searchWebWithOwnAi("mind-1", longZh);
    expect(bridge.asked).toHaveLength(2);
    expect(bridge.asked[1]?.composed).toEqual({
      kind: "web-search",
      sentence: longZh,
      language: "zh-CN",
    });
    expect(bridge.asked[1]?.words).toContain(longZh);
  });

  // protects=sendCardFollowUp sends a 5,000-character summary and a 20,000-character typed follow-up whole as structured data (#822); fails_when=either part is cut or refused
  test("sendCardFollowUp sends a 5,000-character summary and a 20,000-character follow-up whole", async () => {
    const longSummary = `SUMMARY-START ${"audited regional revenue detail ".repeat(160)}SUMMARY-END`;
    const exact20k = `${"k".repeat(MAX_NOTE_ASK_CHARS - 4)}DONE`;
    expect(longSummary.length).toBeGreaterThan(5000);
    expect(exact20k.length).toBe(MAX_NOTE_ASK_CHARS);

    const ok = await sendCardFollowUp({
      mindId: "mind-1",
      card: { id: "card-1", ids: ["prop-1"], request: "req-1" },
      summary: longSummary,
      agent: "Claude Code",
      pairingId: "pair-1",
      typed: exact20k,
      t: tEn,
    });
    expect(ok).toBe(true);
    expect(bridge.asked[0]?.composed).toEqual({
      kind: "card-followup",
      change: longSummary,
      request: exact20k,
      language: "en",
    });
    expect(bridge.asked[0]?.words).toContain(longSummary);
    expect(bridge.asked[0]?.words).toContain(exact20k);
    expect(bridge.asked[0]?.quote).toBe(longSummary);
  });

  // protects=meetingWriteNotesRequest keeps a 5,000-character template title whole (#822); fails_when=the title is cut
  test("meetingWriteNotesRequest keeps a 5,000-character template title whole", () => {
    const longTitle = `TPL-START ${"Executive Board Briefing ".repeat(210)}TPL-END`;
    expect(longTitle.length).toBeGreaterThan(5000);
    const words = meetingWriteNotesRequest(
      { kind: "meeting", writeupTemplateId: "tpl-1" },
      [
        {
          id: "tpl-1",
          name: longTitle,
          meetingTemplate: true,
          enabled: true,
        } as never,
      ],
      tEn,
    );
    expect(words).toContain(longTitle);
  });

  // protects=selectedForRequest preserves a 6,000-character selection whole under the shared 20,000 limit (#822); fails_when=a 6,000-character selection is sliced at 4,000
  test("selectedForRequest keeps a 6,000-character paragraph whole", () => {
    const schema = getSchema(noteExtensions());
    const text = `SEL-START ${"a".repeat(6000)} SEL-END`;
    const doc = schema.node("doc", null, [
      schema.node("paragraph", { id: "b1" }, [schema.text(text)]),
    ]);
    const state = EditorState.create({
      doc,
      selection: TextSelection.create(doc, 1, 1 + text.length),
    });
    const selected = selectedForRequest(state);
    expect(selected?.quote).toBe(text);
  });
});

describe("Typed limit of 20,000 sends whole; 20,001 warns inline and keeps the text (#822)", () => {
  // protects=NoteAskInput allows 20,000 characters and warns inline at 20,001 while keeping the text (#822); fails_when=20,000 is blocked or 20,001 is allowed
  test("NoteAskInput sends 20,000 characters and blocks 20,001 inline with text kept", async () => {
    const onSend = vi.fn();
    const Harness = () => {
      const [words, setWords] = useState("");
      const carry = useRef(null);
      return createElement(NoteAskInput, {
        mindId: "mind-1",
        conversationId: null,
        noteTitle: "Audit Note",
        words,
        onWords: setWords,
        quote: "",
        onWholeNote: () => undefined,
        working: false,
        onSend,
        onStop: () => undefined,
        onKeyDown: () => undefined,
        carry,
      });
    };
    const mounted = await mount(createElement(Harness));
    try {
      const input = mounted.container.querySelector('[data-testid="note-ask-input"]');
      const sendBtn = mounted.container.querySelector(
        '[data-testid="note-ask-send"]',
      ) as HTMLButtonElement;
      expect(input).not.toBeNull();
      if (!input) return;

      const over = "n".repeat(MAX_NOTE_ASK_CHARS + 1);
      await act(async () => {
        setControlValue(input, over);
      });
      const alert = mounted.container.querySelector('[data-testid="note-ask-too-long"]');
      expect(alert?.textContent).toContain("20,001");
      expect(alert?.textContent).toContain("20,000");
      expect(sendBtn.disabled).toBe(true);
      expect((input as HTMLTextAreaElement).value).toBe(over);

      const exact = "n".repeat(MAX_NOTE_ASK_CHARS);
      await act(async () => {
        setControlValue(input, exact);
      });
      expect(mounted.container.querySelector('[data-testid="note-ask-too-long"]')).toBeNull();
      expect(sendBtn.disabled).toBe(false);
      await act(async () => {
        sendBtn.dispatchEvent(new view.Event("click", { bubbles: true }));
      });
      expect(onSend).toHaveBeenCalledTimes(1);
    } finally {
      await mounted.unmount();
    }
  });

  test("Home waits for a deleted selection without creating a Note or asking for more access", async () => {
    setHomeAskScope({ documentIds: ["removed"], folderIds: [], tagIds: [] });
    const mounted = await mount(createElement(HomeAsk, { starting: false, empty: false }));
    try {
      const input = mounted.container.querySelector('[data-testid="home-ask-input"]');
      if (!input) throw new Error("Missing Home input");
      await act(async () => setControlValue(input, "Check the ferry times"));
      await act(async () => pressEnter(input));
      expect(bridge.createMind).not.toHaveBeenCalled();
      expect(bridge.askInNote).not.toHaveBeenCalled();
      const restricted = { ...claude, folderIds: ["harbour"] };
      bridge.listAgentsToAsk.mockResolvedValue([restricted]);
      bridge.listNoteAgents.mockResolvedValue([restricted]);
      await act(async () => preloadAgentsToAsk(null));
      expect(mounted.container.querySelector('[data-testid="home-ask-input"]')).toBeNull();
      expect(mounted.container.querySelector('[data-testid="home-ask-settings"]')).toBeNull();
      expect(mounted.container.textContent).toContain(tEn("scope.chip.restore"));
      bridge.listAgentsToAsk.mockResolvedValue([claude]);
      bridge.listNoteAgents.mockResolvedValue([claude]);
      await act(async () => preloadAgentsToAsk(null));
      const remove = mounted.container.querySelector('[data-testid="home-ask-scope-remove"]');
      if (!remove) throw new Error("Missing remove action");
      await act(async () => {
        remove.dispatchEvent(new view.Event("click", { bubbles: true }));
      });
      expect(mounted.container.textContent).not.toContain(tEn("scope.chip.restore"));
      const restored = mounted.container.querySelector<HTMLTextAreaElement>(
        '[data-testid="home-ask-input"]',
      );
      expect(restored?.value).toBe("Check the ferry times");
      expect(
        mounted.container.querySelector<HTMLButtonElement>('[data-testid="home-ask-send"]')
          ?.disabled,
      ).toBe(false);
    } finally {
      await mounted.unmount();
    }
  });

  test("an earlier Home send cannot erase a newer draft when the tab reopens", async () => {
    const pending = Promise.withResolvers<{ id: string; title: string; autoTitle: string }>();
    bridge.createMind.mockReturnValueOnce(pending.promise);
    const renderHome = () => mount(createElement(HomeAsk, { starting: false, empty: false }));
    const first = await renderHome();
    const field = '[data-testid="home-ask-input"]';
    try {
      const input = first.container.querySelector(field);
      if (!input) throw new Error("Missing Home input");
      await act(async () => setControlValue(input, "Check the timetable"));
      await act(async () => pressEnter(input));
    } finally {
      await first.unmount();
    }
    const second = await renderHome();
    try {
      const input = second.container.querySelector<HTMLTextAreaElement>(field);
      if (!input) throw new Error("Missing Home input");
      expect(input.value).toBe("Check the timetable");
      await act(async () => pressEnter(input));
      expect(bridge.createMind).toHaveBeenCalledTimes(1);
      await act(async () => setControlValue(input, "Check the price"));
      await act(async () => pending.resolve({ id: "new-mind", title: "", autoTitle: "" }));
      expect(input.value).toBe("Check the price");
      expect(bridge.askInNote).toHaveBeenCalledTimes(1);
      expect(bridge.asked[0]?.words).toBe("Check the timetable");
    } finally {
      await second.unmount();
    }
  });

  // protects=HomeAsk sends 20,000 characters, blocks 20,001 inline, creates no temp Note, and keeps typed text (#822); fails_when=20,000 fails or 20,001 creates a Note
  test("HomeAsk sends 20,000 characters and blocks 20,001 inline with text kept", async () => {
    const mounted = await mount(createElement(HomeAsk, { starting: false, empty: false }));
    try {
      const input = mounted.container.querySelector('[data-testid="home-ask-input"]');
      const sendBtn = mounted.container.querySelector(
        '[data-testid="home-ask-send"]',
      ) as HTMLButtonElement;
      expect(input).not.toBeNull();
      if (!input) return;

      const over = "z".repeat(MAX_NOTE_ASK_CHARS + 1);
      await act(async () => {
        setControlValue(input, over);
      });
      const alert = mounted.container.querySelector('[data-testid="home-ask-too-long"]');
      expect(alert?.textContent).toContain("20,001");
      expect(alert?.textContent).toContain("20,000");
      expect(sendBtn.disabled).toBe(true);
      await act(async () => {
        pressEnter(input);
      });
      expect(bridge.createMind).not.toHaveBeenCalled();
      expect(bridge.askInNote).not.toHaveBeenCalled();
      expect((input as HTMLTextAreaElement).value).toBe(over);

      const exact = "z".repeat(MAX_NOTE_ASK_CHARS);
      await act(async () => {
        setControlValue(input, exact);
      });
      expect(mounted.container.querySelector('[data-testid="home-ask-too-long"]')).toBeNull();
      expect(sendBtn.disabled).toBe(false);
      await act(async () => {
        pressEnter(input);
      });
      expect(bridge.createMind).toHaveBeenCalledTimes(1);
      expect(bridge.askInNote).toHaveBeenCalledTimes(1);
      expect(bridge.asked[0]?.words).toBe(exact);
      expect(logError).not.toHaveBeenCalled();
    } finally {
      await mounted.unmount();
    }
  });

  // protects=asking from Home when preflight fails (signed-out, too-old, offline) restores the typed question into the opened Note's input draft instead of losing it from sight; fails_when=HomeAsk clears askWords without setting draftByMind on the opened Note
  test.each(["signed-out", "too-old", "offline"] as const)(
    "HomeAsk restores the typed question into the opened Note's input on %s preflight failure",
    async (problem) => {
      bridge.askInNote.mockResolvedValueOnce({
        kind: "problem",
        pairing: claude,
        problem,
        conversationId: "conv-home",
        turnId: `turn-home-${problem}`,
      });
      const openMind = vi.fn();
      useAppStore.setState({ openMind } as never);
      const mounted = await mount(createElement(HomeAsk, { starting: false, empty: false }));
      try {
        const input = mounted.container.querySelector('[data-testid="home-ask-input"]');
        if (!input) throw new Error("Missing Home input");
        await act(async () => setControlValue(input, "What are the repayment dates?"));
        await act(async () => pressEnter(input));
        const openedId = openMind.mock.calls[0]?.[0] as string | undefined;
        expect(openedId).toBeDefined();
        expect(useHomeView.getState().askWords).toBe("");
        expect(useNoteColumns.getState().draftByMind[openedId as string]).toBe(
          "What are the repayment dates?",
        );
      } finally {
        await mounted.unmount();
      }
    },
  );

  // protects=ChangeCardFollowUp sends 20,000 characters, blocks 20,001 inline, and keeps typed text (#822); fails_when=20,000 fails or 20,001 sends or loses text
  test("ChangeCardFollowUp sends 20,000 characters and blocks 20,001 inline with text kept", async () => {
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
      const sendBtn = mounted.container.querySelector(
        '[data-testid="change-card-followup-send"]',
      ) as HTMLButtonElement;
      expect(input).not.toBeNull();
      if (!input) return;

      const over = "y".repeat(MAX_NOTE_ASK_CHARS + 1);
      await act(async () => {
        setControlValue(input, over);
      });
      const alert = mounted.container.querySelector(
        '[data-testid="change-card-followup-too-long"]',
      );
      expect(alert?.textContent).toContain("20,001");
      expect(alert?.textContent).toContain("20,000");
      expect(sendBtn.disabled).toBe(true);
      await act(async () => {
        pressEnter(input);
      });
      expect(bridge.askInNote).not.toHaveBeenCalled();
      expect((input as HTMLInputElement).value).toBe(over);

      const exact = "y".repeat(MAX_NOTE_ASK_CHARS);
      await act(async () => {
        setControlValue(input, exact);
      });
      expect(
        mounted.container.querySelector('[data-testid="change-card-followup-too-long"]'),
      ).toBeNull();
      expect(sendBtn.disabled).toBe(false);
      await act(async () => {
        pressEnter(input);
      });
      expect(bridge.askInNote).toHaveBeenCalledTimes(1);
      expect(bridge.asked[0]?.composed).toEqual({
        kind: "card-followup",
        change: "Edit paragraph",
        request: exact,
        language: "en",
      });
      expect(logError).not.toHaveBeenCalled();
    } finally {
      await mounted.unmount();
    }
  });

  // protects=EditField sends 20,000 characters and blocks 20,001 inline while keeping typed text in own-AI Note mode (#822); fails_when=20,001 sends or clears the instruction
  test("EditField sends 20,000 characters and blocks 20,001 inline with text kept", async () => {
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
      const input = mounted.container.querySelector('[data-testid="selection-edit-field"]');
      expect(input).not.toBeNull();
      if (!input) return;

      const over = "e".repeat(MAX_NOTE_ASK_CHARS + 1);
      await act(async () => {
        setControlValue(input, over);
      });
      const alert = mounted.container.querySelector('[data-testid="selection-edit-too-long"]');
      expect(alert?.textContent).toContain("20,001");
      expect(alert?.textContent).toContain("20,000");
      await act(async () => {
        pressEnter(input);
      });
      expect(sendSpy).not.toHaveBeenCalled();
      expect(hideSpy).not.toHaveBeenCalled();
      expect((input as HTMLInputElement).value).toBe(over);

      const exact = "e".repeat(MAX_NOTE_ASK_CHARS);
      await act(async () => {
        setControlValue(input, exact);
      });
      expect(mounted.container.querySelector('[data-testid="selection-edit-too-long"]')).toBeNull();
      await act(async () => {
        pressEnter(input);
      });
      expect(sendSpy).toHaveBeenCalledWith(fakeEditor, exact);
      expect(logError).not.toHaveBeenCalled();
    } finally {
      await mounted.unmount();
    }
  });
});

describe("Length and host-bound refusals show plain words once and never log window.uncaught (#822)", () => {
  // protects=IPC-wrapped error.noteAsk.tooLong and error.noteAsk.fixAllTooMuchForProgram show one plain notice and never forward to window.uncaught (#822); fails_when=files.logError is called for either refusal
  test("sendInNote refuses over-limit and over-program-bound requests with one notice and no uncaught log", async () => {
    bridge.askInNote.mockRejectedValueOnce(
      ipcWrap(
        new InvalidInputError({
          key: "error.noteAsk.tooLong",
          values: { max: MAX_NOTE_ASK_CHARS },
        }),
      ),
    );
    expect(
      await sendInNote(
        "mind-1",
        { words: "a".repeat(MAX_NOTE_ASK_CHARS + 5), quote: "", selection: null },
        async () => false,
      ),
    ).toBe(false);
    expect(useNotices.getState().errors).toHaveLength(1);
    expect(useNotices.getState().errors[0]?.wording?.key).toBe("error.noteAsk.tooLong");
    expect(logError).not.toHaveBeenCalled();

    useNotices.setState({ errors: [], confirmation: null });
    bridge.askInNote.mockRejectedValueOnce(
      ipcWrap(
        new InvalidInputError({
          key: "error.noteAsk.fixAllTooMuchForProgram",
          values: { agent: "Antigravity" },
        }),
      ),
    );
    expect(
      await sendInNote(
        "mind-1",
        { words: "", quote: "", selection: null, fixAsk: true },
        async () => false,
      ),
    ).toBe(false);
    expect(useNotices.getState().errors).toHaveLength(1);
    expect(useNotices.getState().errors[0]?.wording?.key).toBe(
      "error.noteAsk.fixAllTooMuchForProgram",
    );
    expect(logError).not.toHaveBeenCalled();
  });

  // protects=Change Card follow-up shows host-bound refusal inline on the card with no duplicate notice or uncaught log (#822); fails_when=a second global notice or window.uncaught log is emitted
  test("sendCardFollowUp shows host-bound refusal inline on the card without logging uncaught", async () => {
    bridge.askInNote.mockRejectedValueOnce(
      ipcWrap(
        new InvalidInputError({
          key: "error.noteAsk.tooMuchForProgram",
          values: { agent: "Antigravity" },
        }),
      ),
    );
    const ok = await sendCardFollowUp({
      mindId: "mind-1",
      card: { id: "card-1", ids: ["prop-1"], request: "req-1" },
      summary: "Long summary",
      agent: "Antigravity",
      pairingId: "pair-1",
      typed: "Keep dates exact",
      t: tEn,
    });
    expect(ok).toBe(false);
    expect(useCardFollowUps.getState().byKey["mind-1:card-1"]?.problem).toContain("Antigravity");
    expect(useNotices.getState().errors).toHaveLength(0);
    expect(logError).not.toHaveBeenCalled();
  });

  // protects=askFromSelection catches core refusals cleanly without unhandled rejection (#822); fails_when=askFromSelection rejects unhandled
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

  // protects=errorLog only skips direct, causeless User-facing refusals at the 20,000 User limit and still logs internal max=200 checks, wrapped renderer errors, and refusals carrying a cause (#822); fails_when=any real failure is dropped from the error log
  test("errorLog still logs internal max=200 refusals, renderer-wrapped refusals, and refusals with a cause", () => {
    const report = (error: unknown) => useAppStore.getState().reportError(error);

    report(
      ipcWrap(new InvalidInputError({ key: "error.noteAsk.tooLong", values: { max: "200" } })),
    );
    expect(logError).toHaveBeenCalledTimes(1);

    report(ipcWrap(new InvalidInputError({ key: "error.noteAsk.quoteUnverifiable" })));
    expect(logError).toHaveBeenCalledTimes(1);

    report(
      ipcWrap(new InvalidInputError({ key: "error.noteAsk.tooLong", values: { max: "20,000" } })),
    );
    expect(logError).toHaveBeenCalledTimes(1);

    const ipcRefusal = ipcWrap(
      new InvalidInputError({ key: "error.noteAsk.tooLong", values: { max: "20,000" } }),
    );
    report(new Error(`Wrapped in renderer: ${ipcRefusal.message}`));
    expect(logError).toHaveBeenCalledTimes(2);

    report(
      new InvalidInputError(
        { key: "error.noteAsk.tooLong", values: { max: "20,000" } },
        { cause: new Error("SQLITE_CORRUPT") },
      ),
    );
    expect(logError).toHaveBeenCalledTimes(3);

    const ipcWithCause = Object.assign(
      ipcWrap(new InvalidInputError({ key: "error.noteAsk.tooLong", values: { max: "20,000" } })),
      { cause: new Error("SQLITE_CORRUPT") },
    );
    report(ipcWithCause);
    expect(logError).toHaveBeenCalledTimes(4);
  });

  // protects=sendCardFollowUp formats the 20,000 limit with the comma in both English and Chinese (#822); fails_when=the inline card message prints unformatted 20000
  test("sendCardFollowUp formats 20,000 with comma in English and Chinese", async () => {
    const over = "a".repeat(20_001);
    setLanguage("en");
    expect(
      await sendCardFollowUp({
        mindId: "mind-1",
        card: { id: "card-en", ids: ["prop-1"], request: "req-1" },
        summary: "Summary",
        agent: "Claude Code",
        pairingId: "pair-1",
        typed: over,
        t: tEn,
      }),
    ).toBe(false);
    expect(useCardFollowUps.getState().byKey["mind-1:card-en"]?.problem).toContain("20,000");
    expect(useCardFollowUps.getState().byKey["mind-1:card-en"]?.problem).not.toContain("20000");

    setLanguage("zh-CN");
    const tZh = (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) =>
      translate("zh-CN", key, params);
    expect(
      await sendCardFollowUp({
        mindId: "mind-1",
        card: { id: "card-zh", ids: ["prop-1"], request: "req-1" },
        summary: "摘要",
        agent: "Claude Code",
        pairingId: "pair-1",
        typed: over,
        t: tZh,
      }),
    ).toBe(false);
    expect(useCardFollowUps.getState().byKey["mind-1:card-zh"]?.problem).toContain("20,000");
    expect(useCardFollowUps.getState().byKey["mind-1:card-zh"]?.problem).not.toContain("20000");
  });
});

describe("Fix all button count matches the path taken on a 132-sentence Note (#822)", () => {
  function editorWithFlaggedSentences(count: number): Editor {
    const content = {
      type: "doc",
      content: Array.from({ length: count }, (_, idx) => {
        const sentence = `Flagged sentence ${idx + 1} with a revenue discrepancy.`;
        return {
          type: "paragraph",
          attrs: { id: `p-${idx + 1}` },
          content: [
            {
              type: "text",
              text: sentence,
              marks: [
                {
                  type: "claimCheck",
                  attrs: {
                    id: `chk-${idx + 1}`,
                    request: `req-${idx + 1}`,
                    action: "check-against-documents",
                    state: "contradicted",
                    reason: null,
                    detail: null,
                    text: sentence,
                    evidence: null,
                    says: "Source differs.",
                    calculation: null,
                    scope: { folderId: null, widened: false },
                    versions: [],
                    excluded: [],
                    checkedAt: "2026-12-15T00:00:00.000Z",
                  },
                },
              ],
            },
          ],
        };
      }),
    };
    return new Editor({
      extensions: [...noteExtensions(), ClaimChecks],
      content,
    });
  }

  // protects=Fix all button count equals the sentences actually sent: 132 on the Note conversation path, 30 when handed off by link or for a handed-over file (#822); fails_when=the button displays 132 while sending 30
  test("button count equals arriving sentences on Note conversation (132), link hand-off (30), and handed-over file (30)", async () => {
    const editor = editorWithFlaggedSentences(132);
    const Harness = ({ mindId }: { mindId: string }) => {
      const ask = useAskAll(editor, mindId, true);
      if (!ask) return null;
      return createElement(AskAgentAllButton, {
        editor,
        mindId,
        ask,
        primary: true,
        disabled: false,
        onAsked: () => undefined,
      });
    };

    // 1. Note conversation path: button says 132, sends 132 into askInNote.
    const convMount = await mount(createElement(Harness, { mindId: "mind-1" }));
    try {
      const btn = convMount.container.querySelector('[data-testid="badge-ask-agent-all"]');
      expect(btn?.textContent).toContain("132");
      await act(async () => {
        (btn as HTMLElement).click();
      });
      expect(bridge.askInNote).toHaveBeenCalledTimes(1);
      expect(bridge.asked[0]?.fix?.sentences).toHaveLength(132);
      expect(bridge.askAgent).not.toHaveBeenCalled();
    } finally {
      await convMount.unmount();
    }

    // 2. Link-only path (no Note conversation agent): button says 30, hands 30 to askAgent.
    bridge.askInNote.mockClear();
    bridge.asked = [];
    bridge.askAgent.mockClear();
    bridge.listNoteAgents.mockResolvedValue([]);
    bridge.listAgentsToAsk.mockResolvedValue([claude]);
    await preloadAgentsToAsk("mind-link");
    const linkMount = await mount(createElement(Harness, { mindId: "mind-link" }));
    try {
      const btn = linkMount.container.querySelector('[data-testid="badge-ask-agent-all"]');
      expect(btn?.textContent).toContain("30");
      expect(btn?.textContent).not.toContain("132");
      await act(async () => {
        (btn as HTMLElement).click();
      });
      expect(bridge.askInNote).not.toHaveBeenCalled();
      expect(bridge.askAgent).toHaveBeenCalledTimes(1);
      const sentArg = (
        bridge.askAgent.mock.calls[0] as unknown as [
          { ask: { kind: string; sentences: unknown[] } },
        ]
      )[0];
      expect(sentArg.ask.kind).toBe("fix");
      expect(sentArg.ask.sentences).toHaveLength(30);
    } finally {
      await linkMount.unmount();
    }

    // 3. Handed-over file path: button says 30, hands 30 to askAgent even with a Note agent present.
    bridge.askInNote.mockClear();
    bridge.asked = [];
    bridge.askAgent.mockClear();
    bridge.listNoteAgents.mockResolvedValue([claude]);
    bridge.listAgentsToAsk.mockResolvedValue([claude]);
    bridge.handedFileOf.mockResolvedValue({
      file: { documentId: "doc-1", name: "Draft.docx" },
      versions: [],
    });
    await preloadAgentsToAsk("mind-handed");
    const ydoc = new Y.Doc();
    writeVerification(ydoc.getMap(MIND_SETTINGS_FIELD), {
      documentId: "doc-1",
      documentName: "Draft.docx",
      pages: {},
      claims: null,
      comments: false,
    });
    const HandedHarness = () => {
      useHandedFile("mind-handed", ydoc);
      const ask = useAskAll(editor, "mind-handed", true);
      if (!ask) return null;
      return createElement(AskAgentAllButton, {
        editor,
        mindId: "mind-handed",
        ask,
        primary: true,
        disabled: false,
        onAsked: () => undefined,
      });
    };
    const handedMount = await mount(createElement(HandedHarness));
    try {
      const btn = handedMount.container.querySelector('[data-testid="badge-ask-agent-all"]');
      expect(btn?.textContent).toContain("30");
      expect(btn?.textContent).not.toContain("132");
      await act(async () => {
        (btn as HTMLElement).click();
      });
      expect(bridge.askInNote).not.toHaveBeenCalled();
      expect(bridge.askAgent).toHaveBeenCalledTimes(1);
      const sentArg = (
        bridge.askAgent.mock.calls[0] as unknown as [
          { ask: { kind: string; sentences: unknown[] } },
        ]
      )[0];
      expect(sentArg.ask.kind).toBe("fix");
      expect(sentArg.ask.sentences).toHaveLength(30);
    } finally {
      await handedMount.unmount();
      ydoc.destroy();
      editor.destroy();
    }
  });

  // protects=when Fix all falls back to link after askInNote answers "link", the button count (132) is followed by a 30-sentence link hand-off and a plain-words confirmation naming 30 of 132 in English and Chinese for both opened and copied hand-offs (#822); fails_when=the fallback silently drops 102 sentences without telling the User how many were sent
  test.each([
    [
      "en",
      "opened",
      "Ask Claude Code to fix 132",
      "Opened Claude Code with the first 30 of 132 sentences. Send it there, then ask again for the rest once you have accepted its changes or kept those sentences as written.",
    ],
    [
      "en",
      "copy",
      "Ask Claude Code to fix 132",
      "Copied the first 30 of 132 sentences. Paste it into Claude Code, then ask again for the rest once you have accepted its changes or kept those sentences as written.",
    ],
    [
      "zh-CN",
      "opened",
      "交给 Claude Code 修改这 132 句",
      "已打开 Claude Code，先填入 132 句里的前 30 句。在那里发送，接受修订或保留原句后，再请求处理其余句子。",
    ],
    [
      "zh-CN",
      "copy",
      "交给 Claude Code 修改这 132 句",
      "已复制 132 句里的前 30 句。粘贴到 Claude Code 中发送，接受修订或保留原句后，再请求处理其余句子。",
    ],
  ] as const)(
    "tells the User 30 of 132 were sent when askInNote falls back to link (%s, %s)",
    async (lang, linkKind, expectedButton, expectedNotice) => {
      setLanguage(lang);
      const editor = editorWithFlaggedSentences(132);
      bridge.askInNote.mockImplementation(async (input: NoteRequestInput) => {
        bridge.asked.push(input);
        return { kind: "link" };
      });
      bridge.askAgent.mockResolvedValue(
        linkKind === "opened"
          ? { kind: "opened" as const }
          : { kind: "copy" as const, text: "Fix the 30 sentences." },
      );
      const clipboardWrite = vi.fn(async () => undefined);
      vi.stubGlobal("navigator", {
        languages: [lang],
        platform: "MacIntel",
        userAgent: "node",
        clipboard: { writeText: clipboardWrite },
      });

      const Harness = () => {
        const ask = useAskAll(editor, "mind-1", true);
        if (!ask) return null;
        return createElement(AskAgentAllButton, {
          editor,
          mindId: "mind-1",
          ask,
          primary: true,
          disabled: false,
          onAsked: () => undefined,
        });
      };
      const mounted = await mount(createElement(Harness));
      try {
        const btn = mounted.container.querySelector('[data-testid="badge-ask-agent-all"]');
        expect(btn?.textContent).toBe(expectedButton);
        await act(async () => {
          (btn as HTMLElement).click();
        });
        expect(bridge.askInNote).toHaveBeenCalledTimes(1);
        expect(bridge.asked[0]?.fix?.sentences).toHaveLength(132);
        expect(bridge.askAgent).toHaveBeenCalledTimes(1);
        const sentArg = (
          bridge.askAgent.mock.calls[0] as unknown as [
            { ask: { kind: string; sentences: unknown[] } },
          ]
        )[0];
        expect(sentArg.ask.kind).toBe("fix");
        expect(sentArg.ask.sentences).toHaveLength(30);

        const confirmation = useNotices.getState().confirmation;
        expect(confirmation).not.toBeNull();
        const text = confirmation ? translate(lang, confirmation.message, confirmation.params) : "";
        expect(text).toBe(expectedNotice);
      } finally {
        await mounted.unmount();
        editor.destroy();
      }
    },
  );

  // protects=a file's request says it holds the first 30 of its sentences and where all of them are, and never talks of accepting changes, which a file has none of (#4992); fails_when=the rest is dropped in silence, or the notice is a Note's
  test.each([
    [
      "en",
      "Ask Claude Code for corrections",
      "Opened Claude Code with the first 30 of 132 sentences. Send it there. “Copy corrections” gives you all of them.",
    ],
    [
      "zh-CN",
      "请 Claude Code 给出更正",
      "已打开 Claude Code，先填入 132 句里的前 30 句，在那里发送即可。“复制更正”可以一次复制全部。",
    ],
  ] as const)(
    "asks for a file's corrections and says how many were sent (%s)",
    async (lang, expectedButton, expectedNotice) => {
      setLanguage(lang);
      const editor = editorWithFlaggedSentences(132);
      bridge.askAgent.mockResolvedValue({ kind: "opened" as const });
      const Harness = () => {
        const ask = useAskAll(editor, "mind-1", true);
        if (!ask) return null;
        return createElement(AskAgentAllButton, {
          editor,
          mindId: "mind-1",
          ask,
          primary: false,
          disabled: false,
          corrections: true,
          onAsked: () => undefined,
        });
      };
      const mounted = await mount(createElement(Harness));
      try {
        const button = mounted.container.querySelector<HTMLElement>(
          '[data-testid="badge-ask-agent-all"]',
        );
        expect(button?.textContent).toBe(expectedButton);
        await act(async () => button?.click());
        expect(bridge.askInNote).not.toHaveBeenCalled();
        const confirmation = useNotices.getState().confirmation;
        expect(confirmation && translate(lang, confirmation.message, confirmation.params)).toBe(
          expectedNotice,
        );
      } finally {
        await mounted.unmount();
        editor.destroy();
      }
    },
  );

  // protects=real User commands (Accept change and Keep as written) settle flagged sentences so partial link fallback advances 1-30 -> 31-60 -> 61-75 (plain notice on final batch), while waiting Proposals and Reject change leave sentences flagged so re-asking resends 1-30 (#822); fails_when=Reject change clears a flag, Accept change or Keep as written fails to advance, or the final batch still shows the partial notice
  test("link fallback resends 1-30 while waiting or rejected, then advances to 31-60 and 61-75 via Accept change and Keep as written", async () => {
    setLanguage("en");
    const ydoc = new Y.Doc();
    const schemaEditor = new Editor({
      element: null,
      extensions: [...noteExtensions(), ClaimChecks],
    });
    const makeClaimAttrs = (idx: number, sentence: string) => ({
      id: `chk-${idx}`,
      request: `req-${idx}`,
      action: "check-against-documents",
      state: "contradicted",
      reason: null,
      detail: null,
      text: sentence,
      evidence: null,
      says: "Source differs.",
      calculation: null,
      scope: { folderId: null, widened: false },
      versions: [],
      excluded: [],
      checkedAt: "2026-12-15T00:00:00.000Z",
    });
    const makeFlaggedParagraph = (idx: number) => {
      const sentence = `Flagged sentence ${idx} with a revenue discrepancy.`;
      return {
        type: "paragraph",
        attrs: { id: `p-${idx}` },
        content: [
          {
            type: "text",
            text: sentence,
            marks: [{ type: "claimCheck", attrs: makeClaimAttrs(idx, sentence) }],
          },
        ],
      };
    };
    const writeContent = (nodes: Record<string, unknown>[]) => {
      const fragment = ydoc.getXmlFragment(MIND_CONTENT_FIELD);
      ydoc.transact(() => {
        if (fragment.length > 0) fragment.delete(0, fragment.length);
        prosemirrorToYXmlFragment(
          schemaEditor.schema.nodeFromJSON({ type: "doc", content: nodes }),
          fragment,
        );
      });
    };
    writeContent(Array.from({ length: 75 }, (_, i) => makeFlaggedParagraph(i + 1)));

    const editor = new Editor({
      element: document.createElement("div"),
      extensions: [
        ...noteExtensions(),
        Collaboration.configure({ document: ydoc, field: MIND_CONTENT_FIELD }),
        ClaimChecks,
        ProposalReview,
      ],
    });
    editor.view.updateState(editor.state.reconfigure({ plugins: editor.extensionManager.plugins }));

    bridge.askInNote.mockImplementation(async (input: NoteRequestInput) => {
      bridge.asked.push(input);
      return { kind: "link" };
    });
    bridge.askAgent.mockResolvedValue({ kind: "opened" as const });

    const Harness = () => {
      const ask = useAskAll(editor, "mind-1", true);
      if (!ask) return null;
      return createElement(AskAgentAllButton, {
        editor,
        mindId: "mind-1",
        ask,
        primary: true,
        disabled: false,
        onAsked: () => undefined,
      });
    };

    const sentCheckIdsOf = (callIdx: number) => {
      const arg = (
        bridge.askAgent.mock.calls[callIdx] as unknown as [
          { ask: { kind: string; sentences: { checkId?: string }[] } },
        ]
      )[0];
      return arg.ask.sentences.map((s) => s.checkId);
    };

    const mounted = await mount(createElement(Harness));
    try {
      const clickButton = async () => {
        const btn = mounted.container.querySelector('[data-testid="badge-ask-agent-all"]');
        expect(btn).not.toBeNull();
        await act(async () => {
          (btn as HTMLElement).click();
        });
      };

      // 1. First click sends 1-30 with partial notice.
      await clickButton();
      expect(sentCheckIdsOf(0)[0]).toBe("chk-1");
      expect(sentCheckIdsOf(0).at(-1)).toBe("chk-30");
      expect(sentCheckIdsOf(0)).toHaveLength(30);
      expect(useNotices.getState().confirmation?.message).toBe("agents.ask.openedPartialFix");

      // 2. Second click while 1-30 remain flagged resends 1-30 with the partial notice.
      await clickButton();
      expect(sentCheckIdsOf(1)[0]).toBe("chk-1");
      expect(sentCheckIdsOf(1).at(-1)).toBe("chk-30");
      expect(sentCheckIdsOf(1)).toHaveLength(30);
      expect(useNotices.getState().confirmation?.message).toBe("agents.ask.openedPartialFix");

      // 3. The AI proposes fixes for sentences 1-30 (inline diff on 1, whole-block replacement on 2-30).
      await act(async () => {
        const withProposals: Record<string, unknown>[] = [];
        for (let idx = 1; idx <= 75; idx++) {
          const sentence = `Flagged sentence ${idx} with a revenue discrepancy.`;
          if (idx === 1) {
            const ref = { id: "prop-1", request: "fix-req-1", target: targetHash(sentence) };
            withProposals.push({
              type: "paragraph",
              attrs: { id: "p-1" },
              content: [
                {
                  type: "text",
                  text: sentence,
                  marks: [
                    { type: "claimCheck", attrs: makeClaimAttrs(1, sentence) },
                    { type: PROPOSAL_DELETE_MARK, attrs: ref },
                  ],
                },
                {
                  type: "text",
                  text: "Corrected sentence 1 matching the source.",
                  marks: [{ type: PROPOSAL_INSERT_MARK, attrs: ref }, { type: GENERATED_MARK }],
                },
              ],
            });
          } else if (idx <= 30) {
            const ref = {
              id: `prop-${idx}`,
              request: "fix-req-1",
              target: targetHash(sentence),
            };
            withProposals.push({
              type: "paragraph",
              attrs: { id: `p-${idx}`, [PROPOSAL_ATTRIBUTE]: { ...ref, kind: "delete" } },
              content: [
                {
                  type: "text",
                  text: sentence,
                  marks: [{ type: "claimCheck", attrs: makeClaimAttrs(idx, sentence) }],
                },
              ],
            });
            withProposals.push({
              type: "paragraph",
              attrs: { id: `p-${idx}-new`, [PROPOSAL_ATTRIBUTE]: { ...ref, kind: "insert" } },
              content: [{ type: "text", text: `Corrected sentence ${idx} matching the source.` }],
            });
          } else {
            withProposals.push(makeFlaggedParagraph(idx));
          }
        }
        writeContent(withProposals);
        recordProposalRequest(ydoc, "fix-req-1", {
          source: "outside-agent",
          agent: "Claude Code",
          pairingId: "pair-1",
          createdAt: "2026-12-15T00:00:00.000Z",
        });
      });

      // Unaccepted whole-block Proposals (2-30) still stay flagged until accepted.
      expect(askedSentences(editor)[0]?.checkId).toBe("chk-2");

      // Reject change on sentence 1 leaves chk-1 flagged; Keep as written settles chk-1;
      // Accept change on waiting Proposals 2-30 settles chk-2..chk-30.
      await act(async () => {
        expect(resolveInEditor(editor, new Set(["prop-1"]), "reject")).toHaveLength(1);
      });
      expect(askedSentences(editor)[0]?.checkId).toBe("chk-1");

      await act(async () => {
        const claim1 = shownClaims(editor.state).find((each) => each.check.id === "chk-1");
        expect(claim1).toBeDefined();
        if (claim1) keepAsView(editor, claim1);
      });
      expect(askedSentences(editor).some((each) => each.checkId === "chk-1")).toBe(false);

      await act(async () => {
        expect(resolveInEditor(editor, "all", "accept")).toHaveLength(29);
      });
      expect(askedSentences(editor)).toHaveLength(45);
      expect(askedSentences(editor)[0]?.checkId).toBe("chk-31");

      // 4. Next click sends 31-60 with partial notice (30 of 45).
      await clickButton();
      expect(sentCheckIdsOf(2)[0]).toBe("chk-31");
      expect(sentCheckIdsOf(2).at(-1)).toBe("chk-60");
      expect(sentCheckIdsOf(2)).toHaveLength(30);
      expect(useNotices.getState().confirmation?.message).toBe("agents.ask.openedPartialFix");
      expect(useNotices.getState().confirmation?.params).toMatchObject({ sent: "30", total: "45" });

      // 5. Keep as written on 31-60 settles them; final click sends 61-75 (15) with the plain notice.
      await act(async () => {
        for (let idx = 31; idx <= 60; idx++) {
          const claim = shownClaims(editor.state).find((each) => each.check.id === `chk-${idx}`);
          expect(claim).toBeDefined();
          if (claim) keepAsView(editor, claim);
        }
      });
      await clickButton();
      expect(sentCheckIdsOf(3)[0]).toBe("chk-61");
      expect(sentCheckIdsOf(3).at(-1)).toBe("chk-75");
      expect(sentCheckIdsOf(3)).toHaveLength(15);
      expect(useNotices.getState().confirmation?.message).toBe("agents.ask.opened");
    } finally {
      await mounted.unmount();
      editor.destroy();
      schemaEditor.destroy();
      ydoc.destroy();
    }
  });
});

describe("Selection over 20,000 characters is never sliced across all five entry points (#822)", () => {
  function editorWithSelection(selectedText: string): Editor {
    const schema = getSchema(noteExtensions());
    const doc = schema.node("doc", null, [
      schema.node("paragraph", { id: "p-1" }, [schema.text(selectedText)]),
    ]);
    let state = EditorState.create({
      doc,
      selection: TextSelection.create(doc, 1, 1 + selectedText.length),
    });
    const editor = {
      get state() {
        return state;
      },
      isDestroyed: false,
      isEditable: true,
      on: vi.fn(),
      off: vi.fn(),
      view: {
        dispatch(tr: import("@tiptap/pm/state").Transaction) {
          state = state.apply(tr);
        },
      },
    } as unknown as Editor;
    return editor;
  }

  // protects=Note's box allows 20,000-character selection whole, refuses 20,001 inline with selectionTooLong without slicing, and never splits an emoji at the boundary (#822); fails_when=selectedForRequest slices at 20,000 or NoteAskInput lets 20,001 send
  test("Note's box: 20,000 sent whole, 20,001 refused inline without slicing, emoji at boundary never split", async () => {
    const exact = `${"s".repeat(19_998)}😀`;
    expect(exact.length).toBe(20_000);
    const exactEditor = editorWithSelection(exact);
    const exactSel = selectedForRequest(exactEditor.state);
    expect(exactSel?.quote).toBe(exact);

    const over = `${"s".repeat(19_999)}😀`;
    expect(over.length).toBe(20_001);
    const overEditor = editorWithSelection(over);
    const overSel = selectedForRequest(overEditor.state);
    expect(overSel?.quote).toBe(over);
    expect(overSel?.quote.endsWith("\uD83D")).toBe(false);

    const onSend = vi.fn();
    const Harness = ({ quote }: { quote: string }) => {
      const carry = useRef(null);
      return createElement(NoteAskInput, {
        mindId: "mind-1",
        conversationId: null,
        noteTitle: "Note",
        workingMindId: null,
        workingNoteTitle: "",
        onOpenWorkingNote: () => undefined,
        words: "Check this",
        onWords: () => undefined,
        quote,
        onWholeNote: () => undefined,
        working: false,
        canStop: false,
        onSend,
        onStop: () => undefined,
        onKeyDown: () => undefined,
        carry,
      });
    };

    const okMount = await mount(createElement(Harness, { quote: exact }));
    try {
      expect(okMount.container.querySelector('[data-testid="note-ask-too-long"]')).toBeNull();
      const sendBtn = okMount.container.querySelector(
        '[data-testid="note-ask-send"]',
      ) as HTMLButtonElement | null;
      expect(sendBtn?.disabled).toBe(false);
    } finally {
      await okMount.unmount();
    }

    const badMount = await mount(createElement(Harness, { quote: over }));
    try {
      const alert = badMount.container.querySelector('[data-testid="note-ask-too-long"]');
      expect(alert?.textContent).toContain(translate("en", "error.agent.selectionTooLong"));
      const sendBtn = badMount.container.querySelector(
        '[data-testid="note-ask-send"]',
      ) as HTMLButtonElement | null;
      expect(sendBtn?.disabled).toBe(true);
      expect(overEditor.state.selection.from).toBe(1);
      expect(overEditor.state.selection.to).toBe(1 + over.length);
    } finally {
      await badMount.unmount();
    }
  });

  // protects=Explain, Improve, Shorten, and Translate send 20,000-character selections whole, refuse 20,001 and emoji-straddling selections without sending or slicing, show selectionTooLong, and keep the selection selected (#822); fails_when=any entry point slices, sends 20,001, collapses the selection, or logs uncaught
  test.each([
    ["explain", (ed: Editor, _ydoc: Y.Doc) => explainSelection(ed, "mind-1")],
    ["improve", (ed: Editor, ydoc: Y.Doc) => requestEdit(ed, "mind-1", ydoc, "improve")],
    ["shorten", (ed: Editor, ydoc: Y.Doc) => requestEdit(ed, "mind-1", ydoc, "shorten")],
    [
      "translate",
      (ed: Editor, ydoc: Y.Doc) => requestEdit(ed, "mind-1", ydoc, "translate", "French"),
    ],
  ] as const)(
    "%s: 20,000 sent whole, 20,001 and emoji boundary refused with selection kept",
    async (_name, run) => {
      useAppStore.setState({
        chatReadiness: {
          ready: false,
          reason: "no-provider",
          ownAi: { connected: 1, readable: 1 },
        } as never,
      });
      const ydoc = new Y.Doc();
      try {
        const exact = `${"w".repeat(19_998)}😀`;
        expect(exact.length).toBe(20_000);
        const exactEditor = editorWithSelection(exact);
        await run(exactEditor, ydoc);
        expect(bridge.askInNote).toHaveBeenCalledTimes(1);
        expect(bridge.asked[0]?.quote).toBe(exact);

        bridge.askInNote.mockClear();
        bridge.asked = [];
        bridge.askAgent.mockClear();
        useNoteAsks.setState({
          byConversation: {},
          pendingByPairing: {},
          endedByTurn: {},
          lastByMind: {},
        });
        useNotices.setState({ errors: [], confirmation: null });
        logError.mockReset();

        const overPlain = "w".repeat(20_001);
        const overEditor = editorWithSelection(overPlain);
        await run(overEditor, ydoc);
        expect(bridge.askInNote).not.toHaveBeenCalled();
        expect(bridge.askAgent).not.toHaveBeenCalled();
        expect(useNotices.getState().errors[0]?.wording?.key).toBe("error.agent.selectionTooLong");
        expect(overEditor.state.selection.from).toBe(1);
        expect(overEditor.state.selection.to).toBe(1 + overPlain.length);
        expect(logError).not.toHaveBeenCalled();

        useNoteAsks.setState({
          byConversation: {},
          pendingByPairing: {},
          endedByTurn: {},
          lastByMind: {},
        });
        useNotices.setState({ errors: [], confirmation: null });
        const overEmoji = `${"w".repeat(19_999)}😀`;
        expect(overEmoji.length).toBe(20_001);
        const emojiEditor = editorWithSelection(overEmoji);
        await run(emojiEditor, ydoc);
        expect(bridge.askInNote).not.toHaveBeenCalled();
        expect(bridge.askAgent).not.toHaveBeenCalled();
        expect(useNotices.getState().errors[0]?.wording?.key).toBe("error.agent.selectionTooLong");
        expect(emojiEditor.state.selection.from).toBe(1);
        expect(emojiEditor.state.selection.to).toBe(1 + overEmoji.length);
        expect(logError).not.toHaveBeenCalled();
      } finally {
        ydoc.destroy();
      }
    },
  );

  // protects=NoteAsk's Enter send handler refuses a selection over 20,000 characters without calling askInNote, keeps the typed draft and selection, and sends a 20,000-character selection whole (#822); fails_when=NoteAsk.tsx's send guard on selected.quote.length is removed so Enter sends 20,001
  test("NoteAsk Enter send guard blocks a 20,001-character selection with draft and selection kept, and sends 20,000", async () => {
    const over = "s".repeat(20_001);
    const overEditor = editorWithSelection(over);
    const overMount = await mount(createElement(NoteAsk, { mindId: "mind-1", editor: overEditor }));
    try {
      const input = overMount.container.querySelector('[data-testid="note-ask-input"]');
      expect(input).not.toBeNull();
      if (!input) return;
      await act(async () => {
        setControlValue(input, "Check this");
      });
      await act(async () => {
        pressEnter(input);
      });
      expect(bridge.askInNote).not.toHaveBeenCalled();
      expect((input as HTMLTextAreaElement).value).toBe("Check this");
      expect(overEditor.state.selection.from).toBe(1);
      expect(overEditor.state.selection.to).toBe(1 + over.length);
    } finally {
      await overMount.unmount();
    }

    const exact = "s".repeat(20_000);
    const exactEditor = editorWithSelection(exact);
    const exactMount = await mount(
      createElement(NoteAsk, { mindId: "mind-1", editor: exactEditor }),
    );
    try {
      const input = exactMount.container.querySelector('[data-testid="note-ask-input"]');
      expect(input).not.toBeNull();
      if (!input) return;
      await act(async () => {
        setControlValue(input, "Check this");
      });
      await act(async () => {
        pressEnter(input);
      });
      expect(bridge.askInNote).toHaveBeenCalledTimes(1);
      expect(bridge.asked[0]?.quote).toBe(exact);
    } finally {
      await exactMount.unmount();
    }
  });

  // protects=Explain and handOver (Improve, Shorten, Translate) on the link path send 20,000-code-point selections whole and refuse 20,001 before calling askAgent while keeping the selection selected (#822); fails_when=the link-path refuseLongSelection check in explainSelection.ts or editWithAi.ts is bypassed
  test.each([
    ["explain", (ed: Editor, _ydoc: Y.Doc) => explainSelection(ed, "mind-link-sel")],
    ["improve", (ed: Editor, ydoc: Y.Doc) => requestEdit(ed, "mind-link-sel", ydoc, "improve")],
    ["shorten", (ed: Editor, ydoc: Y.Doc) => requestEdit(ed, "mind-link-sel", ydoc, "shorten")],
    [
      "translate",
      (ed: Editor, ydoc: Y.Doc) => requestEdit(ed, "mind-link-sel", ydoc, "translate", "French"),
    ],
  ] as const)(
    "%s on link path: sends 20,000 and refuses 20,001 before askAgent with selection kept",
    async (_name, run) => {
      bridge.listNoteAgents.mockResolvedValue([]);
      bridge.listAgentsToAsk.mockResolvedValue([claude]);
      await preloadAgentsToAsk("mind-link-sel");
      useAppStore.setState({
        chatReadiness: {
          ready: false,
          reason: "no-provider",
          ownAi: { connected: 1, readable: 1 },
        } as never,
      });
      const ydoc = new Y.Doc();
      try {
        const over = "l".repeat(20_001);
        const overEditor = editorWithSelection(over);
        await run(overEditor, ydoc);
        expect(bridge.askInNote).not.toHaveBeenCalled();
        expect(bridge.askAgent).not.toHaveBeenCalled();
        expect(useNotices.getState().errors[0]?.wording?.key).toBe("error.agent.selectionTooLong");
        expect(overEditor.state.selection.from).toBe(1);
        expect(overEditor.state.selection.to).toBe(1 + over.length);
        expect(logError).not.toHaveBeenCalled();

        useNotices.setState({ errors: [], confirmation: null });
        const exact = "l".repeat(20_000);
        const exactEditor = editorWithSelection(exact);
        await run(exactEditor, ydoc);
        expect(bridge.askInNote).not.toHaveBeenCalled();
        expect(bridge.askAgent).toHaveBeenCalledTimes(1);
      } finally {
        ydoc.destroy();
      }
    },
  );

  // protects=sending an unchanged put-back unsent draft with Enter replaces and discards the old Not sent row, while editing the words sends a new request and leaves the old row alone; fails_when=Enter leaves a duplicate Not sent row or discards the old row after the User edited the words
  test("NoteAsk Enter replaces and discards an unchanged put-back unsent draft, and leaves the old row when edited", async () => {
    const collapsedEditor = () => {
      const schema = getSchema(noteExtensions());
      const doc = schema.node("doc", null, [
        schema.node("paragraph", { id: "p-1" }, [schema.text("Draft body.")]),
      ]);
      const state = EditorState.create({ doc, selection: TextSelection.create(doc, 1, 1) });
      return {
        get state() {
          return state;
        },
        isDestroyed: false,
        isEditable: true,
        on: vi.fn(),
        off: vi.fn(),
      } as unknown as Editor;
    };

    bridge.discardInNote.mockClear();
    const mount1 = await mount(
      createElement(NoteAsk, { mindId: "mind-enter-1", editor: collapsedEditor() }),
    );
    try {
      const input = mount1.container.querySelector('[data-testid="note-ask-input"]');
      expect(input).not.toBeNull();
      if (!input) return;

      // First send fails preflight: words come back into the input box.
      bridge.askInNote.mockResolvedValueOnce({
        kind: "problem",
        pairing: claude,
        problem: "signed-out",
        conversationId: "conv-enter-1",
        turnId: "turn-unsent-1",
      });
      await act(async () => {
        setControlValue(input, "What are the repayment dates?");
      });
      await act(async () => {
        pressEnter(input);
      });
      expect((input as HTMLTextAreaElement).value).toBe("What are the repayment dates?");

      // After sign-in, pressing Enter without changing the words replaces and discards the old row.
      bridge.asked = [];
      bridge.discardInNote.mockClear();
      await act(async () => {
        pressEnter(input);
      });
      expect(bridge.asked).toHaveLength(1);
      expect(bridge.asked[0]?.words).toBe("What are the repayment dates?");
      expect(bridge.asked[0]?.replacingTurnId).toBe("turn-unsent-1");
      expect(bridge.discardInNote).toHaveBeenCalledWith("conv-enter-1", "turn-unsent-1");
    } finally {
      await mount1.unmount();
    }

    // Editing the put-back words sends a new request without replacing or discarding the old row.
    bridge.asked = [];
    bridge.discardInNote.mockClear();
    const mount2 = await mount(
      createElement(NoteAsk, { mindId: "mind-enter-2", editor: collapsedEditor() }),
    );
    try {
      const input = mount2.container.querySelector('[data-testid="note-ask-input"]');
      expect(input).not.toBeNull();
      if (!input) return;

      bridge.askInNote.mockResolvedValueOnce({
        kind: "problem",
        pairing: claude,
        problem: "signed-out",
        conversationId: "conv-enter-2",
        turnId: "turn-unsent-2",
      });
      await act(async () => {
        setControlValue(input, "What are the repayment dates?");
      });
      await act(async () => {
        pressEnter(input);
      });
      expect((input as HTMLTextAreaElement).value).toBe("What are the repayment dates?");

      bridge.asked = [];
      bridge.discardInNote.mockClear();
      await act(async () => {
        setControlValue(input, "What are the exact repayment dates?");
      });
      await act(async () => {
        pressEnter(input);
      });
      expect(bridge.asked).toHaveLength(1);
      expect(bridge.asked[0]?.words).toBe("What are the exact repayment dates?");
      expect(bridge.asked[0]?.replacingTurnId).toBeUndefined();
      expect(bridge.discardInNote).not.toHaveBeenCalled();
    } finally {
      await mount2.unmount();
    }
  });

  // protects=a signed-out Codex asked from Home opens the Note showing the signed-out reason with the User's words in the input box; fails_when=the opened Note drops the words or hides Codex's signed-out problem
  test("signed-out Codex asked from Home shows the reason in the opened Note with the words in the box", async () => {
    const codex: AgentPairing = {
      id: "pair-codex",
      name: "Codex",
      client: "codex",
      folderIds: [ALL_SHARED_ID],
      propose: true,
      lastUsedAt: null,
      createdAt: "2026-12-26T00:00:00.000Z",
    };
    bridge.listAgentsToAsk.mockResolvedValue([codex]);
    bridge.listNoteAgents.mockResolvedValue([codex]);
    bridge.ownAiRunsHere.mockResolvedValue(["codex"]);
    await preloadAgentsToAsk(null);

    const opened: string[] = [];
    const previousOpenMind = useAppStore.getState().openMind;
    useAppStore.setState({
      openMind: (id: string) => {
        opened.push(id);
      },
    } as never);

    bridge.askInNote.mockResolvedValueOnce({
      kind: "problem",
      pairing: codex,
      problem: "signed-out",
      conversationId: "conv-codex-home",
      turnId: "turn-codex-home",
    });

    const homeMount = await mount(createElement(HomeAsk, { starting: false, empty: false }));
    try {
      const homeInput = homeMount.container.querySelector('[data-testid="home-ask-input"]');
      expect(homeInput).not.toBeNull();
      if (!homeInput) return;
      await act(async () => {
        setControlValue(homeInput, "What are the repayment dates?");
      });
      await act(async () => {
        pressEnter(homeInput);
      });
      expect(opened).toHaveLength(1);
      expect(useHomeView.getState().askWords).toBe("");
    } finally {
      await homeMount.unmount();
      useAppStore.setState({ openMind: previousOpenMind } as never);
    }

    const openedMindId = opened[0];
    expect(openedMindId).toBeDefined();
    if (!openedMindId) return;
    await preloadAgentsToAsk(openedMindId);

    const schema = getSchema(noteExtensions());
    const doc = schema.node("doc", null, [
      schema.node("paragraph", { id: "p-1" }, [schema.text("Draft body.")]),
    ]);
    const state = EditorState.create({ doc, selection: TextSelection.create(doc, 1, 1) });
    const editor = {
      get state() {
        return state;
      },
      isDestroyed: false,
      isEditable: true,
      on: vi.fn(),
      off: vi.fn(),
    } as unknown as Editor;

    const noteMount = await mount(createElement(NoteAsk, { mindId: openedMindId, editor }));
    try {
      const noteInput = noteMount.container.querySelector('[data-testid="note-ask-input"]');
      expect((noteInput as HTMLTextAreaElement | null)?.value).toBe(
        "What are the repayment dates?",
      );
      const problem = noteMount.container.querySelector('[data-testid="note-ask-problem"]');
      expect(problem?.textContent).toContain(tEn("noteAsk.problem.signed-out", { agent: "Codex" }));
      expect(
        noteMount.container.querySelector('[data-testid="note-ask-try-again"]')?.textContent,
      ).toBe("Try again");
    } finally {
      await noteMount.unmount();
    }
  });

  test("HomeAsk shows its inline refusal when a runsInNote agent falls back to link and no external AI can read the Note", async () => {
    const previousAgents = bridge.getAgents;
    const previousToAsk = bridge.listAgentsToAsk;
    const previousAsk = bridge.askInNote;
    const previousList = bridge.listNoteAgents;
    const deleted: string[] = [];
    bridge.getAgents = vi.fn(async () => ({ enabled: true, pairings: [] }));
    bridge.listAgentsToAsk = vi.fn(async (mindId?: string | null) => (mindId ? [] : [claude]));
    bridge.listNoteAgents = vi.fn(async () => [claude]);
    bridge.askInNote = vi.fn(async () => ({ kind: "link" as const }));
    bridge.deleteMind.mockImplementation(async () => {
      deleted.push("deleted");
      return undefined;
    });
    await preloadAgentsToAsk(null);
    useHomeView.setState({ askWords: "", askScope: null, askSending: false });
    useNotices.setState({ errors: [], confirmation: null });

    const homeMount = await mount(createElement(HomeAsk, { starting: false, empty: false }));
    try {
      const homeInput = homeMount.container.querySelector('[data-testid="home-ask-input"]');
      expect(homeInput).not.toBeNull();
      if (!homeInput) return;
      await act(async () => {
        setControlValue(homeInput, "What is in the filing?");
      });
      await act(async () => {
        pressEnter(homeInput);
      });
      expect(deleted).toHaveLength(1);
      expect(
        homeMount.container.querySelectorAll('[data-testid="home-ask-cant-read"]'),
      ).toHaveLength(1);
      expect(useNotices.getState().errors).toHaveLength(0);
    } finally {
      await homeMount.unmount();
      bridge.getAgents = previousAgents;
      bridge.listAgentsToAsk = previousToAsk;
      bridge.askInNote = previousAsk;
      bridge.listNoteAgents = previousList;
      bridge.deleteMind.mockReset();
    }
  });

  test("askAgainInNote shows a notice when link fallback finds no askable AI", async () => {
    const previousAgents = bridge.getAgents;
    const previousToAsk = bridge.listAgentsToAsk;
    const previousAsk = bridge.askInNote;
    bridge.getAgents = vi.fn(async () => ({ enabled: true, pairings: [] }));
    bridge.listAgentsToAsk = vi.fn(async () => []);
    bridge.askInNote = vi.fn(async () => ({ kind: "link" as const }));
    useNotices.setState({ errors: [], confirmation: null });
    try {
      const ok = await askAgainInNote("mind-1", {
        words: "Check the numbers again.",
        quote: "",
        selection: null,
      });
      expect(ok).toBe(false);
      expect(useNotices.getState().errors.length).toBeGreaterThan(0);
    } finally {
      bridge.getAgents = previousAgents;
      bridge.listAgentsToAsk = previousToAsk;
      bridge.askInNote = previousAsk;
    }
  });
});
