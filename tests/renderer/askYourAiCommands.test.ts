import { beforeEach, describe, expect, test, vi } from "vitest";
import type { AgentPairing, AskedSentence } from "../../src/core/api";
import type { askToFix } from "../../src/renderer/src/askAboutNote";
import type { askAgent } from "../../src/renderer/src/askYourAi";

/*
 * Ask your AI from ⌘K (#3896): where the Note has its own input, fixing the sentence at the caret
 * or every sentence that needs a look goes into the Note's conversation, on the AI it runs, and
 * "Ask your AI about this note" is not offered, the Note's own input being where it is asked.
 */

const fix = vi.hoisted(() => vi.fn<typeof askToFix>());
const link = vi.hoisted(() => vi.fn<typeof askAgent>());
const now = vi.hoisted(() => ({ input: true, noModel: true }));
const LINKED = vi.hoisted(() => ({ id: "pairing-link", name: "Claude Code" }));
const RUNNING = vi.hoisted(() => ({ id: "pairing-runs", name: "Claude Code" }));
const SENTENCES = vi.hoisted(() => [
  { sentence: "Fuel cost doubled over the year.", verdict: "contradicted", checkId: "check-fuel" },
  {
    sentence: "The board approved a new booking system.",
    verdict: "not-found",
    checkId: "check-b",
  },
]);
const editor = vi.hoisted(() => ({ isDestroyed: false, state: { doc: "the Note" } }));

vi.mock("../../src/renderer/src/askAboutNote", () => ({ askToFix: fix }));
vi.mock("../../src/renderer/src/askYourAi", () => ({
  agentsToAsk: () => [LINKED],
  askAgent: link,
  noModel: () => now.noModel,
}));
vi.mock("../../src/renderer/src/checks", () => ({ fixesFree: () => true }));
vi.mock("../../src/renderer/src/noteConversations", () => ({
  openNoteHistory: vi.fn(),
  startNewConversation: vi.fn(),
  useNoteColumns: { getState: () => ({ activeByPairing: {} }) },
  useNoteConversations: { getState: () => ({ list: [] }) },
}));
vi.mock("../../src/renderer/src/ownAiInNote", () => ({
  backgroundAgentNow: () => (now.input ? RUNNING : null),
  focusNoteAsk: vi.fn(),
  isGoing: () => false,
  noteAskShownNow: () => now.input,
  useNoteAsks: { getState: () => ({ byConversation: {} }) },
}));
vi.mock("../../src/renderer/src/ownAiPanel", () => ({ ownAiOnlyNow: () => true }));
vi.mock("../../src/renderer/src/requests", () => ({ useRequests: { getState: () => ({}) } }));
vi.mock("../../src/renderer/src/unsupportedFixes", () => ({
  askableAt: () => ({ check: { id: "check-fuel" } }),
  askedSentenceOf: () => SENTENCES[0],
  askedSentences: () => SENTENCES,
}));
vi.mock("../../src/renderer/src/commands/handles", () => ({
  noteHandle: { current: { mindId: "mind", editor } },
}));

const { askYourAiCommands } = await import("../../src/renderer/src/commands/askYourAi");
const command = (id: string) => {
  const found = askYourAiCommands.find((each) => each.id === id);
  if (!found) throw new Error(`No command ${id}`);
  return found;
};

beforeEach(() => {
  fix.mockReset().mockResolvedValue(true);
  link.mockReset().mockResolvedValue(true);
  now.input = true;
  now.noModel = true;
});

describe("⌘K on a Note with its own input", () => {
  // protects=⌘K's fix of the sentence at the caret goes the way the card's does, on the AI the Note's conversation runs, never by the link itself (#3896); fails_when=the command hands the link agent over, or asks by the link
  test("fixing the sentence at the caret asks the AI the Note's conversation runs", () => {
    command("check.askAgent").run({} as never);
    expect(fix).toHaveBeenCalledWith(RUNNING as AgentPairing, "mind", editor.state, [
      SENTENCES[0],
    ] as AskedSentence[]);
    expect(link).not.toHaveBeenCalled();
  });

  // protects=⌘K's fix of every sentence that needs a look goes as one request the way Fix all does (#3896); fails_when=it asks by the link, or with a sentence missing
  test("fixing every sentence that needs a look asks once, with all of them", () => {
    command("check.askAgentAll").run({} as never);
    expect(fix).toHaveBeenCalledTimes(1);
    expect(fix).toHaveBeenCalledWith(RUNNING as AgentPairing, "mind", editor.state, SENTENCES);
    expect(link).not.toHaveBeenCalled();
  });

  // protects=where the Note has its input, "Ask your AI about this note" is not offered, so nothing opens another app; with no input it is, as before (#3896); fails_when=the command opens the link beside the Note's own input, or goes where there is no input
  test("asking about the Note is left to its input, and offered by the link without one", () => {
    expect(command("mind.askAgent").when?.({} as never)).toBe(false);
    now.input = false;
    expect(command("mind.askAgent").when?.({} as never)).toBe(true);
    command("mind.askAgent").run({} as never);
    expect(link).toHaveBeenCalledWith(LINKED, "mind", { kind: "note" });
  });
});
