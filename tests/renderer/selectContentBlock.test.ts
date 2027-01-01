import { getSchema, type JSONContent } from "@tiptap/core";
import { NodeSelection, TextSelection } from "@tiptap/pm/state";
import { updateYFragment } from "@tiptap/y-tiptap";
import { describe, expect, test } from "vitest";
import * as Y from "yjs";
import { MIND_CONTENT_FIELD } from "../../src/core/api";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import { boundEditorTo } from "../helpers/editor";

const schema = getSchema(noteExtensions());
const line = (text: string): JSONContent => ({
  type: "paragraph",
  attrs: { id: "line" },
  ...(text ? { content: [{ type: "text", text }] } : {}),
});

const atoms: JSONContent[] = [
  { type: "wordBlock", attrs: { id: "target", kind: "control", text: "Kept Word paragraph." } },
  { type: "picture", attrs: { id: "target", src: "data:image/png;base64,AA==", alt: "A picture" } },
  {
    type: "chart",
    attrs: {
      id: "target",
      kind: "bar",
      title: "Tides",
      data: { labelHeading: "Month", series: ["2026"], rows: [] },
      source: { kind: "figures" },
    },
  },
  { type: "blockMath", attrs: { id: "target", latex: "a+b" } },
  { type: "tableOfContents", attrs: { id: "target" } },
];

type Context = "body" | "list" | "cell";
type Side = "before" | "after";

function noteWith(atom: JSONContent, context: Context, side: Side, text: string) {
  const pair = side === "before" ? [atom, line(text)] : [line(text), atom];
  const content: JSONContent[] =
    context === "body"
      ? pair
      : context === "list"
        ? [
            {
              type: "bulletList",
              content: [
                {
                  type: "listItem",
                  content:
                    side === "before"
                      ? [
                          { type: "paragraph", content: [{ type: "text", text: "Anchor" }] },
                          ...pair,
                        ]
                      : pair,
                },
              ],
            },
          ]
        : [
            {
              type: "table",
              content: [{ type: "tableRow", content: [{ type: "tableCell", content: pair }] }],
            },
          ];
  const doc = new Y.Doc();
  updateYFragment(
    doc,
    doc.getXmlFragment(MIND_CONTENT_FIELD),
    schema.nodeFromJSON({ type: "doc", content }),
    { mapping: new Map(), isOMark: new Map() },
  );
  const editor = boundEditorTo(doc);
  let at = -1;
  editor.state.doc.descendants((node, pos) => {
    if (node.type.name === "paragraph" && node.attrs.id === "line")
      at = pos + 1 + (side === "after" ? node.content.size : 0);
  });
  if (at < 0) throw new Error("The paragraph is missing.");
  editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, at)));
  return editor;
}

function press(editor: ReturnType<typeof noteWith>, key: "Backspace" | "Delete"): boolean {
  const event = {
    key,
    keyCode: key === "Backspace" ? 8 : 46,
    shiftKey: false,
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    preventDefault() {},
  } as unknown as KeyboardEvent;
  return editor.state.plugins.some(
    (plugin) => plugin.props.handleKeyDown?.call(plugin, editor.view, event) === true,
  );
}

describe("a content Block next to a paragraph", () => {
  for (const atom of atoms)
    for (const context of ["body", "list", "cell"] as const)
      for (const side of ["before", "after"] as const)
        for (const text of ["", "Kept text."])
          test(`${atom.type} ${context} ${side} ${text ? "text" : "empty"}`, () => {
            const editor = noteWith(atom, context, side, text);
            const before = editor.getJSON();
            const key = side === "before" ? "Backspace" : "Delete";
            expect(press(editor, key)).toBe(true);
            expect(editor.getJSON()).toEqual(before);
            expect(editor.state.selection).toBeInstanceOf(NodeSelection);
            const selected = editor.state.selection as NodeSelection;
            expect(selected.node.type.name).toBe(atom.type);
            expect(press(editor, key)).toBe(true);
            expect(JSON.stringify(editor.getJSON())).not.toContain('"id":"target"');
            editor.commands.undo();
            expect(editor.getJSON()).toEqual(before);
          });
});

describe("a divider next to a paragraph", () => {
  for (const context of ["body", "list", "cell"] as const)
    for (const side of ["before", "after"] as const)
      for (const text of ["", "Kept text."])
        test(`${context} ${side} ${text ? "text" : "empty"}`, () => {
          const editor = noteWith(
            { type: "horizontalRule", attrs: { id: "target" } },
            context,
            side,
            text,
          );
          const before = editor.getJSON();
          expect(press(editor, side === "before" ? "Backspace" : "Delete")).toBe(true);
          expect(JSON.stringify(editor.getJSON())).not.toContain('"type":"horizontalRule"');
          editor.commands.undo();
          expect(editor.getJSON()).toEqual(before);
        });
});
