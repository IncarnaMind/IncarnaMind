import { DOMParser } from "linkedom";
import { act, type ComponentType, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import type { NoteTurn } from "../../src/core/api";
import type { Language } from "../../src/core/language";
import { type MessageKey, type MessageParams, translate } from "../../src/shared/i18n";

const mockState = vi.hoisted(() => ({
  language: "en" as Language,
  asked: [] as unknown[],
  failureTurns: [] as unknown[],
}));

vi.mock("../../src/renderer/src/i18n", () => ({
  useT: () => (key: MessageKey, params?: MessageParams) =>
    translate(mockState.language, key, params),
  useLanguage: () => mockState.language,
  translateNow: (key: MessageKey, params?: MessageParams) =>
    translate(mockState.language, key, params),
}));

vi.mock("../../src/renderer/src/core", () => {
  const core = new Proxy(
    {
      on: () => () => undefined,
      askInNote: async (input: unknown) => {
        mockState.asked.push(input);
        return {
          kind: "started",
          pairing: { id: "p1", name: "Claude Code", client: "claude-code" },
          conversationId: "c1",
          turnId: "t-retry",
        };
      },
      discardHeldInNote: async () => undefined,
    },
    {
      get: (target, prop) =>
        prop in target
          ? (target as Record<string, unknown>)[prop as string]
          : () => Promise.resolve([]),
    },
  );
  return { core, files: core };
});

vi.mock("../../src/renderer/src/store", () => {
  const state = {
    minds: [{ id: "m1", title: "Harbour notes", autoTitle: "" }],
    reportError: () => undefined,
    openMind: () => undefined,
    openSettings: () => undefined,
  };
  return {
    useAppStore: Object.assign((selector: (s: typeof state) => unknown) => selector(state), {
      getState: () => state,
      subscribe: () => () => undefined,
    }),
  };
});

vi.mock("@tiptap/react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tiptap/react")>()),
  useEditorState: () => "0\u0001\u0001",
}));
vi.mock("../../src/renderer/src/components/noteAsk/NoteAskPill", () => ({
  EndAction: () => null,
  FailureLine: ({ turn }: { turn?: unknown }) => {
    mockState.failureTurns.push(turn);
    return null;
  },
  failureProblemText: () => "",
  keptLine: () => null,
}));

let root: Root | null = null;
let container: HTMLElement;
let NoteConversationBody: ComponentType<{
  mindId: string;
  pairingId: string;
  conversationId: string | null;
  editor: object;
  agent: string;
  turns: readonly NoteTurn[] | null;
  className: string;
}>;

beforeAll(async () => {
  const columnPath = "../../src/renderer/src/components/noteAsk/NoteColumn.tsx";
  const mod = (await import(/* @vite-ignore */ columnPath)) as {
    NoteConversationBody: typeof NoteConversationBody;
  };
  NoteConversationBody = mod.NoteConversationBody;
});

beforeEach(() => {
  const document = new DOMParser().parseFromString(
    "<html><head></head><body></body></html>",
    "text/html",
  );
  const window = document.defaultView;
  Object.assign(globalThis, {
    document,
    window,
    HTMLElement: window.HTMLElement,
    Element: window.Element,
    Event: window.Event,
    Node: window.Node,
    ResizeObserver: class {
      observe() {}
      disconnect() {}
    },
    getComputedStyle: () => ({ paddingTop: "0", paddingBottom: "0" }),
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  container = globalThis.document.createElement("div");
  globalThis.document.body.appendChild(container);
  root = createRoot(container);
  mockState.language = "en";
  mockState.asked.length = 0;
  mockState.failureTurns.length = 0;
});

afterEach(async () => {
  await act(async () => {
    root?.unmount();
  });
  root = null;
});

describe("NoteConversationBody working fallback without trail", () => {
  const workingTurn: NoteTurn = {
    id: "turn-1",
    mindId: "m1",
    mindTitle: "Harbour notes",
    mindDeleted: false,
    request: "Summarise the crossing",
    quote: "",
    reply: "",
    outcome: "working",
    problem: null,
    at: "2026-12-05T01:00:00.000Z",
    citations: [],
    checkDoc: null,
    questions: [],
    closed: [],
    mode: null,
    changedCount: 0,
  };

  test.each([
    ["en", "Claude Code is working…"],
    ["zh-CN", "Claude Code 正在处理…"],
  ] as const)("interpolates the agent name in %s", async (language, expected) => {
    mockState.language = language;
    await act(async () => {
      root?.render(
        createElement(NoteConversationBody, {
          mindId: "m1",
          pairingId: "p1",
          conversationId: "c1",
          editor: {},
          agent: "Claude Code",
          turns: [workingTurn],
          className: "note-ask-panel-body",
        }),
      );
    });
    const status = container.querySelector('[data-testid="note-column-working"]');
    expect(status?.textContent).toBe(expected);
    expect(status?.textContent).not.toContain("{agent}");
  });

  // protects=Send again, Ask again, not-sent Send, and FailureLine on a stored Write notes turn all carry purpose: meeting-notes through to core.askInNote (#4267); fails_when=any NoteColumn re-ask drops purpose
  test("Send again, Ask again, not-sent Send, and FailureLine carry stored Write notes purpose", async () => {
    const purpose = { kind: "meeting-notes" } as const;
    const baseTurn: NoteTurn = {
      ...workingTurn,
      request: "Write the notes from the call",
      outcome: "stopped",
      purpose,
    };
    const renderTurns = async (turns: NoteTurn[]) => {
      await act(async () => {
        root?.render(
          createElement(NoteConversationBody, {
            mindId: "m1",
            pairingId: "p1",
            conversationId: "c1",
            editor: {},
            agent: "Claude Code",
            turns,
            className: "note-ask-panel-body",
          }),
        );
      });
    };
    const clickButton = async (testId: string) => {
      const btn = container.querySelector(`[data-testid="${testId}"]`) as HTMLButtonElement | null;
      if (!btn) throw new Error(`Missing button ${testId}`);
      await act(async () => {
        btn.click();
        await Promise.resolve();
        await Promise.resolve();
      });
    };

    // 1. Send again on a stopped Write notes turn.
    await renderTurns([{ ...baseTurn, id: "t-stopped" }]);
    await clickButton("note-column-send-again");
    expect(mockState.asked.at(-1)).toMatchObject({
      mindId: "m1",
      conversationId: "c1",
      words: "Write the notes from the call",
      purpose,
    });

    // 2. Ask again on a stopped turn with closed actions.
    await renderTurns([
      {
        ...baseTurn,
        id: "t-closed",
        closed: [{ kind: "read", value: "Transcript" }],
      },
    ]);
    await clickButton("own-ask-again");
    expect(mockState.asked.at(-1)).toMatchObject({
      mindId: "m1",
      conversationId: "c1",
      words: "Write the notes from the call",
      purpose,
    });

    // 3. Not-sent Send on an unsent Write notes turn.
    await renderTurns([{ ...baseTurn, id: "t-unsent", outcome: "unsent" }]);
    await clickButton("note-column-send");
    expect(mockState.asked.at(-1)).toMatchObject({
      mindId: "m1",
      conversationId: "c1",
      words: "Write the notes from the call",
      purpose,
    });

    // 4. Failed turn passes the full turn (including purpose) to FailureLine.
    mockState.failureTurns.length = 0;
    await renderTurns([{ ...baseTurn, id: "t-failed", outcome: "failed", problem: "failed" }]);
    expect(mockState.failureTurns.at(-1)).toMatchObject({
      id: "t-failed",
      request: "Write the notes from the call",
      purpose,
    });
  });
});
