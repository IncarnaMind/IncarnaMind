import type { EditorState } from "@tiptap/pm/state";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { AgentPairing, AskedSentence } from "../../src/core/api";
import type { askAgent } from "../../src/renderer/src/askYourAi";
import type { askInNote } from "../../src/renderer/src/ownAiInNote";

/*
 * A check card's fix (#3896): with the Note's own input, it goes into the Note's conversation in
 * the words the User would type there, the sentence, what the check found and the quote, in the
 * Note's language; with no input, or an agent that can't run it here after all, it is handed over
 * by the link as before.
 */

const ask = vi.hoisted(() => vi.fn<typeof askInNote>());
const link = vi.hoisted(() => vi.fn<typeof askAgent>());
const shown = vi.hoisted(() => ({ input: true, handedFile: false }));
const language = vi.hoisted(() => ({ now: "en" as "en" | "zh-CN" }));
const columnOpen = vi.hoisted(() => vi.fn());
const reportError = vi.hoisted(() => vi.fn());
vi.mock("../../src/renderer/src/ownAiInNote", () => ({
  askInNote: ask,
  noteAskShownNow: () => shown.input,
  setColumnOpen: columnOpen,
  useNoteAsks: () => null,
}));
vi.mock("../../src/renderer/src/askYourAi", () => ({ askAgent: link }));
vi.mock("../../src/renderer/src/handedFiles", () => ({
  checksHandedFile: () => shown.handedFile,
}));
vi.mock("../../src/renderer/src/citationFormatting", () => ({
  mindTextLanguageOf: () => language.now,
}));
vi.mock("../../src/renderer/src/store", () => ({
  useAppStore: { getState: () => ({ reportError }) },
}));

const { askToFix, fixRequestWords } = await import("../../src/renderer/src/askAboutNote");

const agent = { id: "pairing", name: "Claude Code" } as AgentPairing;
const state = {} as EditorState;
const FUEL: AskedSentence = {
  sentence: "Fuel cost doubled over the year.",
  verdict: "overstated",
  checkId: "check-fuel",
  quote: "Fuel cost £310,000 over the year, up from £284,000 in 2024.",
};
const BOOKING: AskedSentence = {
  sentence: "The board approved a new booking system for 2026.",
  verdict: "not-found",
  checkId: "check-booking",
};

beforeEach(() => {
  ask.mockReset();
  link.mockReset();
  columnOpen.mockReset();
  shown.input = true;
  shown.handedFile = false;
  language.now = "en";
});

describe("the words a fix asks with", () => {
  test("one sentence: what the check found, the sentence and the quote it rests on", () => {
    expect(fixRequestWords([FUEL], "en")).toBe(
      "This sentence in my note is overstated. Fix it from my Documents, and change nothing else:\n\n“Fuel cost doubled over the year.”\n\nMy Documents say: “Fuel cost £310,000 over the year, up from £284,000 in 2024.”",
    );
  });

  test("in Chinese for a Note written in Chinese", () => {
    expect(
      fixRequestWords([{ sentence: "燃料成本翻了一番。", verdict: "contradicted" }], "zh-CN"),
    ).toBe(
      "我笔记里的这句话与我的文档矛盾。请根据我的文档改正它，其他内容不要改动：\n\n“燃料成本翻了一番。”",
    );
  });

  test("every sentence of Fix all, numbered, each with what its check found", () => {
    expect(fixRequestWords([FUEL, BOOKING], "en")).toBe(
      "These 2 sentences in my note need a look. Fix each from my Documents, and change nothing else:\n\n1. This sentence is overstated: “Fuel cost doubled over the year.”\n\nMy Documents say: “Fuel cost £310,000 over the year, up from £284,000 in 2024.”\n2. This sentence isn’t found in my Documents: “The board approved a new booking system for 2026.”",
    );
  });
});

describe("where a fix goes", () => {
  test("into the Note's conversation where it has its input, never by the link", async () => {
    ask.mockResolvedValue("started");
    language.now = "zh-CN";
    expect(await askToFix(agent, "mind", state, [BOOKING])).toBe(true);
    expect(ask).toHaveBeenCalledWith("mind", {
      words: fixRequestWords([BOOKING], "zh-CN"),
      quote: "",
      selection: null,
    });
    expect(link).not.toHaveBeenCalled();
    expect(columnOpen).not.toHaveBeenCalled();
  });

  test("held behind a request running, it shows as sent in the conversation, opened", async () => {
    ask.mockResolvedValue("sent");
    expect(await askToFix(agent, "mind", state, [FUEL, BOOKING])).toBe(true);
    expect(columnOpen).toHaveBeenCalledWith(true);
    expect(link).not.toHaveBeenCalled();
  });

  test("a problem is the input's to say: nothing goes by the link", async () => {
    ask.mockResolvedValue("problem");
    expect(await askToFix(agent, "mind", state, [FUEL])).toBe(false);
    expect(link).not.toHaveBeenCalled();
  });

  test("by the link where the agent can't run it here after all", async () => {
    ask.mockResolvedValue("link");
    link.mockResolvedValue(true);
    expect(await askToFix(agent, "mind", state, [FUEL])).toBe(true);
    expect(link).toHaveBeenCalledWith(agent, "mind", { kind: "fix", sentences: [FUEL] });
  });

  test("by the link, as before, where the Note has no input", async () => {
    shown.input = false;
    link.mockResolvedValue(true);
    expect(await askToFix(agent, "mind", state, [FUEL])).toBe(true);
    expect(ask).not.toHaveBeenCalled();
    expect(link).toHaveBeenCalledWith(agent, "mind", { kind: "fix", sentences: [FUEL] });
  });

  test("by the link, which names the file, for a Note that checks a handed-over file", async () => {
    shown.handedFile = true;
    link.mockResolvedValue(true);
    expect(await askToFix(agent, "mind", state, [FUEL])).toBe(true);
    expect(ask).not.toHaveBeenCalled();
    expect(link).toHaveBeenCalledWith(agent, "mind", { kind: "fix", sentences: [FUEL] });
  });
});
