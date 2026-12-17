/**
 * The Note box tells the core a request is being typed at its first character, typed or pasted,
 * so the conversation's files are laid out before Send; not when the box opens with a draft, not
 * at each later keystroke, and again when the scope chip changes while typing (#4392).
 */
import { DOMParser } from "linkedom";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NoteTypedInput, SearchScope } from "../../src/core/api";

const typedInNote = vi.hoisted(() => vi.fn(async (_input: NoteTypedInput) => undefined));
vi.mock("../../src/renderer/src/core", () => ({
  core: new Proxy(
    { typedInNote, on: () => () => undefined },
    {
      get: (each, name) =>
        name in each ? each[name as keyof typeof each] : () => Promise.resolve(undefined),
    },
  ),
}));

const page = new DOMParser().parseFromString("<html><body></body></html>", "text/html");
for (const [key, value] of Object.entries({
  document: page,
  window: page.defaultView,
  navigator: { languages: ["en-US"], language: "en-US", userAgent: "mac" },
  localStorage: { getItem: () => null, setItem: () => undefined, removeItem: () => undefined },
  IS_REACT_ACT_ENVIRONMENT: true,
})) {
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
}

const { setNoteDraft } = await import("../../src/renderer/src/noteConversations");
const { useTypedLayout } = await import("../../src/renderer/src/components/noteAsk/useTypedLayout");

const MIND = "mind-typed";
const FOLDER_A: SearchScope = { folderIds: ["folder-a"], documentIds: [], tagIds: [] };
const FOLDER_B: SearchScope = { folderIds: ["folder-b"], documentIds: [], tagIds: [] };

let root: Root | null = null;
let input: (typed: string) => void = () => undefined;

function Box({ scope, conversationId }: { scope: SearchScope; conversationId: string | null }) {
  input = useTypedLayout(MIND, conversationId, true, "pairing-1", scope);
  return null;
}

async function show(scope: SearchScope, conversationId: string | null = null) {
  await act(async () => {
    root ??= createRoot(page.createElement("div", {}));
    root.render(createElement(Box, { scope, conversationId }));
  });
}

/** What the input does with each change the User makes: the box's draft follows it. */
async function type(text: string) {
  await act(async () => {
    input(text);
    setNoteDraft(MIND, text);
  });
}

beforeEach(() => {
  typedInNote.mockClear();
  setNoteDraft(MIND, "");
});

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
});

describe("the Note box's typed layout (#4392)", () => {
  it("tells the core at the first character, not at each later one", async () => {
    await show(FOLDER_A);
    await type("W");
    await type("Wh");
    await type("Which regions rose?");

    expect(typedInNote).toHaveBeenCalledTimes(1);
    expect(typedInNote).toHaveBeenCalledWith({
      mindId: MIND,
      conversationId: null,
      pairingId: "pairing-1",
    });
  });

  it("tells the core nothing when the box opens with a draft, or until a character comes", async () => {
    setNoteDraft(MIND, "A draft kept from before.");
    await show(FOLDER_A);
    await type("");

    expect(typedInNote).not.toHaveBeenCalled();
  });

  it("tells the core again when the scope changes while typing, and after a Send empties the box", async () => {
    await show(FOLDER_A, "conversation-1");
    await type("Which");
    await show(FOLDER_B, "conversation-1");
    expect(typedInNote).toHaveBeenCalledTimes(2);
    expect(typedInNote).toHaveBeenLastCalledWith({
      mindId: MIND,
      conversationId: "conversation-1",
      pairingId: "pairing-1",
    });

    await act(async () => setNoteDraft(MIND, ""));
    await show(FOLDER_A, "conversation-1");
    expect(typedInNote).toHaveBeenCalledTimes(2);
    await type("N");
    expect(typedInNote).toHaveBeenCalledTimes(3);
  });
});
