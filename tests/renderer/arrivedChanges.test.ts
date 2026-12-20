/**
 * The assistant's changes the User asked for, applied once they have all
 * arrived (#880): set aside, then written again as the editor's own
 * change, so one Undo takes them back and Redo does them again, whenever
 * they arrived. Changes the User didn't ask for keep waiting.
 */
import { Editor, type JSONContent } from "@tiptap/core";
import type { Schema } from "@tiptap/pm/model";
import type { EditorState } from "@tiptap/pm/state";
import { prosemirrorToYXmlFragment } from "@tiptap/y-tiptap";
import { describe, expect, onTestFinished, test } from "vitest";
import * as Y from "yjs";
import { GENERATED_MARK, MIND_CONTENT_FIELD, PROPOSAL_ATTRIBUTE } from "../../src/core";
import { markedSentences, markSentence } from "../../src/core/answers/checks/sentences";
import type { ClaimCheckAttributes } from "../../src/core/api";
import { planChanges, writeAccepted } from "../../src/renderer/src/editor/arrivedChanges";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import { pendingProposals } from "../../src/shared/proposals";

const text = (value: string, marks?: JSONContent["marks"]): JSONContent => ({
  type: "text",
  text: value,
  ...(marks && { marks }),
});
const ref = (id: string, request: string) => ({ id, request });

/** A Mind's document in Yjs, as the core writes it. */
function mindWith(content: JSONContent[]): {
  doc: Y.Doc;
  blocks: Y.XmlFragment;
  schema: Schema;
  state: EditorState;
} {
  const editor = new Editor({
    element: null,
    extensions: noteExtensions(),
    content: { type: "doc", content },
  });
  onTestFinished(() => editor.destroy());
  const doc = new Y.Doc();
  const blocks = prosemirrorToYXmlFragment(
    editor.state.doc,
    doc.getXmlFragment(MIND_CONTENT_FIELD),
  );
  return { doc, blocks, schema: editor.schema, state: editor.state };
}

const textOf = (blocks: Y.XmlFragment) =>
  blocks
    .toArray()
    .map((block) => (block instanceof Y.XmlElement ? block.toArray().join("") : ""))
    .map((xml) => xml.replace(/<[^>]+>/g, ""));

class Asked {}
class Aside {}

describe("Changes the User asked the assistant for", () => {
  test("keep an earlier review anchored inside a table when a later request edits its cell, including Undo and Redo", () => {
    const { doc, blocks, schema } = mindWith([
      {
        type: "table",
        attrs: { id: "table", [PROPOSAL_ATTRIBUTE]: { kind: "insert", id: "a", request: "first" } },
        content: [
          {
            type: "tableRow",
            content: [
              {
                type: "tableCell",
                content: [
                  { type: "paragraph", attrs: { id: "cell" }, content: [text("Sales grew.")] },
                ],
              },
            ],
          },
        ],
      },
    ]);
    const undo = new Y.UndoManager(blocks, { trackedOrigins: new Set([Asked]) });
    writeAccepted(doc, new Set(["first"]), new Aside(), new Asked(), schema);
    let node: Y.XmlElement | Y.XmlText | Y.XmlHook | undefined = blocks.get(0);
    for (let depth = 0; depth < 4; depth++) {
      if (!(node instanceof Y.XmlElement)) throw new Error("The table cell is missing.");
      node = node.get(0);
    }
    if (!(node instanceof Y.XmlText)) throw new Error("The table cell has no text.");
    const words = node;
    const earlier = Y.createRelativePositionFromTypeIndex(words, 6);
    doc.transact(() =>
      words.insert(words.length, " Again.", {
        proposalInsert: ref("b", "next"),
        [GENERATED_MARK]: {},
      }),
    );
    undo.stopCapturing();
    writeAccepted(doc, new Set(["next"]), new Aside(), new Asked(), schema);

    expect(textOf(blocks)).toEqual(["Sales grew. Again."]);
    const at = Y.createAbsolutePositionFromRelativePosition(earlier, doc);
    expect(at?.type).toBe(words);
    expect(at?.index).toBe(6);
    undo.undo();
    expect(textOf(blocks)).toEqual(["Sales grew."]);
    undo.redo();
    expect(textOf(blocks)).toEqual(["Sales grew. Again."]);
    expect(Y.createAbsolutePositionFromRelativePosition(earlier, doc)?.type).toBe(words);
  });

  // protects=one Undo takes back exactly what was asked for and Redo does it again, the rest waiting; fails_when=Undo leaves them waiting, takes back too little, or touches the change not asked for; no_claim=how the editor shows them.
  test("are applied as one tracked change: Undo restores the text, Redo applies them again, and a change not asked for still waits", () => {
    const { doc, blocks, schema } = mindWith([
      {
        type: "paragraph",
        attrs: { id: "p1" },
        content: [
          text("The tides are "),
          text("very ", [{ type: "proposalDelete", attrs: ref("a", "asked") }]),
          text("strong.", []),
          text(" Truly.", [
            { type: "proposalInsert", attrs: ref("b", "asked") },
            { type: GENERATED_MARK },
          ]),
        ],
      },
      {
        type: "paragraph",
        attrs: { id: "p2", [PROPOSAL_ATTRIBUTE]: { kind: "insert", id: "c", request: "asked" } },
        content: [text("A new paragraph.")],
      },
      {
        type: "paragraph",
        attrs: { id: "p3" },
        content: [
          text("Harbours "),
          text("open", [{ type: "proposalDelete", attrs: ref("d", "other") }]),
          text("close", [
            { type: "proposalInsert", attrs: ref("d", "other") },
            { type: GENERATED_MARK },
          ]),
          text(" at nine."),
        ],
      },
    ]);
    const undo = new Y.UndoManager(blocks, { trackedOrigins: new Set([Asked]) });

    const resolved = writeAccepted(doc, new Set(["asked"]), new Aside(), new Asked(), schema);

    expect(resolved.map((each) => each.id).sort()).toEqual(["a", "b", "c"]);
    expect(textOf(blocks)).toEqual([
      "The tides are strong. Truly.",
      "A new paragraph.",
      "Harbours openclose at nine.",
    ]);
    expect(pendingProposals(blocks).map((each) => each.request)).toEqual(["other"]);

    undo.undo();
    expect(textOf(blocks)).toEqual(["The tides are very strong.", "Harbours openclose at nine."]);
    expect(pendingProposals(blocks).map((each) => each.request)).toEqual(["other"]);

    undo.redo();
    expect(textOf(blocks)).toEqual([
      "The tides are strong. Truly.",
      "A new paragraph.",
      "Harbours openclose at nine.",
    ]);
  });

  // Value: protects=Review anchors only accepted deletions, leaving stale ones in place; fails_when=Restore inserts before the wrong survivor; why_new=mixed fresh/stale Review was unverified; seam=none; no_claim=full editor restore (anchor planning only)
  test("a stale deletion stays beside an accepted deletion's Review anchor", () => {
    const { state } = mindWith([
      {
        type: "paragraph",
        attrs: {
          id: "A",
          [PROPOSAL_ATTRIBUTE]: { kind: "delete", id: "A", request: "request" },
        },
        content: [text("First")],
      },
      {
        type: "paragraph",
        attrs: {
          id: "B",
          [PROPOSAL_ATTRIBUTE]: { kind: "delete", id: "B", request: "request" },
        },
        content: [text("Second")],
      },
    ]);

    const changes = planChanges(state, new Set(["request"]), new Set(["A"]));
    expect(changes).toHaveLength(1);
    const [change] = changes;
    expect(change?.kind).toBe("removed");
    if (change?.kind !== "removed") throw new Error("No accepted deletion was planned.");
    expect(change.beside).toMatchObject({ side: "before", block: { blockId: "B" } });
  });

  // Value: protects=stale inline deletions remain in restored offsets; fails_when=accepted and stale marks are both subtracted; why_new=block-only Review coverage missed placeOnAccept; seam=none; no_claim=visual Review rendering (offset planning only)
  test("a stale inline deletion still counts in the restored offset", () => {
    const { state } = mindWith([
      {
        type: "paragraph",
        attrs: { id: "p" },
        content: [
          text("A"),
          text("old", [{ type: "proposalDelete", attrs: ref("stale", "request") }]),
          text("B"),
          text("new", [{ type: "proposalDelete", attrs: ref("accepted", "request") }]),
          text("C"),
        ],
      },
    ]);

    const changes = planChanges(state, new Set(["request"]), new Set(["accepted"]));
    expect(changes).toHaveLength(1);
    const [change] = changes;
    if (change?.kind !== "words") throw new Error("No inline change was planned.");
    expect(change.from).toMatchObject({ blockId: "p", offset: 5 });
    expect(change.to).toMatchObject({ blockId: "p", offset: 5 });
  });

  test("Undo of an accepted change leaves a check result that landed since on another sentence of its paragraph (#2988)", () => {
    const first = "Revenue was about 10 in May.";
    const second = "Costs were 8 in May.";
    const { doc, blocks, schema } = mindWith([
      {
        type: "paragraph",
        attrs: { id: "p" },
        content: [
          text("Revenue was "),
          text("about ", [
            { type: "proposalInsert", attrs: ref("a", "asked") },
            { type: GENERATED_MARK },
          ]),
          text(`10 in May. ${second}`),
        ],
      },
    ]);
    const paragraph = blocks.get(0);
    if (!(paragraph instanceof Y.XmlElement)) throw new Error("No paragraph");
    const checked = (id: string, sentence: string, state: ClaimCheckAttributes["state"]) =>
      ({
        id,
        request: "check-note",
        action: "check-against-documents",
        state,
        reason: null,
        detail: null,
        providerId: "provider",
        modelId: "model",
        text: sentence,
        evidence: null,
        says: null,
        unsupported: null,
        calculation: null,
        citedCaseUnchecked: false,
        citedCaseFound: false,
        scope: { folderId: null, widened: true },
        versions: [],
        excluded: [],
        checkedAt: "2026-11-12T09:00:00.000Z",
      }) satisfies ClaimCheckAttributes;
    markSentence(paragraph, 0, first.length, checked("first", first, "supported"));
    const start = first.length + 1;
    markSentence(paragraph, start, start + second.length, checked("second", second, "supported"));
    const undo = new Y.UndoManager(blocks, { trackedOrigins: new Set([Asked]) });

    writeAccepted(doc, new Set(["asked"]), new Aside(), new Asked(), schema);
    const landing = markedSentences(blocks).find((each) => each.check.id === "second");
    if (!landing) throw new Error("The second sentence has no check");
    markSentence(landing.element, landing.from, landing.to, {
      ...checked("second", second, "contradicted"),
      checkedAt: "2026-11-12T09:01:00.000Z",
    });
    undo.undo();

    expect(textOf(blocks)).toEqual([`Revenue was 10 in May. ${second}`]);
    expect(markedSentences(blocks).map((each) => [each.check.id, each.check.state])).toEqual([
      ["first", "supported"],
      ["second", "contradicted"],
    ]);
  });

  // #2996: the two sentences touch, and the change is accepted while the result is on its way.
  test.each([
    ["before", 1],
    ["after", 3],
  ])(
    "an accepted change in one of two touching sentences while a result lands on the other leaves that result, the change ordered %s it",
    (_, copyId) => {
      const first = "五月收入为约10亿元。";
      const second = "五月成本为8亿元。";
      const { doc, blocks, schema } = mindWith([
        {
          type: "paragraph",
          attrs: { id: "p" },
          content: [
            text("五月收入为"),
            text("约", [
              { type: "proposalInsert", attrs: ref("a", "asked") },
              { type: GENERATED_MARK },
            ]),
            text(`10亿元。${second}`),
          ],
        },
      ]);
      const paragraph = blocks.get(0);
      if (!(paragraph instanceof Y.XmlElement)) throw new Error("No paragraph");
      const checked = (id: string, sentence: string, state: ClaimCheckAttributes["state"]) =>
        ({
          id,
          request: "check-note",
          action: "check-against-documents",
          state,
          reason: null,
          detail: null,
          providerId: "provider",
          modelId: "model",
          text: sentence,
          evidence: null,
          says: null,
          unsupported: null,
          calculation: null,
          citedCaseUnchecked: false,
          citedCaseFound: false,
          scope: { folderId: null, widened: true },
          versions: [],
          excluded: [],
          checkedAt: "2026-11-12T09:00:00.000Z",
        }) satisfies ClaimCheckAttributes;
      markSentence(paragraph, 0, first.length, checked("first", first, "supported"));
      markSentence(
        paragraph,
        first.length,
        first.length + second.length,
        checked("second", second, "supported"),
      );
      const copy = new Y.Doc();
      Y.applyUpdate(copy, Y.encodeStateAsUpdate(doc));
      copy.clientID = copyId;
      doc.clientID = 2;
      const landing = markedSentences(blocks).find((each) => each.check.id === "second");
      if (!landing) throw new Error("The second sentence has no check");
      markSentence(landing.element, landing.from, landing.to, {
        ...checked("second", second, "contradicted"),
        checkedAt: "2026-11-12T09:01:00.000Z",
      });
      writeAccepted(copy, new Set(["asked"]), new Aside(), new Asked(), schema);
      Y.applyUpdate(doc, Y.encodeStateAsUpdate(copy));
      Y.applyUpdate(copy, Y.encodeStateAsUpdate(doc));
      for (const note of [doc, copy]) {
        const fragment = note.getXmlFragment(MIND_CONTENT_FIELD);
        expect(textOf(fragment)).toEqual([first + second]);
        expect(markedSentences(fragment).map((each) => [each.check.id, each.check.state])).toEqual([
          ["first", "supported"],
          ["second", "contradicted"],
        ]);
      }
    },
  );
});
