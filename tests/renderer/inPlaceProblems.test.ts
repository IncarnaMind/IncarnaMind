import { Editor } from "@tiptap/core";
import { DOMParser } from "linkedom";
import type { ComponentType, ReactElement } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import * as Y from "yjs";
import type {
  AgentClient,
  AgentClientId,
  AgentPairing,
  CitationAttributes,
  ClaimCheckAttributes,
  CopilotStatus,
  Document,
  Meeting,
  NoteTurn,
} from "../../src/core/api";
import { storedCheck } from "../../src/shared/claimChecks";
import { translate } from "../../src/shared/i18n";

const mocks = vi.hoisted(() => ({
  logError: vi.fn(),
  answerInNote: vi.fn(),
  editHeldInNote: vi.fn(),
  confirmCheckQuote: vi.fn(),
  keepRecordingAfterCall: vi.fn(),
  makeNewVersion: vi.fn(),
  getMindStyle: vi.fn(),
  setMindStyle: vi.fn(),
  updateSettings: vi.fn(),
  listNoteAgents: vi.fn(),
  listAgentsToAsk: vi.fn(),
  askInNote: vi.fn(),
  askAgent: vi.fn(),
  copyText: vi.fn(),
  writeClipboardText: vi.fn(),
  getCopilot: vi.fn(),
}));

const bridgeTarget: Record<string, unknown> = {
  on: () => () => undefined,
  answerInNote: (...args: unknown[]) => mocks.answerInNote(...args),
  editHeldInNote: (...args: unknown[]) => mocks.editHeldInNote(...args),
  confirmCheckQuote: (...args: unknown[]) => mocks.confirmCheckQuote(...args),
  keepRecordingAfterCall: (...args: unknown[]) => mocks.keepRecordingAfterCall(...args),
  makeNewVersion: (...args: unknown[]) => mocks.makeNewVersion(...args),
  getMindStyle: (...args: unknown[]) => mocks.getMindStyle(...args),
  setMindStyle: (...args: unknown[]) => mocks.setMindStyle(...args),
  updateSettings: (...args: unknown[]) => mocks.updateSettings(...args),
  listNoteAgents: (...args: unknown[]) => mocks.listNoteAgents(...args),
  listAgentsToAsk: (...args: unknown[]) => mocks.listAgentsToAsk(...args),
  askInNote: (...args: unknown[]) => mocks.askInNote(...args),
  askAgent: (...args: unknown[]) => mocks.askAgent(...args),
  listChatProviders: vi.fn(async () => []),
  listChatModels: vi.fn(async () => []),
  noteUnseenTurns: vi.fn(async () => []),
  noteConversations: vi.fn(async () => []),
  noteTurnsForMind: vi.fn(async () => []),
  noteRunningTurns: vi.fn(async () => []),
  noteConversation: vi.fn(async () => []),
  noteModels: vi.fn(async () => ({
    pairingId: "pair-refused",
    client: "claude-code",
    models: [],
    chosenModel: null,
    ran: null,
    mode: null,
    chosen: null,
    yours: null,
    refused: false,
    offered: [],
  })),
  ownAiRunsHere: vi.fn(async () => ["claude-code"]),
  getCopilot: (...args: unknown[]) => mocks.getCopilot(...args),
  readScannedQuote: vi.fn(async () => ({ from: "scan", unsure: ["12%"] })),
  getAgents: vi.fn(async () => ({
    enabled: true,
    pairings: [],
    skills: [],
    skillsOutOfDate: [],
    awaitingInstall: [],
    shimsOutOfDate: [],
  })),
};
const bridge = new Proxy(bridgeTarget, {
  get: (target, prop) => {
    const key = String(prop);
    if (key in target) return target[key];
    return key.startsWith("list") ? () => Promise.resolve([]) : () => Promise.resolve(undefined);
  },
});

const filesBridge = {
  logError: (...args: unknown[]) => mocks.logError(...args),
};

const dom = new DOMParser().parseFromString(
  "<!doctype html><html><head></head><body></body></html>",
  "text/html",
);
Object.defineProperty(dom, "styleSheets", { value: [] });
Object.assign(dom, { oninput: null });
const win = dom.defaultView as unknown as Window & typeof globalThis;
Object.assign(win.HTMLTextAreaElement.prototype, { setSelectionRange: () => undefined });
Object.assign(win, {
  incarnamind: bridge,
  incarnamindFiles: filesBridge,
  reportError: () => undefined,
});
Object.assign(globalThis, {
  window: win,
  document: dom,
  CSS: { escape: (value: string) => value },
  HTMLElement: win.HTMLElement,
  HTMLButtonElement: win.HTMLButtonElement,
  HTMLSelectElement: win.HTMLSelectElement,
  HTMLTextAreaElement: win.HTMLTextAreaElement,
  Element: win.Element,
  Node: win.Node,
  Event: win.Event,
  MouseEvent: win.MouseEvent,
  KeyboardEvent: win.KeyboardEvent,
  MutationObserver: win.MutationObserver,
  requestAnimationFrame: () => 0,
  cancelAnimationFrame: () => undefined,
  ResizeObserver: class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
  getComputedStyle: () => ({ fontStyle: "", fontWeight: "", fontSize: "", fontFamily: "" }),
  IS_REACT_ACT_ENVIRONMENT: true,
});

const { act, createElement, StrictMode } = await import("react");
const { createRoot } = await import("react-dom/client");
const { noteExtensions } = await import("../../src/renderer/src/editor/noteSchema");
const { ClaimChecks, markKeyOf, shownClaims } = await import(
  "../../src/renderer/src/editor/claimChecks"
);

vi.mock("../../src/renderer/src/copied", () => ({
  copyText: (...args: unknown[]) => mocks.copyText(...args),
}));
vi.mock("../../src/renderer/src/clipboard", () => ({
  writeClipboardText: (...args: unknown[]) => mocks.writeClipboardText(...args),
}));

const { useNotices } = await import("../../src/renderer/src/notices");
const { useAppStore } = await import("../../src/renderer/src/store");
const { useMeetingOffers } = await import("../../src/renderer/src/meetingOffers");
const { useCopilot } = await import("../../src/renderer/src/copilotSignIn");
const { useMindStylePanel } = await import("../../src/renderer/src/mindStylePanel");
const { chooseFont } = await import("../../src/renderer/src/mindStyles");
const { scrollbarRoom } = await import("../../src/renderer/src/components/tabs/windowColumn");
const { AnswerProblem, useAnswerQuestion } = await import(
  "../../src/renderer/src/components/noteAsk/ownAskAnswer"
);
const { HeldMessage } = await import("../../src/renderer/src/components/noteAsk/HeldMessage");
const { matchesPage } = await import("../../src/renderer/src/editor/ClaimScanQuotes");
const claimCardPath = "../../src/renderer/src/editor/ClaimCheckCard";
const { ClaimCard }: { ClaimCard: ComponentType<Record<string, unknown>> } = await import(
  claimCardPath
);
const { CallEndingLine } = await import("../../src/renderer/src/components/CallEndingLine");
const { NewVersionOffer } = await import("../../src/renderer/src/components/NewVersionOffer");
const { CopilotPlanRow } = await import("../../src/renderer/src/components/providers/CopilotPlan");
const { ConnectManyResult } = await import(
  "../../src/renderer/src/components/agents/ConnectManyResult"
);
const { RoleSelect } = await import("../../src/renderer/src/components/ai/RoleSelect");
const { MindStyleFoot } = await import("../../src/renderer/src/components/MindStyleFoot");
const { MindStyleChoices, MindStyleHost } = await import(
  "../../src/renderer/src/components/MindStyle"
);
const { searchWebWithOwnAi, sendInNote } = await import("../../src/renderer/src/askAboutNote");
const { putNoteAgents, useAskable } = await import("../../src/renderer/src/askYourAiStore");
const { getItemTarget, noteItemTarget } = await import("../../src/renderer/src/fileCheckStore");
const noteAskPath = "../../src/renderer/src/components/noteAsk/NoteAsk";
const { NoteAsk }: { NoteAsk: ComponentType<{ mindId: string; editor: Editor }> } = await import(
  noteAskPath
);
const { clearNoteAskSendError } = await import("../../src/renderer/src/noteAskMissing");
const { setNoteDraft, useNoteColumns } = await import("../../src/renderer/src/ownAiInNote");

describe("in-place problem reporting and macOS scrollbar room", () => {
  let root: Root | null = null;
  let container: HTMLElement | null = null;

  const render = async (element: ReactElement) => {
    const el = dom.createElement("div", {});
    container = el;
    dom.body.appendChild(el);
    root = createRoot(el);
    await act(async () => {
      root?.render(element);
    });
  };

  beforeEach(() => {
    vi.clearAllMocks();
    useNotices.setState({ errors: [], confirmation: null });
    useMindStylePanel.setState({ open: null, fonts: null, spacing: null });
    useMeetingOffers.setState({ offers: { offer: null, ending: null, problem: null } });
  });

  afterEach(async () => {
    if (root) {
      await act(async () => root?.unmount());
      root = null;
    }
    container?.remove();
    container = null;
    dom.documentElement.style.removeProperty("--scrollbar-room");
  });

  test("Part B: scrollbarRoom publishes --scrollbar-room on documentElement before MindTab mounts", () => {
    const origOffset = Object.getOwnPropertyDescriptor(win.HTMLElement.prototype, "offsetWidth");
    const origClient = Object.getOwnPropertyDescriptor(win.HTMLElement.prototype, "clientWidth");
    Object.defineProperty(win.HTMLElement.prototype, "offsetWidth", {
      configurable: true,
      get: () => 100,
    });
    Object.defineProperty(win.HTMLElement.prototype, "clientWidth", {
      configurable: true,
      get: () => 85,
    });
    try {
      expect(scrollbarRoom()).toBe(15);
      expect(dom.documentElement.style.getPropertyValue("--scrollbar-room")).toBe("15px");
    } finally {
      if (origOffset) Object.defineProperty(win.HTMLElement.prototype, "offsetWidth", origOffset);
      if (origClient) Object.defineProperty(win.HTMLElement.prototype, "clientWidth", origClient);
    }
  });

  test("Place 1: failed answerInNote shows problem in place and retries cleanly", async () => {
    function Harness() {
      const reply = useAnswerQuestion("conv-1", "q-1");
      return createElement(
        "div",
        null,
        createElement(
          "button",
          { type: "button", "data-testid": "answer-once", onClick: () => reply.send("once") },
          "Allow",
        ),
        createElement(AnswerProblem, { error: reply.error }),
      );
    }
    mocks.answerInNote
      .mockRejectedValueOnce(new Error("SQLITE_FULL: database or disk is full"))
      .mockResolvedValueOnce(undefined);

    await render(createElement(Harness));
    const btn = container?.querySelector<HTMLButtonElement>('[data-testid="answer-once"]');
    await act(async () => btn?.click());
    await vi.waitFor(() =>
      expect(container?.querySelector('[data-testid="own-ask-answer-problem"]')?.textContent).toBe(
        translate("en", "error.system.full"),
      ),
    );
    expect(useNotices.getState().errors).toHaveLength(0);

    await act(async () => btn?.click());
    await vi.waitFor(() =>
      expect(container?.querySelector('[data-testid="own-ask-answer-problem"]')).toBeNull(),
    );
  });

  test("Place 2: HeldMessage keeps typed draft on refused Save, shows problem in place, and saves on retry", async () => {
    const turn = {
      id: "turn-1",
      mindId: "mind-1",
      request: "Original ask",
      outcome: "held",
    } as unknown as NoteTurn;
    mocks.editHeldInNote
      .mockResolvedValueOnce(true)
      .mockRejectedValueOnce(new Error("SQLITE_BUSY: database is locked"))
      .mockResolvedValueOnce(true);

    await render(
      createElement(HeldMessage, {
        mindId: "mind-1",
        conversationId: "conv-1",
        turn,
        oldest: true,
      }),
    );

    const editBtn = container?.querySelector<HTMLButtonElement>('[data-testid="note-column-edit"]');
    await act(async () => editBtn?.click());
    const area = container?.querySelector<HTMLTextAreaElement>("textarea");
    expect(area?.value).toBe("Original ask");

    await act(async () => {
      if (!area) return;
      const setter = Object.getOwnPropertyDescriptor(
        win.HTMLTextAreaElement.prototype,
        "value",
      )?.set;
      setter?.call(area, "Edited ask");
      area.dispatchEvent(new win.Event("input", { bubbles: true }));
    });
    const saveBtn = container?.querySelector<HTMLButtonElement>(
      '[data-testid="note-column-edit-save"]',
    );
    await act(async () => saveBtn?.click());

    await vi.waitFor(() =>
      expect(
        container?.querySelector('[data-testid="note-column-edit-problem"]')?.textContent,
      ).toBe(translate("en", "error.system.busy")),
    );
    expect(useNotices.getState().errors).toHaveLength(0);
    expect(container?.querySelector<HTMLTextAreaElement>("textarea")?.value).toBe("Edited ask");

    await act(async () =>
      container?.querySelector<HTMLButtonElement>('[data-testid="note-column-edit-save"]')?.click(),
    );
    await vi.waitFor(() =>
      expect(container?.querySelector('[data-testid="note-column-editor"]')).toBeNull(),
    );
  });

  test("Place 3: file check matchesPage rejects on refused confirmCheckQuote so ClaimCard can surface it in place", async () => {
    mocks.confirmCheckQuote.mockRejectedValueOnce(
      new Error("SQLITE_FULL: database or disk is full"),
    );
    const fakeQuote = {
      documentId: "doc-1",
      passageId: "p-1",
      quote: "12%",
      pageFrom: 1,
    } as CitationAttributes;
    const check: ClaimCheckAttributes = {
      id: "chk-1",
      request: "req-1",
      action: "check-against-documents",
      state: "not-checked",
      text: "Sentence.",
      evidence: null,
      says: null,
      unsupported: null,
      calculation: null,
      reason: "unsure-word",
      detail: null,
      providerId: null,
      modelId: null,
      citedCaseUnchecked: false,
      citedCaseFound: false,
      scope: { folderId: null, widened: false },
      versions: [],
      excluded: [],
      checkedAt: "2026-12-27T00:00:00.000Z",
    };
    const ed = new Editor({
      element: dom.createElement("div", {}),
      extensions: [...noteExtensions(), ClaimChecks],
      content: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [
              {
                type: "text",
                text: "Sentence.",
                marks: [{ type: "claimCheck", attrs: storedCheck(check) }],
              },
            ],
          },
        ],
      },
    });
    try {
      const opened = shownClaims(ed.state)[0];
      expect(opened).toBeDefined();
      const key = opened ? markKeyOf(ed.state, opened) : check.id;
      const handler = matchesPage(ed, "file:doc-1", key, true);
      expect(handler).not.toBeNull();
      await expect(handler?.(fakeQuote)).rejects.toThrow("database or disk is full");
      expect(useNotices.getState().errors).toHaveLength(0);
    } finally {
      ed.destroy();
    }
  });

  test("Place 3b & 4: ClaimCard surfaces failed onSearchWeb and onMatchesPage in place and retries cleanly", async () => {
    const noop = () => undefined;
    const onSearchWeb = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(new Error("SQLITE_BUSY: database is locked"))
      .mockResolvedValueOnce(undefined);
    const quote = {
      documentId: "doc-1",
      passageId: "p-1",
      quote: "12%",
      pageFrom: 1,
      check: "cant-check",
      checkReason: "unsure-word",
    } as CitationAttributes;
    const onMatchesPage = vi
      .fn<(q: CitationAttributes) => Promise<void>>()
      .mockRejectedValueOnce(new Error("ENOSPC: no space left on device, write"))
      .mockResolvedValueOnce(undefined);
    const editor = new Editor({
      element: dom.createElement("div", {}),
      extensions: noteExtensions(),
      content: {
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text: "Revenue grew 12%." }] }],
      },
    });
    const doc = new Y.Doc();
    const baseProps = (claim: unknown, notFound: boolean) => ({
      hint: null,
      rootRef: { current: null },
      claim,
      heading: "Needs a look",
      doc,
      onSourcePickerChange: noop,
      checking: false,
      verified: null,
      cited: [],
      fixes: false,
      notFound,
      cutsSentence: false,
      keep: false,
      corrections: [],
      editor,
      decision: { kind: "none" },
      added: 0,
      onAdd: noop,
      onWiden: noop,
      onReplace: noop,
      partCitations: { claim, onAdd: noop, onWiden: noop, onReplace: noop },
      onCheckAgain: noop,
      onCheckPart: noop,
      onOpen: noop,
      fixable: false,
      onFix: noop,
      onFindSources: noop,
      onSearchWeb,
      onRemove: noop,
      onMatchesPage,
      onCut: noop,
      onCutSentence: noop,
      onKeep: noop,
      onCorrect: noop,
      onAccept: noop,
      use: false,
      onUse: noop,
      onAsk: noop,
    });

    try {
      const unsupportedCheck: ClaimCheckAttributes = {
        id: "chk-web",
        request: "req-web",
        action: "check-against-documents",
        state: "unsupported",
        text: "Revenue grew 12%.",
        scope: { folderId: null, widened: false },
        evidence: null,
        says: null,
        unsupported: null,
        calculation: null,
        reason: null,
        detail: null,
        providerId: null,
        modelId: null,
        citedCaseUnchecked: false,
        citedCaseFound: false,
        versions: [],
        excluded: [],
        checkedAt: "2026-12-27T00:00:00.000Z",
      };
      const unsupportedClaim = {
        key: "chk-web",
        kind: "sentence",
        from: 1,
        to: 18,
        sentence: { from: 1, to: 18, text: "Revenue grew 12%." },
        check: unsupportedCheck,
        shown: { state: "unsupported" },
        reads: unsupportedCheck,
      };
      await render(createElement(ClaimCard, baseProps(unsupportedClaim, true)));
      const searchBtn = container?.querySelector<HTMLButtonElement>(
        '[data-testid="claim-search-web"]',
      );
      expect(searchBtn).not.toBeNull();
      await act(async () => searchBtn?.click());
      await vi.waitFor(() =>
        expect(container?.querySelector('[data-testid="claim-action-problem"]')?.textContent).toBe(
          translate("en", "error.system.busy"),
        ),
      );
      expect(useNotices.getState().errors).toHaveLength(0);

      await act(async () => searchBtn?.click());
      await vi.waitFor(() =>
        expect(container?.querySelector('[data-testid="claim-action-problem"]')).toBeNull(),
      );

      const unsureCheck: ClaimCheckAttributes = {
        id: "chk-scan",
        request: "req-scan",
        action: "check-against-documents",
        state: "not-checked",
        text: "Revenue grew 12%.",
        reason: "unsure-word",
        detail: "12%",
        scope: { folderId: null, widened: false },
        given: {
          verdict: "supported",
          says: null,
          unsupported: null,
          calculation: null,
          found: [],
        },
        evidence: quote,
        says: null,
        unsupported: null,
        calculation: null,
        providerId: null,
        modelId: null,
        citedCaseUnchecked: false,
        citedCaseFound: false,
        versions: [],
        excluded: [],
        checkedAt: "2026-12-27T00:00:00.000Z",
      };
      const unsureClaim = {
        key: "chk-scan",
        kind: "sentence",
        from: 1,
        to: 18,
        sentence: { from: 1, to: 18, text: "Revenue grew 12%." },
        check: unsureCheck,
        shown: { state: "not-checked", reason: "unsure-word" },
        reads: unsureCheck,
      };
      await act(async () => root?.render(createElement(ClaimCard, baseProps(unsureClaim, false))));
      const matchBtn = container?.querySelector<HTMLButtonElement>(
        '[data-testid="claim-matches-page"]',
      );
      expect(matchBtn).not.toBeNull();
      await act(async () => matchBtn?.click());
      await vi.waitFor(() =>
        expect(container?.querySelector('[data-testid="claim-action-problem"]')?.textContent).toBe(
          translate("en", "error.system.full"),
        ),
      );

      await act(async () => matchBtn?.click());
      await vi.waitFor(() =>
        expect(container?.querySelector('[data-testid="claim-action-problem"]')).toBeNull(),
      );
    } finally {
      editor.destroy();
    }
  });

  test("Place 5: CallEndingLine shows problem in place when keepRecordingAfterCall fails and clears on retry", async () => {
    const meeting = { id: "meet-1" } as Meeting;
    useMeetingOffers.setState({
      offers: {
        offer: null,
        ending: {
          meetingId: "meet-1",
          app: "Zoom",
          stopsAt: new Date(Date.now() + 30_000).toISOString(),
        },
        problem: null,
      },
    });
    mocks.keepRecordingAfterCall
      .mockRejectedValueOnce(new Error("SQLITE_BUSY: database is locked"))
      .mockResolvedValueOnce(undefined);

    await render(createElement(CallEndingLine, { meeting }));
    const keepBtn = container?.querySelector<HTMLButtonElement>(
      '[data-testid="meeting-line-keep-recording"]',
    );
    await act(async () => keepBtn?.click());
    await vi.waitFor(() =>
      expect(
        container?.querySelector('[data-testid="meeting-line-keep-problem"]')?.textContent,
      ).toBe(translate("en", "error.system.busy")),
    );
    expect(useNotices.getState().errors).toHaveLength(0);

    await act(async () => keepBtn?.click());
    await vi.waitFor(() =>
      expect(container?.querySelector('[data-testid="meeting-line-keep-problem"]')).toBeNull(),
    );
  });

  test("Place 6: NewVersionOffer shows problem in place when makeNewVersion fails and retries cleanly", async () => {
    const offered = {
      added: { id: "doc-new", name: "Draft v2.docx" } as Document,
      older: { id: "doc-old", name: "Report.docx" } as Document,
    };
    mocks.makeNewVersion
      .mockRejectedValueOnce(new Error("ENOSPC: no space left on device, write"))
      .mockResolvedValueOnce({ document: offered.older, addedId: offered.added.id });

    await render(createElement(NewVersionOffer, { offered }));
    const btn = container?.querySelector<HTMLButtonElement>('[data-testid="make-new-version"]');
    await act(async () => btn?.click());
    await vi.waitFor(() =>
      expect(
        container?.querySelector('[data-testid="make-new-version-problem"]')?.textContent,
      ).toBe(translate("en", "error.system.full")),
    );
    expect(useNotices.getState().errors).toHaveLength(0);

    await act(async () => btn?.click());
    await vi.waitFor(() =>
      expect(container?.querySelector('[data-testid="make-new-version-problem"]')).toBeNull(),
    );
  });

  test("Place 7: CopilotPlan Waiting shows copy problem in place and clears on retry", async () => {
    const waitingStatus: CopilotStatus = {
      account: { state: "signed-out" },
      signingIn: true,
      deviceCode: {
        userCode: "ABCD-1234",
        verificationUri: "https://github.com/login/device",
        expiresIn: 900,
      },
      profiles: [{ id: "own", experimental: false }],
      models: [],
    };
    mocks.getCopilot.mockResolvedValue(waitingStatus);
    useCopilot.setState({ status: waitingStatus, failure: null });
    mocks.copyText
      .mockRejectedValueOnce(new Error("EACCES: permission denied"))
      .mockResolvedValueOnce(undefined);

    await render(createElement(CopilotPlanRow));
    const btn = container?.querySelector<HTMLButtonElement>('[data-testid="copilot-copy-code"]');
    await act(async () => btn?.click());
    await vi.waitFor(() =>
      expect(container?.querySelector('[data-testid="copilot-copy-problem"]')?.textContent).toBe(
        translate("en", "error.system.notAllowed"),
      ),
    );
    expect(container?.querySelector('[data-testid="copilot-code"]')?.textContent).toBe("ABCD-1234");
    expect(useNotices.getState().errors).toHaveLength(0);

    await act(async () => btn?.click());
    await vi.waitFor(() =>
      expect(container?.querySelector('[data-testid="copilot-copy-problem"]')).toBeNull(),
    );
  });

  test("Place 8: ConnectManyResult shows per-program copy problem in place and clears on retry", async () => {
    const client = { id: "claude-desktop", name: "Claude Desktop" } as AgentClient;
    const pairing = {
      id: "pair-1",
      name: "Claude Desktop",
      client: "claude-desktop",
    } as AgentPairing;
    mocks.writeClipboardText
      .mockRejectedValueOnce(new Error("EBUSY: resource busy or locked"))
      .mockResolvedValueOnce(undefined);

    await render(
      createElement(ConnectManyResult, {
        outcomes: [
          {
            kind: "connected",
            client,
            pairing,
            result: {
              kind: "copy",
              how: "settings",
              text: '{"mcp":true}',
              shown: '{"mcp":true}',
              skill: "",
            },
          },
        ],
        undone: new Set<AgentClientId>(),
        onUndo: async () => undefined,
        onRetry: async () => undefined,
      }),
    );
    const btn = container?.querySelector<HTMLButtonElement>('[data-testid="connect-many-copy"]');
    await act(async () => btn?.click());
    await vi.waitFor(() =>
      expect(
        container?.querySelector('[data-testid="connect-many-copy-problem"]')?.textContent,
      ).toBe(translate("en", "error.system.fileBusy")),
    );
    expect(useNotices.getState().errors).toHaveLength(0);

    await act(async () => btn?.click());
    await vi.waitFor(() =>
      expect(container?.querySelector('[data-testid="connect-many-copy-problem"]')).toBeNull(),
    );
  });

  test("Place 9: RoleSelect without onSave shows problem in place and lets the same choice retry", async () => {
    useAppStore.setState({
      settings: {
        user: { chatModel: { providerId: "p1", modelId: "m1" } },
        device: { language: "en" },
      } as never,
    });
    const saveSettings = vi
      .spyOn(useAppStore.getState(), "saveSettings")
      .mockRejectedValueOnce(new Error("SQLITE_FULL: database or disk is full"))
      .mockResolvedValueOnce(undefined);
    try {
      await render(
        createElement(RoleSelect, {
          id: "role-answers",
          providers: [
            { id: "p1", kind: "anthropic", name: "Anthropic", service: "anthropic" } as never,
          ],
          groups: [
            {
              provider: { id: "p1", kind: "anthropic", name: "Anthropic", service: "anthropic" },
              models: ["m1", "m2"],
              cloud: [],
            } as never,
          ],
        }),
      );
      const select = container?.querySelector<HTMLSelectElement>(
        '[data-testid="model-default-chatModel"]',
      );
      const pickSelect = async (value: string) => {
        await act(async () => {
          if (!select) return;
          for (const option of [...select.querySelectorAll("option")]) {
            option.selected = option.getAttribute("value") === value;
          }
          select.dispatchEvent(new win.Event("change", { bubbles: true }));
        });
      };
      await pickSelect("p1\nm2");
      await vi.waitFor(() =>
        expect(
          container?.querySelector('[data-testid="model-default-chatModel-problem"]')?.textContent,
        ).toContain(translate("en", "error.system.full")),
      );
      expect(useNotices.getState().errors).toHaveLength(0);
      expect(select?.value).toBe("p1\nm1");

      await pickSelect("p1\nm2");
      await vi.waitFor(() =>
        expect(
          container?.querySelector('[data-testid="model-default-chatModel-problem"]'),
        ).toBeNull(),
      );
    } finally {
      saveSettings.mockRestore();
    }
  });

  test("Place 10: failed getMindStyle shows problem inside MindStyleFoot and clears on retry", async () => {
    useMindStylePanel.setState({ open: { mindId: "mind-style-1", anchor: null } });
    mocks.getMindStyle
      .mockRejectedValueOnce(new Error("SQLITE_BUSY: database is locked"))
      .mockResolvedValueOnce({ font: "default", size: "default", lineSpacing: "default" });
    mocks.setMindStyle.mockResolvedValueOnce({
      font: "serif",
      size: "default",
      lineSpacing: "default",
    });

    await render(createElement(MindStyleFoot, { mindId: "mind-style-1", close: () => undefined }));
    await act(async () => {
      await chooseFont("mind-style-1", "serif");
    });
    expect(container?.querySelector('[data-testid="mind-style-problem"]')?.textContent).toBe(
      translate("en", "error.system.busy"),
    );
    expect(useNotices.getState().errors).toHaveLength(0);

    await act(async () => {
      await chooseFont("mind-style-1", "serif");
    });
    expect(container?.querySelector('[data-testid="mind-style-problem"]')).toBeNull();
  });

  test("PageMenu style submenu: refused Text size shows problem in place without opening MindStylePanel", async () => {
    mocks.getMindStyle.mockResolvedValue({
      font: "default",
      size: "default",
      lineSpacing: "default",
    });
    mocks.setMindStyle
      .mockRejectedValueOnce(new Error("ENOSPC: no space left on device, write"))
      .mockResolvedValueOnce({ font: "default", size: "large", lineSpacing: "default" });

    await render(
      createElement(MindStyleChoices, {
        mindId: "mind-page-style",
        close: () => undefined,
        onOtherFonts: () => undefined,
        onCustomLineSpacing: () => undefined,
      }),
    );

    const largeBtn = container?.querySelector<HTMLButtonElement>(
      '[data-testid="mind-style-size-large"]',
    );
    expect(largeBtn).not.toBeNull();
    await act(async () => largeBtn?.click());
    await vi.waitFor(() =>
      expect(container?.querySelector('[data-testid="mind-style-problem"]')?.textContent).toBe(
        translate("en", "error.system.full"),
      ),
    );
    expect(useNotices.getState().errors).toHaveLength(0);

    await act(async () => largeBtn?.click());
    await vi.waitFor(() =>
      expect(container?.querySelector('[data-testid="mind-style-problem"]')).toBeNull(),
    );
  });

  test("Other fonts picker: refused font keeps picker open with problem in place, and closes at once on success", async () => {
    const openPopovers = new WeakSet<Element>();
    const proto = win.HTMLElement.prototype as unknown as Record<string, unknown>;
    const origShow = proto.showPopover;
    const origHide = proto.hidePopover;
    const elProto = win.Element.prototype as unknown as {
      matches: (this: Element, selector: string) => boolean;
    };
    const origMatches = elProto.matches;
    const origQueryLocalFonts = (win as unknown as Record<string, unknown>).queryLocalFonts;
    const origCheckVisibility = proto.checkVisibility;
    proto.showPopover = function (this: Element) {
      openPopovers.add(this);
    };
    proto.hidePopover = function (this: Element) {
      openPopovers.delete(this);
    };
    proto.checkVisibility = () => true;
    elProto.matches = function (this: Element, selector: string) {
      if (selector === ":popover-open") return openPopovers.has(this);
      return origMatches.call(this, selector);
    };
    (win as unknown as Record<string, unknown>).queryLocalFonts = async () => [
      { family: "Georgia" },
      { family: "Helvetica" },
    ];
    mocks.getMindStyle.mockResolvedValue({
      font: "default",
      size: "default",
      lineSpacing: "default",
    });
    mocks.setMindStyle
      .mockRejectedValueOnce(new Error("SQLITE_BUSY: database is locked"))
      .mockResolvedValueOnce({
        font: { family: "Georgia" },
        size: "default",
        lineSpacing: "default",
      });

    const anchor = dom.createElement("button", {});
    dom.body.appendChild(anchor);
    try {
      useMindStylePanel.setState({
        open: null,
        fonts: { mindId: "mind-font-picker", anchor: anchor as unknown as HTMLButtonElement },
        spacing: null,
      });
      await render(createElement(StrictMode, null, createElement(MindStyleHost)));
      await vi.waitFor(() =>
        expect(
          dom.body.querySelector('[data-testid="mind-style-font-option"][data-font="Georgia"]'),
        ).not.toBeNull(),
      );

      const georgia = dom.body.querySelector<HTMLElement>(
        '[data-testid="mind-style-font-option"][data-font="Georgia"]',
      );
      await act(async () => georgia?.click());
      await vi.waitFor(() =>
        expect(dom.body.querySelector('[data-testid="mind-style-font-problem"]')?.textContent).toBe(
          translate("en", "error.system.busy"),
        ),
      );
      expect(useMindStylePanel.getState().fonts).not.toBeNull();
      expect(useNotices.getState().errors).toHaveLength(0);

      await act(async () => georgia?.click());
      await vi.waitFor(() => expect(useMindStylePanel.getState().fonts).toBeNull());
      expect(useNotices.getState().errors).toHaveLength(0);
    } finally {
      anchor.remove();
      proto.showPopover = origShow;
      proto.hidePopover = origHide;
      proto.checkVisibility = origCheckVisibility;
      elProto.matches = origMatches;
      (win as unknown as Record<string, unknown>).queryLocalFonts = origQueryLocalFonts;
    }
  });

  test("Search the web from sentence card: propagates refused askInNote and askAgent without general notice while sendInNote keeps reporting", async () => {
    const pairing = {
      id: "pair-web",
      name: "Claude Code",
      client: "claude-code",
      folderIds: [],
      propose: false,
    } as unknown as AgentPairing;

    mocks.listNoteAgents.mockResolvedValueOnce([pairing]);
    mocks.askInNote.mockRejectedValueOnce(new Error("ENOSPC: no space left on device, write"));
    await expect(searchWebWithOwnAi("mind-web-1", "Revenue grew 12%.")).rejects.toThrow(
      "no space left on device",
    );
    expect(useNotices.getState().errors).toHaveLength(0);

    mocks.listNoteAgents.mockResolvedValueOnce([]);
    mocks.listAgentsToAsk.mockResolvedValueOnce([pairing]);
    mocks.askAgent.mockRejectedValueOnce(new Error("SQLITE_BUSY: database is locked"));
    await expect(searchWebWithOwnAi("mind-web-1", "Revenue grew 12%.")).rejects.toThrow(
      "database is locked",
    );
    expect(useNotices.getState().errors).toHaveLength(0);

    mocks.askInNote.mockRejectedValueOnce(new Error("SQLITE_BUSY: database is locked"));
    const went = await sendInNote(
      "mind-web-1",
      { words: "Plain note ask", quote: "", selection: null },
      async () => false,
    );
    expect(went).toBe(false);
    expect(useNotices.getState().errors).toHaveLength(1);
  });

  test("noteItemTarget ignores an empty targetId when a first file check stops before making a target", () => {
    const item = { kind: "file", documentId: "doc-empty-target", contentHash: "h1" } as const;
    noteItemTarget(item, "");
    expect(getItemTarget(item)).toBeNull();
    noteItemTarget(item, "check-target-1");
    expect(getItemTarget(item)).toBe("check-target-1");
    noteItemTarget(item, "");
    expect(getItemTarget(item)).toBe("check-target-1");
  });

  test("NoteAsk keeps a refused question in the input with the reason above it, persists across remount, dismisses on Escape or button, and stays out of general notices", async () => {
    const mindId = "mind-ask-refused";
    const pairing = {
      id: "pair-refused",
      name: "Claude Code",
      client: "claude-code",
      folderIds: ["__all__"],
      propose: false,
      lastUsedAt: null,
      createdAt: "2026-12-28T00:00:00.000Z",
    } as AgentPairing;
    const prevAskable = useAskable.getState();
    const editor = new Editor({
      element: dom.createElement("div", {}),
      extensions: noteExtensions(),
      content: {
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text: "Harbour tide log." }] }],
      },
    });

    mocks.listNoteAgents.mockResolvedValue([pairing]);
    mocks.listAgentsToAsk.mockResolvedValue([pairing]);
    putNoteAgents(mindId, [pairing]);
    setNoteDraft(mindId, "north quay check");
    mocks.askInNote.mockRejectedValueOnce(new Error("ENOSPC: no space left on device, write"));

    try {
      await render(createElement(NoteAsk, { mindId, editor }));
      const sendBtn = container?.querySelector<HTMLButtonElement>('[data-testid="note-ask-send"]');
      expect(sendBtn).not.toBeNull();
      await act(async () => sendBtn?.click());

      const expectedReason = translate("en", "error.system.full");
      await vi.waitFor(() => {
        const pill = container?.querySelector('[data-testid="note-ask-pill"][data-state="failed"]');
        expect(pill).not.toBeNull();
        expect(pill?.querySelector('[role="alert"]')?.textContent).toContain(expectedReason);
      });
      expect(mocks.askInNote).toHaveBeenCalledTimes(1);
      expect(mocks.logError).toHaveBeenCalled();
      const input = container?.querySelector<HTMLTextAreaElement>('[data-testid="note-ask-input"]');
      expect(input?.value).toBe("north quay check");
      expect(useNoteColumns.getState().draftByMind[mindId]).toBe("north quay check");
      expect(useNotices.getState().errors).toHaveLength(0);

      // Switching away and returning keeps the error visible until dismissed.
      await act(async () => root?.render(null));
      await act(async () => root?.render(createElement(NoteAsk, { mindId, editor })));
      expect(
        container?.querySelector(
          '[data-testid="note-ask-pill"][data-state="failed"] [role="alert"]',
        )?.textContent,
      ).toContain(expectedReason);

      // Pressing Escape in the input dismisses the send error without losing the typed draft.
      const remountedInput = container?.querySelector<HTMLTextAreaElement>(
        '[data-testid="note-ask-input"]',
      );
      await act(async () => {
        remountedInput?.dispatchEvent(
          Object.assign(new win.Event("keydown", { bubbles: true, cancelable: true }), {
            key: "Escape",
          }),
        );
      });
      expect(
        container?.querySelector('[data-testid="note-ask-pill"][data-state="failed"]'),
      ).toBeNull();
      expect(remountedInput?.value).toBe("north quay check");

      // A second refusal can also be dismissed via the inline dismiss button.
      mocks.askInNote.mockRejectedValueOnce(new Error("ENOSPC: no space left on device, write"));
      const retryBtn = container?.querySelector<HTMLButtonElement>('[data-testid="note-ask-send"]');
      await act(async () => retryBtn?.click());
      await vi.waitFor(() => {
        expect(
          container?.querySelector('[data-testid="note-ask-send-problem-dismiss"]'),
        ).not.toBeNull();
      });
      const dismissBtn = container?.querySelector<HTMLButtonElement>(
        '[data-testid="note-ask-send-problem-dismiss"]',
      );
      await act(async () => dismissBtn?.click());
      expect(
        container?.querySelector('[data-testid="note-ask-pill"][data-state="failed"]'),
      ).toBeNull();
      expect(
        container?.querySelector<HTMLTextAreaElement>('[data-testid="note-ask-input"]')?.value,
      ).toBe("north quay check");
    } finally {
      editor.destroy();
      clearNoteAskSendError(mindId);
      setNoteDraft(mindId, "");
      useAskable.setState(prevAskable, true);
    }
  });
});
