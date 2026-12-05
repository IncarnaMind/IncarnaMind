import { Extension } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { type EditorState, Plugin, PluginKey, TextSelection } from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import { CITATION_NODE } from "../../../core/api";
import { type NumberedCitation, numberedCitations, sideBySide } from "./citationNumbers";
import { claimPlaces, markKeyOf, shownClaims } from "./claimChecks";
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

/** The chip of the Citation at `pos`, as its node view draws it. */
function chipAt(view: EditorView, pos: number): HTMLElement | null {
  const dom = view.nodeDOM(pos);
  return dom instanceof HTMLElement
    ? dom.querySelector<HTMLElement>("[data-testid='citation-chip']")
    : null;
}

/** Words that open something of their own when pressed: a link, a comment, a control, an atom. */
const OWN_PRESS = "a, button, [data-comment-id], .word-atom";

function pressedWords(view: EditorView, event: MouseEvent): CitedWords | null {
  const { target } = event;
  if (!(target instanceof Element) || !view.dom.contains(target) || target.closest(OWN_PRESS))
    return null;
  if (target.closest("[contenteditable]")?.getAttribute("contenteditable") === "false") return null;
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

/** Whether the point is on the words as drawn: beside a line's end is not on them. */
function under(view: EditorView, { from, to }: Range, x: number, y: number): boolean {
  const start = view.domAtPos(from);
  const end = view.domAtPos(to);
  const range = document.createRange();
  range.setStart(start.node, start.offset);
  range.setEnd(end.node, end.offset);
  for (const rect of range.getClientRects()) {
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

interface Underlined {
  pointed: Range | null;
  focused: Range | null;
  decorations: DecorationSet;
}

const citedWordsKey = new PluginKey<Underlined>("citedWords");

/** Whether the editor opens a card from pressed words, which lets a Citation's number hide. */
export const pressesWords = (state: EditorState): boolean =>
  citedWordsKey.getState(state) !== undefined;

const sameRange = (a: Range | null, b: Range | null) =>
  a === b || (a !== null && b !== null && a.from === b.from && a.to === b.to);

function underline(view: EditorView, which: "pointed" | "focused", range: Range | null) {
  const now = citedWordsKey.getState(view.state);
  if (!now || view.isDestroyed || sameRange(now[which], range)) return;
  view.dispatch(view.state.tr.setMeta(citedWordsKey, { [which]: range }));
}

/** Underlines, in accent, the words of the hidden Citation at `citationPos` while it has the focus. */
export function showWordsOf(view: EditorView, citationPos: number | null) {
  underline(view, "focused", citationPos === null ? null : citedWordsOf(view.state, citationPos));
}

/**
 * Hides the zero-width chips a key would otherwise step onto one at a time or remove unseen: the
 * caret goes past them, and the key acts on what is beyond. Null where no hidden chip is next.
 */
function pastHiddenChips(view: EditorView, step: -1 | 1, widen: boolean) {
  const { selection, doc } = view.state;
  if (!selection.empty && !widen) return null;
  let at = selection.head;
  let hidden = false;
  for (;;) {
    const $at = doc.resolve(at);
    const node = step < 0 ? $at.nodeBefore : $at.nodeAfter;
    if (node?.type.name !== CITATION_NODE) break;
    const chip = chipAt(view, step < 0 ? at - node.nodeSize : at);
    if (chip?.classList.contains("citation-marker--hidden")) hidden = true;
    else if (!chip?.classList.contains("citation-marker--joined")) break;
    at += step * node.nodeSize;
  }
  if (!hidden) return null;
  return view.state.tr.setSelection(TextSelection.create(doc, widen ? selection.anchor : at, at));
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
    // With numbers shown, the chips open the cards and a press in the words only places the caret.
    const { numbersShown } = this.options;
    return [
      new Plugin<Underlined>({
        key: citedWordsKey,
        state: {
          init: () => ({ pointed: null, focused: null, decorations: DecorationSet.empty }),
          apply(tr, value) {
            const asked = tr.getMeta(citedWordsKey) as Partial<Underlined> | undefined;
            if (!asked && !tr.docChanged) return value;
            const mapped = (range: Range | null) =>
              range && { from: tr.mapping.map(range.from), to: tr.mapping.map(range.to) };
            // Typing takes the pointer's underline away until the pointer moves again.
            const pointed =
              asked && "pointed" in asked
                ? (asked.pointed ?? null)
                : tr.docChanged
                  ? null
                  : value.pointed;
            const focused =
              asked && "focused" in asked ? (asked.focused ?? null) : mapped(value.focused);
            const shown = [
              pointed && Decoration.inline(pointed.from, pointed.to, { class: "cited-words" }),
              focused &&
                Decoration.inline(focused.from, focused.to, {
                  class: "cited-words cited-words--focus",
                }),
            ].filter((each) => each !== null);
            return { pointed, focused, decorations: DecorationSet.create(tr.doc, shown) };
          },
        },
        props: {
          decorations: (state) => citedWordsKey.getState(state)?.decorations,
          // The caret goes where the press was, as in any text; the card opens beside it.
          handleClick(view, _pos, event) {
            if (
              numbersShown() ||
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
              last && last.buttons === 0 && !numbersShown() ? pressedWords(view, last) : null;
            underline(view, "pointed", words && { from: words.from, to: words.to });
          };
          const move = (event: MouseEvent) => {
            last = event;
            if (!frame) frame = requestAnimationFrame(point);
          };
          const leave = () => {
            last = null;
            cancelAnimationFrame(frame);
            frame = 0;
            underline(view, "pointed", null);
          };
          view.dom.addEventListener("mousemove", move);
          view.dom.addEventListener("mouseleave", leave);
          return {
            destroy() {
              cancelAnimationFrame(frame);
              view.dom.removeEventListener("mousemove", move);
              view.dom.removeEventListener("mouseleave", leave);
            },
          };
        },
      }),
    ];
  },
});
