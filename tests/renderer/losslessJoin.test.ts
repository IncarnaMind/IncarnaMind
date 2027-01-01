import { getSchema, type JSONContent } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";
import { updateYFragment } from "@tiptap/y-tiptap";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import * as Y from "yjs";
import { MIND_CONTENT_FIELD } from "../../src/core/api";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import { ProposalReview, resolveInEditor } from "../../src/renderer/src/editor/proposalReview";
import { boundEditorTo } from "../helpers/editor";
import { stubEditorDom } from "../helpers/editorDom";

beforeAll(stubEditorDom);
afterAll(() => vi.unstubAllGlobals());

const schema = getSchema(noteExtensions());
const text = (value: string): JSONContent => ({ type: "text", text: value });
const formula: JSONContent = { type: "inlineMath", attrs: { latex: "a+b" } };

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
      ? [{ type: "bulletList", content: [{ type: "listItem", content: [
          { type: "paragraph", content: [text("List")] },
          ...pair,
        ] }] }]
      : [{ type: "table", content: [{ type: "tableRow", content: [
          { type: "tableCell", content: pair },
        ] }] }],
  );
}

function press(
  editor: ReturnType<typeof note>,
  key: "Backspace" | "Delete",
  modifiers: Partial<Pick<KeyboardEvent, "ctrlKey" | "altKey" | "metaKey" | "shiftKey">> = {},
) {
  const event = {
    key,
    keyCode: key === "Backspace" ? 8 : 46,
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
  const pieces: JSONContent[] = [
    formula,
    { type: "citation", attrs: { id: "citation-one", documentId: "doc", passageId: "passage" } },
    { type: "documentChip", attrs: { documentId: "doc", name: "A file" } },
    { type: "footnote", content: [text("A note")] },
    { type: "image", attrs: { src: "data:image/png;base64,AA==", alt: "Picture" } },
    ...["comment", "proposalInsert", "proposalDelete", "link"].map((type) => ({
      type: "text",
      text: "marked",
      marks: [{ type, attrs: { id: "one" } }],
    })),
  ];
  const modifiers = [{}, { ctrlKey: true }, { altKey: true }, { metaKey: true }, { shiftKey: true }];
  for (const piece of pieces)
    for (const key of ["Backspace", "Delete"] as const)
      for (const modifier of modifiers)
        test(`${key} ${JSON.stringify(modifier)} keeps ${piece.type} ${piece.marks?.[0]?.type ?? ""}`, () => {
      const editor = note(piece);
      const before = editor.getJSON();
      const boundary = editor.state.doc.child(0).nodeSize;
      const at = key === "Backspace" ? boundary + 1 : boundary - 1;
      editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, at)));
      expect(press(editor, key, modifier)).toBe(true);
      expect(editor.getJSON()).toEqual(before);
      expect(editor.state.selection.from).toBe(key === "Backspace" ? boundary - 1 : boundary + 1);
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
        editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, at)));
        expect(press(editor, key)).toBe(true);
        expect(editor.getJSON()).toEqual(before);
      });

  for (const generated of [false, true])
    test(`a waiting ${generated ? "AI-written " : ""}Block change is not discarded by a join into code`, () => {
    const editor = noteWithBlocks([
      { type: "codeBlock", attrs: { id: "before" }, content: [text("before")] },
      {
        type: "paragraph",
        attrs: { id: "after", proposal: { id: "change", request: "request", kind: "insert" } },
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
              attrs: { id: "pending", proposal: { id: "change", request: "request", kind } },
              content: [{ ...text("WAITING"), ...(kind === "insert" && { marks: [{ type: "generated" }] }) }],
            };
            const ordinary: JSONContent = neighbour === "list"
              ? { type: "bulletList", content: [{ type: "listItem", content: [
                  { type: "paragraph", attrs: { id: "ordinary" }, content: [text("ORDINARY")] },
                ] }] }
              : { type: neighbour, attrs: { id: "ordinary", ...(neighbour === "heading" && { level: 2 }) }, content: [text("ORDINARY")] };
            const editor = noteWithBlocks(pendingFirst ? [pending, ordinary] : [ordinary, pending]);
            const target = key === "Backspace"
              ? pendingFirst ? "ordinary" : "pending"
              : pendingFirst ? "pending" : "ordinary";
            let at = -1;
            editor.state.doc.descendants((node, pos) => {
              if (node.attrs.id === target)
                at = pos + 1 + (key === "Backspace" ? 0 : node.content.size);
            });
            expect(at).toBeGreaterThan(0);
            editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, at)));
            expect(press(editor, key)).toBe(true);
            const characters: { char: string; waiting: boolean }[] = [];
            editor.state.doc.descendants((node, _pos, parent) => {
              if (!node.isText || !node.text) return;
              const proposal = parent?.attrs.proposal as { id?: string; kind?: string } | null;
              const waiting = (proposal?.id === "change" && proposal.kind === kind) ||
                node.marks.some((mark) => mark.type.name === (kind === "insert" ? "proposalInsert" : "proposalDelete") && mark.attrs.id === "change");
              for (const char of node.text) characters.push({ char, waiting });
            });
            const contents = characters.map((item) => item.char).join("");
            const pendingAt = contents.indexOf("WAITING");
            const ordinaryAt = contents.indexOf("ORDINARY");
            expect(pendingAt).toBeGreaterThanOrEqual(0);
            expect(ordinaryAt).toBeGreaterThanOrEqual(0);
            expect(characters.slice(pendingAt, pendingAt + "WAITING".length).every((item) => item.waiting)).toBe(true);
            expect(characters.slice(ordinaryAt, ordinaryAt + "ORDINARY".length).every((item) => !item.waiting)).toBe(true);
          });

  for (const kind of ["insert", "delete"] as const)
    test(`two Blocks in the same waiting ${kind} remain waiting`, () => {
      const proposal = { id: "change", request: "request", kind };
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

  for (const kind of ["insert", "delete"] as const)
    for (const pendingFirst of [false, true])
      for (const key of ["Backspace", "Delete"] as const)
        for (const outcome of ["accept", "reject"] as const)
          test(`${outcome} after ${key} beside a waiting ${kind} keeps the User's words`, () => {
            const ordinary: JSONContent = {
              type: "paragraph", attrs: { id: "ordinary" }, content: [text("User words")],
            };
            const pending: JSONContent = {
              type: "paragraph",
              attrs: { id: "pending", proposal: { id: "change", request: "request", kind } },
              content: [{
                type: "text",
                text: "Waiting words",
                ...(kind === "insert" && { marks: [{ type: "generated" }] }),
              }],
            };
            const editor = noteWithBlocks(pendingFirst ? [pending, ordinary] : [ordinary, pending], true);
            const target = key === "Backspace"
              ? pendingFirst ? "ordinary" : "pending"
              : pendingFirst ? "pending" : "ordinary";
            let at = -1;
            editor.state.doc.descendants((node, pos) => {
              if (node.attrs.id === target)
                at = pos + 1 + (key === "Backspace" ? 0 : node.content.size);
            });
            expect(at).toBeGreaterThan(0);
            editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, at)));
            expect(press(editor, key)).toBe(true);
            expect(resolveInEditor(editor, new Set(["change"]), outcome)).toHaveLength(1);
            expect(editor.state.doc.textContent).toContain("User words");
            const keepsWaiting = (kind === "insert") === (outcome === "accept");
            expect(editor.state.doc.textContent.includes("Waiting words")).toBe(keepsWaiting);
          });

  for (const piece of pieces)
    test(`deleting a selection across Blocks keeps unselected ${piece.type} ${piece.marks?.[0]?.type ?? ""}`, () => {
    const editor = note(piece);
    const before = editor.getJSON();
    const boundary = editor.state.doc.child(0).nodeSize;
    editor.view.dispatch(
      editor.state.tr.setSelection(TextSelection.create(editor.state.doc, 4, boundary + 3)),
    );
    expect(press(editor, "Backspace")).toBe(true);
    expect(editor.state.doc.childCount).toBe(2);
    expect(editor.state.doc.child(0).textContent).toBe("bef");
    expect(editor.state.doc.child(1).toJSON().content).toContainEqual(schema.nodeFromJSON(piece).toJSON());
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
      (type) => type.isTextblock && !type.spec.isolating && !type.contentMatch.matchType(formulaType),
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
});
