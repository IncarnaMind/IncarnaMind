import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { ChatProvider, Conversation, ConversationContent } from "../../src/core/api";
import { translate } from "../../src/shared/i18n";

const NOW = "2026-12-09T09:00:00.000Z";

const PROVIDER: ChatProvider = {
  id: "prov-1",
  kind: "anthropic",
  catalogId: "anthropic",
  endpoint: "global",
  baseUrl: null,
  hasApiKey: true,
  service: null,
};

const CONVERSATION_ONE: Conversation = {
  id: "conv-1",
  title: "North pier schedule",
  autoTitle: "",
  askedFrom: [],
  folderId: null,
  createdAt: NOW,
  updatedAt: NOW,
};

const CONVERSATION_TWO: Conversation = {
  id: "conv-2",
  title: "Ferry tariffs",
  autoTitle: "",
  askedFrom: [],
  folderId: null,
  createdAt: NOW,
  updatedAt: NOW,
};

const CONTENT_BY_ID = new Map<string, ConversationContent>([
  [
    "conv-1",
    {
      conversation: CONVERSATION_ONE,
      messages: [
        {
          id: "q-1",
          conversationId: "conv-1",
          kind: "question",
          text: "When does the north pier gate close?",
          scope: null,
          askedFrom: null,
          focus: null,
          quotes: [],
          forcedSkill: null,
          analyse: false,
          model: { providerId: "prov-1", modelId: "claude-sonnet-4-6" },
          createdAt: NOW,
        },
        {
          id: "a-1",
          conversationId: "conv-1",
          kind: "answer",
          questionId: "q-1",
          status: "done",
          text: "The north pier gate closes at 19:00 in winter.",
          citations: [],
          figures: [],
          analyses: [],
          toolCalls: [],
          textOrigin: null,
          read: null,
          steps: null,
          model: { providerId: "prov-1", modelId: "claude-sonnet-4-6" },
          citationSupport: null,
          errorKind: null,
          errorMessage: null,
          errorSignInRoute: null,
          errorTooLong: null,
          createdAt: NOW,
          updatedAt: NOW,
        },
      ],
    },
  ],
  [
    "conv-2",
    {
      conversation: CONVERSATION_TWO,
      messages: [
        {
          id: "q-2",
          conversationId: "conv-2",
          kind: "question",
          text: "What is the peak fare?",
          scope: null,
          askedFrom: null,
          focus: null,
          quotes: [],
          forcedSkill: null,
          analyse: false,
          model: null,
          createdAt: NOW,
        },
        {
          id: "a-2",
          conversationId: "conv-2",
          kind: "answer",
          questionId: "q-2",
          status: "failed",
          text: "",
          citations: [],
          figures: [],
          analyses: [],
          toolCalls: [],
          textOrigin: null,
          read: null,
          steps: null,
          model: { providerId: "prov-1", modelId: "gpt-4o-secret-model" },
          citationSupport: null,
          errorKind: "rate-limit",
          errorMessage: "Rate limited on gpt-4o-secret-model",
          errorSignInRoute: null,
          errorTooLong: null,
          createdAt: NOW,
          updatedAt: NOW,
        },
      ],
    },
  ],
]);

let conversationsList: Conversation[] = [CONVERSATION_ONE, CONVERSATION_TWO];
const listeners = new Map<string, Set<(...args: unknown[]) => void>>();

const bridge = {
  getConversation: vi.fn(async (id: string) => {
    const content = CONTENT_BY_ID.get(id);
    if (!content) throw new Error("Not found");
    return content;
  }),
  listConversations: vi.fn(async () => conversationsList),
  resolveReference: vi.fn(async (ref: { artifactId: string }) => ({
    status: "available" as const,
    name: CONTENT_BY_ID.get(ref.artifactId)?.conversation.title ?? "",
  })),
  changeLayout: vi.fn(async () => undefined),
  on: (event: string, listener: (...args: unknown[]) => void) => {
    const set = listeners.get(event) ?? new Set();
    set.add(listener);
    listeners.set(event, set);
    return () => set.delete(listener);
  },
};

const emit = (event: string, ...args: unknown[]) => {
  for (const listener of listeners.get(event) ?? []) listener(...args);
};

const methods = new Proxy(bridge, {
  get: (target, key) =>
    key in target ? target[key as keyof typeof target] : () => Promise.resolve(undefined),
});

Object.assign(globalThis, {
  window: {
    location: { search: "" },
    incarnamind: methods,
    incarnamindFiles: methods,
  },
});

const { openConversation, useConversations } = await import("../../src/renderer/src/conversations");
const {
  closeOldConversation,
  closeOldConversationIf,
  openOldConversation,
  useOldConversationSheet,
} = await import("../../src/renderer/src/oldConversationSheet");
const { openOrigin } = await import("../../src/renderer/src/editor/originActions");
await import("../../src/renderer/src/findingKinds");
const { askGroup, findings } = await import("../../src/renderer/src/palette");
const { useAppStore } = await import("../../src/renderer/src/store");

const t = (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) =>
  translate("en", key, params);

describe("read-only sheet for old assistant conversations (#4273)", () => {
  beforeEach(() => {
    conversationsList = [CONVERSATION_ONE, CONVERSATION_TWO];
    useConversations.setState({
      list: conversationsList,
      openId: null,
      messages: [],
      sought: null,
    });
    closeOldConversation();
    bridge.getConversation.mockClear();
    bridge.changeLayout.mockClear();
    bridge.resolveReference.mockClear();
  });

  afterEach(() => {
    closeOldConversation();
  });

  test("openConversation routes to the read-only sheet without touching useConversations or saved layout", async () => {
    const opened = await openConversation("conv-1", "a-1");
    expect(opened).toBe(true);
    const sheet = useOldConversationSheet.getState();
    expect(sheet.openId).toBe("conv-1");
    expect(sheet.conversation?.title).toBe("North pier schedule");
    expect(sheet.messages).toHaveLength(2);
    expect(sheet.sought).toBe("a-1");
    expect(useConversations.getState().openId).toBeNull();
    expect(bridge.changeLayout).not.toHaveBeenCalled();
  });

  test("a late read after a newer open or a close is dropped", async () => {
    const deferred = Promise.withResolvers<ConversationContent>();
    bridge.getConversation.mockImplementationOnce(() => deferred.promise);
    const first = openOldConversation("conv-1");
    const second = openOldConversation("conv-2");
    expect(await second).toBe(true);
    expect(useOldConversationSheet.getState().openId).toBe("conv-2");

    const one = CONTENT_BY_ID.get("conv-1");
    if (one) deferred.resolve(one);
    expect(await first).toBe(false);
    expect(useOldConversationSheet.getState().openId).toBe("conv-2");

    closeOldConversation();
    expect(useOldConversationSheet.getState().openId).toBeNull();
  });

  test("the palette lists old conversations for every profile, while never offering Ask", () => {
    // Profile with no model in the app.
    useAppStore.setState({ chatReadiness: { ready: false, reason: "no-provider" } });
    const withoutModel = findings(t);
    const namesWithout = withoutModel.kinds
      .find(({ kind }) => kind.kind === "conversation")
      ?.objects.map((each) => each.name);
    expect(namesWithout).toEqual(["North pier schedule", "Ferry tariffs"]);
    expect(askGroup("north pier", "New chat", t)).toEqual([]);

    // Profile with a model in the app.
    useAppStore.setState({
      chatReadiness: {
        ready: true,
        provider: PROVIDER,
        modelId: "claude-sonnet-4-6",
        consent: "accepted",
      },
    });
    const withModel = findings(t);
    const namesWith = withModel.kinds
      .find(({ kind }) => kind.kind === "conversation")
      ?.objects.map((each) => each.name);
    expect(namesWith).toEqual(["North pier schedule", "Ferry tariffs"]);
    expect(askGroup("north pier", "New chat", t)).toEqual([]);
  });

  test("openOrigin opens the conversation in the read-only sheet at the linked Answer", async () => {
    await openOrigin({
      from: {
        artifactKind: "conversation",
        artifactId: "conv-1",
        anchor: { kind: "message", messageId: "a-1" },
      },
      question: "When does the north pier gate close?",
    });
    expect(useOldConversationSheet.getState().openId).toBe("conv-1");
    expect(useOldConversationSheet.getState().sought).toBe("a-1");
    expect(useConversations.getState().openId).toBeNull();
    expect(bridge.changeLayout).not.toHaveBeenCalled();
  });

  test("deleting the open conversation closes the read-only sheet", async () => {
    await openConversation("conv-1");
    expect(useOldConversationSheet.getState().openId).toBe("conv-1");
    conversationsList = [CONVERSATION_TWO];
    emit("conversations.changed");
    await vi.waitFor(() => {
      expect(useOldConversationSheet.getState().openId).toBeNull();
    });
  });

  test("closeOldConversationIf closes only when the same conversation is still open", async () => {
    await openConversation("conv-1");
    closeOldConversationIf("conv-2");
    expect(useOldConversationSheet.getState().openId).toBe("conv-1");
    closeOldConversationIf("conv-1");
    expect(useOldConversationSheet.getState().openId).toBeNull();
  });
});
