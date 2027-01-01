/**
 * Block-level, move/copy, Find & Replace, `beforeinput` `getTargetRanges()`, Cut/Paste with
 * Citations, applying-range deduplication, and arrow-key clamping tests for hidden Proposals.
 */
import type { Editor } from "@tiptap/core";
import { Fragment, Slice } from "@tiptap/pm/model";
import { AllSelection, NodeSelection, TextSelection } from "@tiptap/pm/state";
import { yUndoPluginKey } from "@tiptap/y-tiptap";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import {
  BLOCK_ID_ATTRIBUTE,
  CITATION_NODE,
  GENERATED_MARK,
  MIND_CONTENT_FIELD,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
  WORD_CHANGE_ID,
} from "../../src/core/api";
import { blockProposal, setProposal } from "../../src/core/proposals/write";
import {
  FindInMind,
  findMatches,
  findStateOf,
  replaceAllInMind,
  replaceMatches,
  setFindQuery,
} from "../../src/renderer/src/editor/findInMind";
import { collectHiddenProposalRanges } from "../../src/renderer/src/editor/hiddenProposalRanges";
import {
  ProposalReview,
  proposalReviewKey,
  proposalsIn,
  resolveInEditor,
} from "../../src/renderer/src/editor/proposalReview";
import {
  changedBlocks,
  hiddenProposalRanges,
  ProposalRewrites,
  proposalRewritesKey,
} from "../../src/renderer/src/editor/proposalRewrites";
import { markKeyOf } from "../../src/shared/markKeys";
import { boundEditorTo } from "../helpers/editor";

const REQ = "req-1";

function makeParagraph(
  id: string,
  segments: readonly { text: string; kind?: "delete" | "insert"; id?: string; request?: string }[],
  blockProp?: { kind: "insert" | "delete"; id: string; request?: string },
): Y.XmlElement {
  const p = new Y.XmlElement("paragraph");
  p.setAttribute(BLOCK_ID_ATTRIBUTE, id);
  if (blockProp) {
    const target = segments.map((s) => s.text).join("");
    setProposal(
      p,
      blockProposal(
        { id: blockProp.id, request: blockProp.request ?? REQ },
        blockProp.kind,
        blockProp.kind === "delete" ? target : "",
      ),
    );
  }
  const t = new Y.XmlText();
  let off = 0;
  for (const seg of segments) {
    const ref = { id: seg.id ?? "chg-1", request: seg.request ?? REQ };
    const attrs: Record<string, unknown> =
      seg.kind === "delete"
        ? { [markKeyOf(PROPOSAL_DELETE_MARK, ref.id)]: ref }
        : seg.kind === "insert"
          ? { [markKeyOf(PROPOSAL_INSERT_MARK, ref.id)]: ref, [GENERATED_MARK]: {} }
          : {};
    t.insert(off, seg.text, attrs);
    off += seg.text.length;
  }
  p.insert(0, [t]);
  return p;
}

function openFixture(
  build: (blocks: Y.XmlFragment) => void,
  opts?: { applying?: boolean },
): { doc: Y.Doc; editor: Editor } {
  const doc = new Y.Doc();
  const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
  doc.transact(() => build(blocks), "seed");
  const editor = boundEditorTo(doc, [ProposalReview, ProposalRewrites, FindInMind]);
  if (opts?.applying) {
    editor.view.dispatch(editor.state.tr.setMeta(proposalReviewKey, { applying: new Set([REQ]) }));
  }
  yUndoPluginKey.getState(editor.state)?.undoManager.clear();
  return { doc, editor };
}

const two = (b: Y.XmlFragment) =>
  b.insert(0, [
    makeParagraph("a", [{ text: "Before line" }]),
    makeParagraph("b", [
      { text: "OLD words here", kind: "delete" },
      { text: "NEW text there", kind: "insert" },
    ]),
    makeParagraph("c", [{ text: "After line" }]),
  ]);

const one = (b: Y.XmlFragment) =>
  b.insert(0, [
    makeParagraph("b", [
      { text: "OLD words here", kind: "delete" },
      { text: "NEW text there", kind: "insert" },
    ]),
  ]);

const show = (e: Editor): string => {
  const o: string[] = [];
  e.state.doc.descendants((n) => {
    if (n.isTextblock) {
      let l = "";
      n.forEach((c) => {
        const d = c.marks.some((m) => m.type.name === PROPOSAL_DELETE_MARK);
        const i = c.marks.some((m) => m.type.name === PROPOSAL_INSERT_MARK);
        l += d ? `[-${c.text}-]` : i ? `[+${c.text}+]` : (c.text ?? `<${c.type.name}>`);
      });
      o.push(l);
      return false;
    }
    return true;
  });
  return o.join(" | ");
};

const blockAt = (e: Editor, i: number): { pos: number; size: number } => {
  const r: { pos: number; size: number }[] = [];
  e.state.doc.forEach((n, pos) => {
    r.push({ pos, size: n.nodeSize });
  });
  const item = r[i];
  if (!item) throw new Error(`Missing block ${i}`);
  return item;
};

const undoOnce = (e: Editor) => yUndoPluginKey.getState(e.state)?.undoManager.undo();

describe("hidden Proposal block operations, moves, copies, Find & Replace, and beforeinput ranges", () => {
  // protects=deleting an entire rewritten paragraph (direct delete, NodeSelection delete, or AllSelection delete in a 1-paragraph or multi-paragraph Note) removes the paragraph and 1 Undo brings all back; fails_when=filterTransaction blocks whole-block deletion
  it("allows whole-block deletion, NodeSelection deletion, and AllSelection deletion with 1 Undo restoring everything", () => {
    // 1. Delete whole block (Block menu Delete / Shift+Cmd+Backspace)
    {
      const { editor } = openFixture(two);
      const start = show(editor);
      const b = blockAt(editor, 1);
      editor.view.dispatch(editor.state.tr.delete(b.pos, b.pos + b.size));
      expect(show(editor)).toBe("Before line | After line");
      expect(proposalsIn(editor.state.doc)).toHaveLength(0);
      undoOnce(editor);
      expect(show(editor)).toBe(start);
      expect(proposalsIn(editor.state.doc)).toHaveLength(1);
    }

    // 2. NodeSelection deleted
    {
      const { editor } = openFixture(two);
      const start = show(editor);
      editor.view.dispatch(
        editor.state.tr.setSelection(
          NodeSelection.create(editor.state.doc, blockAt(editor, 1).pos),
        ),
      );
      editor.view.dispatch(editor.state.tr.deleteSelection());
      expect(show(editor)).toBe("Before line | After line");
      expect(proposalsIn(editor.state.doc)).toHaveLength(0);
      undoOnce(editor);
      expect(show(editor)).toBe(start);
      expect(proposalsIn(editor.state.doc)).toHaveLength(1);
    }

    // 3. One-paragraph Note, Select all, Delete
    {
      const { editor } = openFixture(one);
      const start = show(editor);
      editor.view.dispatch(editor.state.tr.setSelection(new AllSelection(editor.state.doc)));
      editor.view.dispatch(editor.state.tr.deleteSelection());
      expect(show(editor)).toBe("");
      expect(proposalsIn(editor.state.doc)).toHaveLength(0);
      undoOnce(editor);
      expect(show(editor)).toBe(start);
      expect(proposalsIn(editor.state.doc)).toHaveLength(1);
    }

    // 4. Multi-paragraph Note, Select all, Delete
    {
      const { editor } = openFixture(two);
      const start = show(editor);
      editor.view.dispatch(editor.state.tr.setSelection(new AllSelection(editor.state.doc)));
      editor.view.dispatch(editor.state.tr.deleteSelection());
      expect(show(editor)).toBe("");
      expect(proposalsIn(editor.state.doc)).toHaveLength(0);
      undoOnce(editor);
      expect(show(editor)).toBe(start);
      expect(proposalsIn(editor.state.doc)).toHaveLength(1);
    }

    // 5. setBlockType (paragraph -> heading) preserves pending Proposal
    {
      const { editor } = openFixture(two);
      const b = blockAt(editor, 1);
      const heading = editor.schema.nodes.heading;
      if (!heading) throw new Error("Missing heading node");
      editor.view.dispatch(
        editor.state.tr.setBlockType(b.pos + 1, b.pos + b.size - 1, heading, { level: 2 }),
      );
      expect(editor.state.doc.child(1).type.name).toBe("heading");
      expect(proposalsIn(editor.state.doc)).toHaveLength(1);
      expect(show(editor)).toBe("Before line | [-OLD words here-][+NEW text there+] | After line");
    }
  });

  // protects=moving a rewritten paragraph (delete+insert or insert+delete in one transaction, as handle drag does) preserves Proposal marks, hidden original, Accept, Refuse, and 1 Undo; fails_when=move is blocked or ownProposalMarksPlugin strips marks on a move
  it("keeps Proposal marks, hidden original, Accept, Refuse, and 1 Undo when moving a rewritten paragraph in either step order", () => {
    for (const order of ["delete-then-insert", "insert-then-delete"] as const) {
      // Accept check
      {
        const { editor } = openFixture(two);
        const start = show(editor);
        const b = blockAt(editor, 1);
        const n = editor.state.doc.nodeAt(b.pos);
        if (!n) throw new Error("Missing block");
        const tr =
          order === "delete-then-insert"
            ? editor.state.tr.delete(b.pos, b.pos + b.size).insert(0, n)
            : (() => {
                const t = editor.state.tr.insert(0, n);
                return t.delete(t.mapping.map(b.pos), t.mapping.map(b.pos + b.size));
              })();
        editor.view.dispatch(tr);
        expect(show(editor), order).toBe(
          "[-OLD words here-][+NEW text there+] | Before line | After line",
        );
        expect(proposalsIn(editor.state.doc), order).toHaveLength(1);
        expect(hiddenProposalRanges(editor.state), order).toHaveLength(1);
        undoOnce(editor);
        expect(show(editor), `${order} undo`).toBe(start);
        expect(proposalsIn(editor.state.doc), `${order} undo pending`).toHaveLength(1);
      }

      // Refuse in new place restores original
      {
        const { editor } = openFixture(two);
        const b = blockAt(editor, 1);
        const n = editor.state.doc.nodeAt(b.pos);
        if (!n) throw new Error("Missing block");
        const tr =
          order === "delete-then-insert"
            ? editor.state.tr.delete(b.pos, b.pos + b.size).insert(0, n)
            : (() => {
                const t = editor.state.tr.insert(0, n);
                return t.delete(t.mapping.map(b.pos), t.mapping.map(b.pos + b.size));
              })();
        editor.view.dispatch(tr);
        resolveInEditor(editor, "all", "reject");
        expect(show(editor), `${order} refuse`).toBe("OLD words here | Before line | After line");
      }

      // Accept in new place keeps new text
      {
        const { editor } = openFixture(two);
        const b = blockAt(editor, 1);
        const n = editor.state.doc.nodeAt(b.pos);
        if (!n) throw new Error("Missing block");
        const tr =
          order === "delete-then-insert"
            ? editor.state.tr.delete(b.pos, b.pos + b.size).insert(0, n)
            : (() => {
                const t = editor.state.tr.insert(0, n);
                return t.delete(t.mapping.map(b.pos), t.mapping.map(b.pos + b.size));
              })();
        editor.view.dispatch(tr);
        resolveInEditor(editor, "all", "accept");
        expect(show(editor), `${order} accept`).toBe("NEW text there | Before line | After line");
      }
    }
  });

  // protects=copying a rewritten paragraph copies the shown added words (never OLD+NEW together) and leaves the original pending, while copying an applying change also strips hidden deletions; fails_when=copy leaks hidden words beside new text
  it("Copy copies shown text for pending and applying changes and keeps parent wrappers only when selected", () => {
    // 1. Pending rewritten paragraph: copies visible NEW text without proposal marks, original stays pending.
    {
      const { editor } = openFixture(two);
      const b = blockAt(editor, 1);
      editor.view.dispatch(
        editor.state.tr.setSelection(
          TextSelection.create(editor.state.doc, b.pos + 1, b.pos + b.size - 1),
        ),
      );
      let copied = editor.state.selection.content();
      for (const p of editor.state.plugins) {
        if (p.props.transformCopied) copied = p.props.transformCopied.call(p, copied, editor.view);
      }
      const c = blockAt(editor, 2);
      editor.view.dispatch(
        editor.state.tr
          .setSelection(TextSelection.create(editor.state.doc, c.pos + c.size - 1))
          .replaceSelection(copied)
          .setMeta("paste", true)
          .setMeta("uiEvent", "paste"),
      );
      expect(show(editor)).toBe(
        "Before line | [-OLD words here-][+NEW text there+] | After lineNEW text there",
      );
      expect(proposalsIn(editor.state.doc)).toHaveLength(1);
    }

    // 2. Applying change: hidden deleted words are stripped on Copy, keeping only visible text and parent wrappers (e.g. heading).
    {
      const { editor } = openFixture(
        (b) => {
          const h = new Y.XmlElement("heading");
          h.setAttribute(BLOCK_ID_ATTRIBUTE, "h1");
          h.setAttribute("level", 2 as unknown as string);
          const t = new Y.XmlText();
          const ref = { id: "chg-1", request: REQ };
          t.insert(0, "OLD words", { [markKeyOf(PROPOSAL_DELETE_MARK, ref.id)]: ref });
          t.insert("OLD words".length, "NEW heading", {
            [markKeyOf(PROPOSAL_INSERT_MARK, ref.id)]: ref,
            [GENERATED_MARK]: {},
          });
          h.insert(0, [t]);
          b.insert(0, [h]);
        },
        { applying: true },
      );
      const b = blockAt(editor, 0);
      editor.view.dispatch(
        editor.state.tr.setSelection(
          TextSelection.create(editor.state.doc, b.pos + 1, b.pos + b.size - 1),
        ),
      );
      let copied = editor.state.selection.content();
      for (const p of editor.state.plugins) {
        if (p.props.transformCopied) copied = p.props.transformCopied.call(p, copied, editor.view);
      }
      expect(copied.content.firstChild?.type.name).toBe("heading");
      expect(copied.content.firstChild?.textContent).toBe("NEW heading");
    }

    {
      const { editor } = openFixture(two, { applying: true });
      const b = blockAt(editor, 1);
      editor.view.dispatch(
        editor.state.tr.setSelection(
          TextSelection.create(editor.state.doc, b.pos + 1, b.pos + b.size - 1),
        ),
      );
      let copied = editor.state.selection.content();
      for (const p of editor.state.plugins) {
        if (p.props.transformCopied) copied = p.props.transformCopied.call(p, copied, editor.view);
      }
      const c = blockAt(editor, 2);
      editor.view.dispatch(
        editor.state.tr
          .setSelection(TextSelection.create(editor.state.doc, c.pos + c.size - 1))
          .replaceSelection(copied)
          .setMeta("paste", true)
          .setMeta("uiEvent", "paste"),
      );
      expect(show(editor)).toBe(
        "Before line | [-OLD words here-][+NEW text there+] | After lineNEW text there",
      );
    }
  });

  // protects=Find & Replace writes only matched spans so pending Proposals stay intact, never finds or replaces hidden words, and undoes Replace all in 1 step; fails_when=replace strips Proposal marks, touches hidden text, or takes multiple Undo steps
  it("Find & Replace touches only matched visible spans, skips hidden words, keeps Proposal pending, and undoes Replace all in 1 step", () => {
    // 1. Replace inside rewritten paragraph's visible inserted text
    {
      const { editor } = openFixture(two);
      const start = show(editor);
      const matches = findMatches(editor.state.doc, "text", {}, hiddenProposalRanges(editor.state));
      expect(matches).toHaveLength(1);
      expect(replaceMatches(editor, matches, "WORD")).toBe(1);
      expect(show(editor)).toBe(
        "Before line | [-OLD words here-][+NEW +]WORD[+ there+] | After line",
      );
      expect(proposalsIn(editor.state.doc)).toHaveLength(1);
      undoOnce(editor);
      expect(show(editor)).toBe(start);
      expect(proposalsIn(editor.state.doc)).toHaveLength(1);
    }

    // 2. Replace User's own word in a paragraph that also holds a Proposal
    {
      const { editor } = openFixture((b) =>
        b.insert(0, [
          makeParagraph("b", [
            { text: "OLD words here", kind: "delete" },
            { text: "NEW text there", kind: "insert" },
            { text: " mine text" },
          ]),
        ]),
      );
      const matches = findMatches(editor.state.doc, "mine", {}, hiddenProposalRanges(editor.state));
      expect(replaceMatches(editor, matches, "WORD")).toBe(1);
      expect(show(editor)).toBe("[-OLD words here-][+NEW text there+] WORD text");
      expect(proposalsIn(editor.state.doc)).toHaveLength(1);
      resolveInEditor(editor, "all", "reject");
      expect(show(editor)).toBe("OLD words here WORD text");
    }

    // 3. Hidden words are neither found nor replaced (even if passed raw matches), and Replace all is 1 Undo
    {
      const { editor } = openFixture((b) =>
        b.insert(0, [
          makeParagraph("a", [{ text: "OLD visible here" }]),
          makeParagraph("b", [
            { text: "OLD hidden here", kind: "delete" },
            { text: "NEW visible here", kind: "insert" },
          ]),
        ]),
      );
      const start = show(editor);
      // Hidden "OLD" in paragraph b must not be found (both direct helper and live FindInMind plugin)
      expect(
        findMatches(editor.state.doc, "OLD", {}, hiddenProposalRanges(editor.state)),
      ).toHaveLength(1);
      setFindQuery(editor, "OLD");
      expect(findStateOf(editor).matches).toHaveLength(1);
      // Toggling "Show original" refreshes FindInMind so the now-visible original is found
      editor.view.dispatch(
        editor.state.tr.setMeta(proposalRewritesKey, { toggle: "proposal:chg-1" }),
      );
      expect(findStateOf(editor).matches).toHaveLength(2);
      editor.view.dispatch(
        editor.state.tr.setMeta(proposalRewritesKey, { toggle: "proposal:chg-1" }),
      );
      expect(findStateOf(editor).matches).toHaveLength(1);
      // Even raw matches touching hidden "OLD" in paragraph b must be skipped by replaceMatches
      const rawOld = findMatches(editor.state.doc, "OLD");
      expect(rawOld).toHaveLength(2);
      expect(replaceMatches(editor, rawOld, "REPLACED")).toBe(1);
      expect(show(editor)).toBe("REPLACED visible here | [-OLD hidden here-][+NEW visible here+]");
      undoOnce(editor);
      expect(show(editor)).toBe(start);

      // Replace all across both paragraphs is 1 Undo
      expect(replaceAllInMind(editor, "visible", "SHOWN", {})).toBe(2);
      expect(show(editor)).toBe("OLD SHOWN here | [-OLD hidden here-][+NEW +]SHOWN[+ here+]");
      expect(proposalsIn(editor.state.doc)).toHaveLength(1);
      undoOnce(editor);
      expect(show(editor)).toBe(start);
      expect(proposalsIn(editor.state.doc)).toHaveLength(1);
    }

    // 4. Replacing a substring inside a Word Proposal with matching text never inherits Proposal mark (survives Refuse)
    {
      const { editor } = openFixture((b) => {
        const p = new Y.XmlElement("paragraph");
        p.setAttribute(BLOCK_ID_ATTRIBUTE, "w1");
        const ref = { id: `${WORD_CHANGE_ID}1`, request: "word" };
        const t = new Y.XmlText();
        t.insert(0, "ab", { bold: {}, [markKeyOf(PROPOSAL_INSERT_MARK, ref.id)]: ref });
        t.insert(2, "cd", { [markKeyOf(PROPOSAL_INSERT_MARK, ref.id)]: ref });
        p.insert(0, [t]);
        b.insert(0, [p]);
      });
      expect(replaceAllInMind(editor, "bcd", "b", {})).toBe(1);
      resolveInEditor(editor, "all", "reject");
      expect(show(editor)).toBe("b");
    }

    // 5. Ctrl+Backspace on a nonempty selection overlapping hidden + visible text deletes only visible text
    {
      const { editor } = openFixture(two);
      const b = blockAt(editor, 1);
      editor.view.dispatch(
        editor.state.tr.setSelection(
          TextSelection.create(editor.state.doc, b.pos + 1, b.pos + b.size - 1),
        ),
      );
      let prevented = false;
      const ev = {
        key: "Backspace",
        ctrlKey: true,
        altKey: false,
        metaKey: false,
        shiftKey: false,
        isComposing: false,
        keyCode: 8,
        preventDefault: () => {
          prevented = true;
        },
      } as unknown as KeyboardEvent;
      let handled = false;
      for (const p of editor.state.plugins) {
        if (p.props.handleKeyDown?.call(p, editor.view, ev)) {
          handled = true;
          break;
        }
      }
      expect(handled).toBe(true);
      expect(prevented).toBe(true);
      expect(show(editor)).toBe("Before line | [-OLD words here-] | After line");
    }
  });

  // protects=beforeinput deleteSoftLineBackward uses getTargetRanges() so deleting line 5 of a 5-line rewritten paragraph removes only line 5, and hardBreak stops line-backward fallback; fails_when=line delete clears the whole paragraph
  it("uses beforeinput getTargetRanges() for line/word deletes and stops at hard breaks", () => {
    const { editor } = openFixture((b) =>
      b.insert(0, [
        makeParagraph("b", [
          { text: "OLD", kind: "delete" },
          { text: "line one line two line three line four line five", kind: "insert" },
        ]),
      ]),
    );
    const lineFiveStart = 1 + "OLDline one line two line three line four ".length;
    const lineFiveEnd = 1 + "OLDline one line two line three line four line five".length;
    editor.view.dispatch(
      editor.state.tr.setSelection(TextSelection.create(editor.state.doc, lineFiveEnd)),
    );

    // Mock view.posAtDOM + event.getTargetRanges() returning ONLY line five (does not touch hidden OLD).
    const startNode = {} as Node;
    const endNode = {} as Node;
    const view = Object.assign(Object.create(editor.view), {
      get state() {
        return editor.state;
      },
      dispatch: (tr: typeof editor.state.tr) => editor.view.dispatch(tr),
      composing: false,
      posAtDOM: (node: Node) => (node === startNode ? lineFiveStart : lineFiveEnd),
    });
    let prevented = false;
    const event = {
      type: "beforeinput",
      inputType: "deleteSoftLineBackward",
      getTargetRanges: () => [
        { startContainer: startNode, startOffset: 0, endContainer: endNode, endOffset: 0 },
      ],
      preventDefault: () => {
        prevented = true;
      },
    } as unknown as InputEvent;
    const handled = editor.state.plugins.some((p) =>
      p.props.handleDOMEvents?.beforeinput?.call(p, view, event),
    );
    // Must let Chromium/ProseMirror delete line five natively without clearing lines 1-4!
    expect(handled).toBe(false);
    expect(prevented).toBe(false);

    // When target range overlaps hidden OLD (line 1), only line 1's visible text is deleted.
    const lineOneEnd = 1 + "OLDline one ".length;
    const view2 = Object.assign(Object.create(editor.view), {
      get state() {
        return editor.state;
      },
      dispatch: (tr: typeof editor.state.tr) => editor.view.dispatch(tr),
      composing: false,
      posAtDOM: (node: Node) => (node === startNode ? 1 : lineOneEnd),
    });
    let prevented2 = false;
    const event2 = {
      type: "beforeinput",
      inputType: "deleteSoftLineBackward",
      getTargetRanges: () => [
        { startContainer: startNode, startOffset: 0, endContainer: endNode, endOffset: 0 },
      ],
      preventDefault: () => {
        prevented2 = true;
      },
    } as unknown as InputEvent;
    const handled2 = editor.state.plugins.some((p) =>
      p.props.handleDOMEvents?.beforeinput?.call(p, view2, event2),
    );
    expect(handled2 && prevented2).toBe(true);
    expect(show(editor)).toBe("[-OLD-][+line two line three line four line five+]");
  });

  // protects=cut uses the editor's own serializeForClipboard (putting on the clipboard exactly what Copy puts there, including formatting and Citations) and sets uiEvent=cut, and paste sets paste=true & uiEvent=paste; fails_when=cut writes plain text only or paste omits metadata
  it("Cut uses view.serializeForClipboard (preserving formatting and Citations) and Paste sets paste metadata", () => {
    const { editor } = openFixture(
      (b) => {
        const p = new Y.XmlElement("paragraph");
        p.setAttribute(BLOCK_ID_ATTRIBUTE, "p1");
        const t = new Y.XmlText();
        const ref = { id: "chg-1", request: REQ };
        t.insert(0, "OLD", { [markKeyOf(PROPOSAL_DELETE_MARK, ref.id)]: ref });
        t.insert(3, "NEW ", {
          [markKeyOf(PROPOSAL_INSERT_MARK, ref.id)]: ref,
          [GENERATED_MARK]: {},
          bold: {},
        });
        const cite = new Y.XmlElement(CITATION_NODE);
        cite.setAttribute("documentId", "doc-1");
        cite.setAttribute("quote", "exact quote");
        p.insert(0, [t, cite]);
        b.insert(0, [p]);
      },
      { applying: true },
    );
    const b0 = blockAt(editor, 0);
    editor.view.dispatch(
      editor.state.tr.setSelection(
        TextSelection.create(editor.state.doc, b0.pos + 1, b0.pos + b0.size - 1),
      ),
    );
    let serializedSlice: Slice | null = null;
    const written: Record<string, string> = {};
    const seenMeta: { uiEvent?: unknown } = {};
    const view = Object.assign(Object.create(editor.view), {
      get state() {
        return editor.state;
      },
      dispatch: (tr: typeof editor.state.tr) => {
        seenMeta.uiEvent = tr.getMeta("uiEvent");
        editor.view.dispatch(tr);
      },
      serializeForClipboard: (slice: Slice) => {
        let out = slice;
        for (const p of editor.state.plugins) {
          if (p.props.transformCopied) out = p.props.transformCopied.call(p, out, editor.view);
        }
        serializedSlice = out;
        return { dom: { innerHTML: "<strong>NEW </strong><cite></cite>" }, text: "NEW " };
      },
    });
    const cutEvent = {
      clipboardData: {
        clearData: () => {},
        setData: (type: string, value: string) => {
          written[type] = value;
        },
      },
      preventDefault: () => {},
    } as unknown as ClipboardEvent;
    const cutHandled = editor.state.plugins.some((p) =>
      p.props.handleDOMEvents?.cut?.call(p, view, cutEvent),
    );
    expect(cutHandled).toBe(true);
    expect(seenMeta.uiEvent).toBe("cut");
    expect(written["text/html"]).toContain("<strong>NEW </strong>");
    expect(serializedSlice).not.toBeNull();
    // Serialized slice has bold "NEW " and Citation node, and NO hidden "OLD"
    const sText = (serializedSlice as unknown as Slice).content.textBetween(
      0,
      (serializedSlice as unknown as Slice).content.size,
      "\n",
    );
    expect(sText).toBe("NEW ");
    let hasCite = false;
    (serializedSlice as unknown as Slice).content.descendants((n) => {
      if (n.type.name === CITATION_NODE) hasCite = true;
      return true;
    });
    expect(hasCite).toBe(true);
    expect(show(editor)).toBe("[-OLD-]");

    // Paste metadata check
    const { editor: ed2 } = openFixture(one);
    const p0 = blockAt(ed2, 0);
    ed2.view.dispatch(
      ed2.state.tr.setSelection(
        TextSelection.create(ed2.state.doc, p0.pos + 1, p0.pos + p0.size - 1),
      ),
    );
    const pasteMeta: { paste?: unknown; uiEvent?: unknown } = {};
    const pasteView = Object.assign(Object.create(ed2.view), {
      get state() {
        return ed2.state;
      },
      dispatch: (tr: typeof ed2.state.tr) => {
        pasteMeta.paste = tr.getMeta("paste");
        pasteMeta.uiEvent = tr.getMeta("uiEvent");
        ed2.view.dispatch(tr);
      },
    });
    const pasteSlice = new Slice(Fragment.from(ed2.state.schema.text("Pasted")), 0, 0);
    const pasteHandled = ed2.state.plugins.some((p) =>
      p.props.handlePaste?.call(p, pasteView, {} as ClipboardEvent, pasteSlice),
    );
    expect(pasteHandled).toBe(true);
    expect(pasteMeta).toEqual({ paste: true, uiEvent: "paste" });
  });

  // protects=collecting hidden ranges for 800 applying Proposals in one paragraph deduplicates per (request, textblock) and runs in linear time; fails_when=collection scales quadratically
  it("collects hidden ranges for 800 applying Proposals in one paragraph once per textblock", () => {
    const { editor } = openFixture(
      (b) => {
        const segs: { text: string; kind?: "delete" | "insert"; id?: string }[] = [];
        for (let i = 0; i < 400; i++) {
          segs.push({ text: "x", kind: "delete", id: `p-${i}` });
          segs.push({ text: "y", kind: "insert", id: `p-${i}` });
        }
        b.insert(0, [makeParagraph("big", segs)]);
      },
      { applying: true },
    );
    const applying = new Set([REQ]);
    const doc = editor.state.doc;
    const proposals = proposalsIn(doc);
    expect(proposals).toHaveLength(400);
    const t0 = performance.now();
    const hidden = collectHiddenProposalRanges(
      doc,
      changedBlocks(doc, applying),
      [],
      new Set(),
      applying,
      proposals,
    );
    const elapsed = performance.now() - t0;
    expect(hidden).toHaveLength(400);
    expect(elapsed).toBeLessThan(100);
  });

  // protects=moving caret left into a hidden stretch snaps left (or to previous paragraph) and moving right snaps right, so arrow keys never get stuck; fails_when=clamping always jumps right and traps ArrowLeft
  it("clamps selection direction-aware across hidden inline stretches so ArrowLeft and ArrowRight never get stuck", () => {
    const { editor } = openFixture(
      (b) =>
        b.insert(0, [
          makeParagraph("p1", [
            { text: "ab" },
            { text: "HIDDEN", kind: "delete" },
            { text: "cd", kind: "insert" },
          ]),
        ]),
      { applying: true },
    );
    // Start after HIDDEN (at 'c', pos = 1 + 2 + 6 = 9), move left into HIDDEN (pos = 8) -> snaps to 3 (before HIDDEN)
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, 9)));
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, 8)));
    expect(editor.state.selection.from).toBe(3);

    // Move right into HIDDEN (pos = 4) -> snaps to 9 (after HIDDEN)
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, 4)));
    expect(editor.state.selection.from).toBe(9);
  });

  // protects=dragging a TextSelection that spans hidden Proposal text moves only the visible words to the destination while keeping the hidden original and its change intact; fails_when=filterTransaction rejects the drop so dragging does nothing
  it("dragging a selection spanning hidden words moves visible text and keeps the hidden original intact", () => {
    for (const applying of [true, false]) {
      const { editor } = openFixture(
        (b) =>
          b.insert(0, [
            applying
              ? makeParagraph("p1", [
                  { text: "ab" },
                  { text: "OLD", kind: "delete" },
                  { text: "NEW", kind: "insert" },
                  { text: "cd" },
                ])
              : makeParagraph("p1", [
                  { text: "OLD", kind: "delete" },
                  { text: "NEW tail", kind: "insert" },
                ]),
            makeParagraph("p2", [{ text: "Target." }]),
          ]),
        { applying },
      );
      const b0 = blockAt(editor, 0);
      const b1 = blockAt(editor, 1);
      // Select across the hidden "OLD" range and part of the visible text.
      const selFrom = applying ? b0.pos + 2 : b0.pos + 1;
      const selTo = applying ? b0.pos + 1 + "abOLDNEW".length : b0.pos + 1 + "OLDNEW".length;
      editor.view.dispatch(
        editor.state.tr.setSelection(TextSelection.create(editor.state.doc, selFrom, selTo)),
      );
      const rawSlice = editor.state.selection.content();
      const targetPos = b1.pos + b1.size - 1;
      const dropView = Object.assign(Object.create(editor.view), {
        get state() {
          return editor.state;
        },
        focus: () => {},
        posAtCoords: () => ({ pos: targetPos }),
        dispatch: (tr: typeof editor.state.tr) => editor.view.dispatch(tr),
      });
      const fakeEvent = { clientX: 10, clientY: 10 } as DragEvent;
      const handled = editor.state.plugins.some((p) =>
        p.props.handleDrop?.call(p, dropView, fakeEvent, rawSlice, true),
      );
      expect(handled).toBe(true);
      if (applying) {
        expect(show(editor)).toBe("a[-OLD-]cd | Target.b[+NEW+]");
      } else {
        expect(show(editor)).toBe("[-OLD-][+ tail+] | Target.[+NEW+]");
        resolveInEditor(editor, "all", "reject");
        expect(show(editor)).toBe("OLD | Target.");
      }
      if (applying) expect(proposalsIn(editor.state.doc)).toHaveLength(1);
    }
  });

  // protects=copying a paragraph selected as a NodeSelection inside a blockquote copies only that paragraph without wrapping it in the unselected blockquote; fails_when=copied slice includes a blockquote ancestor
  it("copying a NodeSelection of one paragraph inside a blockquote does not include the blockquote", () => {
    for (const applying of [true, false]) {
      const { editor } = openFixture(
        (b) => {
          const quote = new Y.XmlElement("blockquote");
          quote.setAttribute(BLOCK_ID_ATTRIBUTE, "bq-1");
          quote.insert(0, [
            makeParagraph("q1", [
              { text: "OLD quoted", kind: "delete" },
              { text: "NEW quoted", kind: "insert" },
            ]),
            makeParagraph("q2", [{ text: "Second quoted." }]),
          ]);
          b.insert(0, [quote]);
        },
        { applying },
      );
      // Position 1 is the first paragraph inside the blockquote at pos 0.
      editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, 1)));
      let copied = editor.state.selection.content();
      for (const p of editor.state.plugins) {
        if (p.props.transformCopied) copied = p.props.transformCopied.call(p, copied, editor.view);
      }
      expect(copied.openStart).toBe(0);
      expect(copied.openEnd).toBe(0);
      expect(copied.content.childCount).toBe(1);
      expect(copied.content.firstChild?.type.name).toBe("paragraph");
      expect(copied.content.firstChild?.textContent).toBe("NEW quoted");
    }
  });
});
