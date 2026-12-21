import { Extension } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { type EditorState, Plugin, PluginKey, type Transaction } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { CITATION_NODE } from "../../../core/api";
import {
  citationFormOf,
  type NumberedCitation,
  numberedCitations,
  sideBySide,
} from "./citationNumbers";
import { claimPlaces, markKeyOf, shownClaims } from "./claimChecks";
import { chipAt, pastHiddenChips } from "./hiddenChipKeys";
import { pressCitation } from "./peek";

interface Range {
  from: number;
  to: number;
}

/**
 * Words a press opens a card for (#4155): a sentence whose check's mark is drawn, which opens that
 * check's card; or the words a run of Citations side by side follows, which open their cards.
 */
export type CitedWords = Range & ({ check: string } | { citations: readonly number[] });

/** A run of Citations side by side and the words it follows: from the run before it, or its sentence's start. */
interface CitedRun extends Range {
  /** Every Citation of the run, by position. */
  members: readonly number[];
  /** The ones whose chips show, in reading order: one for each source and place (`shownBy`). */
  citations: readonly number[];
}

const showingIndexes = new WeakMap<readonly NumberedCitation[], ReadonlyMap<number, boolean>>();

/** Whether the chip of the Citation at `pos` shows for itself, not drawn by a neighbour's. */
function showsItself(state: EditorState, pos: number): boolean {
  const numbered = numberedCitations(state);
  let shows = showingIndexes.get(numbered);
  if (!shows) {
    shows = new Map(numbered.map((each, place) => [each.pos, each.shownBy === place]));
    showingIndexes.set(numbered, shows);
  }
  return shows.get(pos) ?? true;
}

const LEADING = /[\s\p{P}]/u;

/** The runs of Citations in the text block `block`, which starts after `base`, with their words. */
function citedRuns(state: EditorState, block: ProseMirrorNode, base: number): CitedRun[] {
  const places = claimPlaces(block, 0);
  const runs: { members: number[] }[] = [];
  for (const each of places.inline) {
    if (each.node.type.name !== CITATION_NODE) continue;
    const pos = base + each.pos;
    const last = runs.at(-1);
    const before = last?.members.at(-1);
    if (last && before !== undefined && sideBySide(state.doc, before, pos)) last.members.push(pos);
    else runs.push({ members: [pos] });
  }
  const found: CitedRun[] = [];
  let after = base + 1;
  for (const { members } of runs) {
    const first = members[0] ?? after;
    const sentence = places.sentences.find(
      (each) => base + each.from <= first && first < base + each.to,
    );
    let from = Math.max(after, sentence ? base + sentence.from : after);
    let to = first;
    while (from < to && LEADING.test(state.doc.textBetween(from, from + 1))) from++;
    while (to > from && /\s/u.test(state.doc.textBetween(to - 1, to))) to--;
    after = (members.at(-1) ?? first) + 1;
    if (from >= to) continue;
    const citations = members.filter((pos) => showsItself(state, pos));
    found.push({ from, to, members, citations });
  }
  return found;
}

/**
 * The words at `pos` a press opens a card for: a check's sentence when `drawn` says its mark is on
 * the page, or else the words a run of Citations follows. Null on words that open nothing.
 */
export function wordsAt(
  state: EditorState,
  pos: number,
  drawn: (markKey: string) => boolean,
): CitedWords | null {
  const $pos = state.doc.resolve(pos);
  if (!$pos.parent.isTextblock) return null;
  for (const claim of shownClaims(state)) {
    if (claim.kind === "chart" || pos < claim.sentence.from || pos >= claim.sentence.to) continue;
    const key = markKeyOf(state, claim);
    if (drawn(key)) return { from: claim.sentence.from, to: claim.sentence.to, check: key };
  }
  const run = citedRuns(state, $pos.parent, $pos.before()).find(
    (each) => each.from <= pos && pos < each.to,
  );
  return run ? { from: run.from, to: run.to, citations: run.citations } : null;
}

/** The words the Citation at `citationPos` follows, with the others side by side with it. */
export function citedWordsOf(state: EditorState, citationPos: number): Range | null {
  const $pos = state.doc.resolve(citationPos);
  if (!$pos.parent.isTextblock) return null;
  const run = citedRuns(state, $pos.parent, $pos.before()).find((each) =>
    each.members.includes(citationPos),
  );
  return run ? { from: run.from, to: run.to } : null;
}

/** A check's mark in the margin beside the editor, when it is drawn rather than quiet. */
function drawnMark(view: EditorView, key: string): HTMLButtonElement | null {
  const layer = view.dom
    .closest(".mind-editor-frame")
    ?.querySelector("[data-testid='margin-checks']");
  for (const child of layer?.children ?? []) {
    if (child instanceof HTMLButtonElement && child.dataset.markKey === key && !child.dataset.quiet)
      return child;
  }
  return null;
}

/** Words that open something of their own when pressed: a link, a comment, a control, an atom. */
const OWN_PRESS = "a, button, [data-comment-id], .word-atom";

function pressedWords(view: EditorView, event: MouseEvent): CitedWords | null {
  const { target } = event;
  if (!(target instanceof Element) || !view.dom.contains(target) || target.closest(OWN_PRESS))
    return null;
  // A read-only Note's root is not editable either; only what is set apart inside it opens nothing.
  const editing = target.closest("[contenteditable]");
  if (editing !== view.dom && editing?.getAttribute("contenteditable") === "false") return null;
  const at = view.posAtCoords({ left: event.clientX, top: event.clientY });
  if (!at) return null;
  const drawn = (key: string) => drawnMark(view, key) !== null;
  for (const pos of [at.pos, at.pos - 1]) {
    if (pos < 0 || pos > view.state.doc.content.size) continue;
    const words = wordsAt(view.state, pos, drawn);
    if (words && under(view, words, event.clientX, event.clientY)) return words;
  }
  return null;
}

export function drawnRange(view: EditorView, { from, to }: Range): globalThis.Range {
  const start = view.domAtPos(from);
  const end = view.domAtPos(to);
  const range = view.dom.ownerDocument.createRange();
  range.setStart(start.node, start.offset);
  range.setEnd(end.node, end.offset);
  return range;
}

/** Whether the point is on the words as drawn: beside a line's end is not on them. */
function under(view: EditorView, words: Range, x: number, y: number): boolean {
  for (const rect of drawnRange(view, words).getClientRects()) {
    if (x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom) return true;
  }
  return false;
}

/** Opens what the words open: their check's card, as its mark opens it, or their Citations' cards. */
function open(view: EditorView, words: CitedWords) {
  if ("check" in words) {
    // A pointer's click on the mark: the card opens and the focus stays in the Note.
    drawnMark(view, words.check)?.dispatchEvent(
      new MouseEvent("click", { bubbles: true, detail: 1 }),
    );
    return;
  }
  const chips = words.citations.map((pos) => chipAt(view, pos)).filter((chip) => chip !== null);
  openRun(chips, 0);
}

function openRun(chips: readonly HTMLElement[], at: number, came?: -1 | 1) {
  const chip = chips[at];
  if (!chip) return;
  const run =
    chips.length < 2
      ? null
      : {
          at: at + 1,
          total: chips.length,
          came,
          go(step: -1 | 1) {
            pressCitation(chip, null);
            openRun(chips, at + step, step);
          },
        };
  pressCitation(chip, { run });
}

const citedWordsKey = new PluginKey<boolean>("citedWords");

/**
 * Whether the editor opens a card from pressed words, which lets a Citation's number hide: only in
 * the Numbered style, whose chips are the numbers. Other styles' Citations show their own text.
 */
export const pressesWords = (state: EditorState): boolean =>
  citedWordsKey.getState(state) === true && citationFormOf(state) === "numbered";

const POINTED = "cited-words";
const FOCUSED = "cited-words-focus";
const drawnBy = new Map<string, EditorView>();

// The underlines are drawn over the page, not into the Note: an edit to the Note arriving between a
// press and the browser's report of the caret it placed would put the old caret back.
function underline(view: EditorView, name: string, words: Range | null) {
  if (!words && drawnBy.get(name) !== view) return;
  const highlights = globalThis.CSS?.highlights;
  if (!highlights) return;
  if (words && !view.isDestroyed) {
    highlights.set(name, new Highlight(drawnRange(view, words)));
    drawnBy.set(name, view);
  } else if (drawnBy.get(name) === view) {
    highlights.delete(name);
    drawnBy.delete(name);
  }
}

/** The Citation whose hidden chip has the focus, read from the page as it is now. */
function focusedHiddenCitation(view: EditorView): number | null {
  const active = view.dom.ownerDocument.activeElement;
  if (
    !(active instanceof HTMLElement) ||
    !view.dom.contains(active) ||
    !active.classList.contains("citation-marker--hidden")
  )
    return null;
  const pos = view.posAtDOM(active, 0);
  return (
    [pos, pos - 1].find((at) => view.state.doc.nodeAt(at)?.type.name === CITATION_NODE) ?? null
  );
}

/** Where the focused hidden Citation is in each version of the Note, and versions it was deleted from. */
const focusedIn = new WeakMap<ProseMirrorNode, number>();
const focusLost = new WeakSet<ProseMirrorNode>();

function followFocused(trs: readonly Transaction[], before: EditorState, after: EditorState) {
  let at = focusedIn.get(before.doc);
  if (at === undefined || before.doc === after.doc) return null;
  for (const tr of trs) {
    const mapped = tr.mapping.mapResult(at, 1);
    if (mapped.deleted) {
      focusLost.add(after.doc);
      return null;
    }
    at = mapped.pos;
  }
  focusedIn.set(after.doc, at);
  return null;
}

/**
 * Underlines, in accent, the words of the hidden Citation whose chip has the focus, and nothing once
 * no hidden chip has it: when the focus leaves, the chip shows its number or the Citation is gone.
 */
export function underlineFocused(view: EditorView) {
  if (view.isDestroyed) return;
  const { doc } = view.state;
  // A deleted Citation's chip can be redrawn as its neighbour's, keeping the focus: it goes to the Note.
  if (focusLost.delete(doc) && focusedHiddenCitation(view) !== null) view.focus();
  const at = focusedHiddenCitation(view);
  if (at === null) focusedIn.delete(doc);
  else focusedIn.set(doc, at);
  underline(view, FOCUSED, at === null ? null : citedWordsOf(view.state, at));
}

/** The plugin of `CitedWords`; a press acts only while `numbersShown` says the numbers are hidden. */
export function citedWordsPlugin(numbersShown: () => boolean): Plugin {
  const pressing = (state: EditorState) => !numbersShown() && pressesWords(state);
  return new Plugin({
    key: citedWordsKey,
    state: { init: () => true, apply: (_tr, value) => value },
    appendTransaction: followFocused,
    props: {
      // The caret goes where the press was, as in any text; the card opens beside it.
      handleClick(view, _pos, event) {
        if (
          !pressing(view.state) ||
          event.button !== 0 ||
          event.shiftKey ||
          event.metaKey ||
          event.ctrlKey ||
          event.altKey
        )
          return false;
        const words = pressedWords(view, event);
        if (words) open(view, words);
        return false;
      },
    },
    view(view) {
      let frame = 0;
      let last: MouseEvent | null = null;
      const point = () => {
        frame = 0;
        // A held button is selecting, not pointing.
        const words =
          last && last.buttons === 0 && pressing(view.state) ? pressedWords(view, last) : null;
        underline(view, POINTED, words);
      };
      const move = (event: MouseEvent) => {
        last = event;
        if (!frame) frame = requestAnimationFrame(point);
      };
      const stop = () => {
        last = null;
        cancelAnimationFrame(frame);
        frame = 0;
        underline(view, POINTED, null);
      };
      view.dom.addEventListener("mousemove", move);
      view.dom.addEventListener("mouseleave", stop);
      return {
        update(view, before) {
          // Typing takes the pointer's underline away until the pointer moves again.
          if (view.state.doc !== before.doc || !pressing(view.state)) stop();
          underlineFocused(view);
        },
        destroy() {
          view.dom.removeEventListener("mousemove", move);
          view.dom.removeEventListener("mouseleave", stop);
          stop();
          underline(view, FOCUSED, null);
        },
      };
    },
  });
}

/**
 * A Note's cited words open their Citations' cards when pressed, and a checked sentence its check's
 * card, so a Citation's number can hide (#4155). Ahead of `CitationNumbers`, whose keys act on chips.
 */
export const CitedWords = Extension.create<{ numbersShown: () => boolean }>({
  name: "citedWords",
  priority: 1001,

  addOptions() {
    return { numbersShown: () => false };
  },

  addKeyboardShortcuts() {
    const pass =
      (step: -1 | 1, widen = false) =>
      () => {
        const past = pastHiddenChips(this.editor.view, step, widen);
        if (past) this.editor.view.dispatch(past);
        return false;
      };
    return {
      ArrowLeft: pass(-1),
      ArrowRight: pass(1),
      "Shift-ArrowLeft": pass(-1, true),
      "Shift-ArrowRight": pass(1, true),
      Backspace: pass(-1),
      Delete: pass(1),
    };
  },

  addProseMirrorPlugins() {
    return [citedWordsPlugin(this.options.numbersShown)];
  },
});
