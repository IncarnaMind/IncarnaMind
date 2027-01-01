import { type Editor, Extension } from "@tiptap/core";
import { type EditorState, Plugin, PluginKey, TextSelection } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { type FindMatch, type FindOptions, findMatches, footnoteAt } from "./findInMindMatch";
import { pendingDeleteRanges, replaceMatches } from "./findInMindReplace";
import { focusNow, openFootnote } from "./footnoteSchema";
import { myNotesHidden, myNotesToggled } from "./myNotes";
import { openTabAt } from "./noteTabs";
import { proposalReviewKey } from "./proposalReview";
import { hiddenProposalRanges, proposalRewritesKey } from "./proposalRewrites";
import { keepMenuClosed } from "./selectionDismissal";

export { type FindMatch, type FindOptions, findMatches, replaceMatches };

const hiddenForFind = (state: EditorState, skipDeletes = false) => [
  ...myNotesHidden(state),
  ...hiddenProposalRanges(state),
  ...(skipDeletes ? pendingDeleteRanges(state.doc) : []),
];

export interface FindState {
  query: string;
  options: FindOptions;
  matches: readonly FindMatch[];
  /** The match the next and previous steps start from; -1 with none. */
  current: number;
  /** A single jump-to match marked from ⌘K until the User edits or moves away (#5248). */
  marked?: FindMatch | null;
}

const KEY = new PluginKey<FindState>("findInMind");

/** How many matches are drawn at once; the count still names every one. */
const MOST_DECORATED = 400;

/** Replaces every match of `query`, in one step: Word's Replace all. Returns how many. */
export function replaceAllInMind(
  editor: Editor,
  query: string,
  replacement: string,
  options: FindOptions,
): number {
  const matches = findMatches(
    editor.state.doc,
    query,
    { ...options, exact: true, skipDeletes: true },
    hiddenForFind(editor.state, true),
  );
  return replaceMatches(editor, matches, replacement);
}

/**
 * Replaces the match the bar is on, then goes on to the next one, as Word
 * does. Null when there is no match to replace.
 */
export function replaceCurrentInMind(
  editor: Editor,
  query: string,
  replacement: string,
  options: FindOptions,
): number | null {
  const state = findStateOf(editor);
  const match = state.matches[state.current];
  if (!match) return null;
  const replaced = replaceMatches(editor, [match], replacement);
  if (replaced === 0) return null;
  // The match after what was written, never the new words themselves, and the first again at the end.
  const matches = findMatches(
    editor.state.doc,
    query,
    { ...options, exact: true, skipDeletes: true },
    hiddenForFind(editor.state, true),
  );
  const next = matches.findIndex((each) => each.from >= match.from + replacement.length);
  editor.view.dispatch(editor.state.tr.setMeta(KEY, { at: next === -1 ? 0 : next }));
  scrollToCurrent(editor);
  return replaced;
}

/**
 * The match that stays current when the text changes: the one that still
 * starts where the current did, else the one at the same place in the order,
 * so a streamed Answer, which replaces its block as it grows, doesn't move it.
 */
function stayAt(matches: readonly FindMatch[], from: number, index: number): number {
  if (matches.length === 0) return -1;
  const same = matches.findIndex((match) => match.from === from);
  return same !== -1 ? same : Math.min(Math.max(index, 0), matches.length - 1);
}

type FindMeta =
  | { query: string; options?: FindOptions }
  | { step: 1 | -1 }
  | { at: number }
  | { mark: FindMatch }
  | { clear: true };

/** Meta key for marking a single matched stretch on a transaction without opening Find. */
export const markFoundMeta = (match: FindMatch): [PluginKey<FindState>, FindMeta] => [
  KEY,
  { mark: match },
];

/**
 * Find in the Mind (#115): the matches of a query are marked in the text, one
 * of them as the current. The text is searched again as it changes, so an
 * Answer that is still being written is searched as it grows, and the current
 * match stays where it was.
 */
export const FindInMind = Extension.create({
  name: "findInMind",
  // After ProposalRewrites (priority 90) so hiddenProposalRanges is updated before Find reads it.
  priority: 80,

  addProseMirrorPlugins() {
    return [
      new Plugin<FindState>({
        key: KEY,
        state: {
          init: () => ({ query: "", options: {}, matches: [], current: -1, marked: null }),
          apply(tr, state, _old, editorState) {
            const meta = tr.getMeta(KEY) as FindMeta | undefined;
            if (meta && "clear" in meta) {
              return { query: "", options: {}, matches: [], current: -1, marked: null };
            }
            if (meta && "mark" in meta) {
              return { ...state, marked: meta.mark };
            }
            if (meta && "query" in meta) {
              const options = meta.options ?? state.options;
              const matches = findMatches(
                tr.doc,
                meta.query,
                options,
                hiddenForFind(editorState, options.skipDeletes),
              );
              return {
                query: meta.query,
                options,
                matches,
                current: matches.length > 0 ? 0 : -1,
                marked: null,
              };
            }
            if (meta && "step" in meta) {
              const count = state.matches.length;
              if (count === 0) return state;
              return {
                ...state,
                current: (state.current + meta.step + count) % count,
                marked: null,
              };
            }
            if (meta && "at" in meta) {
              if (state.matches.length === 0) return state;
              const at = Math.min(Math.max(meta.at, 0), state.matches.length - 1);
              return { ...state, current: at, marked: null };
            }
            const clearMark =
              state.marked !== null &&
              state.marked !== undefined &&
              (tr.docChanged ||
                (tr.selectionSet &&
                  (tr.selection.from < state.marked.from || tr.selection.to > state.marked.to)));
            const nextMarked = clearMark ? null : (state.marked ?? null);
            const rewritesChanged =
              tr.getMeta(proposalRewritesKey) !== undefined ||
              tr.getMeta(proposalReviewKey) !== undefined;
            if ((!tr.docChanged && !myNotesToggled(tr) && !rewritesChanged) || state.query === "") {
              return clearMark ? { ...state, marked: null } : state;
            }
            const kept = state.matches[state.current];
            const matches = findMatches(
              tr.doc,
              state.query,
              state.options,
              hiddenForFind(editorState, state.options.skipDeletes),
            );
            const from = kept ? tr.mapping.map(kept.from) : -1;
            return {
              query: state.query,
              options: state.options,
              matches,
              current: stayAt(matches, from, state.current),
              marked: nextMarked,
            };
          },
        },
        props: {
          decorations(editorState) {
            const state = KEY.getState(editorState);
            if (!state) return DecorationSet.empty;
            const decorations: Decoration[] = [];
            if (state.matches.length > 0) {
              // Replace all can leave 10,000 matches: draw a bounded stretch of them, and the current
              // one wherever it is, so the editor stays responsive; the count still names them all.
              const shown: { match: (typeof state.matches)[number]; index: number }[] = [];
              for (let index = 0; index < state.matches.length && index < MOST_DECORATED; index++) {
                const match = state.matches[index];
                if (match) shown.push({ match, index });
              }
              if (state.current >= MOST_DECORATED) {
                const match = state.matches[state.current];
                if (match) shown.push({ match, index: state.current });
              }
              for (const { match, index } of shown) {
                const className =
                  index === state.current ? "find-match find-match--current" : "find-match";
                const fn = footnoteAt(editorState.doc, match.from);
                if (fn) {
                  decorations.push(
                    Decoration.node(fn.pos, fn.pos + fn.node.nodeSize, { class: className }),
                  );
                } else {
                  for (const part of match.parts) {
                    decorations.push(Decoration.inline(part.from, part.to, { class: className }));
                  }
                }
              }
            }
            if (state.marked) {
              const size = editorState.doc.content.size;
              for (const part of state.marked.parts) {
                if (part.from >= 0 && part.to <= size && part.to > part.from) {
                  decorations.push(
                    Decoration.inline(part.from, part.to, {
                      class: "find-match find-match--current",
                    }),
                  );
                }
              }
            }
            return decorations.length > 0
              ? DecorationSet.create(editorState.doc, decorations)
              : DecorationSet.empty;
          },
        },
      }),
    ];
  },
});

export const findStateOf = (editor: Editor): FindState =>
  KEY.getState(editor.state) ?? { query: "", options: {}, matches: [], current: -1 };

export function setFindQuery(editor: Editor, query: string, options?: FindOptions): void {
  editor.view.dispatch(editor.state.tr.setMeta(KEY, { query, options }));
  scrollToCurrent(editor);
}

/** Moves to the next match (1) or the previous (-1), round the ends, and shows it. */
export function stepFind(editor: Editor, step: 1 | -1): void {
  editor.view.dispatch(editor.state.tr.setMeta(KEY, { step }));
  scrollToCurrent(editor);
}

/** Clears the marks; with `select`, the cursor goes to the current match, if any, and the editor takes the focus, as the find bar closes. */
export function clearFind(editor: Editor, select = false): void {
  const state = findStateOf(editor);
  const match = state.matches[state.current];
  const tr = editor.state.tr.setMeta(KEY, { clear: true });
  const fn = select && match ? footnoteAt(tr.doc, match.from) : null;
  if (select && match && !fn) tr.setSelection(TextSelection.create(tr.doc, match.from, match.to));
  if (select && !fn) tr.scrollIntoView();
  editor.view.dispatch(tr);
  if (fn?.id) openFootnote(editor, fn.id);
  else if (select) focusNow(editor);
}

/**
 * Closes find: its marks go, the cursor selects the current match, and the selection menu stays
 * closed over it, since the User didn't select those words (#1355).
 */
export function closeFind(editor: Editor): void {
  const { matches, current } = findStateOf(editor);
  const match = matches[current];
  if (match) keepMenuClosed(editor, match.from, match.to);
  clearFind(editor, true);
}

/** Shows the current match: in its tab (#3414), which opens first, scrolled into view. */
function scrollToCurrent(editor: Editor): void {
  const state = findStateOf(editor);
  const match = state.matches[state.current];
  if (!match) return;
  const fn = footnoteAt(editor.state.doc, match.from);
  const targetPos = fn ? fn.pos : match.from;
  openTabAt(editor, targetPos);
  try {
    const { node } = editor.view.domAtPos(targetPos);
    const element = node instanceof Element ? node : node.parentElement;
    element?.scrollIntoView({ block: "center", behavior: "instant" });
  } catch {
    // A headless editor has no page.
  }
}
