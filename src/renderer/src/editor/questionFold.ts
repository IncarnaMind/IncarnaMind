import { type Editor, Extension } from "@tiptap/core";
import {
  type EditorState,
  Plugin,
  PluginKey,
  Selection,
  TextSelection,
  type Transaction,
} from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { ySyncPluginKey } from "@tiptap/y-tiptap";
import { ANSWER_BLOCK, BLOCK_ID_ATTRIBUTE, QUESTION_BLOCK } from "../../../core/api";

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
      const folded = questionFoldKey.getState(state);
      if (!folded || folded.size === 0) return null;
      const { doc, selection } = state;
      const foldedRanges: { pos: number; end: number }[] = [];
      doc.forEach((node, pos) => {
        if (node.type.name === ANSWER_BLOCK && folded.has(node.attrs.questionId)) {
          foldedRanges.push({ pos, end: pos + node.nodeSize });
        }
      });
      if (foldedRanges.length === 0) return null;
      const foldedAt = (at: number) => foldedRanges.find((r) => at > r.pos && at < r.end);
      const scan = (start: number, dir: -1 | 1): Selection | null => {
        let at = start;
        while (at >= 0 && at <= doc.content.size) {
          const found = Selection.findFrom(doc.resolve(at), dir, true);
          if (!found) return null;
          const inside = foldedRanges.find((r) => found.from >= r.pos && found.from <= r.end);
          if (!inside) return found;
          const next = dir === -1 ? inside.pos : inside.end;
          if (next === at) return null;
          at = next;
        }
        return null;
      };
      const nearestShown = (at: number, hit: { pos: number; end: number }): Selection | null => {
        const after = scan(hit.end, 1);
        const before = scan(hit.pos, -1);
        return after && before
          ? Math.abs(after.from - at) <= Math.abs(at - before.from)
            ? after
            : before
          : (after ?? before);
      };
      if (selection.empty) {
        const hit = foldedAt(selection.from);
        const next = hit ? nearestShown(selection.from, hit) : null;
        return next ? state.tr.setSelection(next).setMeta("addToHistory", false) : null;
      }
      const wholeHit = foldedRanges.find((r) => selection.from === r.pos && selection.to === r.end);
      if (wholeHit) {
        const next = nearestShown(selection.from, wholeHit);
        return next ? state.tr.setSelection(next).setMeta("addToHistory", false) : null;
      }
      const anchorHit = foldedAt(selection.anchor);
      const headHit = foldedAt(selection.head);
      if (!anchorHit && !headHit) return null;
      if (anchorHit && headHit && anchorHit === headHit) {
        const next = nearestShown(selection.head, headHit);
        return next ? state.tr.setSelection(next).setMeta("addToHistory", false) : null;
      }
      const nextAnchor = anchorHit
        ? (nearestShown(selection.anchor, anchorHit)?.from ?? null)
        : selection.anchor;
      const nextHead = headHit
        ? (nearestShown(selection.head, headHit)?.from ?? null)
        : selection.head;
      if (nextAnchor === null || nextHead === null) {
        const fallback = nextHead ?? nextAnchor;
        return fallback !== null
          ? state.tr
              .setSelection(Selection.near(doc.resolve(fallback)))
              .setMeta("addToHistory", false)
          : null;
      }
      return state.tr
        .setSelection(TextSelection.between(doc.resolve(nextAnchor), doc.resolve(nextHead)))
        .setMeta("addToHistory", false);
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
