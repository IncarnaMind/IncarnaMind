import type { ComponentType } from "react";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { AgentPairing, SearchScope } from "../../src/core/api";
import type { sendInNote } from "../../src/renderer/src/askAboutNote";
import type { askAgent } from "../../src/renderer/src/askYourAi";

/*
 * The chat box's Ask with the User's own AI (#3896): where the Note has its own input, a question
 * goes into the Note's conversation and an empty box puts the keyboard in that input; a Search
 * scope the User set in the box goes by the link, which carries it, as a Note with no input does.
 */

const send = vi.hoisted(() => vi.fn<typeof sendInNote>());
const link = vi.hoisted(() => vi.fn<typeof askAgent>());
const focus = vi.hoisted(() => vi.fn());
const dismiss = vi.hoisted(() => vi.fn());
const update = vi.hoisted(() => vi.fn());
const box = vi.hoisted(() => ({
  input: true,
  draft: { text: "", scope: null as SearchScope | null },
}));

vi.mock("../../src/renderer/src/askAboutNote", () => ({ sendInNote: send }));
vi.mock("../../src/renderer/src/askYourAi", () => ({ askAgent: link }));
vi.mock("../../src/renderer/src/answers", () => ({
  useAnswers: { getState: () => ({ dismiss }) },
}));
vi.mock("../../src/renderer/src/composer", () => ({
  composerKey: (mindId: string | null) => mindId ?? "none",
  useComposer: { getState: () => ({ draft: () => box.draft, update }) },
}));
vi.mock("../../src/renderer/src/components/AskAgentLine", () => ({ AskAgentLine: () => null }));
vi.mock("../../src/renderer/src/i18n", () => ({
  useLanguage: () => "en",
  useT: () => (key: string) => key,
}));
vi.mock("../../src/renderer/src/ownAiInNote", () => ({
  focusNoteAsk: focus,
  noteAskShownNow: () => box.input,
  useNoteAskShown: () => box.input,
}));

// Loaded by path, as the other component tests are: the node typecheck reads no JSX.
const composerPath = "../../src/renderer/src/editor/ComposerAskAgent.tsx";
const {
  askFromComposer,
}: {
  ComposerAskAgent: ComponentType;
  askFromComposer(
    agent: AgentPairing,
    at: { draftKey: string; mindId: string | null; scope: SearchScope; openChat: boolean },
  ): Promise<void>;
} = await import(composerPath);

const agent = { id: "pairing", name: "Claude Code" } as AgentPairing;
const SCOPE: SearchScope = { folderIds: ["folder"], tagIds: [], documentIds: [] };
const NARROWED: SearchScope = { folderIds: [], tagIds: [], documentIds: ["doc-1"] };
const press = (openChat = false) =>
  askFromComposer(agent, { draftKey: "mind", mindId: "mind", scope: SCOPE, openChat });

beforeEach(() => {
  for (const each of [send, link, focus, dismiss, update]) each.mockReset();
  send.mockResolvedValue(true);
  link.mockResolvedValue(true);
  box.input = true;
  box.draft = { text: "", scope: null };
});

describe("the chat box's Ask on a Note with its own input", () => {
  // protects=a question asked from the chat box goes into the Note's conversation as typed, and the box empties once it went (#3896); fails_when=it opens another app by the link, or the words are lost or stay
  test("a question goes into the Note's conversation", async () => {
    box.draft = { text: "  Which month cost most?  ", scope: null };
    await press();
    expect(send).toHaveBeenCalledWith(
      "mind",
      { words: "Which month cost most?", quote: "", selection: null },
      expect.any(Function),
    );
    expect(link).not.toHaveBeenCalled();
    expect(update).toHaveBeenCalledWith("mind", { text: "" });
    expect(dismiss).toHaveBeenCalled();
  });

  // protects=with nothing typed, the Note's own input is where it is asked about, so the keyboard goes there and nothing is sent (#3896); fails_when=an empty request is sent, or the link opens
  test("an empty box puts the keyboard in the Note's input", async () => {
    await press();
    expect(focus).toHaveBeenCalledWith("mind");
    expect(send).not.toHaveBeenCalled();
    expect(link).not.toHaveBeenCalled();
  });

  // protects=a Search scope the User set in the box is kept: the question goes by the link, which carries that scope, since the Note's conversation searches the Note's own (#3896); fails_when=the scope is dropped by sending it into the conversation
  test("a Search scope set in the box goes by the link, with the scope", async () => {
    box.draft = { text: "Which month cost most?", scope: NARROWED };
    await press();
    expect(send).not.toHaveBeenCalled();
    expect(link).toHaveBeenCalledWith(
      agent,
      "mind",
      { kind: "question", text: "Which month cost most?" },
      SCOPE,
      { openChat: false },
    );
  });

  // protects=a request that didn't go keeps the User's words in the box (#3896); fails_when=the box is emptied though nothing was sent
  test("a request that didn't go keeps the words", async () => {
    box.draft = { text: "Which month cost most?", scope: null };
    send.mockResolvedValue(false);
    await press();
    expect(update).not.toHaveBeenCalled();
    expect(dismiss).not.toHaveBeenCalled();
  });

  // protects=a question of 20,000 characters goes into the Note's conversation whole, while 20,001 is not sent and keeps the typed text (#822); fails_when=20,000 is blocked or 20,001 is sent or cleared
  test("sends 20,000 characters and blocks 20,001 while keeping the typed text", async () => {
    const over = "q".repeat(20_001);
    box.draft = { text: over, scope: null };
    await press();
    expect(send).not.toHaveBeenCalled();
    expect(link).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
    expect(dismiss).not.toHaveBeenCalled();

    const exact = "q".repeat(20_000);
    box.draft = { text: exact, scope: null };
    await press();
    expect(send).toHaveBeenCalledWith(
      "mind",
      { words: exact, quote: "", selection: null },
      expect.any(Function),
    );
    expect(update).toHaveBeenCalledWith("mind", { text: "" });
    expect(dismiss).toHaveBeenCalled();
  });
});

describe("the chat box's Ask with no Note input", () => {
  // protects=where the Note has no input, the question goes by the link as before (#3373); fails_when=it is sent into a conversation the Note doesn't show
  test("a question goes by the link", async () => {
    box.input = false;
    box.draft = { text: "Which month cost most?", scope: null };
    await press();
    expect(send).not.toHaveBeenCalled();
    expect(link).toHaveBeenCalledTimes(1);
  });
});
