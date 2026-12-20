import { getSchema, type JSONContent } from "@tiptap/core";
import { EditorState } from "@tiptap/pm/state";
import type { DecorationSet } from "@tiptap/pm/view";
import { describe, expect, test } from "vitest";
import { ANSWER_BLOCK, QUESTION_BLOCK } from "../../src/core";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import { foldToggled, questionFoldPlugin } from "../../src/renderer/src/editor/questionFold";

const schema = getSchema(noteExtensions());

const paragraph = (text: string): JSONContent => ({
  type: "paragraph",
  content: text ? [{ type: "text", text }] : [],
});

/** A Mind with one Question, its Answer and a Note, and the fold plugin of Mind `mindId`. */
function stateOf(mindId: string): EditorState {
  const doc = schema.nodeFromJSON({
    type: "doc",
    content: [
      { type: QUESTION_BLOCK, attrs: { id: "q1" }, content: [{ type: "text", text: "Why?" }] },
      { type: ANSWER_BLOCK, attrs: { id: "a1", questionId: "q1" }, content: [paragraph("So.")] },
      paragraph("Notes"),
    ],
  });
  return EditorState.create({ doc, plugins: [questionFoldPlugin(mindId)] });
}

/** The Blocks the fold decorations mark, by type, with how. */
function folded(state: EditorState): string[] {
  const [plugin] = state.plugins;
  const set = plugin?.props.decorations?.call(plugin, state) as DecorationSet | null | undefined;
  return (set?.find() ?? []).map((decoration) => {
    const node = state.doc.nodeAt(decoration.from);
    return `${node?.type.name}: ${(decoration.spec as { folded?: unknown }).folded !== undefined ? "folded" : "hidden"}`;
  });
}

const toggled = (state: EditorState, questionId: string) =>
  state.apply(foldToggled(state.tr, questionId));

describe("folding a Question", () => {
  test("hides its Answer, marks the Question as folded, stores nothing, and shows it again", () => {
    const state = stateOf("mind-1");
    expect(folded(state)).toEqual([]);
    const shut = toggled(state, "q1");
    expect(folded(shut)).toEqual(["question: folded", "answer: hidden"]);
    // How it looks, not what the Mind holds.
    expect(shut.doc.eq(state.doc)).toBe(true);
    expect(folded(toggled(shut, "q1"))).toEqual([]);
  });

  test("stays folded when the Mind is opened again in this window, and only in its own Mind", () => {
    toggled(stateOf("mind-2"), "q1");
    expect(folded(stateOf("mind-2"))).toHaveLength(2);
    expect(folded(stateOf("mind-3"))).toEqual([]);
  });
});
