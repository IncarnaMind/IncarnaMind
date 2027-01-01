import { Editor, type JSONContent } from "@tiptap/core";
import { EditorState, NodeSelection, Selection, TextSelection } from "@tiptap/pm/state";
import { prosemirrorToYXmlFragment, ySyncPluginKey } from "@tiptap/y-tiptap";
import { describe, expect, onTestFinished, test } from "vitest";
import * as Y from "yjs";
import {
  GENERATED_MARK,
  MIND_CONTENT_FIELD,
  PROPOSAL_ATTRIBUTE,
  WORD_CHANGE_ID,
} from "../../src/core";
import { selectionForEdit } from "../../src/renderer/src/editor/editSelection";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import {
  applyingIn,
  hiddenRemovedIds,
  ProposalReview,
  pendingAtSelection,
  pendingIn,
  placeOnAccept,
  positionOf,
  proposalReviewKey,
  proposalsAt,
  shownCopySlice,
  shownProposal,
  sourcesRemoved,
} from "../../src/renderer/src/editor/proposalReview";
import {
  ProposalRewrites,
  proposalRewritesKey,
} from "../../src/renderer/src/editor/proposalRewrites";
import { outOfDateProposals, targetHash } from "../../src/shared/proposals";

const inserted = (id: string) => ({ type: "proposalInsert", attrs: { id, request: "r1" } });
const removed = (id: string) => ({ type: "proposalDelete", attrs: { id, request: "r1" } });

const text = (value: string, marks?: JSONContent["marks"]): JSONContent => ({
  type: "text",
  text: value,
  ...(marks && { marks }),
});

const citation = (quote: string, proposal: unknown = null): JSONContent => ({
  type: "citation",
  attrs: {
    documentId: "d1",
    documentName: "Tides",
    quote,
    check: "found",
    [PROPOSAL_ATTRIBUTE]: proposal,
  },
});

/**
 * The note's state with the review's plugin, as the editor has it once it is
 * shown (a headless editor adds no plugins): changes go through `apply`.
 */
function noteWith(
  content: JSONContent[],
  asked?: (state: EditorState, request: string) => boolean,
) {
  const editor = new Editor({
    element: null,
    extensions: [...noteExtensions(), asked ? ProposalReview.configure({ asked }) : ProposalReview],
    content: { type: "doc", content },
  });
  onTestFinished(() => editor.destroy());
  let state = EditorState.create({
    doc: editor.state.doc,
    plugins: editor.extensionManager.plugins,
  });
  return {
    get state() {
      return state;
    },
    apply(change: (tr: EditorState["tr"]) => void) {
      const tr = state.tr;
      change(tr);
      state = state.applyTransaction(tr).state;
    },
    /** The position just after the first `words` in the text. */
    after(words: string): number {
      let found = -1;
      state.doc.descendants((node, pos) => {
        if (found >= 0 || !node.isText) return found < 0;
        const at = node.text?.indexOf(words) ?? -1;
        if (at >= 0) found = pos + at + words.length;
        return false;
      });
      if (found < 0) throw new Error(`"${words}" isn't in the document.`);
      return found;
    },
  };
}

/** The class a decoration gives, for what the review draws. */
const classOf = (decoration: unknown) =>
  (decoration as { type: { attrs?: { class?: string } } }).type.attrs?.class;

/** Marks of a change that records the text it removes, as the core writes them. */
const change = (id: string, removes: string) => {
  const ref = { id, request: "r1", target: targetHash(removes) };
  return {
    removed: { type: "proposalDelete", attrs: ref },
    inserted: { type: "proposalInsert", attrs: ref },
  };
};

/** The changes out of date as the core reads them, from the editor's document written to Yjs. */
function outOfDateInCore(note: { state: EditorState }): string[] {
  const doc = new Y.Doc();
  const blocks = prosemirrorToYXmlFragment(note.state.doc, doc.getXmlFragment(MIND_CONTENT_FIELD));
  return [...outOfDateProposals(blocks)].sort();
}

describe("Proposals in the editor", () => {
  test("are found from their marks and attributes, in order, with what they remove and add", () => {
    const note = noteWith([
      {
        type: "paragraph",
        attrs: { id: "p1" },
        content: [
          text("The tides are "),
          text("very ", [removed("a")]),
          text("strong and "),
          text("really", [removed("b")]),
          text("truly", [inserted("b")]),
          text(" regular "),
          citation("Spring tides", { id: "c", request: "r1", kind: "delete" }),
          text("."),
        ],
      },
      {
        type: "paragraph",
        attrs: { id: "p2", [PROPOSAL_ATTRIBUTE]: { id: "d", request: "r1", kind: "insert" } },
        content: [text("A new paragraph.")],
      },
    ]);

    const proposals = pendingIn(note.state);
    expect(proposals.map((each) => [each.id, each.removed, each.added, each.block])).toEqual([
      ["a", "very ", "", null],
      ["b", "really", "truly", null],
      ["c", "￼", "", null],
      ["d", "", "A new paragraph.", "insert"],
    ]);
    expect(proposals.map((each) => each.droppedCitations)).toEqual([0, 0, 1, 0]);
    expect(proposals[1]?.ranges).toHaveLength(1);
    // The Citation and the new paragraph are drawn as changes: node views draw no marks.
    const drawn = proposalReviewKey.getState(note.state)?.decorations.find().map(classOf).sort();
    expect(drawn).toEqual([
      "proposal-node proposal-node--delete",
      "proposal-node proposal-node--insert",
    ]);
  });

  test("the cursor is on the change it is in or beside, and a selection on every change it touches", () => {
    const note = noteWith([
      {
        type: "paragraph",
        attrs: { id: "p1" },
        content: [
          text("one "),
          text("two ", [removed("a")]),
          text("three "),
          text("four", [inserted("b")]),
          text(" five"),
        ],
      },
    ]);
    const proposals = pendingIn(note.state);
    const at = (from: number, to = from) =>
      proposalsAt(proposals, { from, to, empty: from === to }).map((each) => each.id);

    expect(at(note.after("one "))).toEqual(["a"]);
    expect(at(note.after("tw"))).toEqual(["a"]);
    expect(at(note.after("thr"))).toEqual([]);
    // A section: from the first change to the second.
    expect(at(note.after("o"), note.after("fou"))).toEqual(["a", "b"]);

    note.apply((tr) => tr.setSelection(TextSelection.create(tr.doc, note.after("fo"))));
    expect(pendingAtSelection(note.state).map((each) => each.id)).toEqual(["b"]);
    // The change the cursor is in is washed.
    const washed = proposalReviewKey.getState(note.state)?.decorations.find();
    expect(washed?.map((each) => note.state.doc.textBetween(each.from, each.to))).toEqual(["four"]);
  });

  test("moving selection to another change wins over an earlier hovered change", () => {
    const note = noteWith([
      {
        type: "paragraph",
        attrs: { id: "p1" },
        content: [
          text("one "),
          text("two ", [removed("a")]),
          text("three "),
          text("four", [inserted("b")]),
          text(" five"),
        ],
      },
    ]);
    note.apply((tr) => tr.setMeta(proposalReviewKey, { hovered: "a" }));
    expect(shownProposal(note.state)?.id).toBe("a");

    note.apply((tr) => tr.setSelection(TextSelection.create(tr.doc, note.after("fo"))));
    expect(shownProposal(note.state)?.id).toBe("b");
  });

  test("what the User types into a change is their own", () => {
    const note = noteWith([
      {
        type: "paragraph",
        attrs: { id: "p1" },
        content: [
          text("Keep "),
          text("added words", [inserted("a")]),
          text(" and "),
          text("old", [removed("b")]),
        ],
      },
    ]);
    note.apply((tr) => tr.insertText(" mine", note.after("added")));
    note.apply((tr) => tr.insertText("X", note.after("ol")));

    const marked: string[] = [];
    note.state.doc.descendants((node) => {
      if (node.isText) {
        marked.push(`${node.text}:${node.marks.map((mark) => mark.type.name).join("+")}`);
      }
    });
    expect(marked).toEqual([
      "Keep :",
      "added:proposalInsert",
      " mine:",
      " words:proposalInsert",
      " and :",
      "ol:proposalDelete",
      "X:",
      "d:proposalDelete",
    ]);
    expect(pendingIn(note.state).map((each) => each.id)).toEqual(["a", "b"]);
  });

  test("someone's change from a Word file is theirs, drawn apart from the assistant's", () => {
    const theirs = { id: "word:w:ins#4", request: "word:w:ins#4" };
    const note = noteWith([
      {
        type: "paragraph",
        attrs: { id: "p1" },
        content: [
          text("Notice is "),
          text("three months", [{ type: "proposalInsert", attrs: theirs }]),
          text(" in "),
          text("writing", [removed("a")]),
          text("."),
        ],
      },
      {
        type: "paragraph",
        attrs: {
          id: "p2",
          [PROPOSAL_ATTRIBUTE]: { id: "word:w:ins#9", request: "word:w:ins#9", kind: "insert" },
        },
        content: [text("Pets are allowed.")],
      },
    ]);

    expect(pendingIn(note.state).map((each) => [each.id, each.theirs])).toEqual([
      ["word:w:ins#4", true],
      ["a", false],
      ["word:w:ins#9", true],
    ]);
    const drawn = proposalReviewKey.getState(note.state)?.decorations.find().map(classOf);
    expect(drawn).toEqual(["proposal-node proposal-node--insert proposal-theirs"]);
  });

  test("text the AI is working on stays marked as the User writes before it", () => {
    const note = noteWith([
      { type: "paragraph", attrs: { id: "p1" }, content: [text("Spring tides are high.")] },
    ]);
    note.apply((tr) =>
      tr.setMeta(proposalReviewKey, {
        target: { from: note.after("Spring "), to: note.after("high") },
      }),
    );
    note.apply((tr) => tr.insertText("Big ", 1));

    const [wash] = proposalReviewKey.getState(note.state)?.decorations.find() ?? [];
    expect(note.state.doc.textBetween(wash?.from ?? 0, wash?.to ?? 0)).toBe("tides are high");
    expect(classOf(wash)).toBe("proposal-target");
  });
});

describe("Changes the User's own Question asked for", () => {
  /** A paragraph of `request` coming in from the core's copy of the Mind, as one update does. */
  const arrives = (note: ReturnType<typeof noteWith>, id: string, request: string) =>
    note.apply((tr) => {
      const { paragraph } = note.state.schema.nodes;
      tr.insert(
        tr.doc.content.size,
        paragraph?.create(
          { id, [PROPOSAL_ATTRIBUTE]: { id, request, kind: "insert" } },
          note.state.schema.text(`Words of ${id}.`),
        ) ?? [],
      ).setMeta(ySyncPluginKey, { isChangeOrigin: true });
    });

  test("apply from the frame the first of them arrives, and wait only if the window then holds them back", () => {
    const note = noteWith(
      [{ type: "paragraph", attrs: { id: "p1" }, content: [text("The tide turns.")] }],
      (_state, request) => request === "r1",
    );
    const ids = (list: readonly { id: string }[]) => list.map((each) => each.id);

    arrives(note, "a", "r1");
    const review = () => proposalReviewKey.getState(note.state);
    expect(ids(pendingIn(note.state))).toEqual([]);
    expect(ids(review()?.applied ?? [])).toEqual(["a"]);

    arrives(note, "b", "r2");
    expect(ids(pendingIn(note.state))).toEqual(["b"]);

    note.apply((tr) => tr.setMeta(proposalReviewKey, { applying: new Set<string>() }));
    arrives(note, "c", "r1");
    expect(ids(pendingIn(note.state))).toEqual(["a", "b", "c"]);
  });

  test("wait as before where this window didn't ask, and in a Mind opened with them already there", () => {
    const apart = noteWith(
      [{ type: "paragraph", attrs: { id: "p1" }, content: [text("The tide turns.")] }],
      () => false,
    );
    arrives(apart, "a", "r1");
    expect(pendingIn(apart.state).map((each) => each.id)).toEqual(["a"]);

    const opened = noteWith(
      [
        {
          type: "paragraph",
          attrs: { id: "p2", [PROPOSAL_ATTRIBUTE]: { id: "d", request: "r1", kind: "insert" } },
          content: [text("Already there.")],
        },
      ],
      () => true,
    );
    expect(pendingIn(opened.state).map((each) => each.id)).toEqual(["d"]);
  });
});

describe("A place once changes are accepted", () => {
  test("counts only the text that stays, is gone with a Block a change removes, and holds through the accept", () => {
    const tides = (content: JSONContent[]) => ({
      type: "paragraph",
      attrs: { id: "tides" },
      content,
    });
    const note = noteWith([
      {
        type: "paragraph",
        attrs: { id: "pier", [PROPOSAL_ATTRIBUTE]: { id: "c1", request: "r1", kind: "delete" } },
        content: [text("The pier is closed.")],
      },
      tides([
        text("Tides are "),
        text("very ", [removed("c2")]),
        citation("Spring tides"),
        text(" strong", [inserted("c3")]),
        text(" today."),
      ]),
    ]);
    const { doc } = note.state;
    const end = "Tides are very ￼ strong today.".length;
    expect(placeOnAccept(doc, { blockId: "tides", offset: end })).toEqual({
      blockId: "tides",
      offset: "Tides are ￼ strong today.".length,
    });
    expect(placeOnAccept(doc, { blockId: "tides", offset: "Tides are very".length })).toEqual({
      blockId: "tides",
      offset: "Tides are ".length,
    });
    expect(placeOnAccept(doc, { blockId: "pier", offset: 0 })).toBeNull();

    const accepted = noteWith([
      tides([text("Tides are "), citation("Spring tides"), text(" strong today.")]),
    ]).state.doc;
    const from = positionOf(accepted, { blockId: "tides", offset: 0 });
    const to = positionOf(accepted, {
      blockId: "tides",
      offset: "Tides are ￼ strong today.".length,
    });
    expect(from !== null && to !== null && accepted.textBetween(from, to, "", "￼")).toBe(
      "Tides are ￼ strong today.",
    );
    expect(positionOf(accepted, { blockId: "gone", offset: 0 })).toBeNull();
  });
});

describe("Changes out of date", () => {
  /** "The tides are [-very -]strong and [-really-]{+truly+} regular.", each change recording what it removes. */
  function tides() {
    const a = change("a", "very ");
    const b = change("b", "really");
    return noteWith([
      {
        type: "paragraph",
        attrs: { id: "p1" },
        content: [
          text("The tides are "),
          text("very ", [a.removed]),
          text("strong and "),
          text("really", [b.removed]),
          text("truly", [b.inserted]),
          text(" regular."),
        ],
      },
    ]);
  }

  test("a change is out of date once the User edits the words it removes, in the editor as in the core", () => {
    const note = tides();
    expect(pendingIn(note.state).map((each) => each.outOfDate)).toEqual([false, false]);
    expect(outOfDateInCore(note)).toEqual([]);

    // Writing in what a change adds, or elsewhere, leaves it as it is.
    note.apply((tr) => tr.insertText("u", note.after("tru")));
    note.apply((tr) => tr.insertText(" Indeed.", note.after("regular.")));
    expect(pendingIn(note.state).map((each) => each.outOfDate)).toEqual([false, false]);
    expect(outOfDateInCore(note)).toEqual([]);

    // A word typed among the words a change removes is the User's: the change is out of date.
    note.apply((tr) => tr.insertText("l", note.after("rea")));
    expect(pendingIn(note.state).map((each) => each.outOfDate)).toEqual([false, true]);
    expect(outOfDateInCore(note)).toEqual(["b"]);

    // It is drawn so, with "Out of date · Regenerate" after its paragraph.
    const drawn = proposalReviewKey.getState(note.state)?.decorations.find() ?? [];
    const stale = drawn.filter((each) => classOf(each)?.includes("proposal-stale"));
    // Its words, not those the User typed among them.
    expect(stale.map((each) => note.state.doc.textBetween(each.from, each.to)).join("")).toBe(
      "reallytruly",
    );
    const line = drawn.find((each) => (each.spec as { key?: string }).key?.startsWith("stale-b"));
    expect(line?.from).toBe(note.state.doc.child(0).nodeSize);
  });

  test("deleting part of the words a change removes, or a paragraph it removes, puts it out of date", () => {
    const note = tides();
    const very = note.after("The tides are ");
    note.apply((tr) => tr.delete(very, very + "ve".length));
    expect(pendingIn(note.state).map((each) => each.outOfDate)).toEqual([true, false]);
    expect(outOfDateInCore(note)).toEqual(["a"]);

    const removedParagraph = noteWith([
      {
        type: "paragraph",
        attrs: {
          id: "p1",
          [PROPOSAL_ATTRIBUTE]: {
            id: "c",
            request: "r1",
            target: targetHash("A paragraph to go."),
            kind: "delete",
          },
        },
        content: [text("A paragraph to go.")],
      },
    ]);
    expect(pendingIn(removedParagraph.state)[0]?.outOfDate).toBe(false);
    removedParagraph.apply((tr) => tr.insertText(" Still mine.", removedParagraph.after("go.")));
    expect(pendingIn(removedParagraph.state)[0]?.outOfDate).toBe(true);
    expect(outOfDateInCore(removedParagraph)).toEqual(["c"]);
  });

  test("a change made before changes recorded their text is never out of date", () => {
    const note = noteWith([
      {
        type: "paragraph",
        attrs: { id: "p1" },
        content: [text("The "), text("old", [removed("a")]), text(" tides.")],
      },
    ]);
    note.apply((tr) => tr.insertText("X", note.after("ol")));
    expect(pendingIn(note.state)[0]?.outOfDate).toBe(false);
    expect(outOfDateInCore(note)).toEqual([]);
  });

  test("copying a change still waiting copies the shown added words without proposal marks and keeps AI text mark", () => {
    const replacement = change("a", "very strong");
    const note = noteWith([
      {
        type: "paragraph",
        attrs: { id: "p1" },
        content: [
          text("The tides are "),
          text("very strong", [replacement.removed]),
          text("strong", [replacement.inserted, { type: GENERATED_MARK }]),
          text(" and "),
          text("really ", [removed("b")]),
          text("regular."),
        ],
      },
    ]);
    const { doc } = note.state;
    const copied = shownCopySlice(doc.slice(0, doc.content.size));
    expect(copied.content.textBetween(0, copied.content.size)).toBe(
      "The tides are strong and regular.",
    );
    const marks: string[] = [];
    copied.content.descendants((node) => {
      marks.push(...node.marks.map((mark) => mark.type.name));
    });
    expect(marks).toEqual([GENERATED_MARK]);
  });

  describe("copying a selection", () => {
    const paragraph = (id: string, content: JSONContent[], proposal?: unknown): JSONContent => ({
      type: "paragraph",
      attrs: { id, ...(proposal ? { [PROPOSAL_ATTRIBUTE]: proposal } : {}) },
      content,
    });

    /** What a copy puts on the clipboard, as the view asks the plugins for it. */
    function copied(note: ReturnType<typeof noteWith>, from = 0, to = note.state.doc.content.size) {
      const { state } = note;
      const view = { state } as never;
      let slice = state.doc.slice(from, to);
      for (const plugin of state.plugins) {
        const transform = plugin.props.transformCopied;
        if (transform) slice = transform.call(plugin, slice, view);
      }
      let plain = "";
      for (const plugin of state.plugins) {
        plain = plugin.props.clipboardTextSerializer?.call(plugin, slice, view) || "";
        if (plain) break;
      }
      return {
        plain,
        rich: slice.content.textBetween(0, slice.content.size, "\n\n"),
        slice,
      };
    }

    test("copies added words, added Blocks and added Citations without proposal marks, and drops removed ones", () => {
      const replacement = change("a", "very strong");
      const note = noteWith([
        paragraph("p1", [
          text("The tides are "),
          text("very strong", [replacement.removed]),
          text("strong", [replacement.inserted, { type: GENERATED_MARK }]),
          text(" and regular"),
          text(" indeed", [inserted("b"), { type: GENERATED_MARK }]),
          citation("Spring tides", { id: "b", request: "r1", kind: "insert" }),
          citation("Old tides", { id: "b", request: "r1", kind: "delete" }),
          text("."),
        ]),
        paragraph("p2", [text("A new Block.", [inserted("c"), { type: GENERATED_MARK }])], {
          id: "c",
          request: "r1",
          kind: "insert",
        }),
        paragraph("p3", [text("A removed Block.")], {
          id: "d",
          request: "r1",
          kind: "delete",
        }),
        paragraph("p4", [text("The end.")]),
      ]);
      const result = copied(note);
      expect(result.rich).toBe(
        "The tides are strong and regular indeed.\n\nA new Block.\n\nThe end.",
      );
      expect(result.plain).toBe(
        "The tides are strong and regular indeed[Tides].\n\nA new Block.\n\nThe end.",
      );
      const citationQuotes: string[] = [];
      const marks: string[] = [];
      const proposalAttrs: unknown[] = [];
      result.slice.content.descendants((node) => {
        if (node.type.name === "citation") citationQuotes.push(String(node.attrs.quote));
        if (node.attrs[PROPOSAL_ATTRIBUTE]) proposalAttrs.push(node.attrs[PROPOSAL_ATTRIBUTE]);
        marks.push(...node.marks.map((mark) => mark.type.name));
      });
      expect(citationQuotes).toEqual(["Spring tides"]);
      expect(proposalAttrs).toEqual([]);
      expect(marks.every((name) => name === GENERATED_MARK)).toBe(true);
    });

    test("follows the same rule for Word tracked changes without adding AI text marks", () => {
      const wordRef = {
        id: `${WORD_CHANGE_ID}w:del#1`,
        request: `${WORD_CHANGE_ID}w:del#1`,
        target: targetHash("draft"),
      };
      const note = noteWith([
        paragraph("p1", [
          text("Harbour "),
          text("draft", [{ type: "proposalDelete", attrs: wordRef }]),
          text("final", [{ type: "proposalInsert", attrs: wordRef }]),
          text(" schedule."),
        ]),
      ]);
      const result = copied(note);
      expect({ plain: result.plain, rich: result.rich }).toEqual({
        plain: "Harbour final schedule.",
        rich: "Harbour final schedule.",
      });
      const marks: string[] = [];
      result.slice.content.descendants((node) => {
        marks.push(...node.marks.map((mark) => mark.type.name));
      });
      expect(marks).toEqual([]);
    });

    test("copies struck words as plain text ONLY when the selection holds nothing else and they are shown", () => {
      const replacement = change("a", "very strong");
      const note = noteWith([
        paragraph("p1", [
          text("The tides are "),
          text("very strong", [replacement.removed]),
          text("strong", [replacement.inserted, { type: GENERATED_MARK }]),
          text("."),
        ]),
      ]);
      // Select only the shown struck text "very strong".
      const from = note.after("The tides are ");
      const to = note.after("very strong");
      const result = copied(note, from, to);
      expect({ plain: result.plain, rich: result.rich }).toEqual({
        plain: "very strong",
        rich: "very strong",
      });
      const marks: string[] = [];
      result.slice.content.descendants((node) => {
        marks.push(...node.marks.map((mark) => mark.type.name));
      });
      expect(marks).toEqual([]);
    });

    test("never copies hidden original words of a collapsed rewrite, even when selected alone", () => {
      const rewrite = change("r", "Hidden old paragraph.");
      const note = noteWith([
        paragraph("p1", [
          text("Hidden old paragraph.", [rewrite.removed]),
          text("Visible new paragraph.", [rewrite.inserted, { type: GENERATED_MARK }]),
        ]),
      ]);
      // Whole paragraph copy gives only the visible new text.
      const whole = copied(note);
      expect({ plain: whole.plain, rich: whole.rich }).toEqual({
        plain: "Visible new paragraph.",
        rich: "Visible new paragraph.",
      });
      // Selecting only the hidden original gives empty slice (never leaks hidden words).
      const from = 1;
      const to = note.after("Hidden old paragraph.");
      const hiddenOnly = copied(note, from, to);
      expect(hiddenOnly.rich).toBe("");
      expect(hiddenOnly.plain).toBe("");
    });

    test("when a rewritten paragraph's original is toggled shown, selecting only the struck original copies it as plain text", () => {
      const rewrite = change("r", "Shown old paragraph.");
      const editor = new Editor({
        element: null,
        extensions: [...noteExtensions(), ProposalReview, ProposalRewrites],
        content: {
          type: "doc",
          content: [
            paragraph("p1", [
              text("Shown old paragraph.", [rewrite.removed]),
              text("Visible new paragraph.", [rewrite.inserted, { type: GENERATED_MARK }]),
            ]),
          ],
        },
      });
      onTestFinished(() => editor.destroy());
      let state = EditorState.create({
        doc: editor.state.doc,
        plugins: editor.extensionManager.plugins,
      });
      // Toggle original shown via ProposalRewrites plugin meta.
      state = state.apply(state.tr.setMeta(proposalRewritesKey, { toggle: "proposal:r" }));
      expect(hiddenRemovedIds(state).has("r")).toBe(false);

      const oldOnly = shownCopySlice(
        state.doc.slice(1, 1 + "Shown old paragraph.".length),
        hiddenRemovedIds(state),
      );
      expect(oldOnly.content.textBetween(0, oldOnly.content.size)).toBe("Shown old paragraph.");
      const whole = shownCopySlice(
        state.doc.slice(0, state.doc.content.size),
        hiddenRemovedIds(state),
      );
      expect(whole.content.textBetween(0, whole.content.size)).toBe("Visible new paragraph.");
    });

    test("copying drag (moved=false) strips hidden originals and proposal marks; moving drag (moved=true) is untouched", () => {
      const rewrite = change("r", "Hidden drag original.");
      const note = noteWith([
        paragraph("p1", [
          text("Hidden drag original.", [rewrite.removed]),
          text("Visible drag text.", [rewrite.inserted, { type: GENERATED_MARK }]),
        ]),
        paragraph("p2", [text("Destination.")]),
      ]);
      const plugin = note.state.plugins.find((p) => p.props.handleDrop);
      if (!plugin?.props.handleDrop) throw new Error("Missing handleDrop prop");
      const rawSlice = note.state.doc.slice(0, note.state.doc.firstChild?.nodeSize ?? 0);
      const dispatched: unknown[] = [];
      const fakeView = {
        get state() {
          return note.state;
        },
        focus: () => {},
        posAtCoords: () => ({ pos: note.after("Destination.") }),
        dispatch: (tr: Parameters<typeof note.state.apply>[0]) => {
          dispatched.push(tr);
          note.apply((next) => {
            for (const step of tr.steps) next.step(step);
            if (tr.selectionSet)
              next.setSelection(Selection.fromJSON(next.doc, tr.selection.toJSON()));
          });
        },
      } as never;
      const fakeEvent = { clientX: 10, clientY: 10 } as DragEvent;

      // Moving drag (moved=true) must NOT be intercepted by copy cleanup.
      expect(plugin.props.handleDrop.call(plugin, fakeView, fakeEvent, rawSlice, true)).toBe(false);
      expect(dispatched).toHaveLength(0);

      // Copying drag (moved=false) drops clean visible text without hidden original or proposal marks.
      expect(plugin.props.handleDrop.call(plugin, fakeView, fakeEvent, rawSlice, false)).toBe(true);
      expect(dispatched).toHaveLength(1);
      const lastBlock = note.state.doc.lastChild;
      expect(lastBlock?.textContent).toBe("Visible drag text.");
      // Selection moves to the dropped copy, not back on the source.
      const sel = note.state.selection;
      const selectedText =
        sel instanceof NodeSelection ? sel.node.textContent : sel.$from.parent.textContent;
      expect(selectedText).toBe("Visible drag text.");
      const marks: string[] = [];
      lastBlock?.descendants((node) => {
        marks.push(...node.marks.map((mark) => mark.type.name));
      });
      expect(marks).toEqual([GENERATED_MARK]);
      // Source paragraph still holds its waiting rewrite intact.
      expect(note.state.doc.firstChild?.textContent).toBe(
        "Hidden drag original.Visible drag text.",
      );
      expect(pendingIn(note.state)).toHaveLength(1);
    });

    test("decides move vs copy at drop time for both Ctrl and Alt keys (pressed before, during, or released)", () => {
      const rewrite = change("d2", "Old block line.");
      const note = noteWith([
        paragraph("p1", [
          text("Old block line.", [rewrite.removed]),
          text("New block line.", [rewrite.inserted, { type: GENERATED_MARK }]),
        ]),
        paragraph("p2", [text("Anchor.")]),
      ]);
      const plugin = note.state.plugins.find((p) => p.props.handleDrop);
      if (!plugin?.props.handleDrop) throw new Error("Missing handleDrop prop");
      const rawSlice = note.state.doc.slice(0, note.state.doc.firstChild?.nodeSize ?? 0);
      const fakeView = {
        get state() {
          return note.state;
        },
        focus: () => {},
        posAtCoords: () => ({ pos: note.after("Anchor.") }),
        dispatch: (tr: Parameters<typeof note.state.apply>[0]) => {
          note.apply((next) => {
            for (const step of tr.steps) next.step(step);
            if (tr.selectionSet)
              next.setSelection(Selection.fromJSON(next.doc, tr.selection.toJSON()));
          });
        },
      } as never;

      // Key held at dragstart then released before drop -> moved=true -> plugin leaves plain move to ProseMirror.
      for (const releasedEvent of [
        { clientX: 10, clientY: 10, ctrlKey: false, altKey: false },
      ] as DragEvent[]) {
        expect(plugin.props.handleDrop.call(plugin, fakeView, releasedEvent, rawSlice, true)).toBe(
          false,
        );
      }
      expect(note.state.doc.childCount).toBe(2);

      // Key pressed before or during drag (Ctrl on Linux/Windows, Alt on macOS) -> moved=false -> drops clean NEW.
      for (const copyEvent of [
        { clientX: 10, clientY: 10, ctrlKey: true, altKey: false },
        { clientX: 10, clientY: 10, ctrlKey: false, altKey: true },
      ] as DragEvent[]) {
        const beforeCount = note.state.doc.childCount;
        expect(plugin.props.handleDrop.call(plugin, fakeView, copyEvent, rawSlice, false)).toBe(
          true,
        );
        expect(note.state.doc.childCount).toBe(beforeCount + 1);
        const dropped = note.state.doc.lastChild;
        expect(dropped?.textContent).toBe("New block line.");
        const marks: string[] = [];
        dropped?.descendants((n) => {
          marks.push(...n.marks.map((m) => m.type.name));
        });
        expect(marks).toEqual([GENERATED_MARK]);
      }
      // Original rewritten paragraph stays waiting with both OLD and NEW intact.
      expect(note.state.doc.firstChild?.textContent).toBe("Old block line.New block line.");
      expect(pendingIn(note.state)).toHaveLength(1);
    });

    test("keeps valid tableCell and nested listItem schema when all text in a cell or parent item is removed", () => {
      const del = change("t", "Old cell");
      const listDel = change("l", "Old item");
      const note = noteWith([
        {
          type: "table",
          attrs: { id: "tbl-1" },
          content: [
            {
              type: "tableRow",
              content: [
                {
                  type: "tableCell",
                  content: [paragraph("c1", [text("Old cell", [del.removed])])],
                },
                {
                  type: "tableCell",
                  content: [paragraph("c2", [text("Kept cell")])],
                },
              ],
            },
          ],
        },
        {
          type: "bulletList",
          attrs: { id: "ul-1" },
          content: [
            {
              type: "listItem",
              content: [
                paragraph("li-p", [text("Old item", [listDel.removed])]),
                {
                  type: "bulletList",
                  content: [
                    {
                      type: "listItem",
                      content: [paragraph("sub-p", [text("Nested kept")])],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ]);
      const result = copied(note);
      const rebuilt = note.state.schema.topNodeType.create(null, result.slice.content);
      expect(() => rebuilt.check()).not.toThrow();
      expect(rebuilt.textContent).toContain("Kept cell");
      expect(rebuilt.textContent).toContain("Nested kept");
      expect(rebuilt.textContent).not.toContain("Old cell");
      expect(rebuilt.textContent).not.toContain("Old item");
    });

    test("treats applying Proposals as hidden so selecting their removed text copies nothing", () => {
      const words = change("a", "Applying old");
      const note = noteWith([
        paragraph("p1", [
          text("Keep "),
          text("Applying old", [words.removed]),
          text("Applying new", [words.inserted, { type: GENERATED_MARK }]),
          text("."),
        ]),
      ]);
      const from = note.after("Keep ");
      const to = note.after("Applying old");
      // Before applying: a partial words change shows its struck text, so selecting only it copies it.
      expect(applyingIn(note.state).has("r1")).toBe(false);
      expect(hiddenRemovedIds(note.state).has("a")).toBe(false);
      expect(copied(note, from, to).rich).toBe("Applying old");

      // Once the request is applying, its removed words are hidden and must copy nothing.
      note.apply((tr) => tr.setMeta(proposalReviewKey, { applying: new Set(["r1"]) }));
      expect(applyingIn(note.state).has("r1")).toBe(true);
      expect(hiddenRemovedIds(note.state).has("a")).toBe(true);
      const onlyOld = copied(note, from, to);
      expect(onlyOld.rich).toBe("");
      expect(onlyOld.plain).toBe("");
    });

    test("leaves a selection without a pending change to the editor", () => {
      const note = noteWith([paragraph("p1", [text("One.")]), paragraph("p2", [text("Two.")])]);
      const result = copied(note);
      expect({ plain: result.plain, rich: result.rich }).toEqual({
        plain: "",
        rich: "One.\n\nTwo.",
      });
    });
  });

  test("a change citing a Document deleted since says its source is removed", () => {
    const note = noteWith([
      {
        type: "paragraph",
        attrs: { id: "p1" },
        content: [
          text("Spring tides are high"),
          citation("Spring tides", { id: "c", request: "r1", kind: "insert" }),
          text("."),
        ],
      },
    ]);
    const [adds] = pendingIn(note.state);
    if (!adds) throw new Error("No change.");
    expect(adds.citations).toMatchObject([{ documentId: "d1" }]);
    expect(sourcesRemoved(adds, [{ id: "d1", contentHash: "h1" }])).toBe(0);
    // Deleted: the change says so, and it stays.
    expect(sourcesRemoved(adds, [])).toBe(1);
    expect(pendingIn(note.state)).toHaveLength(1);
    // While the Documents load, nothing is said.
    expect(sourcesRemoved(adds, null)).toBe(0);
  });
});

describe("The text Edit with AI changes", () => {
  test("is the selection in paragraphs and headings, with a Citation as one character", () => {
    const note = noteWith([
      { type: "heading", attrs: { id: "h1", level: 2 }, content: [text("Tides")] },
      {
        type: "paragraph",
        attrs: { id: "p1" },
        content: [text("Spring tides "), citation("Spring tides"), text(" are high.")],
      },
    ]);

    expect(
      selectionForEdit(note.state, { from: note.after("Ti"), to: note.after(" are") }),
    ).toMatchObject({
      from: { blockId: "h1", offset: 2 },
      to: { blockId: "p1", offset: "Spring tides ￼ are".length },
      text: "des\nSpring tides ￼ are",
    });
  });

  test("counts a footnote as one character, without the text it holds", () => {
    const note = noteWith([
      {
        type: "paragraph",
        attrs: { id: "p1" },
        content: [
          text("Neap tides"),
          { type: "footnote", attrs: { id: "f1" }, content: [text("At the quarter moons.")] },
          text(" are weak; spring tides"),
          { type: "footnote", attrs: { id: "f2" }, content: [text("Twice a month.")] },
          text(" are strong."),
        ],
      },
    ]);

    expect(
      selectionForEdit(note.state, { from: note.after("weak; "), to: note.after(" are strong") }),
    ).toMatchObject({
      from: { blockId: "p1", offset: "Neap tides￼ are weak; ".length },
      to: { blockId: "p1", offset: "Neap tides￼ are weak; spring tides￼ are strong".length },
      text: "spring tides￼ are strong",
    });
  });

  test("isn't a Question, code, nothing but spaces, or an Answer being written", () => {
    const note = noteWith([
      { type: "question", attrs: { id: "q1" }, content: [text("When are tides high?")] },
      { type: "codeBlock", attrs: { id: "c1" }, content: [text("tides()")] },
      { type: "paragraph", attrs: { id: "p1" }, content: [text("Spring   waters")] },
      {
        type: "answer",
        attrs: { id: "a1", questionId: "q1", status: "streaming" },
        content: [{ type: "paragraph", attrs: { id: "p2" }, content: [text("Being written")] }],
      },
    ]);
    const select = (from: string, to: string) =>
      selectionForEdit(note.state, { from: note.after(from) - from.length, to: note.after(to) });

    expect(select("When", "high")).toBeNull();
    expect(select("tides(", ")")).toBeNull();
    expect(
      selectionForEdit(note.state, { from: note.after("Spring"), to: note.after("Spring  ") }),
    ).toBeNull();
    expect(select("Being", "written")).toBeNull();
    expect(select("Spring", "waters")).toMatchObject({ text: "Spring   waters" });
  });
});
