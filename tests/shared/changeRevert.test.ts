/**
 * An applied change's Undo snapshots only the Blocks it touches (#4200): for every everyday shape
 * of change, the record it keeps is the one a snapshot of the whole Note makes, and it keeps one.
 */
import { getSchema, type JSONContent } from "@tiptap/core";
import { prosemirrorToYXmlFragment } from "@tiptap/y-tiptap";
import { afterEach, describe, expect, test, vi } from "vitest";
import * as Y from "yjs";
import { type NamedChange, namedNote, proposeNamed } from "../../src/core/agents/proposals";
import { acceptCoreProposals } from "../../src/core/agents/reviseProposal";
import { BLOCK_ID_ATTRIBUTE, MIND_CONTENT_FIELD, type ProposalRef } from "../../src/core/api";
import { proposeRewrite, readSelection } from "../../src/core/proposals/write";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import {
  applyExactRevertBlocks,
  diffFragmentSnapshots,
  snapshotFragment,
} from "../../src/shared/appliedBlockRevert";
import { appliedChangeRecordOf } from "../../src/shared/appliedChangeRecord";
import { revertOfChange } from "../../src/shared/changeRevert";
import { decideProposals } from "../../src/shared/proposals";
import { optionsWith, REQUEST } from "../helpers/agentChanges";

const schema = getSchema(noteExtensions());

const p = (id: string, text: string): JSONContent => ({
  type: "paragraph",
  attrs: { id },
  content: [{ type: "text", text }],
});
const item = (id: string, text: string): JSONContent => ({
  type: "listItem",
  content: [p(id, text)],
});
const cell = (type: "tableHeader" | "tableCell", id: string, text: string): JSONContent => ({
  type,
  attrs: { colspan: 1, rowspan: 1 },
  content: [p(id, text)],
});

const NOTE: JSONContent[] = [
  p("first", "Tides rise twice each day along the pier."),
  p("moon", "The moon pulls the sea toward it as the earth turns."),
  {
    type: "bulletList",
    attrs: { id: "list" },
    content: [
      item("spring", "Spring tides come at new moon."),
      item("neap", "Neap tides come at the quarter moons."),
    ],
  },
  p("staff", "Harbour staff post the weekly schedule."),
  {
    type: "table",
    attrs: { id: "table" },
    content: [
      {
        type: "tableRow",
        content: [cell("tableHeader", "h1", "Month"), cell("tableHeader", "h2", "Spring")],
      },
      {
        type: "tableRow",
        content: [cell("tableCell", "c1", "May"), cell("tableCell", "c2", "Two")],
      },
    ],
  },
  p("ferry", "Ferries leave the harbour at noon."),
  p("last", "The quay closes after dark."),
];

function note(): { doc: Y.Doc; blocks: Y.XmlFragment } {
  const doc = new Y.Doc();
  const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
  prosemirrorToYXmlFragment(schema.nodeFromJSON({ type: "doc", content: NOTE }), blocks);
  return { doc, blocks };
}

type Change = (at: (start: string) => number) => NamedChange;

/** The agent's changes, `at` a paragraph by the words it starts with, as propose_changes writes. */
const named = (...changes: Change[]) => namedBy(REQUEST, ...changes);

function namedBy(request: string, ...changes: Change[]) {
  return (blocks: Y.XmlFragment) => {
    const read = namedNote(blocks, { citation: () => null, waiting: "", busy: "" });
    const at = (start: string) => {
      const found = read.paragraphs.findIndex((each) => each.text.includes(start));
      if (found < 0) throw new Error(`No paragraph starts "${start}".`);
      return found;
    };
    let ids = 0;
    proposeNamed(
      blocks,
      read,
      changes.map((change) => change(at)),
      { ...optionsWith(() => `${request}-${++ids}`), request },
    );
  };
}

/** Edit with AI's rewrite of a selection from `from` to `to`, words into Blocks as it reads them. */
function selected(from: [string, number], to: [string, number], text: string) {
  return (blocks: Y.XmlFragment) => {
    const read = readSelection(
      blocks,
      { blockId: from[0], offset: from[1] },
      { blockId: to[0], offset: to[1] },
    );
    if (!read.ok) throw new Error(`The selection can't be read: ${read.reason}`);
    let ids = 0;
    proposeRewrite(read.selection, text, REQUEST, () => `edit-${++ids}`);
  };
}

function typeIn(blocks: Y.XmlFragment, blockId: string, words: string): void {
  for (const block of blocks.toArray()) {
    if (!(block instanceof Y.XmlElement) || block.getAttribute(BLOCK_ID_ATTRIBUTE) !== blockId) {
      continue;
    }
    const text = block.toArray().find((child) => child instanceof Y.XmlText);
    if (!(text instanceof Y.XmlText)) throw new Error(`No text in ${blockId}.`);
    text.insert(text.length, words);
    return;
  }
  throw new Error(`No Block ${blockId}.`);
}

const SHAPES: Record<string, (blocks: Y.XmlFragment) => void> = {
  "a replaced sentence": named((at) => ({
    kind: "rewrite",
    at: at("The moon"),
    text: "The moon drags the sea toward it as the earth turns.",
  })),
  "an added paragraph": named((at) => ({
    kind: "add",
    after: at("Harbour staff"),
    text: "Boats wait outside the breakwater at low water.",
  })),
  "words taken out": named((at) => ({
    kind: "rewrite",
    at: at("Ferries"),
    text: "Ferries leave at noon.",
  })),
  "a whole Block out": named((at) => ({ kind: "remove", at: at("Harbour staff") })),
  "a paragraph moved": named(
    (at) => ({ kind: "remove", at: at("Ferries") }),
    (at) => ({ kind: "add", after: at("Tides rise"), text: "Ferries leave the harbour at noon." }),
  ),
  "several changes in one request": named(
    (at) => ({ kind: "rewrite", at: at("The moon"), text: "The moon pulls the sea." }),
    (at) => ({ kind: "remove", at: at("Harbour staff") }),
    (at) => ({ kind: "add", after: at("Ferries"), text: "Each ferry carries forty cars." }),
  ),
  "the first Block": named((at) => ({
    kind: "rewrite",
    at: at("Tides rise"),
    text: "Tides rise and fall twice each day along the pier.",
  })),
  "the last Block": named((at) => ({
    kind: "rewrite",
    at: at("The quay"),
    text: "The quay closes at dusk.",
  })),
  "an added last Block": named((at) => ({
    kind: "add",
    after: at("The quay"),
    text: "Lights stay on all night.",
  })),
  "a list item": named((at) => ({
    kind: "rewrite",
    at: at("Neap tides"),
    text: "- Neap tides come at the first and last quarter.",
  })),
  "a table cell": named((at) => ({ kind: "rewrite", at: at("Two"), text: "Three" })),
  "Edit with AI across two Blocks": selected(
    ["first", 6],
    ["moon", 14],
    "rise twice a day.\n\nThe moon tugs",
  ),
};

const TYPED_WHILE_WAITING = "a Block the User typed in while it waited";
const ANOTHER_WAITING = "another request waiting in the Block before it";
const another = namedBy("another-request", (at) => ({
  kind: "rewrite",
  at: at("Tides rise"),
  text: "Tides rise and fall twice each day along the pier.",
}));

/** Copies of one Note with the change of `shape` waiting in it. */
function waiting(shape: string): () => { doc: Y.Doc; blocks: Y.XmlFragment } {
  const made = note();
  const write = SHAPES[shape] ?? SHAPES["a replaced sentence"];
  if (!write) throw new Error(`No shape ${shape}.`);
  made.doc.transact(() => write(made.blocks));
  if (shape === TYPED_WHILE_WAITING) made.doc.transact(() => typeIn(made.blocks, "moon", " Mine."));
  if (shape === ANOTHER_WAITING) {
    made.doc.transact(() => another(made.blocks));
    if (!made.blocks.toJSON().includes("another-request")) throw new Error("Nothing else waits.");
  }
  const state = Y.encodeStateAsUpdate(made.doc);
  return () => {
    const doc = new Y.Doc();
    Y.applyUpdate(doc, state);
    return { doc, blocks: doc.getXmlFragment(MIND_CONTENT_FIELD) };
  };
}

const mine = (ref: ProposalRef) => ref.request === REQUEST;

afterEach(() => {
  vi.restoreAllMocks();
});

describe("the Undo an applied change keeps (#4200)", () => {
  test.each([...Object.keys(SHAPES), TYPED_WHILE_WAITING, ANOTHER_WAITING])(
    "%s: the same as from the whole Note, and kept",
    (shape) => {
      const copy = waiting(shape);
      const whole = copy();
      const before = snapshotFragment(whole.blocks, mine);
      whole.doc.transact(() => decideProposals(whole.blocks, mine, "accept"));
      const expected = diffFragmentSnapshots(before, snapshotFragment(whole.blocks));

      const touched = copy();
      const warn = vi.spyOn(console, "warn");
      touched.doc.transact(() =>
        acceptCoreProposals(
          touched.blocks,
          mine,
          "change",
          "Codex",
          "2026-12-17T10:00:00.000Z",
          null,
        ),
      );
      const kept = appliedChangeRecordOf(touched.doc)?.revert;

      expect(expected).toBeDefined();
      expect(kept).toEqual(expected);
      expect(warn).not.toHaveBeenCalled();
      expect(touched.blocks.toJSON()).toBe(whole.blocks.toJSON());
      // Its Undo puts back the Note as it was before the change: as if it had been turned down.
      let reverted = false;
      touched.doc.transact(() => {
        reverted = applyExactRevertBlocks(touched.blocks, kept ?? []);
      });
      expect(reverted).toBe(true);
      const turnedDown = copy();
      turnedDown.doc.transact(() => decideProposals(turnedDown.blocks, mine, "reject"));
      expect(touched.blocks.toJSON()).toBe(turnedDown.blocks.toJSON());
    },
  );

  test("a Block the change adds of its own is in its Undo, as from the whole Note", () => {
    const copy = waiting("a replaced sentence");
    const change = (blocks: Y.XmlFragment) => {
      decideProposals(blocks, mine, "accept");
      const added = new Y.XmlElement("paragraph");
      added.setAttribute(BLOCK_ID_ATTRIBUTE, "split");
      added.insert(0, [new Y.XmlText("Split off.")]);
      blocks.insert(2, [added]);
    };
    const whole = copy();
    const before = snapshotFragment(whole.blocks, mine);
    whole.doc.transact(() => change(whole.blocks));
    const expected = diffFragmentSnapshots(before, snapshotFragment(whole.blocks));
    const touched = copy();
    let revert: ReturnType<typeof revertOfChange>;
    touched.doc.transact(() => {
      revert = revertOfChange(touched.blocks, mine, "agent", () => change(touched.blocks));
    });
    expect(expected?.map((entry) => entry.id)).toContain("split");
    expect(revert).toEqual(expected);
  });

  test("a change that reaches a Block holding none of its Proposals keeps no Undo, and says so with no words of the Note", () => {
    const { doc, blocks } = waiting("a replaced sentence")();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    let revert: ReturnType<typeof revertOfChange>;
    doc.transact(() => {
      revert = revertOfChange(blocks, mine, "agent", () => {
        decideProposals(blocks, mine, "accept");
        typeIn(blocks, "ferry", " Late.");
      });
    });
    expect(revert).toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(1);
    const said = String(warn.mock.calls[0]?.[0]);
    expect(said).toContain("(agent)");
    expect(said).toContain("1 Block");
    for (const words of ["Ferries", "Late", "moon", "harbour"]) expect(said).not.toContain(words);
  });
});
