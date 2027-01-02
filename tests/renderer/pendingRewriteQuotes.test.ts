import { TextSelection } from "@tiptap/pm/state";
import { beforeAll, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { findCaretBlockId, liveCaretWords } from "../../src/core/agents/preloadNoteWindow";
import {
  BLOCK_ID_ATTRIBUTE,
  CITATION_NODE,
  COMMENT_MARK,
  GENERATED_MARK,
  IMAGE_NODE,
  MIND_CONTENT_FIELD,
  PROPOSAL_ATTRIBUTE,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
} from "../../src/core/api";
import { sentenceWordsForUpdate } from "../../src/renderer/src/editor/citationSentence";
import { selectionForEdit } from "../../src/renderer/src/editor/editSelection";
import { hiddenRemovedIdsFrom, shownCopySlice } from "../../src/renderer/src/editor/proposalCopy";
import {
  ProposalReview,
  paragraphWrittenAnew,
  proposalsIn,
} from "../../src/renderer/src/editor/proposalReview";
import {
  ProposalRewrites,
  proposalRewritesKey,
  visibleTextBetween,
} from "../../src/renderer/src/editor/proposalRewrites";
import { caretOf, selectedForRequest } from "../../src/renderer/src/noteAskSelection";
import { markKeyOf } from "../../src/shared/markKeys";
import {
  NODE_CHARACTER,
  outOfDateProposals,
  pendingProposals,
  recordedTarget,
  recordProposalRequest,
} from "../../src/shared/proposals";
import { boundEditorTo } from "../helpers/editor";

let quoteAt: typeof import("../../src/renderer/src/comments").quoteAt;
let placeOf: typeof import("../../src/renderer/src/comments").placeOf;

beforeAll(async () => {
  const bridge = new Proxy({}, { get: () => () => () => undefined });
  const win = (globalThis as unknown as { window?: Record<string, unknown> }).window;
  if (win) {
    Object.assign(win, { incarnamind: bridge, incarnamindFiles: bridge });
  } else {
    (globalThis as unknown as { window: unknown }).window = {
      incarnamind: bridge,
      incarnamindFiles: bridge,
    };
  }
  ({ quoteAt, placeOf } = await import("../../src/renderer/src/comments"));
});

const REQ = "req-quote-1";
const ORDINARY = "Ordinary lead paragraph.";
const OLD_REWRITE = "Old draft revenue was ten.";
const NEW_REWRITE = "New final revenue reached twelve.";
const ADDED_PARA = "Brand new closing paragraph.";
const REMOVED_PARA = "Paragraph proposed for removal.";

function buildNoteWithWaitingChanges() {
  const doc = new Y.Doc();
  doc.transact(() => {
    const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);

    const p0 = new Y.XmlElement("paragraph");
    const p1 = new Y.XmlElement("paragraph");
    const p2 = new Y.XmlElement("paragraph");
    const p3 = new Y.XmlElement("paragraph");
    const p4 = new Y.XmlElement("paragraph");
    blocks.insert(0, [p0, p1, p2, p3, p4]);

    p0.setAttribute(BLOCK_ID_ATTRIBUTE, "blk-ordinary");
    const t0 = new Y.XmlText();
    p0.insert(0, [t0]);
    t0.insert(0, ORDINARY);

    p1.setAttribute(BLOCK_ID_ATTRIBUTE, "blk-rewritten");
    const ref1 = { id: "prop-rewrite", request: REQ, target: recordedTarget(OLD_REWRITE) };
    const t1 = new Y.XmlText();
    p1.insert(0, [t1]);
    t1.insert(0, OLD_REWRITE, { [markKeyOf(PROPOSAL_DELETE_MARK, ref1.id)]: ref1 });
    t1.insert(t1.length, NEW_REWRITE, {
      [markKeyOf(PROPOSAL_INSERT_MARK, ref1.id)]: ref1,
      [GENERATED_MARK]: {},
    });

    p2.setAttribute(BLOCK_ID_ATTRIBUTE, "blk-inline");
    const ref2 = { id: "prop-inline", request: REQ, target: recordedTarget("flat") };
    const t2 = new Y.XmlText();
    p2.insert(0, [t2]);
    t2.insert(0, "Growth stayed flat all year.");
    t2.format(14, 4, { [markKeyOf(PROPOSAL_DELETE_MARK, ref2.id)]: ref2 });
    t2.insert(18, "strong", {
      [markKeyOf(PROPOSAL_INSERT_MARK, ref2.id)]: ref2,
      [GENERATED_MARK]: {},
    });

    p3.setAttribute(BLOCK_ID_ATTRIBUTE, "blk-added");
    p3.setAttribute(PROPOSAL_ATTRIBUTE, {
      id: "prop-add",
      request: REQ,
      kind: "insert",
      target: recordedTarget(""),
    } as unknown as string);
    const t3 = new Y.XmlText();
    p3.insert(0, [t3]);
    t3.insert(0, ADDED_PARA, { [GENERATED_MARK]: {} });

    p4.setAttribute(BLOCK_ID_ATTRIBUTE, "blk-removed");
    p4.setAttribute(PROPOSAL_ATTRIBUTE, {
      id: "prop-del",
      request: REQ,
      kind: "delete",
      target: recordedTarget(REMOVED_PARA),
    } as unknown as string);
    const t4 = new Y.XmlText();
    p4.insert(0, [t4]);
    t4.insert(0, REMOVED_PARA);

    recordProposalRequest(doc, REQ, {
      source: "outside-agent",
      agent: "Claude Code",
      pairingId: "p1",
      createdAt: "2026-12-06T10:00:00.000Z",
    });
  }, "seed");

  const editor = boundEditorTo(doc, [ProposalReview, ProposalRewrites]);
  return { doc, editor };
}

function childRange(editor: ReturnType<typeof boundEditorTo>, index: number) {
  let pos = 0;
  for (let i = 0; i < index; i += 1) pos += editor.state.doc.child(i).nodeSize;
  const node = editor.state.doc.child(index);
  return { pos, from: pos + 1, to: pos + node.nodeSize - 1 };
}

function findTextRange(
  editor: ReturnType<typeof boundEditorTo>,
  needle: string,
): { from: number; to: number } {
  let found: { from: number; to: number } | null = null;
  editor.state.doc.descendants((node, pos) => {
    if (found || !node.isText || !node.text) return !found;
    const at = node.text.indexOf(needle);
    if (at >= 0) found = { from: pos + at, to: pos + at + needle.length };
    return !found;
  });
  if (found === null) throw new Error(`needle not found: ${needle}`);
  return found;
}

function copyTextOf(editor: ReturnType<typeof boundEditorTo>, from: number, to: number): string {
  const rewrites = proposalRewritesKey.getState(editor.state);
  const hiddenIds = hiddenRemovedIdsFrom(
    editor.state.doc,
    proposalsIn(editor.state.doc),
    rewrites?.applying ?? new Set(),
    rewrites?.shown ?? new Set(),
    (d, p) => paragraphWrittenAnew(d, p) !== null,
  );
  const slice = shownCopySlice(editor.state.doc.slice(from, to), hiddenIds);
  return slice.content.textBetween(0, slice.content.size, " ", "");
}

describe("Quoting paragraphs that hold waiting rewrites", () => {
  it("quotes only visible words, matching copying across all five selection shapes and Show original", () => {
    const { doc, editor } = buildNoteWithWaitingChanges();
    const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
    expect(outOfDateProposals(blocks).size).toBe(0);

    const r0 = childRange(editor, 0);
    const r1 = childRange(editor, 1);
    const r2 = childRange(editor, 2);
    const r3 = childRange(editor, 3);
    const r4 = childRange(editor, 4);
    const someNew = findTextRange(editor, "final revenue");
    const across = { from: r0.from, to: r1.to };

    const checkAllSites = (
      from: number,
      to: number,
      expectedSpace: string,
      expectedNewline: string,
      expectedBlockIds: string[],
    ) => {
      editor.view.dispatch(
        editor.state.tr.setSelection(TextSelection.create(editor.state.doc, from, to)),
      );
      expect(copyTextOf(editor, from, to)).toBe(expectedSpace);
      expect(visibleTextBetween(editor.state, from, to, " ")).toBe(expectedSpace);
      expect(quoteAt(editor, { from, to })).toBe(expectedSpace);

      const asked = selectedForRequest(editor.state);
      expect(asked?.quote).toBe(expectedSpace);
      expect(asked?.selection.map((s) => s.blockId)).toEqual(expectedBlockIds);

      const edit = selectionForEdit(editor.state);
      expect(edit?.quote).toBe(expectedNewline);
      expect(edit?.blockIds).toEqual(expectedBlockIds);
    };

    // 1a. Whole rewritten paragraph (folded)
    checkAllSites(r1.from, r1.to, NEW_REWRITE, NEW_REWRITE, ["blk-rewritten"]);

    // 2. Only some new words in a rewritten paragraph
    checkAllSites(someNew.from, someNew.to, "final revenue", "final revenue", ["blk-rewritten"]);
    editor.view.dispatch(
      editor.state.tr.setSelection(
        TextSelection.create(editor.state.doc, someNew.from, someNew.to),
      ),
    );
    expect(selectedForRequest(editor.state)?.selection).toEqual([
      { blockId: "blk-rewritten", before: "New ", after: " reached twelve." },
    ]);

    // 3a. Selection across an ordinary paragraph and a rewritten one (folded, single space)
    checkAllSites(
      across.from,
      across.to,
      `${ORDINARY} ${NEW_REWRITE}`,
      `${ORDINARY}\n${NEW_REWRITE}`,
      ["blk-ordinary", "blk-rewritten"],
    );

    // 4. Paragraph proposed new as a whole
    checkAllSites(r3.from, r3.to, ADDED_PARA, ADDED_PARA, ["blk-added"]);

    // 5. Paragraph proposed for removal as a whole (standalone -> falls back to shown struck words)
    checkAllSites(r4.from, r4.to, REMOVED_PARA, REMOVED_PARA, ["blk-removed"]);

    // Inline word-level rewrite (struck word shown inline -> still quotes only new words)
    checkAllSites(
      r2.from,
      r2.to,
      "Growth stayed strong all year.",
      "Growth stayed strong all year.",
      ["blk-inline"],
    );

    // 1b & 3b. With "Show original" toggled open: still quotes only new words, never struck ones
    editor.view.dispatch(
      editor.state.tr.setMeta(proposalRewritesKey, { toggle: "proposal:prop-rewrite" }),
    );
    checkAllSites(r1.from, r1.to, NEW_REWRITE, NEW_REWRITE, ["blk-rewritten"]);
    checkAllSites(
      across.from,
      across.to,
      `${ORDINARY} ${NEW_REWRITE}`,
      `${ORDINARY}\n${NEW_REWRITE}`,
      ["blk-ordinary", "blk-rewritten"],
    );

    // Selecting ONLY the shown struck original when Show original is open falls back to it (as copying does)
    const oldOnly = findTextRange(editor, OLD_REWRITE);
    checkAllSites(oldOnly.from, oldOnly.to, OLD_REWRITE, OLD_REWRITE, ["blk-rewritten"]);

    // Caret inside rewritten paragraph matches liveCaretWords and excludes struck words
    editor.view.dispatch(
      editor.state.tr.setSelection(TextSelection.create(editor.state.doc, r1.to)),
    );
    const caret = caretOf(editor.state);
    expect(caret).toBe(NEW_REWRITE);
    expect(findCaretBlockId(blocks, caret)).toBe("blk-rewritten");
    expect(liveCaretWords(blocks, "blk-rewritten", 80)).toBe(NEW_REWRITE);

    // Citation update sentence on a rewritten paragraph omits struck words
    expect(sentenceWordsForUpdate(editor.state.doc, r1, editor.state)).toBe(NEW_REWRITE);

    // Waiting changes stay untouched and up to date
    expect(pendingProposals(blocks).map((p) => p.id)).toEqual([
      "prop-rewrite",
      "prop-inline",
      "prop-add",
      "prop-del",
    ]);
    expect(outOfDateProposals(blocks).size).toBe(0);
  });

  it("keeps a waiting change untouched and up to date when commented on, and quotes only visible words", () => {
    const { doc, editor } = buildNoteWithWaitingChanges();
    const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
    const r1 = childRange(editor, 1);

    const mark = editor.state.schema.marks[COMMENT_MARK]?.create({ id: "c1" });
    expect(mark).toBeDefined();
    if (mark) editor.view.dispatch(editor.state.tr.addMark(r1.from, r1.to, mark));

    const place = placeOf(editor, "c1");
    expect(place).not.toBeNull();
    expect(place ? quoteAt(editor, place) : "").toBe(NEW_REWRITE);
    expect(pendingProposals(blocks).map((p) => p.id)).toContain("prop-rewrite");
    expect(outOfDateProposals(blocks).size).toBe(0);
  });

  it("omits a hidden removed block inside a rewritten section from quotes and selection blocks", () => {
    const doc = new Y.Doc();
    doc.transact(() => {
      const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
      const h = new Y.XmlElement("heading");
      const delP = new Y.XmlElement("paragraph");
      const bodyP = new Y.XmlElement("paragraph");
      blocks.insert(0, [h, delP, bodyP]);

      h.setAttribute(BLOCK_ID_ATTRIBUTE, "blk-sec-h");
      h.setAttribute("level", 2 as unknown as string);
      const th = new Y.XmlText();
      h.insert(0, [th]);
      const hRef = { id: "prop-sec-h", request: REQ, target: recordedTarget("Old Heading") };
      th.insert(0, "Old Heading", { [markKeyOf(PROPOSAL_DELETE_MARK, hRef.id)]: hRef });
      th.insert(th.length, "New Heading", {
        [markKeyOf(PROPOSAL_INSERT_MARK, hRef.id)]: hRef,
        [GENERATED_MARK]: {},
      });

      delP.setAttribute(BLOCK_ID_ATTRIBUTE, "blk-sec-del");
      delP.setAttribute(PROPOSAL_ATTRIBUTE, {
        id: "prop-sec-del",
        request: REQ,
        kind: "delete",
        target: recordedTarget("Hidden removed line."),
      } as unknown as string);
      const td = new Y.XmlText();
      delP.insert(0, [td]);
      td.insert(0, "Hidden removed line.");

      bodyP.setAttribute(BLOCK_ID_ATTRIBUTE, "blk-sec-body");
      const tb = new Y.XmlText();
      bodyP.insert(0, [tb]);
      const bRef = { id: "prop-sec-b", request: REQ, target: recordedTarget("Old body.") };
      tb.insert(0, "Old body.", { [markKeyOf(PROPOSAL_DELETE_MARK, bRef.id)]: bRef });
      tb.insert(tb.length, "New body.", {
        [markKeyOf(PROPOSAL_INSERT_MARK, bRef.id)]: bRef,
        [GENERATED_MARK]: {},
      });

      recordProposalRequest(doc, REQ, {
        source: "outside-agent",
        agent: "Claude Code",
        pairingId: "p1",
        createdAt: "2026-12-06T10:00:00.000Z",
      });
    }, "seed");

    const editor = boundEditorTo(doc, [ProposalReview, ProposalRewrites]);
    const r0 = childRange(editor, 0);
    const r1 = childRange(editor, 1);
    const r2 = childRange(editor, 2);

    // Selecting only the hidden removed block yields empty text (hidden originals are never quoted)
    expect(visibleTextBetween(editor.state, r1.from, r1.to, " ")).toBe("");

    // Selecting across the whole section omits the hidden removed block cleanly
    editor.view.dispatch(
      editor.state.tr.setSelection(TextSelection.create(editor.state.doc, r0.from, r2.to)),
    );
    expect(visibleTextBetween(editor.state, r0.from, r2.to, " ")).toBe("New Heading New body.");
    expect(quoteAt(editor, { from: r0.from, to: r2.to })).toBe("New Heading New body.");
    expect(selectedForRequest(editor.state)).toEqual({
      quote: "New Heading New body.",
      selection: [
        { blockId: "blk-sec-h", before: "", after: "" },
        { blockId: "blk-sec-body", before: "", after: "" },
      ],
    });
    expect(selectionForEdit(editor.state)).toMatchObject({
      quote: "New Heading\nNew body.",
      blockIds: ["blk-sec-h", "blk-sec-body"],
    });
  });

  it("matches caretOf, findCaretBlockId, and liveCaretWords when a Citation, line break, or picture sits inside the old words", () => {
    type InlineKind = "citation" | "hardBreak" | "image";
    type ContainerKind = "paragraph" | "list" | "table";

    const buildInline = (
      kind: InlineKind,
      ref: { id: string; request: string; target: string },
    ) => {
      const el = new Y.XmlElement(
        kind === "citation" ? CITATION_NODE : kind === "image" ? IMAGE_NODE : "hardBreak",
      );
      if (kind === "citation") {
        el.setAttribute("documentId", "doc-1");
        el.setAttribute("documentName", "Report.pdf");
        el.setAttribute("quote", "Old source quote");
      } else if (kind === "image") {
        el.setAttribute("src", "data:image/png;base64,iVBORw0KGgo=");
        el.setAttribute("alt", "Old chart");
      }
      el.setAttribute(PROPOSAL_ATTRIBUTE, { ...ref, kind: "delete" } as unknown as string);
      return el;
    };

    const fillRewritten = (
      p: Y.XmlElement,
      kind: InlineKind,
      propId: string,
      freshText: string,
    ) => {
      const oldA = "Old one here. ";
      const oldB = "Old two there.";
      const ref = {
        id: propId,
        request: REQ,
        target: recordedTarget(`${oldA}${NODE_CHARACTER}${oldB}`),
      };
      const tA = new Y.XmlText();
      const mid = buildInline(kind, ref);
      const tB = new Y.XmlText();
      p.insert(0, [tA, mid, tB]);
      tA.insert(0, oldA, { [markKeyOf(PROPOSAL_DELETE_MARK, ref.id)]: ref });
      tB.insert(0, oldB, { [markKeyOf(PROPOSAL_DELETE_MARK, ref.id)]: ref });
      tB.insert(tB.length, freshText, {
        [markKeyOf(PROPOSAL_INSERT_MARK, ref.id)]: ref,
        [GENERATED_MARK]: {},
      });
    };

    const doc = new Y.Doc();
    const cases: {
      container: ContainerKind;
      inline: InlineKind;
      topId: string;
      fresh: string;
    }[] = [];

    doc.transact(() => {
      const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
      const inlines: InlineKind[] = ["citation", "hardBreak", "image"];
      const containers: ContainerKind[] = ["paragraph", "list", "table"];

      for (const container of containers) {
        for (const inline of inlines) {
          const tag = `${container}-${inline}`;
          const topId = `blk-${tag}`;
          const fresh = `Fresh ${container} ${inline} words.`;
          cases.push({ container, inline, topId, fresh });

          if (container === "paragraph") {
            const p = new Y.XmlElement("paragraph");
            blocks.insert(blocks.length, [p]);
            p.setAttribute(BLOCK_ID_ATTRIBUTE, topId);
            fillRewritten(p, inline, `prop-${tag}`, fresh);
          } else if (container === "list") {
            const list = new Y.XmlElement("bulletList");
            blocks.insert(blocks.length, [list]);
            list.setAttribute(BLOCK_ID_ATTRIBUTE, topId);
            const item = new Y.XmlElement("listItem");
            list.insert(0, [item]);
            const p = new Y.XmlElement("paragraph");
            item.insert(0, [p]);
            p.setAttribute(BLOCK_ID_ATTRIBUTE, `p-${tag}`);
            fillRewritten(p, inline, `prop-${tag}`, fresh);
          } else {
            const table = new Y.XmlElement("table");
            blocks.insert(blocks.length, [table]);
            table.setAttribute(BLOCK_ID_ATTRIBUTE, topId);
            const row = new Y.XmlElement("tableRow");
            table.insert(0, [row]);
            const cell = new Y.XmlElement("tableCell");
            row.insert(0, [cell]);
            cell.setAttribute("colspan", 1 as unknown as string);
            cell.setAttribute("rowspan", 1 as unknown as string);
            const p = new Y.XmlElement("paragraph");
            cell.insert(0, [p]);
            p.setAttribute(BLOCK_ID_ATTRIBUTE, `p-${tag}`);
            fillRewritten(p, inline, `prop-${tag}`, fresh);
          }
        }
      }

      recordProposalRequest(doc, REQ, {
        source: "outside-agent",
        agent: "Claude Code",
        pairingId: "p1",
        createdAt: "2026-12-06T10:00:00.000Z",
      });
    }, "seed");

    const editor = boundEditorTo(doc, [ProposalReview, ProposalRewrites]);
    const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
    expect(outOfDateProposals(blocks).size).toBe(0);

    for (const { topId, fresh } of cases) {
      const range = findTextRange(editor, fresh);
      editor.view.dispatch(
        editor.state.tr.setSelection(TextSelection.create(editor.state.doc, range.from)),
      );
      const caret = caretOf(editor.state);
      expect(caret).toBe(fresh);
      expect(caret).not.toContain("Old one here.");
      expect(findCaretBlockId(blocks, caret)).toBe(topId);
      expect(liveCaretWords(blocks, topId, 80)).toBe(fresh);
    }
  });
});
