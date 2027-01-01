import { getSchema } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";
import { updateYFragment, yUndoPluginKey } from "@tiptap/y-tiptap";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import * as Y from "yjs";
import { MIND_CONTENT_FIELD } from "../../src/core/api";
import { blockProposal } from "../../src/core/proposals/write";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import { ProposalReview, resolveInEditor } from "../../src/renderer/src/editor/proposalReview";
import { boundEditorTo, pressEnter, typeText } from "../helpers/editor";
import { stubEditorDom } from "../helpers/editorDom";

beforeAll(stubEditorDom);
afterAll(() => vi.unstubAllGlobals());

test("typing after Enter beside a removed Block survives accepting it", () => {
  const doc = new Y.Doc();
  const schema = getSchema(noteExtensions());
  updateYFragment(
    doc,
    doc.getXmlFragment(MIND_CONTENT_FIELD),
    schema.nodeFromJSON({
      type: "doc",
      content: [
        {
          type: "paragraph",
          attrs: {
            id: "removed",
            proposal: blockProposal({ id: "change", request: "request" }, "delete", "Old words."),
          },
          content: [{ type: "text", text: "Old words." }],
        },
        { type: "paragraph", attrs: { id: "after" }, content: [{ type: "text", text: "After." }] },
      ],
    }),
    { mapping: new Map(), isOMark: new Map() },
  );
  const editor = boundEditorTo(doc, [ProposalReview], true);
  editor.view.dispatch(
    editor.state.tr.setSelection(TextSelection.create(editor.state.doc, "Old words.".length + 1)),
  );
  pressEnter(editor);
  expect(editor.state.doc.child(1).attrs.proposal).toBeNull();
  typeText(editor, "x");
  expect(editor.state.doc.textContent).toContain("x");
  const resolved = resolveInEditor(editor, new Set(["change"]), "accept");
  expect(resolved).toHaveLength(1);
  expect(editor.state.doc.textContent).toBe("xAfter.");
});

test("an existing empty removal stays waiting when another Block is edited", () => {
  const doc = new Y.Doc();
  const schema = getSchema(noteExtensions());
  const proposal = blockProposal({ id: "change", request: "request" }, "delete", "");
  updateYFragment(
    doc,
    doc.getXmlFragment(MIND_CONTENT_FIELD),
    schema.nodeFromJSON({
      type: "doc",
      content: [
        { type: "paragraph", attrs: { id: "removed", proposal } },
        { type: "paragraph", attrs: { id: "other" }, content: [{ type: "text", text: "Other" }] },
      ],
    }),
    { mapping: new Map(), isOMark: new Map() },
  );
  const editor = boundEditorTo(doc, [ProposalReview], true);
  const at = editor.state.doc.child(0).nodeSize + 1;
  editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, at)));
  typeText(editor, "x");
  expect(editor.state.doc.child(0).attrs.proposal).toEqual(proposal);
});

test("splitting a removal keeps an existing empty Block in the same change", () => {
  const doc = new Y.Doc();
  const schema = getSchema(noteExtensions());
  const proposal = blockProposal({ id: "change", request: "request" }, "delete", "Old words.");
  updateYFragment(
    doc,
    doc.getXmlFragment(MIND_CONTENT_FIELD),
    schema.nodeFromJSON({
      type: "doc",
      content: [
        { type: "paragraph", attrs: { id: "empty", proposal } },
        {
          type: "paragraph",
          attrs: { id: "removed", proposal },
          content: [{ type: "text", text: "Old words." }],
        },
        { type: "paragraph", attrs: { id: "after" }, content: [{ type: "text", text: "After." }] },
      ],
    }),
    { mapping: new Map(), isOMark: new Map() },
  );
  const editor = boundEditorTo(doc, [ProposalReview], true);
  const at = editor.state.doc.child(0).nodeSize + editor.state.doc.child(1).nodeSize - 1;
  editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, at)));
  pressEnter(editor);
  expect(editor.state.doc.child(0).attrs.proposal).toEqual(proposal);
  expect(editor.state.doc.child(2).attrs.proposal).toBeNull();
});

type Kind = "insert" | "delete";
type Block = "paragraph" | "heading" | "listItem";
type Position = "start" | "middle" | "end";

function changedNote(kind: Kind, block: Block, position: Position) {
  const doc = new Y.Doc();
  const schema = getSchema(noteExtensions());
  const proposal = blockProposal(
    { id: "change", request: "request" },
    kind,
    kind === "delete" ? "Old words." : "",
  );
  const content = [
    {
      type: "text",
      text: "Old words.",
      ...(kind === "insert" && { marks: [{ type: "generated" }] }),
    },
  ];
  const changed =
    block === "listItem"
      ? {
          type: "bulletList",
          attrs: { id: "list" },
          content: [
            {
              type: "listItem",
              attrs: { proposal },
              content: [{ type: "paragraph", attrs: { id: "line" }, content }],
            },
          ],
        }
      : {
          type: block,
          attrs: { id: "line", proposal, ...(block === "heading" && { level: 2 }) },
          content,
        };
  updateYFragment(
    doc,
    doc.getXmlFragment(MIND_CONTENT_FIELD),
    schema.nodeFromJSON({
      type: "doc",
      content: [
        changed,
        { type: "paragraph", attrs: { id: "after" }, content: [{ type: "text", text: "After." }] },
      ],
    }),
    { mapping: new Map(), isOMark: new Map() },
  );
  const editor = boundEditorTo(doc, [ProposalReview], true);
  let at = -1;
  editor.state.doc.descendants((node, pos) => {
    if (node.attrs.id === "line")
      at = pos + 1 + (position === "end" ? node.content.size : position === "middle" ? 4 : 0);
  });
  expect(at).toBeGreaterThan(0);
  editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, at)));
  return editor;
}

describe("Enter at a whole-Block change", () => {
  for (const kind of ["insert", "delete"] as const)
    for (const block of ["paragraph", "heading", "listItem"] as const) {
      test(`start of ${kind} ${block} makes an ordinary empty Block above`, () => {
        const editor = changedNote(kind, block, "start");
        pressEnter(editor);
        const cursor = editor.state.selection.$from;
        expect(cursor.parent.textContent).toBe("Old words.");
        expect(cursor.parentOffset).toBe(0);
        let blank = -1;
        editor.state.doc.descendants((node, pos) => {
          if (node.isTextblock && node.content.size === 0 && blank < 0) blank = pos + 1;
        });
        expect(blank).toBeGreaterThan(0);
        const inside = editor.state.doc.resolve(blank);
        for (let depth = 1; depth <= inside.depth; depth++)
          expect(inside.node(depth).attrs.proposal ?? null).toBeNull();
      });

      for (const outcome of ["accept", "reject"] as const) {
        test(`${outcome} keeps typing after the end of ${kind} ${block}`, () => {
          const editor = changedNote(kind, block, "end");
          const undo = yUndoPluginKey.getState(editor.state)?.undoManager;
          undo?.stopCapturing();
          const before = editor.getJSON();
          pressEnter(editor);
          const after = editor.getJSON();
          undo?.stopCapturing();
          expect(editor.commands.undo()).toBe(true);
          expect(editor.getJSON()).toEqual(before);
          expect(editor.commands.redo()).toBe(true);
          expect(editor.getJSON()).toEqual(after);
          const cursor = editor.state.selection.$from;
          for (let depth = 1; depth <= cursor.depth; depth++)
            expect(cursor.node(depth).attrs.proposal ?? null).toBeNull();
          typeText(editor, "x");
          expect(resolveInEditor(editor, new Set(["change"]), outcome)).toHaveLength(1);
          expect(editor.state.doc.textContent).toContain("x");
        });

        test(`${outcome} keeps both halves of a split ${kind} ${block} in the change`, () => {
          const editor = changedNote(kind, block, "middle");
          pressEnter(editor);
          const parts: string[] = [];
          editor.state.doc.descendants((node) => {
            if (node.attrs.proposal?.id === "change") parts.push(node.textContent);
          });
          expect(parts).toEqual(["Old ", "words."]);
          expect(resolveInEditor(editor, new Set(["change"]), outcome)).toHaveLength(1);
          const kept = (kind === "insert") === (outcome === "accept");
          expect(editor.state.doc.textContent.includes("Old words.")).toBe(kept);
        });
      }
    }
});
