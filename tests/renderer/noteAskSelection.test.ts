/**
 * `selectedForRequest` names the innermost text Blocks the selection covers, with each Block's
 * own `before` and `after` plain text, matching `namedBlocksOf` in the core (#4921).
 */
import { getSchema, type JSONContent } from "@tiptap/core";
import { EditorState, TextSelection } from "@tiptap/pm/state";
import { CellSelection } from "@tiptap/pm/tables";
import { describe, expect, test } from "vitest";
import { INCLUDE_IN_CONTEXT_ATTRIBUTE } from "../../src/core/api";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import { foldToggled, questionFoldPlugin } from "../../src/renderer/src/editor/questionFold";
import { caretOf, selectedForRequest } from "../../src/renderer/src/noteAskSelection";
import { NODE_CHARACTER } from "../../src/shared/proposals";

const schema = getSchema(noteExtensions());

function stateFrom(content: JSONContent[], withFold = false): EditorState {
  const doc = schema.nodeFromJSON({ type: "doc", content });
  return EditorState.create({
    doc,
    plugins: withFold ? [questionFoldPlugin("mind-1")] : [],
  });
}

/** Finds the document position of the first occurrence of `needle` inside a node matching `blockId` (or anywhere). */
function spanOf(
  state: EditorState,
  needle: string,
  blockId?: string,
): { from: number; to: number } {
  let found: { from: number; to: number } | null = null;
  state.doc.descendants((node, pos) => {
    if (found) return false;
    if (blockId !== undefined && node.attrs.id !== blockId) return true;
    if (!node.isTextblock) return true;
    const text = node.textBetween(0, node.content.size, " ", () => NODE_CHARACTER);
    const index = text.indexOf(needle);
    if (index < 0) return false;
    // Map plain offset (where inline leaf nodes have length 1) to ProseMirror offset.
    let pmOffset = 0;
    let plainOffset = 0;
    let fromOffset = -1;
    let toOffset = -1;
    const endPlain = index + needle.length;
    node.forEach((child) => {
      if (child.isText) {
        const len = (child.text ?? "").length;
        if (fromOffset < 0 && index >= plainOffset && index <= plainOffset + len) {
          fromOffset = pmOffset + (index - plainOffset);
        }
        if (toOffset < 0 && endPlain >= plainOffset && endPlain <= plainOffset + len) {
          toOffset = pmOffset + (endPlain - plainOffset);
        }
        plainOffset += len;
      } else {
        if (fromOffset < 0 && index === plainOffset) fromOffset = pmOffset;
        if (toOffset < 0 && endPlain === plainOffset + 1) toOffset = pmOffset + child.nodeSize;
        plainOffset += 1;
      }
      pmOffset += child.nodeSize;
    });
    if (fromOffset >= 0 && toOffset >= 0) {
      found = { from: pos + 1 + fromOffset, to: pos + 1 + toOffset };
    }
    return false;
  });
  if (!found) throw new Error(`Could not find "${needle}" (blockId=${blockId ?? "any"}).`);
  return found;
}

/** Finds the position of the `tableCell`/`tableHeader` containing paragraph `blockId`. */
function cellPosOf(state: EditorState, blockId: string): number {
  let found = -1;
  state.doc.descendants((node, pos) => {
    if (found >= 0) return false;
    if (node.type.name === "tableCell" || node.type.name === "tableHeader") {
      let has = false;
      node.descendants((child) => {
        if (child.attrs.id === blockId) has = true;
      });
      if (has) {
        found = pos;
        return false;
      }
    }
    return true;
  });
  if (found < 0) throw new Error(`No cell for blockId=${blockId}.`);
  return found;
}

function selectText(state: EditorState, from: number, to: number): EditorState {
  return state.apply(state.tr.setSelection(TextSelection.create(state.doc, from, to)));
}

describe("selectedForRequest on nested Blocks (#4921)", () => {
  test("selection and cursor text omit the displayed words of a figure", () => {
    const base = stateFrom([
      {
        type: "paragraph",
        attrs: { id: "figure-line" },
        content: [
          { type: "text", text: "Before " },
          {
            type: "calculatedFigure",
            attrs: { id: "figure", figure: { shown: "Withheld figure words" } },
          },
          { type: "text", text: " after." },
        ],
      },
    ]);
    const selected = selectText(base, 1, base.doc.content.size - 1);
    const words = JSON.stringify(selectedForRequest(selected));
    expect(words).toContain("Before");
    expect(words).toContain("after");
    expect(words).not.toContain("Withheld figure words");
    expect(caretOf(selectText(base, 1, 1))).not.toContain("Withheld figure words");
  });
  // protects=top-level paragraphs produce the exact same selection shape as before #4921; fails_when=top-level paragraph selection changes
  test("keeps top-level paragraphs identical", () => {
    const base = stateFrom([
      {
        type: "paragraph",
        attrs: { id: "p1" },
        content: [{ type: "text", text: "The ferry carried 212,000 passengers in 2025." }],
      },
      { type: "paragraph", attrs: { id: "p2" }, content: [{ type: "text", text: "Fares rose." }] },
    ]);
    const span = spanOf(base, "212,000 passengers", "p1");
    expect(selectedForRequest(selectText(base, span.from, span.to))).toEqual({
      quote: "212,000 passengers",
      selection: [{ blockId: "p1", before: "The ferry carried ", after: " in 2025." }],
    });
  });

  // protects=list items (whole, partial, multiple, nested, last, paragraph-to-list, list-to-paragraph) each report their inner paragraph blockId and surrounding text; fails_when=list container blockId is returned or unselected sibling/nested items leak in
  test("reads bullet list items, nested items, and paragraph boundaries by inner blockId", () => {
    const base = stateFrom([
      {
        type: "paragraph",
        attrs: { id: "above" },
        content: [{ type: "text", text: "Intro above list." }],
      },
      {
        type: "bulletList",
        attrs: { id: "list-1" },
        content: [
          {
            type: "listItem",
            content: [
              {
                type: "paragraph",
                attrs: { id: "i1" },
                content: [{ type: "text", text: "First harbour item" }],
              },
              {
                type: "bulletList",
                attrs: { id: "nested-1" },
                content: [
                  {
                    type: "listItem",
                    content: [
                      {
                        type: "paragraph",
                        attrs: { id: "i1a" },
                        content: [{ type: "text", text: "Nested detail alpha" }],
                      },
                    ],
                  },
                ],
              },
            ],
          },
          {
            type: "listItem",
            content: [
              {
                type: "paragraph",
                attrs: { id: "i2" },
                content: [{ type: "text", text: "Second harbour item" }],
              },
            ],
          },
          {
            type: "listItem",
            content: [
              {
                type: "paragraph",
                attrs: { id: "i3" },
                content: [{ type: "text", text: "Last harbour item" }],
              },
            ],
          },
        ],
      },
      {
        type: "paragraph",
        attrs: { id: "below" },
        content: [{ type: "text", text: "Closing below list." }],
      },
    ]);

    // Whole parent item alone excludes its nested child.
    const i1Whole = spanOf(base, "First harbour item", "i1");
    expect(selectedForRequest(selectText(base, i1Whole.from, i1Whole.to))).toEqual({
      quote: "First harbour item",
      selection: [{ blockId: "i1", before: "", after: "" }],
    });

    // Half of an item.
    const i2Half = spanOf(base, "harbour", "i2");
    expect(selectedForRequest(selectText(base, i2Half.from, i2Half.to))).toEqual({
      quote: "harbour",
      selection: [{ blockId: "i2", before: "Second ", after: " item" }],
    });

    // Parent item plus its nested child.
    const i1aWhole = spanOf(base, "Nested detail alpha", "i1a");
    expect(selectedForRequest(selectText(base, i1Whole.from, i1aWhole.to))?.selection).toEqual([
      { blockId: "i1", before: "", after: "" },
      { blockId: "i1a", before: "", after: "" },
    ]);

    // Last item whole.
    const i3Whole = spanOf(base, "Last harbour item", "i3");
    expect(selectedForRequest(selectText(base, i3Whole.from, i3Whole.to))?.selection).toEqual([
      { blockId: "i3", before: "", after: "" },
    ]);

    // Paragraph above into first list item.
    const aboveTail = spanOf(base, "above list.", "above");
    const i1Head = spanOf(base, "First", "i1");
    expect(selectedForRequest(selectText(base, aboveTail.from, i1Head.to))?.selection).toEqual([
      { blockId: "above", before: "Intro ", after: "" },
      { blockId: "i1", before: "", after: " harbour item" },
    ]);

    // Last list item into paragraph below.
    const i3Tail = spanOf(base, "item", "i3");
    const belowHead = spanOf(base, "Closing", "below");
    expect(selectedForRequest(selectText(base, i3Tail.from, belowHead.to))?.selection).toEqual([
      { blockId: "i3", before: "Last harbour ", after: "" },
      { blockId: "below", before: "", after: " below list." },
    ]);
  });

  // protects=task lists, Word-numbered lists, blockquotes, identical-neighbour items, and Citations at selection edges all resolve to the exact inner blockId; fails_when=any container hides inner IDs or loses a Citation mark
  test("reads task lists, numbered lists, blockquotes, identical neighbours, and edge Citations", () => {
    const base = stateFrom([
      {
        type: "orderedList",
        attrs: {
          id: "word-ol",
          customNumbering: { levels: [{ format: "chineseCountingThousand", text: "第%1条" }] },
        },
        content: [
          {
            type: "listItem",
            content: [
              {
                type: "paragraph",
                attrs: { id: "clause-1" },
                content: [{ type: "text", text: "甲方应在三十日内付款。" }],
              },
            ],
          },
        ],
      },
      {
        type: "taskList",
        attrs: { id: "tasks" },
        content: [
          {
            type: "taskItem",
            attrs: { checked: false },
            content: [
              {
                type: "paragraph",
                attrs: { id: "task-1" },
                content: [{ type: "text", text: "Check pier bolts" }],
              },
            ],
          },
        ],
      },
      {
        type: "blockquote",
        attrs: { id: "bq" },
        content: [
          {
            type: "paragraph",
            attrs: { id: "q1" },
            content: [{ type: "text", text: "The quay closed at dusk." }],
          },
        ],
      },
      {
        type: "bulletList",
        attrs: { id: "dups" },
        content: [
          {
            type: "listItem",
            content: [
              {
                type: "paragraph",
                attrs: { id: "dup-1" },
                content: [{ type: "text", text: "Same words" }],
              },
            ],
          },
          {
            type: "listItem",
            content: [
              {
                type: "paragraph",
                attrs: { id: "dup-2" },
                content: [{ type: "text", text: "Same words" }],
              },
            ],
          },
          {
            type: "listItem",
            content: [
              {
                type: "paragraph",
                attrs: { id: "cited-item" },
                content: [
                  { type: "text", text: "Fares rose" },
                  { type: "citation", attrs: { passageId: "p1", quote: "Fares rose" } },
                ],
              },
            ],
          },
        ],
      },
    ]);

    const clause = spanOf(base, "三十日", "clause-1");
    expect(selectedForRequest(selectText(base, clause.from, clause.to))).toEqual({
      quote: "三十日",
      selection: [{ blockId: "clause-1", before: "甲方应在", after: "内付款。" }],
    });

    const task = spanOf(base, "pier bolts", "task-1");
    expect(selectedForRequest(selectText(base, task.from, task.to))).toEqual({
      quote: "pier bolts",
      selection: [{ blockId: "task-1", before: "Check ", after: "" }],
    });

    const bq = spanOf(base, "dusk", "q1");
    expect(selectedForRequest(selectText(base, bq.from, bq.to))).toEqual({
      quote: "dusk",
      selection: [{ blockId: "q1", before: "The quay closed at ", after: "." }],
    });

    // Identical neighbour: picks only dup-2, never dup-1.
    const dup2 = spanOf(base, "Same words", "dup-2");
    expect(selectedForRequest(selectText(base, dup2.from, dup2.to))?.selection).toEqual([
      { blockId: "dup-2", before: "", after: "" },
    ]);

    // Citation immediately after selected words stays in `after` as NODE_CHARACTER.
    const cited = spanOf(base, "rose", "cited-item");
    expect(selectedForRequest(selectText(base, cited.from, cited.to))?.selection).toEqual([
      { blockId: "cited-item", before: "Fares ", after: NODE_CHARACTER },
    ]);
  });

  // protects=table cells (single cell TextSelection, header cell, row CellSelection, and column CellSelection) name only the selected cells' paragraphs and exclude unselected cells in between; fails_when=table blockId is returned or unselected cells in a column selection are included
  test("reads table cells, header cells, and multi-cell CellSelection without unselected cells", () => {
    const base = stateFrom([
      {
        type: "table",
        attrs: { id: "tbl-1" },
        content: [
          {
            type: "tableRow",
            content: [
              {
                type: "tableHeader",
                content: [
                  {
                    type: "paragraph",
                    attrs: { id: "h1" },
                    content: [{ type: "text", text: "Vessel" }],
                  },
                ],
              },
              {
                type: "tableHeader",
                content: [
                  {
                    type: "paragraph",
                    attrs: { id: "h2" },
                    content: [{ type: "text", text: "Tonnage" }],
                  },
                ],
              },
            ],
          },
          {
            type: "tableRow",
            content: [
              {
                type: "tableCell",
                content: [
                  {
                    type: "paragraph",
                    attrs: { id: "r1c1" },
                    content: [{ type: "text", text: "Atlas" }],
                  },
                ],
              },
              {
                type: "tableCell",
                content: [
                  {
                    type: "paragraph",
                    attrs: { id: "r1c2" },
                    content: [{ type: "text", text: "12,000 tonnes" }],
                  },
                ],
              },
            ],
          },
          {
            type: "tableRow",
            content: [
              {
                type: "tableCell",
                content: [
                  {
                    type: "paragraph",
                    attrs: { id: "r2c1" },
                    content: [{ type: "text", text: "Borealis" }],
                  },
                ],
              },
              {
                type: "tableCell",
                content: [
                  {
                    type: "paragraph",
                    attrs: { id: "r2c2" },
                    content: [{ type: "text", text: "9,500 tonnes" }],
                  },
                ],
              },
            ],
          },
        ],
      },
    ]);

    // Single cell partial TextSelection.
    const cellHalf = spanOf(base, "12,000", "r1c2");
    expect(selectedForRequest(selectText(base, cellHalf.from, cellHalf.to))).toEqual({
      quote: "12,000",
      selection: [{ blockId: "r1c2", before: "", after: " tonnes" }],
    });

    // Header cell TextSelection.
    const headerSpan = spanOf(base, "Tonnage", "h2");
    expect(selectedForRequest(selectText(base, headerSpan.from, headerSpan.to))).toEqual({
      quote: "Tonnage",
      selection: [{ blockId: "h2", before: "", after: "" }],
    });

    // Multi-cell row CellSelection (r1c1 + r1c2).
    const rowSel = base.apply(
      base.tr.setSelection(
        CellSelection.create(base.doc, cellPosOf(base, "r1c1"), cellPosOf(base, "r1c2")),
      ),
    );
    expect(selectedForRequest(rowSel)).toEqual({
      quote: "Atlas 12,000 tonnes",
      selection: [
        { blockId: "r1c1", before: "", after: "" },
        { blockId: "r1c2", before: "", after: "" },
      ],
    });

    // Column CellSelection (r1c2 + r2c2): must NOT include r2c1 which sits between them in doc order.
    const colSel = base.apply(
      base.tr.setSelection(
        CellSelection.create(base.doc, cellPosOf(base, "r1c2"), cellPosOf(base, "r2c2")),
      ),
    );
    expect(selectedForRequest(colSel)).toEqual({
      quote: "12,000 tonnes 9,500 tonnes",
      selection: [
        { blockId: "r1c2", before: "", after: "" },
        { blockId: "r2c2", before: "", after: "" },
      ],
    });
  });

  // protects=dragging across a folded Answer skips the hidden Answer's blocks and text, while an open Answer includes them; fails_when=hidden Answer paragraphs become auto-applicable when folded
  test("skips a closed folded Answer when selecting across it, and includes an open Answer", () => {
    const base = stateFrom(
      [
        {
          type: "paragraph",
          attrs: { id: "top" },
          content: [{ type: "text", text: "Above fold" }],
        },
        {
          type: "question",
          attrs: { id: "q-fold" },
          content: [{ type: "text", text: "Hidden question" }],
        },
        {
          type: "answer",
          attrs: { id: "a-fold", questionId: "q-fold", status: "done" },
          content: [
            {
              type: "paragraph",
              attrs: { id: "ans-p" },
              content: [{ type: "text", text: "Folded answer body" }],
            },
          ],
        },
        {
          type: "paragraph",
          attrs: { id: "bottom" },
          content: [{ type: "text", text: "Below fold" }],
        },
      ],
      true,
    );

    const from = spanOf(base, "Above", "top").from;
    const to = spanOf(base, "fold", "bottom").to;

    // Open: Answer paragraph is included.
    const openSel = selectText(base, from, to);
    expect(selectedForRequest(openSel)?.selection.map((s) => s.blockId)).toEqual([
      "top",
      "ans-p",
      "bottom",
    ]);

    // Closed (folded): hidden Answer paragraph is excluded from both selection and quote.
    const folded = base.apply(foldToggled(base.tr, "q-fold"));
    const foldedSel = selectText(folded, from, to);
    expect(selectedForRequest(foldedSel)).toEqual({
      quote: "Above fold Below fold",
      selection: [
        { blockId: "top", before: "", after: "" },
        { blockId: "bottom", before: "", after: "" },
      ],
    });
  });

  // protects=ADR-0022: caretOf never reads a left-out cell, nested list item or ancestor, returning empty inside a left-out part and skipping left-out siblings beside it; fails_when=a left-out cell or nested list item appears in caretOf
  test("caretOf omits left-out cells and nested list items at any depth", () => {
    const withTable = stateFrom([
      {
        type: "table",
        attrs: { id: "t1" },
        content: [
          {
            type: "tableRow",
            content: [
              {
                type: "tableCell",
                content: [
                  {
                    type: "paragraph",
                    attrs: { id: "c1" },
                    content: [{ type: "text", text: "Hours: 12" }],
                  },
                ],
              },
              {
                type: "tableCell",
                content: [
                  {
                    type: "paragraph",
                    attrs: { id: "c2", [INCLUDE_IN_CONTEXT_ATTRIBUTE]: false },
                    content: [{ type: "text", text: "Confidential margin 42%" }],
                  },
                ],
              },
            ],
          },
        ],
      },
      {
        type: "bulletList",
        attrs: { id: "l1" },
        content: [
          {
            type: "listItem",
            content: [
              {
                type: "paragraph",
                attrs: { id: "p-outer" },
                content: [{ type: "text", text: "Order steel" }],
              },
              {
                type: "bulletList",
                attrs: { id: "l2" },
                content: [
                  {
                    type: "listItem",
                    content: [
                      {
                        type: "paragraph",
                        attrs: { id: "p-secret", [INCLUDE_IN_CONTEXT_ATTRIBUTE]: false },
                        content: [{ type: "text", text: "Confidential spec" }],
                      },
                    ],
                  },
                  {
                    type: "listItem",
                    content: [
                      {
                        type: "paragraph",
                        attrs: { id: "p-inner" },
                        content: [{ type: "text", text: "Check gauge" }],
                      },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
    ]);

    const at = (needle: string, blockId: string) => {
      const pos = spanOf(withTable, needle, blockId).from;
      return selectText(withTable, pos, pos);
    };

    // Inside a left-out cell or nested list item: no cursor text.
    expect(caretOf(at("Confidential", "c2"))).toBe("");
    expect(caretOf(at("Confidential", "p-secret"))).toBe("");

    // Beside a left-out cell: includes only the non-left-out cell.
    expect(caretOf(at("Hours", "c1"))).toBe("Hours: 12");

    // In a nested list item beside a left-out nested item: omits the left-out item.
    expect(caretOf(at("Check", "p-inner"))).toBe("Order steel Check gauge");
  });
});
