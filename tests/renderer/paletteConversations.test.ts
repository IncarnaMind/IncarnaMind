import { beforeAll, expect, test } from "vitest";
import type {
  ConversationMatch,
  Mind,
  NoteConversationMatch,
  NoteConversationSummary,
} from "../../src/core/api";
import type { Translate } from "../../src/renderer/src/objects";
import type * as Conversations from "../../src/renderer/src/paletteConversations";
import { translate } from "../../src/shared/i18n";

let conversations: typeof Conversations;

beforeAll(async () => {
  const bridge = new Proxy({}, { get: () => () => () => undefined });
  (globalThis as unknown as { window: unknown }).window = {
    incarnamind: bridge,
    incarnamindFiles: bridge,
  };
  conversations = await import("../../src/renderer/src/paletteConversations");
});

const en: Translate = (key, params) => translate("en", key, params);
const AT = "2026-12-01T09:00:00.000Z";

const note: Mind = {
  id: "m-1",
  title: "Harbour budget",
  autoTitle: "",
  kind: "mind",
  createdAt: AT,
  updatedAt: AT,
  folderId: null,
};

const summary = (over: Partial<NoteConversationSummary>): NoteConversationSummary => ({
  id: "c-1",
  pairingId: "p-1",
  agent: "Claude Code",
  title: null,
  notes: [{ mindId: "m-1", title: "Harbour budget", deleted: false }],
  firstRequest: "What does the crane cost?",
  updatedAt: AT,
  running: false,
  ...over,
});

const inNote = (conversation: NoteConversationSummary): NoteConversationMatch => ({
  conversation,
  turnId: "t-2",
  excerpt: "The crane costs 41,250 a year.",
  highlights: [{ start: 4, end: 9 }],
});

test("a Note's conversation opens at the turn that holds the words, and says its Note when it has its own name", () => {
  const [group] = conversations.conversationTextGroup(
    [
      inNote(summary({})),
      inNote(summary({ id: "c-2", title: "Crane costs" })),
      inNote(summary({ id: "c-3", notes: [{ mindId: "m-9", title: "Gone", deleted: true }] })),
    ],
    [note],
    en,
  );
  expect(group?.items).toEqual([
    expect.objectContaining({
      kind: "said",
      name: "Harbour budget",
      meta: "",
      excerpt: "The crane costs 41,250 a year.",
      inNote: expect.objectContaining({ mindId: "m-1", turnId: "t-2" }),
    }),
    expect.objectContaining({ name: "Crane costs", meta: "Harbour budget" }),
  ]);
});

test("a conversation of an earlier version shows the first message that holds the words", () => {
  const match: ConversationMatch = {
    conversation: {
      id: "c-carriers",
      title: "",
      autoTitle: "Which carriers end in 2027?",
      folderId: null,
      askedFrom: [],
      createdAt: AT,
      updatedAt: AT,
    },
    titleHighlights: [],
    messages: [
      {
        messageId: "a-1",
        kind: "answer",
        excerpt: "Leeds Docks ends its lease on 31 December.",
        highlights: [{ start: 22, end: 27 }],
      },
    ],
  };
  const [group] = conversations.conversationTextGroup([match, { ...match, messages: [] }], [], en);
  expect(group?.items).toEqual([
    expect.objectContaining({
      kind: "said",
      conversationId: "c-carriers",
      answerId: "a-1",
      name: "Which carriers end in 2027?",
      excerpt: "Leeds Docks ends its lease on 31 December.",
    }),
  ]);
});
