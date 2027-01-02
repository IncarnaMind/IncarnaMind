import { type Editor, Extension } from "@tiptap/core";
import { type EditorState, Plugin, PluginKey, type Transaction } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { ySyncPluginKey } from "@tiptap/y-tiptap";
import { ANSWER_BLOCK, BLOCK_ID_ATTRIBUTE, QUESTION_BLOCK } from "../../../core/api";
import { proposalRewritesKey } from "./changeOriginals";
import { clampUndoRedoSelection, type FoldedRange } from "./shownCaretClamp";

type Folded = ReadonlySet<string>;

const questionFoldKey = new PluginKey<Folded>("questionFold");

/**
 * The Questions folded in each Mind (by Mind id): how it looks in this window,
 * not part of the Mind. Kept while the window is open, so switching tabs back
 * finds them as they were.
 */
const foldedByMind = new Map<string, Folded>();

/**
 * Folding a Question hides its Answer (DESIGN.md, Question). The Question gets
 * `data-folded` (see `isQuestionFolded`), its
 * Answer the class `answer-folded`; nothing is stored in the Mind.
 */
export function questionFoldPlugin(mindId: string): Plugin<Folded> {
  return new Plugin<Folded>({
    key: questionFoldKey,
    state: {
      init: () => foldedByMind.get(mindId) ?? new Set(),
      apply(tr, folded) {
        const toggled: unknown = tr.getMeta(questionFoldKey);
        if (typeof toggled !== "string") return folded;
        const next = new Set(folded);
        if (next.has(toggled)) next.delete(toggled);
        else next.add(toggled);
        foldedByMind.set(mindId, next);
        return next;
      },
    },
    appendTransaction(trs, _before, state) {
      if (!trs.some((tr) => tr.getMeta(ySyncPluginKey)?.isUndoRedoOperation === true)) return null;
      const foldedRanges = foldedAnswerRanges(state);
      if (foldedRanges.length === 0) return null;
      const hidden = proposalRewritesKey.getState(state)?.hidden ?? [];
      return clampUndoRedoSelection(state, hidden, foldedRanges);
    },
    props: {
      decorations(state) {
        const folded = questionFoldKey.getState(state);
        // Nothing folded, as almost always: no work at all while typing.
        if (!folded || folded.size === 0) return null;
        const decorations: Decoration[] = [];
        state.doc.forEach((node, pos) => {
          const end = pos + node.nodeSize;
          if (node.type.name === QUESTION_BLOCK && folded.has(node.attrs[BLOCK_ID_ATTRIBUTE])) {
            decorations.push(Decoration.node(pos, end, { "data-folded": "true" }, { folded }));
          } else if (node.type.name === ANSWER_BLOCK && folded.has(node.attrs.questionId)) {
            decorations.push(
              Decoration.node(pos, end, { class: "answer-folded" }, { hidden: true }),
            );
          }
        });
        return DecorationSet.create(state.doc, decorations);
      },
    },
  });
}

export interface QuestionFoldOptions {
  mindId: string;
}

/** Folding Questions in the Mind's editor: a Question's fold chevron toggles it (`toggleFold`). */
export const QuestionFold = Extension.create<QuestionFoldOptions>({
  name: "questionFold",

  addOptions() {
    return { mindId: "" };
  },

  addProseMirrorPlugins() {
    return [questionFoldPlugin(this.options.mindId)];
  },
});

/** Marks a transaction as folding the Question's Answer away, or showing it again. */
export const foldToggled = (tr: Transaction, questionId: string): Transaction =>
  tr.setMeta(questionFoldKey, questionId);

/** Folds the Question's Answer away, or shows it again. */
export function toggleFold(editor: Editor, questionId: string): void {
  editor.commands.command(({ tr }) => {
    foldToggled(tr, questionId);
    return true;
  });
}

/**
 * Whether the Question is folded. Read from the plugin's state, not from the
 * decorations its node view is given: those don't reach the component again
 * once the last fold is undone, which left the chevron saying "folded".
 */
export const isQuestionFolded = (state: EditorState, questionId: string): boolean =>
  questionFoldKey.getState(state)?.has(questionId) ?? false;

/** Top-level ranges of Answers currently hidden by a folded Question in `state`. */
export function foldedAnswerRanges(state: EditorState): readonly FoldedRange[] {
  const folded = questionFoldKey.getState(state);
  if (!folded || folded.size === 0) return [];
  const ranges: FoldedRange[] = [];
  state.doc.forEach((node, pos) => {
    if (node.type.name === ANSWER_BLOCK && folded.has(node.attrs.questionId)) {
      ranges.push({ pos, end: pos + node.nodeSize });
    }
  });
  return ranges;
}
