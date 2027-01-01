import { type Extensions, getSchema, isMacOS, type JSONContent } from "@tiptap/core";
import { NodeSelection, TextSelection } from "@tiptap/pm/state";
import { CellSelection } from "@tiptap/pm/tables";
import { updateYFragment } from "@tiptap/y-tiptap";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import * as Y from "yjs";
import { MIND_CONTENT_FIELD, PROPOSAL_ATTRIBUTE } from "../../src/core/api";
import { blockProposal } from "../../src/core/proposals/write";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import { ProposalReview, pendingAtSelection } from "../../src/renderer/src/editor/proposalReview";
import {
  deletingSide,
  selectContentBlockKey,
} from "../../src/renderer/src/editor/selectContentBlock";
import { boundEditorTo, typeText } from "../helpers/editor";
import { stubEditorDom } from "../helpers/editorDom";

beforeAll(stubEditorDom);
afterAll(() => vi.unstubAllGlobals());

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

function noteWith(
  atom: JSONContent,
  context: Context,
  side: Side,
  text: string,
  extra: Extensions = [],
) {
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
  const editor = boundEditorTo(doc, extra, true);
  let at = -1;
  editor.state.doc.descendants((node, pos) => {
    if (node.type.name === "paragraph" && node.attrs.id === "line")
      at = pos + 1 + (side === "after" ? node.content.size : 0);
  });
  if (at < 0) throw new Error("The paragraph is missing.");
  editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, at)));
  return editor;
}

type Modifiers = Partial<Pick<KeyboardEvent, "ctrlKey" | "metaKey" | "altKey" | "shiftKey">>;
const modifiers: Modifiers[] = [
  {},
  { ctrlKey: true },
  { altKey: true },
  { metaKey: true },
  { shiftKey: true },
];

function press(
  editor: ReturnType<typeof noteWith>,
  key: "Backspace" | "Delete",
  mods: Modifiers = {},
): boolean {
  const event = {
    key,
    keyCode: key === "Backspace" ? 8 : 46,
    shiftKey: false,
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    ...mods,
    preventDefault() {},
  } as unknown as KeyboardEvent;
  return editor.state.plugins.some(
    (plugin) => plugin.props.handleKeyDown?.call(plugin, editor.view, event) === true,
  );
}

describe("a content Block next to a paragraph", () => {
  test("leaves a partial cell selection to the table's existing handler", () => {
    const table: JSONContent = {
      type: "table",
      attrs: { id: "target" },
      content: [
        {
          type: "tableRow",
          content: ["A", "B"].map((text) => ({
            type: "tableCell",
            content: [{ type: "paragraph", content: [{ type: "text", text }] }],
          })),
        },
      ],
    };
    const editor = noteWith(table, "body", "before", "Kept text.");
    let first = -1;
    editor.state.doc.descendants((node, at) => {
      if (node.type.name === "tableCell" && first < 0) first = at;
    });
    expect(first).toBeGreaterThanOrEqual(0);
    editor.view.dispatch(
      editor.state.tr.setSelection(CellSelection.create(editor.state.doc, first)),
    );
    const before = editor.getJSON();
    const plugin = selectContentBlockKey.get(editor.state);
    if (!plugin?.props.handleKeyDown) throw new Error("The key handler is missing.");
    const event = { key: "Backspace", altKey: true } as KeyboardEvent;
    expect(plugin.props.handleKeyDown.call(plugin, editor.view, event)).toBe(false);
    expect(editor.getJSON()).toEqual(before);
  });
  for (const merged of [false, true])
    for (const context of ["body", "list", "cell"] as const)
      for (const side of ["before", "after"] as const)
        for (const mods of modifiers)
          test(`deletes a selected ${merged ? "merged" : "regular"} table in ${context} ${side} with ${JSON.stringify(mods)}`, () => {
            const cell = (words: string, colspan = 1): JSONContent => ({
              type: "tableCell",
              attrs: { colspan },
              content: [{ type: "paragraph", content: [{ type: "text", text: words }] }],
            });
            const table: JSONContent = {
              type: "table",
              attrs: { id: "target" },
              content: [
                { type: "tableRow", content: merged ? [cell("A", 2)] : [cell("A"), cell("B")] },
                { type: "tableRow", content: [cell("C"), cell("D")] },
              ],
            };
            const editor = noteWith(table, context, side, "Kept text.");
            const before = editor.getJSON();
            const cells: number[] = [];
            editor.state.doc.descendants((node, at) => {
              if (node.type.name !== "table" || node.attrs.id !== "target") return true;
              node.descendants((child, offset) => {
                if (child.type.name === "tableCell") {
                  cells.push(at + 1 + offset);
                  return false;
                }
                return true;
              });
              return false;
            });
            const first = cells[0];
            const last = cells.at(-1);
            if (first === undefined || last === undefined) throw new Error("No table cells.");
            editor.view.dispatch(
              editor.state.tr.setSelection(CellSelection.create(editor.state.doc, first, last)),
            );
            expect(press(editor, side === "before" ? "Backspace" : "Delete", mods)).toBe(true);
            expect(JSON.stringify(editor.getJSON())).not.toContain('"id":"target"');
            expect(editor.commands.undo()).toBe(true);
            expect(editor.getJSON()).toEqual(before);
          });
  for (const candidate of atoms)
    for (const kind of ["insert", "delete"] as const)
      test(`leaves Reject to the current ${kind} ${candidate.type} change`, () => {
        const atom = {
          ...candidate,
          attrs: {
            ...candidate.attrs,
            [PROPOSAL_ATTRIBUTE]: blockProposal({ id: "change", request: "request" }, kind, ""),
          },
        };
        const editor = noteWith(atom, "body", "before", "Kept text.", [ProposalReview]);
        editor.view.dispatch(
          editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, 0)),
        );
        expect(pendingAtSelection(editor.state)).toHaveLength(1);
        const before = editor.getJSON();
        const plugin = selectContentBlockKey.get(editor.state);
        if (!plugin?.props.handleKeyDown) throw new Error("The key handler is missing.");
        const event = {
          key: "Backspace",
          keyCode: 8,
          ctrlKey: !isMacOS(),
          metaKey: isMacOS(),
          altKey: false,
          shiftKey: false,
          isComposing: false,
        } as KeyboardEvent;
        expect(plugin.props.handleKeyDown.call(plugin, editor.view, event)).toBe(false);
        expect(editor.getJSON()).toEqual(before);
        expect(
          plugin.props.handleKeyDown.call(plugin, editor.view, {
            ...event,
            ctrlKey: false,
            metaKey: false,
          } as KeyboardEvent),
        ).toBe(true);
        expect(editor.state.doc.firstChild?.type.name).toBe("paragraph");
      });
  test("covers every selectable atomic Block in the Note schema", () => {
    const types = Object.values(schema.nodes)
      .filter(
        (type) =>
          type.isBlock &&
          type.isAtom &&
          type.spec.selectable !== false &&
          type.name !== "horizontalRule",
      )
      .map((type) => type.name)
      .sort();
    expect(types).toEqual(atoms.map((atom) => atom.type).sort());
  });
  test("does not select or remove a hidden Block", async () => {
    const editor = noteWith(atoms[0] as JSONContent, "body", "before", "Kept text.");
    await expect.poll(() => editor.isInitialized).toBe(true);
    const target = editor.view.nodeDOM(0);
    if (!(target instanceof HTMLElement)) throw new Error("The Block has no element.");
    target.hidden = true;
    const before = editor.getJSON();
    expect(press(editor, "Backspace")).toBe(true);
    expect(editor.getJSON()).toEqual(before);
    expect(editor.state.selection).toBeInstanceOf(TextSelection);
  });
  test("does not remove a Block that cannot be selected", () => {
    const editor = noteWith(
      { type: "noteTab", attrs: { title: "Another tab" } },
      "body",
      "before",
      "Kept text.",
    );
    const before = editor.getJSON();
    expect(press(editor, "Backspace")).toBe(true);
    expect(editor.getJSON()).toEqual(before);
    expect(editor.state.selection).toBeInstanceOf(TextSelection);
  });
  test("leaves a composition and read-only Notes to their own handlers", () => {
    const editor = noteWith(atoms[0] as JSONContent, "body", "before", "Kept text.");
    const plugin = selectContentBlockKey.get(editor.state);
    if (!plugin?.props.handleKeyDown) throw new Error("The key handler is missing.");
    const event = {
      key: "Backspace",
      keyCode: 8,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      shiftKey: false,
      isComposing: false,
    };
    const handle = (value: typeof event) =>
      plugin.props.handleKeyDown?.call(plugin, editor.view, value as KeyboardEvent);
    expect(handle({ ...event, isComposing: true })).toBe(false);
    editor.setEditable(false);
    expect(handle(event)).toBe(false);
  });
  test("keeps the whole-Block shortcut and recognizes Ctrl+H only on macOS", () => {
    const event = {
      key: "Backspace",
      ctrlKey: true,
      metaKey: false,
      altKey: false,
      shiftKey: true,
    } as KeyboardEvent;
    expect(deletingSide(event, false)).toBeNull();
    expect(deletingSide(event, true)).toBe("before");
    expect(
      deletingSide({ ...event, ctrlKey: false, metaKey: true } as KeyboardEvent, true),
    ).toBeNull();
    expect(deletingSide({ ...event, ctrlKey: false, metaKey: true } as KeyboardEvent, false)).toBe(
      "before",
    );
    const ctrlH = { ...event, key: "h", shiftKey: false } as KeyboardEvent;
    expect(deletingSide(ctrlH, true)).toBe("before");
    expect(deletingSide(ctrlH, false)).toBeNull();
  });
  test("leaves a modified deletion inside a paragraph to the existing handler", () => {
    const editor = noteWith(atoms[0] as JSONContent, "body", "before", "Kept text.");
    editor.commands.setTextSelection(editor.state.selection.from + 2);
    const plugin = selectContentBlockKey.get(editor.state);
    if (!plugin?.props.handleKeyDown) throw new Error("The key handler is missing.");
    const event = {
      key: "Backspace",
      keyCode: 8,
      ctrlKey: true,
      metaKey: false,
      altKey: false,
      shiftKey: false,
      isComposing: false,
    } as KeyboardEvent;
    expect(plugin.props.handleKeyDown.call(plugin, editor.view, event)).toBe(false);
  });
  for (const atom of [atoms[0] as JSONContent, { type: "horizontalRule" }])
    test(`Undo returns ${atom.type} without taking back preceding typing`, () => {
      const editor = noteWith(atom, "body", "before", "Kept text.");
      typeText(editor, "X");
      const typed = editor.getJSON();
      const pos = editor.state.selection.from - 1;
      editor.view.dispatch(
        editor.state.tr.setSelection(TextSelection.create(editor.state.doc, pos)),
      );
      expect(press(editor, "Backspace")).toBe(true);
      if (atom.type !== "horizontalRule") expect(press(editor, "Backspace")).toBe(true);
      editor.commands.undo();
      expect(editor.getJSON()).toEqual(typed);
    });
  for (const atom of atoms)
    for (const context of ["body", "list", "cell"] as const)
      for (const side of ["before", "after"] as const)
        for (const text of ["", "Kept text."])
          test(`${atom.type} ${context} ${side} ${text ? "text" : "empty"}`, () => {
            for (const modifier of modifiers) {
              const editor = noteWith(atom, context, side, text);
              const before = editor.getJSON();
              const key = side === "before" ? "Backspace" : "Delete";
              expect(press(editor, key, modifier), JSON.stringify(modifier)).toBe(true);
              expect(editor.getJSON()).toEqual(before);
              expect(editor.state.selection).toBeInstanceOf(NodeSelection);
              const selected = editor.state.selection as NodeSelection;
              expect(selected.node.type.name).toBe(atom.type);
              expect(press(editor, key, modifier)).toBe(true);
              expect(JSON.stringify(editor.getJSON())).not.toContain('"id":"target"');
              editor.commands.undo();
              expect(editor.getJSON()).toEqual(before);
            }
          });
});

describe("a divider next to a paragraph", () => {
  for (const context of ["body", "list", "cell"] as const)
    for (const side of ["before", "after"] as const)
      for (const text of ["", "Kept text."])
        test(`${context} ${side} ${text ? "text" : "empty"}`, () => {
          for (const modifier of modifiers) {
            const editor = noteWith(
              { type: "horizontalRule", attrs: { id: "target" } },
              context,
              side,
              text,
            );
            const before = editor.getJSON();
            expect(press(editor, side === "before" ? "Backspace" : "Delete", modifier)).toBe(true);
            expect(JSON.stringify(editor.getJSON())).not.toContain('"type":"horizontalRule"');
            editor.commands.undo();
            expect(editor.getJSON()).toEqual(before);
          }
        });
});

describe("a table next to a paragraph", () => {
  for (const context of ["body", "list", "cell"] as const)
    for (const side of ["before", "after"] as const)
      for (const text of ["", "Kept text."])
        test(`${context} ${side} ${text ? "text" : "empty"}`, () => {
          const table: JSONContent = {
            type: "table",
            attrs: { id: "target" },
            content: [
              {
                type: "tableRow",
                content: [
                  {
                    type: "tableCell",
                    content: [
                      { type: "paragraph", content: [{ type: "text", text: "Table words." }] },
                    ],
                  },
                ],
              },
            ],
          };
          const editor = noteWith(table, context, side, text);
          expect(press(editor, side === "before" ? "Backspace" : "Delete")).toBe(true);
          expect(editor.state.doc.textContent).toContain("Table words.");
          if (text) expect(editor.state.doc.textContent).toContain(text);
        });
});
