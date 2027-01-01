import { getSchema, isMacOS, type JSONContent } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";
import { updateYFragment } from "@tiptap/y-tiptap";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import * as Y from "yjs";
import { MIND_CONTENT_FIELD } from "../../src/core/api";
import { blockProposal } from "../../src/core/proposals/write";
import { DISCARDABLE_BLOCK_MARKS } from "../../src/renderer/src/editor/blockKindLoss";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import { ProposalReview, resolveInEditor } from "../../src/renderer/src/editor/proposalReview";
import { recordedTarget } from "../../src/shared/proposals";
import { boundEditorTo, typeText } from "../helpers/editor";
import { stubEditorDom } from "../helpers/editorDom";

beforeAll(stubEditorDom);
afterAll(() => vi.unstubAllGlobals());

const schema = getSchema(noteExtensions());
const text = (value: string): JSONContent => ({ type: "text", text: value });
const formula: JSONContent = { type: "inlineMath", attrs: { latex: "a+b" } };
const waiting = (kind: "insert" | "delete", value: string, id = "change", request = "request") =>
  blockProposal({ id, request }, kind, kind === "delete" ? value : "");

function noteWithBlocks(content: JSONContent[], review = false) {
  const doc = new Y.Doc();
  updateYFragment(
    doc,
    doc.getXmlFragment(MIND_CONTENT_FIELD),
    schema.nodeFromJSON({
      type: "doc",
      content,
    }),
    { mapping: new Map(), isOMark: new Map() },
  );
  const editor = boundEditorTo(doc, review ? [ProposalReview] : [], true);
  vi.spyOn(editor.view, "endOfTextblock").mockReturnValue(true);
  return editor;
}

function note(piece: JSONContent = formula, destination = "codeBlock") {
  return noteWithBlocks([
    { type: destination, attrs: { id: "before" }, content: [text("before")] },
    { type: "paragraph", attrs: { id: "after" }, content: [text("after "), piece, text(" end")] },
  ]);
}

function nestedNote(context: "list" | "cell") {
  const pair: JSONContent[] = [
    { type: "codeBlock", attrs: { id: "before" }, content: [text("before")] },
    { type: "paragraph", attrs: { id: "after" }, content: [text("after "), formula] },
  ];
  return noteWithBlocks(
    context === "list"
      ? [
          {
            type: "bulletList",
            content: [
              {
                type: "listItem",
                content: [{ type: "paragraph", content: [text("List")] }, ...pair],
              },
            ],
          },
        ]
      : [
          {
            type: "table",
            content: [{ type: "tableRow", content: [{ type: "tableCell", content: pair }] }],
          },
        ],
  );
}

function press(
  editor: ReturnType<typeof note>,
  key: "Backspace" | "Delete" | "h",
  modifiers: Partial<Pick<KeyboardEvent, "ctrlKey" | "altKey" | "metaKey" | "shiftKey">> = {},
) {
  const event = {
    key,
    keyCode: key === "Backspace" ? 8 : key === "Delete" ? 46 : 72,
    shiftKey: false,
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    ...modifiers,
    preventDefault() {},
  } as unknown as KeyboardEvent;
  return editor.state.plugins.some(
    (plugin) => plugin.props.handleKeyDown?.call(plugin, editor.view, event) === true,
  );
}

describe("joining Blocks with incompatible content", () => {
  test("leaves a current change's Reject shortcut to the Note command", () => {
    const editor = noteWithBlocks(
      [
        { type: "paragraph", attrs: { id: "before" }, content: [text("User words.")] },
        {
          type: "paragraph",
          attrs: { id: "after", proposal: waiting("delete", "Old words.") },
          content: [text("Old words.")],
        },
      ],
      true,
    );
    const at = editor.state.doc.child(0).nodeSize + 1;
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, at)));
    const plugin = editor.state.plugins.find((item) =>
      String(Reflect.get(item, "key")).startsWith("losslessJoin$"),
    );
    if (!plugin?.props.handleKeyDown) throw new Error("The join handler is missing.");
    const before = editor.getJSON();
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
  });
  const pieces: JSONContent[] = [
    formula,
    { type: "citation", attrs: { id: "citation-one", documentId: "doc", passageId: "passage" } },
    { type: "documentChip", attrs: { documentId: "doc", name: "A file" } },
    { type: "footnote", content: [text("A note")] },
    { type: "image", attrs: { src: "data:image/png;base64,AA==", alt: "Picture" } },
    {
      type: "text",
      text: "harbour",
      marks: [{ type: "link", attrs: { href: "https://example.com" } }],
    },
    {
      type: "text",
      text: "https://example.com/a",
      marks: [{ type: "link", attrs: { href: "https://example.com/A" } }],
    },
    {
      type: "text",
      text: "https://example.com/a",
      marks: [{ type: "link", attrs: { href: "https://example.com/a/" } }],
    },
    ...["comment", "proposalInsert", "proposalDelete"].map((type) => ({
      type: "text",
      text: "marked",
      marks: [
        {
          type,
          attrs:
            type === "comment"
              ? { id: "one" }
              : {
                  id: "one",
                  request: "request",
                  target: recordedTarget(type === "proposalDelete" ? "marked" : ""),
                },
        },
      ],
    })),
  ];
  const modifiers = [
    {},
    { ctrlKey: true },
    { altKey: true },
    { metaKey: true },
    { shiftKey: true },
  ];
  for (const piece of pieces)
    for (const key of ["Backspace", "Delete"] as const)
      for (const modifier of modifiers)
        test(`${key} ${JSON.stringify(modifier)} keeps ${piece.type} ${piece.marks?.[0]?.type ?? ""} ${piece.marks?.[0]?.attrs?.href ?? ""}`, () => {
          const editor = note(piece);
          const before = editor.getJSON();
          const boundary = editor.state.doc.child(0).nodeSize;
          const at = key === "Backspace" ? boundary + 1 : boundary - 1;
          editor.view.dispatch(
            editor.state.tr.setSelection(TextSelection.create(editor.state.doc, at)),
          );
          expect(press(editor, key, modifier)).toBe(true);
          expect(editor.getJSON()).toEqual(before);
          expect(editor.state.selection.from).toBe(
            key === "Backspace" ? boundary - 1 : boundary + 1,
          );
        });

  for (const context of ["list", "cell"] as const)
    for (const key of ["Backspace", "Delete"] as const)
      test(`${key} keeps the formula inside a ${context}`, () => {
        const editor = nestedNote(context);
        const before = editor.getJSON();
        let at = -1;
        editor.state.doc.descendants((node, pos) => {
          if (node.attrs.id === (key === "Backspace" ? "after" : "before"))
            at = pos + 1 + (key === "Backspace" ? 0 : node.content.size);
        });
        expect(at).toBeGreaterThan(0);
        editor.view.dispatch(
          editor.state.tr.setSelection(TextSelection.create(editor.state.doc, at)),
        );
        expect(press(editor, key)).toBe(true);
        expect(editor.getJSON()).toEqual(before);
      });

  test("a selection across a picture and into a formula removes only the selected content", () => {
    const editor = noteWithBlocks([
      { type: "codeBlock", attrs: { id: "before" }, content: [text("before")] },
      {
        type: "picture",
        attrs: { id: "picture", src: "data:image/png;base64,AA==", alt: "Picture" },
      },
      {
        type: "paragraph",
        attrs: { id: "after" },
        content: [text("after "), formula, text(" end")],
      },
    ]);
    const before = editor.getJSON();
    let end = -1;
    editor.state.doc.descendants((node, pos) => {
      if (node.attrs.id === "after") end = pos + 4;
    });
    expect(end).toBeGreaterThan(0);
    editor.view.dispatch(
      editor.state.tr.setSelection(TextSelection.create(editor.state.doc, 4, end)),
    );
    expect(press(editor, "Backspace")).toBe(true);
    expect(editor.state.doc.childCount).toBe(2);
    expect(editor.state.doc.child(0).textContent).toBe("bef");
    expect(editor.state.doc.child(1).toJSON().content).toContainEqual(
      schema.nodeFromJSON(formula).toJSON(),
    );
    editor.commands.undo();
    expect(editor.getJSON()).toEqual(before);
  });

  test("a stopped join adds no Undo step", () => {
    const editor = note();
    const initial = editor.getJSON();
    const end = editor.state.doc.child(0).nodeSize - 1;
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, end)));
    typeText(editor, "x");
    const typed = editor.getJSON();
    const afterStart = editor.state.doc.child(0).nodeSize + 1;
    editor.view.dispatch(
      editor.state.tr.setSelection(TextSelection.create(editor.state.doc, afterStart)),
    );
    expect(press(editor, "Backspace")).toBe(true);
    expect(editor.getJSON()).toEqual(typed);
    editor.commands.undo();
    expect(editor.getJSON()).toEqual(initial);
  });

  test("Control+H at the edge keeps the formula on macOS", () => {
    const original = Object.getOwnPropertyDescriptor(globalThis, "navigator");
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: { platform: "MacIntel", userAgent: "Macintosh" },
    });
    try {
      const editor = note();
      const before = editor.getJSON();
      const boundary = editor.state.doc.child(0).nodeSize;
      editor.view.dispatch(
        editor.state.tr.setSelection(TextSelection.create(editor.state.doc, boundary + 1)),
      );
      expect(press(editor, "h", { ctrlKey: true })).toBe(true);
      expect(editor.getJSON()).toEqual(before);
      expect(editor.state.selection.from).toBe(boundary - 1);
    } finally {
      if (original) Object.defineProperty(globalThis, "navigator", original);
      else Reflect.deleteProperty(globalThis, "navigator");
    }
  });

  for (const generated of [false, true])
    test(`a waiting ${generated ? "AI-written " : ""}Block change is not discarded by a join into code`, () => {
      const editor = noteWithBlocks([
        { type: "codeBlock", attrs: { id: "before" }, content: [text("before")] },
        {
          type: "paragraph",
          attrs: { id: "after", proposal: waiting("insert", "waiting") },
          content: [{ ...text("waiting"), ...(generated && { marks: [{ type: "generated" }] }) }],
        },
      ]);
      const before = editor.getJSON();
      const boundary = editor.state.doc.child(0).nodeSize;
      editor.view.dispatch(
        editor.state.tr.setSelection(TextSelection.create(editor.state.doc, boundary + 1)),
      );
      expect(press(editor, "Backspace")).toBe(true);
      expect(editor.getJSON()).toEqual(before);
    });

  for (const kind of ["insert", "delete"] as const)
    for (const neighbour of ["paragraph", "heading", "list"] as const)
      for (const pendingFirst of [false, true])
        for (const key of ["Backspace", "Delete"] as const)
          test(`${key} keeps a waiting ${kind} ${pendingFirst ? "before" : "after"} a ${neighbour}`, () => {
            const pending: JSONContent = {
              type: "paragraph",
              attrs: { id: "pending", proposal: waiting(kind, "WAITING") },
              content: [
                {
                  ...text("WAITING"),
                  ...(kind === "insert" && { marks: [{ type: "generated" }] }),
                },
              ],
            };
            const ordinary: JSONContent =
              neighbour === "list"
                ? {
                    type: "bulletList",
                    content: [
                      {
                        type: "listItem",
                        content: [
                          {
                            type: "paragraph",
                            attrs: { id: "ordinary" },
                            content: [text("ORDINARY")],
                          },
                        ],
                      },
                    ],
                  }
                : {
                    type: neighbour,
                    attrs: { id: "ordinary", ...(neighbour === "heading" && { level: 2 }) },
                    content: [text("ORDINARY")],
                  };
            const editor = noteWithBlocks(pendingFirst ? [pending, ordinary] : [ordinary, pending]);
            const target =
              key === "Backspace"
                ? pendingFirst
                  ? "ordinary"
                  : "pending"
                : pendingFirst
                  ? "pending"
                  : "ordinary";
            let at = -1;
            editor.state.doc.descendants((node, pos) => {
              if (node.attrs.id === target)
                at = pos + 1 + (key === "Backspace" ? 0 : node.content.size);
            });
            expect(at).toBeGreaterThan(0);
            editor.view.dispatch(
              editor.state.tr.setSelection(TextSelection.create(editor.state.doc, at)),
            );
            expect(press(editor, key)).toBe(true);
            const characters: { char: string; waiting: boolean }[] = [];
            editor.state.doc.descendants((node, _pos, parent) => {
              if (!node.isText || !node.text) return;
              const proposal = parent?.attrs.proposal as { id?: string; kind?: string } | null;
              const waiting =
                (proposal?.id === "change" && proposal.kind === kind) ||
                node.marks.some(
                  (mark) =>
                    mark.type.name === (kind === "insert" ? "proposalInsert" : "proposalDelete") &&
                    mark.attrs.id === "change",
                );
              for (const char of node.text) characters.push({ char, waiting });
            });
            const contents = characters.map((item) => item.char).join("");
            const pendingAt = contents.indexOf("WAITING");
            const ordinaryAt = contents.indexOf("ORDINARY");
            expect(pendingAt).toBeGreaterThanOrEqual(0);
            expect(ordinaryAt).toBeGreaterThanOrEqual(0);
            expect(
              characters
                .slice(pendingAt, pendingAt + "WAITING".length)
                .every((item) => item.waiting),
            ).toBe(true);
            expect(
              characters
                .slice(ordinaryAt, ordinaryAt + "ORDINARY".length)
                .every((item) => !item.waiting),
            ).toBe(true);
          });

  for (const pendingFirst of [false, true])
    test(`deleting across a waiting Block ${pendingFirst ? "before" : "after"} ordinary words keeps each remainder`, () => {
      const pending: JSONContent = {
        type: "paragraph",
        attrs: { id: "pending", proposal: waiting("delete", "WAITING") },
        content: [text("WAITING")],
      };
      const ordinary: JSONContent = {
        type: "paragraph",
        attrs: { id: "ordinary" },
        content: [text("ORDINARY")],
      };
      const editor = noteWithBlocks(pendingFirst ? [pending, ordinary] : [ordinary, pending], true);
      const before = editor.getJSON();
      const first = editor.state.doc.child(0);
      const boundary = first.nodeSize;
      editor.view.dispatch(
        editor.state.tr.setSelection(TextSelection.create(editor.state.doc, 4, boundary + 4)),
      );
      expect(press(editor, "Backspace")).toBe(true);
      expect(editor.state.doc.childCount).toBe(2);
      expect(editor.state.doc.child(0).textContent).toBe(pendingFirst ? "WAI" : "ORD");
      expect(editor.state.doc.child(1).textContent).toBe(pendingFirst ? "INARY" : "TING");
      const after = editor.getJSON();
      editor.commands.undo();
      expect(editor.getJSON()).toEqual(before);
      editor.commands.redo();
      expect(editor.getJSON()).toEqual(after);
      expect(resolveInEditor(editor, new Set(["change"]), "accept")).toHaveLength(0);
      expect(editor.state.doc.textContent).toContain(pendingFirst ? "INARY" : "ORD");
    });

  test("a selection across a picture between a pending deletion and ordinary words keeps the remainder", () => {
    const editor = noteWithBlocks(
      [
        {
          type: "paragraph",
          attrs: { id: "pending", proposal: waiting("delete", "WAITING") },
          content: [text("WAITING")],
        },
        {
          type: "picture",
          attrs: { id: "picture", src: "data:image/png;base64,AA==", alt: "Picture" },
        },
        { type: "paragraph", attrs: { id: "ordinary" }, content: [text("ORDINARY")] },
      ],
      true,
    );
    const before = editor.getJSON();
    let to = -1;
    editor.state.doc.descendants((node, pos) => {
      if (node.attrs.id === "ordinary") to = pos + 4;
    });
    editor.view.dispatch(
      editor.state.tr.setSelection(TextSelection.create(editor.state.doc, 4, to)),
    );
    expect(press(editor, "Backspace")).toBe(true);
    expect(editor.state.doc.childCount).toBe(2);
    expect(editor.state.doc.child(0).textContent).toBe("WAI");
    expect(editor.state.doc.child(1).textContent).toBe("INARY");
    const after = editor.getJSON();
    editor.commands.undo();
    expect(editor.getJSON()).toEqual(before);
    editor.commands.redo();
    expect(editor.getJSON()).toEqual(after);
    expect(resolveInEditor(editor, new Set(["change"]), "accept")).toHaveLength(0);
    expect(editor.state.doc.textContent).toContain("INARY");
  });

  test("selecting all of a waiting deletion does not put the unselected words into it", () => {
    const editor = noteWithBlocks(
      [
        {
          type: "paragraph",
          attrs: { id: "pending", proposal: waiting("delete", "WAITING") },
          content: [text("WAITING")],
        },
        { type: "paragraph", attrs: { id: "ordinary" }, content: [text("ORDINARY")] },
      ],
      true,
    );
    const boundary = editor.state.doc.child(0).nodeSize;
    editor.view.dispatch(
      editor.state.tr.setSelection(TextSelection.create(editor.state.doc, 1, boundary + 4)),
    );
    expect(press(editor, "Backspace")).toBe(true);
    expect(editor.state.doc.textContent).toContain("INARY");
    resolveInEditor(editor, new Set(["change"]), "accept");
    expect(editor.state.doc.textContent).toContain("INARY");
  });

  test("a selection across several Blocks removes the selected Blocks and keeps both remainders", () => {
    const editor = noteWithBlocks(
      [
        {
          type: "paragraph",
          attrs: { id: "pending", proposal: waiting("delete", "WAITING") },
          content: [text("WAITING")],
        },
        {
          type: "heading",
          attrs: { id: "heading", level: 2 },
          content: [text("Selected heading")],
        },
        {
          type: "bulletList",
          attrs: { id: "list" },
          content: [
            {
              type: "listItem",
              content: [
                { type: "paragraph", attrs: { id: "list-line" }, content: [text("Selected list")] },
              ],
            },
          ],
        },
        {
          type: "table",
          attrs: { id: "table" },
          content: [
            {
              type: "tableRow",
              content: [
                {
                  type: "tableCell",
                  content: [
                    { type: "paragraph", attrs: { id: "cell" }, content: [text("Selected cell")] },
                  ],
                },
              ],
            },
          ],
        },
        {
          type: "picture",
          attrs: { id: "picture", src: "data:image/png;base64,AA==", alt: "Picture" },
        },
        { type: "paragraph", attrs: { id: "ordinary" }, content: [text("ORDINARY")] },
      ],
      true,
    );
    const before = editor.getJSON();
    let to = -1;
    editor.state.doc.descendants((node, pos) => {
      if (node.attrs.id === "ordinary") to = pos + 4;
    });
    editor.view.dispatch(
      editor.state.tr.setSelection(TextSelection.create(editor.state.doc, 4, to)),
    );
    expect(press(editor, "Backspace")).toBe(true);
    expect(editor.state.doc.childCount).toBe(2);
    expect(editor.state.doc.child(0).textContent).toBe("WAI");
    expect(editor.state.doc.child(1).textContent).toBe("INARY");
    const after = editor.getJSON();
    editor.commands.undo();
    expect(editor.getJSON()).toEqual(before);
    editor.commands.redo();
    expect(editor.getJSON()).toEqual(after);
    expect(resolveInEditor(editor, new Set(["change"]), "accept")).toHaveLength(0);
    expect(editor.state.doc.textContent).toContain("INARY");
  });

  for (const pendingFirst of [false, true])
    test(`a selection with the waiting Block ${pendingFirst ? "before" : "after"} a list keeps the unselected words`, () => {
      const pending: JSONContent = {
        type: "paragraph",
        attrs: { id: "pending", proposal: waiting("delete", "WAITING") },
        content: [text("WAITING")],
      };
      const list: JSONContent = {
        type: "bulletList",
        attrs: { id: "list" },
        content: [
          {
            type: "listItem",
            content: [
              { type: "paragraph", attrs: { id: "ordinary" }, content: [text("ORDINARY")] },
            ],
          },
        ],
      };
      const editor = noteWithBlocks(pendingFirst ? [pending, list] : [list, pending], true);
      const before = editor.getJSON();
      let from = -1;
      let to = -1;
      editor.state.doc.descendants((node, pos) => {
        if (node.attrs.id === (pendingFirst ? "pending" : "ordinary")) from = pos + 4;
        if (node.attrs.id === (pendingFirst ? "ordinary" : "pending")) to = pos + 4;
      });
      expect(from).toBeGreaterThan(0);
      expect(to).toBeGreaterThan(from);
      editor.view.dispatch(
        editor.state.tr.setSelection(TextSelection.create(editor.state.doc, from, to)),
      );
      expect(press(editor, "Backspace")).toBe(true);
      const lines: string[] = [];
      editor.state.doc.descendants((node) => {
        if (node.isTextblock) lines.push(node.textContent);
      });
      expect(lines).toEqual(pendingFirst ? ["WAI", "INARY"] : ["ORD", "TING"]);
      const after = editor.getJSON();
      editor.commands.undo();
      expect(editor.getJSON()).toEqual(before);
      editor.commands.redo();
      expect(editor.getJSON()).toEqual(after);
      expect(resolveInEditor(editor, new Set(["change"]), "accept")).toHaveLength(0);
      expect(editor.state.doc.textContent).toContain(pendingFirst ? "INARY" : "ORD");
    });

  for (const kind of ["insert", "delete"] as const)
    test(`two Blocks in the same waiting ${kind} remain waiting`, () => {
      const proposal = waiting(kind, "firstsecond");
      const editor = noteWithBlocks([
        { type: "paragraph", attrs: { id: "before", proposal }, content: [text("first")] },
        { type: "paragraph", attrs: { id: "after", proposal }, content: [text("second")] },
      ]);
      const boundary = editor.state.doc.child(0).nodeSize;
      editor.view.dispatch(
        editor.state.tr.setSelection(TextSelection.create(editor.state.doc, boundary + 1)),
      );
      expect(press(editor, "Backspace")).toBe(true);
      expect(editor.state.doc.childCount).toBe(1);
      expect(editor.state.doc.child(0).attrs.proposal).toEqual(proposal);
      expect(editor.state.doc.child(0).textContent).toBe("firstsecond");
    });

  test("two different waiting changes stay separate at the join", () => {
    const editor = noteWithBlocks([
      {
        type: "paragraph",
        attrs: { id: "before", proposal: waiting("insert", "first", "first", "first") },
        content: [{ ...text("first"), marks: [{ type: "generated" }] }],
      },
      {
        type: "paragraph",
        attrs: { id: "after", proposal: waiting("delete", "second", "second", "second") },
        content: [text("second")],
      },
    ]);
    const before = editor.getJSON();
    const boundary = editor.state.doc.child(0).nodeSize;
    editor.view.dispatch(
      editor.state.tr.setSelection(TextSelection.create(editor.state.doc, boundary + 1)),
    );
    expect(press(editor, "Backspace")).toBe(true);
    expect(editor.getJSON()).toEqual(before);
    expect(editor.state.selection.from).toBe(boundary - 1);
  });

  test("an empty paragraph still goes away at a code boundary", () => {
    const editor = noteWithBlocks([
      { type: "codeBlock", attrs: { id: "code" }, content: [text("before")] },
      { type: "paragraph", attrs: { id: "empty" } },
    ]);
    const boundary = editor.state.doc.child(0).nodeSize;
    editor.view.dispatch(
      editor.state.tr.setSelection(TextSelection.create(editor.state.doc, boundary + 1)),
    );
    expect(press(editor, "Backspace")).toBe(true);
    expect(editor.state.doc.childCount).toBe(1);
    expect(editor.state.doc.textContent).toBe("before");
  });

  test("joining an added Block does not erase another waiting change inside it", () => {
    const editor = noteWithBlocks([
      { type: "paragraph", attrs: { id: "before" }, content: [text("User words")] },
      {
        type: "paragraph",
        attrs: { id: "after", proposal: waiting("insert", "AI words", "outer", "outer-request") },
        content: [
          {
            type: "text",
            text: "AI words",
            marks: [
              { type: "generated" },
              {
                type: "proposalDelete",
                attrs: {
                  id: "inner",
                  request: "inner-request",
                  target: recordedTarget("AI words"),
                },
              },
            ],
          },
        ],
      },
    ]);
    const before = editor.getJSON();
    const boundary = editor.state.doc.child(0).nodeSize;
    editor.view.dispatch(
      editor.state.tr.setSelection(TextSelection.create(editor.state.doc, boundary + 1)),
    );
    expect(press(editor, "Backspace")).toBe(true);
    expect(editor.getJSON()).toEqual(before);
  });

  for (const kind of ["insert", "delete"] as const)
    for (const pendingFirst of [false, true])
      for (const key of ["Backspace", "Delete"] as const)
        for (const outcome of ["accept", "reject"] as const)
          test(`${outcome} after ${key} beside a waiting ${kind} keeps the User's words`, () => {
            const ordinary: JSONContent = {
              type: "paragraph",
              attrs: { id: "ordinary" },
              content: [text("User words")],
            };
            const pending: JSONContent = {
              type: "paragraph",
              attrs: { id: "pending", proposal: waiting(kind, "Waiting words") },
              content: [
                {
                  type: "text",
                  text: "Waiting words",
                  ...(kind === "insert" && { marks: [{ type: "generated" }] }),
                },
              ],
            };
            const editor = noteWithBlocks(
              pendingFirst ? [pending, ordinary] : [ordinary, pending],
              true,
            );
            const target =
              key === "Backspace"
                ? pendingFirst
                  ? "ordinary"
                  : "pending"
                : pendingFirst
                  ? "pending"
                  : "ordinary";
            let at = -1;
            editor.state.doc.descendants((node, pos) => {
              if (node.attrs.id === target)
                at = pos + 1 + (key === "Backspace" ? 0 : node.content.size);
            });
            expect(at).toBeGreaterThan(0);
            editor.view.dispatch(
              editor.state.tr.setSelection(TextSelection.create(editor.state.doc, at)),
            );
            expect(press(editor, key)).toBe(true);
            expect(resolveInEditor(editor, new Set(["change"]), outcome)).toHaveLength(1);
            expect(editor.state.doc.textContent).toContain("User words");
            const keepsWaiting = (kind === "insert") === (outcome === "accept");
            expect(editor.state.doc.textContent.includes("Waiting words")).toBe(keepsWaiting);
          });

  for (const piece of pieces)
    test(`deleting a selection across Blocks keeps unselected ${piece.type} ${piece.marks?.[0]?.type ?? ""} ${piece.marks?.[0]?.attrs?.href ?? ""}`, () => {
      const editor = note(piece);
      const before = editor.getJSON();
      const boundary = editor.state.doc.child(0).nodeSize;
      editor.view.dispatch(
        editor.state.tr.setSelection(TextSelection.create(editor.state.doc, 4, boundary + 3)),
      );
      expect(press(editor, "Backspace")).toBe(true);
      expect(editor.state.doc.childCount).toBe(2);
      expect(editor.state.doc.child(0).textContent).toBe("bef");
      expect(editor.state.doc.child(1).toJSON().content).toContainEqual(
        schema.nodeFromJSON(piece).toJSON(),
      );
      editor.commands.undo();
      expect(editor.getJSON()).toEqual(before);
    });

  test("a line break becomes a newline when the destination holds one", () => {
    const editor = note({ type: "hardBreak" });
    const before = editor.getJSON();
    const boundary = editor.state.doc.child(0).nodeSize;
    editor.view.dispatch(
      editor.state.tr.setSelection(TextSelection.create(editor.state.doc, boundary + 1)),
    );
    expect(press(editor, "Backspace")).toBe(true);
    expect(editor.state.doc.childCount).toBe(1);
    expect(editor.state.doc.child(0).textContent).toBe("beforeafter \n end");
    editor.commands.undo();
    expect(editor.getJSON()).toEqual(before);
  });

  test("a newline in code remains a line break when joining into a paragraph", () => {
    const editor = noteWithBlocks([
      { type: "paragraph", attrs: { id: "before" }, content: [text("before")] },
      { type: "codeBlock", attrs: { id: "after" }, content: [text("one\ntwo")] },
    ]);
    const before = editor.getJSON();
    const boundary = editor.state.doc.child(0).nodeSize;
    editor.view.dispatch(
      editor.state.tr.setSelection(TextSelection.create(editor.state.doc, boundary + 1)),
    );
    expect(press(editor, "Backspace")).toBe(true);
    expect(editor.state.doc.childCount).toBe(1);
    expect(editor.state.doc.child(0).toJSON().content).toContainEqual(
      schema.nodeFromJSON({ type: "hardBreak" }).toJSON(),
    );
    editor.commands.undo();
    expect(editor.getJSON()).toEqual(before);
  });

  for (const mark of ["bold", "claimCheck"])
    test(`${mark} alone does not stop a join into code`, () => {
      const editor = note({ type: "text", text: "marked", marks: [{ type: mark }] });
      const boundary = editor.state.doc.child(0).nodeSize;
      editor.view.dispatch(
        editor.state.tr.setSelection(TextSelection.create(editor.state.doc, boundary + 1)),
      );
      expect(press(editor, "Backspace")).toBe(true);
      expect(editor.state.doc.childCount).toBe(1);
      expect(editor.state.doc.textContent).toBe("beforeafter marked end");
    });

  test("a link whose words are its address can join into code", () => {
    const url = "https://example.com";
    const editor = note({
      type: "text",
      text: url,
      marks: [{ type: "link", attrs: { href: url } }],
    });
    const boundary = editor.state.doc.child(0).nodeSize;
    editor.view.dispatch(
      editor.state.tr.setSelection(TextSelection.create(editor.state.doc, boundary + 1)),
    );
    expect(press(editor, "Backspace")).toBe(true);
    expect(editor.state.doc.childCount).toBe(1);
    expect(editor.state.doc.textContent).toContain(url);
  });

  test("a generated mark that code can keep survives the join", () => {
    const generated = { type: "text", text: "AI words", marks: [{ type: "generated" }] };
    const editor = note(generated);
    const boundary = editor.state.doc.child(0).nodeSize;
    editor.view.dispatch(
      editor.state.tr.setSelection(TextSelection.create(editor.state.doc, boundary + 1)),
    );
    expect(press(editor, "Backspace")).toBe(true);
    expect(editor.state.doc.childCount).toBe(1);
    expect(editor.state.doc.child(0).toJSON().content).toContainEqual(
      schema.nodeFromJSON(generated).toJSON(),
    );
  });

  test("a Question can take a formula when its schema allows it", () => {
    const editor = note(formula, "question");
    const boundary = editor.state.doc.child(0).nodeSize;
    editor.view.dispatch(
      editor.state.tr.setSelection(TextSelection.create(editor.state.doc, boundary + 1)),
    );
    expect(press(editor, "Backspace")).toBe(true);
    expect(editor.state.doc.childCount).toBe(1);
    expect(editor.state.doc.child(0).toJSON().content).toContainEqual(
      schema.nodeFromJSON(formula).toJSON(),
    );
  });

  test("every non-isolating text Block that cannot hold a formula keeps it beside the Block", () => {
    const formulaType = schema.nodes.inlineMath;
    if (!formulaType) throw new Error("The formula type is missing.");
    const narrower = Object.values(schema.nodes).filter(
      (type) =>
        type.isTextblock && !type.spec.isolating && !type.contentMatch.matchType(formulaType),
    );
    expect(narrower.length).toBeGreaterThan(0);
    for (const destination of narrower) {
      const editor = note(formula, destination.name);
      const before = editor.getJSON();
      const boundary = editor.state.doc.child(0).nodeSize;
      editor.view.dispatch(
        editor.state.tr.setSelection(TextSelection.create(editor.state.doc, boundary + 1)),
      );
      expect(press(editor, "Backspace"), destination.name).toBe(true);
      expect(editor.getJSON(), destination.name).toEqual(before);
    }
  });

  test("every inline atom that code cannot hold stays in its paragraph", () => {
    const code = schema.nodes.codeBlock;
    if (!code) throw new Error("The code Block type is missing.");
    const atoms = Object.values(schema.nodes).filter(
      (type) =>
        type.isInline &&
        type.isAtom &&
        !type.isText &&
        type !== schema.linebreakReplacement &&
        !code.contentMatch.matchType(type),
    );
    expect(atoms.length).toBeGreaterThan(0);
    for (const type of atoms) {
      const atom = type.createAndFill();
      if (!atom) throw new Error(`Cannot create ${type.name}.`);
      const editor = note(atom.toJSON());
      const before = editor.getJSON();
      const boundary = editor.state.doc.child(0).nodeSize;
      editor.view.dispatch(
        editor.state.tr.setSelection(TextSelection.create(editor.state.doc, boundary + 1)),
      );
      expect(press(editor, "Backspace"), type.name).toBe(true);
      expect(editor.getJSON(), type.name).toEqual(before);
    }
  });

  test("every non-formatting mark that code cannot hold stays in its paragraph", () => {
    const code = schema.nodes.codeBlock;
    if (!code) throw new Error("The code Block type is missing.");
    const marks = Object.values(schema.marks).filter(
      (type) => !code.allowsMarkType(type) && !DISCARDABLE_BLOCK_MARKS.has(type.name),
    );
    expect(marks.length).toBeGreaterThan(0);
    for (const type of marks) {
      const mark = type.create();
      const editor = note({ type: "text", text: "protected", marks: [mark.toJSON()] });
      const before = editor.getJSON();
      const boundary = editor.state.doc.child(0).nodeSize;
      editor.view.dispatch(
        editor.state.tr.setSelection(TextSelection.create(editor.state.doc, boundary + 1)),
      );
      expect(press(editor, "Backspace"), type.name).toBe(true);
      expect(editor.getJSON(), type.name).toEqual(before);
    }
  });
});
