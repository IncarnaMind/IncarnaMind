/**
 * Undo of an AI's change takes the line above the Ask box away once, also when the same request
 * left a change waiting in another Note, whose record would bring the line back at each render.
 */
import { DOMParser } from "linkedom";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import type { NoteTurn } from "../../src/core/api";

const page = new DOMParser().parseFromString("<html><body></body></html>", "text/html");
Object.assign(globalThis, {
  window: page.defaultView,
  document: page,
  Node: page.defaultView.Node,
  Element: page.defaultView.Element,
  HTMLElement: page.defaultView.HTMLElement,
  IS_REACT_ACT_ENVIRONMENT: true,
});

vi.mock("../../src/renderer/src/core", () => ({
  core: {
    on: () => () => undefined,
    listNoteTurns: async () => [],
    markNoteTurnsSeen: async () => undefined,
  },
  files: {},
}));

import { useAskedChanges } from "../../src/renderer/src/askedChanges";
import {
  useLineBackOnRedo,
  useLineGoneOnUndo,
} from "../../src/renderer/src/components/noteAsk/lineBackOnRedo";
import { resolveNoteAskLine } from "../../src/renderer/src/components/noteAsk/noteAskStop";
import { askFromStoredTurn, useNoteAsks } from "../../src/renderer/src/ownAiInNote";

const change = {
  title: "",
  added: 0,
  removed: 0,
  tablesAdded: 0,
  tablesRemoved: 0,
  requests: ["r"],
  blockIds: [],
};
const turn: NoteTurn = {
  id: "turn-1",
  mindId: "note-a",
  mindTitle: "Pier Report",
  mindDeleted: false,
  request: "Add a summary",
  quote: "",
  reply: "Added a summary to both Notes.",
  citations: [],
  checkDoc: null,
  outcome: "landed",
  problem: null,
  at: "2026-12-27T00:00:00.000Z",
  questions: [],
  closed: [],
  mode: null,
  changedCount: 1,
  steps: [],
  noteChanges: [
    { ...change, mindId: "note-a", changed: 1, waiting: 0, waitingRequests: [] },
    { ...change, mindId: "note-b", changed: 0, waiting: 1, waitingRequests: ["r"] },
  ],
};

let renders = 0;

function Foot() {
  renders += 1;
  const ask = useNoteAsks((state) => state.byConversation["conv-1"]);
  useLineBackOnRedo("note-a", { conversationId: "conv-1", ask, words: "" });
  const { lineAsk } = resolveNoteAskLine({
    cachedTurns: [turn],
    footAsk: ask,
    going: false,
    shownOpen: false,
    mindId: "note-a",
    conversationId: "conv-1",
    agent: "Claude Code",
    pairingId: "pairing-1",
  });
  const gone = useLineGoneOnUndo("note-a", lineAsk, ask);
  return lineAsk && !gone ? createElement("p", null, lineAsk.reply) : null;
}

let root: Root | null = null;
afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
});

test("Undo takes the line away once while the request's other Note still has a change waiting", async () => {
  useNoteAsks.setState({
    byConversation: { "conv-1": askFromStoredTurn(turn, "conv-1", "Claude Code", "pairing-1") },
  });
  const host = page.createElement("div", undefined) as unknown as HTMLElement;
  page.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root?.render(createElement(Foot)));
  expect(host.textContent).toBe("Added a summary to both Notes.");

  renders = 0;
  await act(async () => {
    useAskedChanges.setState({ outcomes: { "turn-1": { "note-a": "undone" } } });
  });
  expect(host.textContent).toBe("");
  expect(useNoteAsks.getState().byConversation["conv-1"]).toBeUndefined();
  expect(renders).toBeLessThan(6);
});
