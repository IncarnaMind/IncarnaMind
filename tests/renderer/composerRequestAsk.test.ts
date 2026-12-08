import { DOMParser } from "linkedom";
import { act, type ComponentType, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type {
  AgentPairing,
  AskAgentInput,
  AskInConversationInput,
  Conversation,
  ConversationAnswer,
  LibrarySnapshot,
} from "../../src/core/api";

/*
 * Asks from outside the composer box (the Library page, ⌘K, meeting starters) share the box's own
 * queue while an Answer is streaming (#2866, #1741): visible "Asks next, when this Answer ends ·
 * Cancel", one waiting slot (a newer ask replaces the earlier one), unsent draft untouched, and the
 * `stayed()` guard on conversation switch. When only the User's own AI is set up, the Library ask
 * hands off via `askFirstAgent` instead of touching the built-in queue.
 */

let root: Root | null = null;
let container: HTMLElement;
let askedInputs: AskInConversationInput[] = [];
let stoppedAnswers: { conversationId: string; answerId: string }[] = [];
let agentAsks: AskAgentInput[] = [];
let agentList: AgentPairing[] = [];

const AT = "2026-10-30T00:00:00.000Z";

const conversation = (id: string): Conversation => ({
  id,
  title: id,
  autoTitle: "",
  folderId: null,
  askedFrom: [],
  createdAt: AT,
  updatedAt: AT,
});

const answerMessage = (
  conversationId: string,
  status: ConversationAnswer["status"],
): ConversationAnswer => ({
  kind: "answer",
  id: "ans-1",
  conversationId,
  questionId: "q-1",
  text: "Streaming answer...",
  citations: [],
  figures: [],
  analyses: [],
  model: null,
  status,
  errorKind: null,
  errorMessage: null,
  errorSignInRoute: null,
  errorTooLong: null,
  citationSupport: null,
  toolCalls: [],
  textOrigin: null,
  read: null,
  steps: null,
  createdAt: AT,
  updatedAt: AT,
});

const emptyLibrary = (): LibrarySnapshot =>
  ({
    groups: [],
    assignments: [],
    asksFor: [],
    settings: { automatic: false, taggingStopped: [] },
  }) as unknown as LibrarySnapshot;

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

beforeEach(async () => {
  const document = new DOMParser().parseFromString(
    "<html><head></head><body></body></html>",
    "text/html",
  );
  const window = document.defaultView;
  Object.assign(window, { location: { search: "?testAssistantPanel=1" } });
  askedInputs = [];
  stoppedAnswers = [];
  agentAsks = [];
  agentList = [];

  const bridge = new Proxy(
    {
      on: () => () => undefined,
      wallOfTurn: () => Promise.resolve(null),
      askInConversation: (input: AskInConversationInput) => {
        askedInputs.push(input);
        return Promise.resolve({
          asked: true,
          conversation: conversation(input.conversationId ?? "conv-1"),
          questionId: `q-${askedInputs.length}`,
          answerId: `ans-${askedInputs.length + 1}`,
        });
      },
      stopConversationAnswer: (input: { conversationId: string; answerId: string }) => {
        stoppedAnswers.push(input);
        return Promise.resolve();
      },
      getConversation: (id: string) =>
        Promise.resolve({ conversation: conversation(id), messages: [] }),
      changeLayout: () => Promise.resolve(),
      listAgentsToAsk: () => Promise.resolve(agentList),
      ownAiRunsHere: () => Promise.resolve([]),
      askAgent: (input: AskAgentInput) => {
        agentAsks.push(input);
        return Promise.resolve({ kind: "opened", text: input.ask.kind });
      },
    },
    {
      get: (each, name) =>
        name in each ? each[name as keyof typeof each] : () => new Promise(() => undefined),
    },
  );
  Object.assign(window.HTMLElement.prototype, {
    getClientRects: () => [{ width: 100, height: 20 }],
    setSelectionRange: () => undefined,
  });
  Object.assign(window, {
    incarnamind: bridge,
    incarnamindFiles: bridge,
    reportError: () => undefined,
  });
  const globals: Record<string, unknown> = {
    document,
    window,
    HTMLElement: window.HTMLElement,
    HTMLTextAreaElement: window.HTMLTextAreaElement,
    Element: window.Element,
    Event: window.Event,
    Node: window.Node,
    MutationObserver: window.MutationObserver,
    ResizeObserver: class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
    getComputedStyle: () => ({
      columnGap: "0",
      paddingLeft: "0",
      paddingRight: "0",
      getPropertyValue: () => "",
    }),
    requestAnimationFrame: (run: () => void) => {
      run();
      return 0;
    },
    cancelAnimationFrame: () => undefined,
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  for (const [name, value] of Object.entries(globals)) vi.stubGlobal(name, value);
  container = document.createElement("div", {});
  document.body.append(container);
  root = createRoot(container);

  await import("../../src/renderer/src/commands/app");
  const { useAppStore } = await import("../../src/renderer/src/store");
  const { useAskQueue } = await import("../../src/renderer/src/askQueue");
  const { useComposer } = await import("../../src/renderer/src/composer");
  const { useAnswers } = await import("../../src/renderer/src/answers");
  const { useConversations } = await import("../../src/renderer/src/conversations");

  useAskQueue.setState({ waiting: null });
  useComposer.setState({ drafts: {}, focusWanted: false, askWanted: null });
  useAnswers.setState({ writing: new Set() });
  useConversations.setState({
    list: [conversation("conv-1"), conversation("conv-2")],
    openId: "conv-1",
    messages: [],
    asking: null,
    askingReads: null,
    stopWanted: false,
    sought: null,
  });
  useAppStore.setState({
    documents: [],
    minds: [],
    library: emptyLibrary(),
    skills: [],
    chatReadiness: { ready: true },
    settings: { language: "en", device: {}, user: {} },
    reportError: () => undefined,
  } as never);
});

afterEach(async () => {
  await act(() => root?.unmount());
  root = null;
  container.remove();
  vi.unstubAllGlobals();
});

async function mountComposer(extra?: ReturnType<typeof createElement>) {
  const composerPath = "../../src/renderer/src/editor/Composer.tsx";
  const { Composer }: { Composer: ComponentType<{ mind: null }> } = await import(composerPath);
  await act(async () => {
    root?.render(
      extra
        ? createElement("div", null, extra, createElement(Composer, { mind: null }))
        : createElement(Composer, { mind: null }),
    );
  });
  await flush();
}

async function setStreaming(status: ConversationAnswer["status"] | null) {
  const { useConversations } = await import("../../src/renderer/src/conversations");
  await act(async () => {
    useConversations.setState({
      messages: status === null ? [] : [answerMessage("conv-1", status)],
    });
  });
  await flush();
}

const queuedLine = () => container.querySelector('[data-testid="ask-queued"]');
const cancelButton = () =>
  container.querySelector<HTMLButtonElement>('[data-testid="ask-queued-cancel"]');

describe("asks from outside the composer box while an Answer streams", () => {
  test("case 1: Library ask queues in sight; Cancel stops it; otherwise asked on done and after Stop", async () => {
    const { useComposer } = await import("../../src/renderer/src/composer");
    const { useAskQueue } = await import("../../src/renderer/src/askQueue");
    const { stopWriting } = await import("../../src/renderer/src/conversations");

    await setStreaming("streaming");
    await mountComposer();

    // Streaming, nothing queued: Library ask shows the queued line at once.
    await act(async () => useComposer.getState().requestAsk("harbour tide tables"));
    await flush();
    expect(queuedLine()?.textContent).toContain("Asks next, when this Answer ends");
    expect(useAskQueue.getState().waiting?.input.text).toBe("harbour tide tables");
    expect(askedInputs).toHaveLength(0);

    // Cancel removes the queued line, puts its words in the box unsent, and nothing is asked on done.
    const { NO_MIND } = await import("../../src/renderer/src/composer");
    await act(async () => {
      cancelButton()?.click();
    });
    await flush();
    expect(queuedLine()).toBeNull();
    expect(useAskQueue.getState().waiting).toBeNull();
    expect(useComposer.getState().draft(NO_MIND).text).toBe("harbour tide tables");
    await setStreaming("done");
    expect(askedInputs).toHaveLength(0);

    // Left alone, the queued ask runs when the Answer finishes.
    await act(async () => useComposer.getState().update(NO_MIND, { text: "" }));
    await setStreaming("streaming");
    await act(async () => useComposer.getState().requestAsk("harbour tide tables"));
    await flush();
    expect(queuedLine()).not.toBeNull();
    await setStreaming("done");
    expect(askedInputs.map((each) => each.text)).toEqual(["harbour tide tables"]);
    expect(queuedLine()).toBeNull();

    // After Stop, the queued ask runs next.
    askedInputs = [];
    await setStreaming("streaming");
    await act(async () => useComposer.getState().requestAsk("after stop tide"));
    await flush();
    expect(queuedLine()).not.toBeNull();
    stopWriting();
    expect(stoppedAnswers).toEqual([{ conversationId: "conv-1", answerId: "ans-1" }]);
    await setStreaming("stopped");
    expect(askedInputs.map((each) => each.text)).toEqual(["after stop tide"]);
    expect(queuedLine()).toBeNull();
  });

  test("case 2: a Library ask returns a displaced queued Question (with pastes, quotes, and any unsent draft) to the box", async () => {
    const { NO_MIND, useComposer } = await import("../../src/renderer/src/composer");
    const { queueAsk, useAskQueue } = await import("../../src/renderer/src/askQueue");
    const { noMoveSince } = await import("../../src/renderer/src/conversations");

    await setStreaming("streaming");
    await mountComposer();

    const paste = {
      id: "paste-1",
      text: "Long pasted passage",
      place: { mindId: null, conversationId: "conv-1" },
    };
    const quote = {
      documentId: "doc-1",
      documentName: "Tides",
      quote: "Spring tides happen at new moon.",
      pageFrom: 1,
      pageTo: 1,
      location: null,
    };

    // A typed Question (with pastes and quotes) is already queued in the single waiting slot.
    await act(async () => {
      queueAsk({
        input: { mindId: null, text: "typed first", quotes: [quote] },
        draft: {
          text: "typed first",
          pastes: [paste],
          skill: null,
          analyse: false,
          quotes: [quote],
        },
        stayed: noMoveSince(),
      });
    });
    await flush();
    expect(useAskQueue.getState().waiting?.input.text).toBe("typed first");
    expect(container.querySelectorAll('[data-testid="ask-queued"]')).toHaveLength(1);

    // Library ask takes the slot and returns the displaced Question to the box unsent.
    await act(async () => useComposer.getState().requestAsk("from library"));
    await flush();
    expect(container.querySelectorAll('[data-testid="ask-queued"]')).toHaveLength(1);
    expect(useAskQueue.getState().waiting?.input.text).toBe("from library");
    const returned = useComposer.getState().draft(NO_MIND);
    expect(returned.text).toBe("typed first");
    expect(returned.pastes).toEqual([paste]);
    expect(returned.quotes).toEqual([quote]);

    await setStreaming("done");
    expect(askedInputs.map((each) => each.text)).toEqual(["from library"]);
    expect(useComposer.getState().draft(NO_MIND).text).toBe("typed first");

    // Same when the box also holds an unsent draft: both are kept, displaced queued words first.
    askedInputs = [];
    await setStreaming("streaming");
    await act(async () => {
      useComposer.getState().update(NO_MIND, { text: "unsent draft", pastes: [], quotes: [] });
      queueAsk({
        input: { mindId: null, text: "queued before" },
        draft: {
          text: "queued before",
          pastes: [paste],
          skill: null,
          analyse: false,
          quotes: [quote],
        },
        stayed: noMoveSince(),
      });
    });
    await flush();
    await act(async () => useComposer.getState().requestAsk("second from library"));
    await flush();
    expect(useAskQueue.getState().waiting?.input.text).toBe("second from library");
    const merged = useComposer.getState().draft(NO_MIND);
    expect(merged.text).toBe("queued before\nunsent draft");
    expect(merged.pastes).toEqual([paste]);
    expect(merged.quotes).toEqual([quote]);

    await setStreaming("done");
    expect(askedInputs.map((each) => each.text)).toEqual(["second from library"]);
    expect(useComposer.getState().draft(NO_MIND).text).toBe("queued before\nunsent draft");
  });

  test("case 3: an unsent draft in the composer box stays untouched", async () => {
    const { NO_MIND, useComposer } = await import("../../src/renderer/src/composer");

    await setStreaming("streaming");
    await mountComposer();

    await act(async () => useComposer.getState().update(NO_MIND, { text: "my unsent draft" }));
    await act(async () => useComposer.getState().requestAsk("from library"));
    await flush();
    expect(queuedLine()).not.toBeNull();
    expect(useComposer.getState().draft(NO_MIND).text).toBe("my unsent draft");

    await setStreaming("done");
    expect(askedInputs.map((each) => each.text)).toEqual(["from library"]);
    expect(useComposer.getState().draft(NO_MIND).text).toBe("my unsent draft");
  });

  test("case 4: switching conversations while queued cancels asking into the other conversation", async () => {
    const { NO_MIND, useComposer } = await import("../../src/renderer/src/composer");
    const { useAskQueue } = await import("../../src/renderer/src/askQueue");
    const { openConversation, startNewChat } = await import("../../src/renderer/src/conversations");

    await setStreaming("streaming");
    await mountComposer();

    await act(async () => useComposer.getState().requestAsk("stay in conv-1"));
    await flush();
    expect(queuedLine()).not.toBeNull();

    await act(async () => {
      await openConversation("conv-2");
    });
    await flush();
    expect(useAskQueue.getState().waiting).toBeNull();
    expect(queuedLine()).toBeNull();
    expect(askedInputs).toHaveLength(0);

    // Same when starting a new chat.
    await act(async () => useComposer.getState().update(NO_MIND, { text: "" }));
    await setStreaming("streaming");
    await act(async () => useComposer.getState().requestAsk("stay before new chat"));
    await flush();
    await act(async () => startNewChat());
    await flush();
    expect(useAskQueue.getState().waiting).toBeNull();
    expect(askedInputs).toHaveLength(0);
  });

  test("case 5: with no Answer streaming, requestAsk asks at once without queuing", async () => {
    const { useComposer } = await import("../../src/renderer/src/composer");
    const { useAskQueue } = await import("../../src/renderer/src/askQueue");

    await setStreaming(null);
    await mountComposer();

    await act(async () => useComposer.getState().requestAsk("ask immediately"));
    await flush();
    expect(queuedLine()).toBeNull();
    expect(useAskQueue.getState().waiting).toBeNull();
    expect(askedInputs.map((each) => each.text)).toEqual(["ask immediately"]);
  });

  test("case 6: ⌘K ask and meeting starters queue through the exact same path while streaming", async () => {
    const { useAskQueue } = await import("../../src/renderer/src/askQueue");
    const { runItem } = await import("../../src/renderer/src/palette");
    const startersPath = "../../src/renderer/src/components/assistant/MeetingStarters.tsx";
    const { MeetingStarters }: { MeetingStarters: ComponentType } = await import(startersPath);

    await setStreaming("streaming");
    await mountComposer(createElement(MeetingStarters));

    // Command palette "Ask about …"
    await act(async () => {
      await runItem({ kind: "ask", key: "ask:tides", text: "from palette", name: "Ask", meta: "" });
    });
    await flush();
    expect(queuedLine()).not.toBeNull();
    expect(useAskQueue.getState().waiting?.input.text).toBe("from palette");
    await setStreaming("done");
    expect(askedInputs.map((each) => each.text)).toEqual(["from palette"]);

    // Meeting starter button
    askedInputs = [];
    await setStreaming("streaming");
    const starter = container.querySelector<HTMLButtonElement>('[data-testid="meeting-starter"]');
    const expectedText = starter?.textContent ?? "";
    expect(expectedText).not.toBe("");
    await act(async () => {
      starter?.click();
    });
    await flush();
    expect(queuedLine()).not.toBeNull();
    expect(useAskQueue.getState().waiting?.input.text).toBe(expectedText);
    await setStreaming("done");
    expect(askedInputs.map((each) => each.text)).toEqual([expectedText]);
  });

  test("case 7: with only the User's own AI, askFirstAgent hands off via link without touching the built-in queue", async () => {
    const { useAppStore } = await import("../../src/renderer/src/store");
    const { useAskQueue } = await import("../../src/renderer/src/askQueue");
    const { useComposer } = await import("../../src/renderer/src/composer");
    const { hiddenForOwnAiNow } = await import("../../src/renderer/src/ownAiPanel");
    const { askFirstAgent } = await import("../../src/renderer/src/askYourAi");

    agentList = [{ id: "claude-1", name: "Claude Code", client: "claude-code" } as AgentPairing];
    useAppStore.setState({ chatReadiness: { ready: false, reason: "no-provider" } } as never);
    expect(hiddenForOwnAiNow()).toBe(true);

    const went = await askFirstAgent(null, { kind: "question", text: "harbour tide tables" });
    expect(went).toBe("asked");
    expect(agentAsks).toEqual([
      {
        pairingId: "claude-1",
        mindId: null,
        ask: { kind: "question", text: "harbour tide tables" },
        onScreen: [],
        scope: null,
      },
    ]);
    expect(useAskQueue.getState().waiting).toBeNull();
    expect(useComposer.getState().askWanted).toBeNull();
    expect(askedInputs).toHaveLength(0);
  });
});
