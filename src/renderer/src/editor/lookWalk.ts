import type { Editor } from "@tiptap/core";
import { type EditorState, NodeSelection, type Selection, TextSelection } from "@tiptap/pm/state";
import { useRef } from "react";
import { setCheckCardOpen, setClaimFocus, setOpenClaim, useChecks } from "../checks";
import { openFigureSchedule } from "../figures";
import { useAppStore } from "../store";
import { roomBeside, textUnder } from "./checkCardHold";
import { markKeyOf, type ShownClaim, shownClaims } from "./claimChecks";
import { undoStackOf } from "./editorUndo";
import type { PlacesBeside } from "./fileCardContext";
import { footnoteMarkerAt } from "./marginMarks";
import { looksOf, useLooks } from "./noteLooks";
import { setWalking, useWalking, type WalkFocus, walkingAt } from "./walking";

/** A Note shown in a tab, whose places needing a look one goes through (#5040). */
export interface NoteShown {
  editor: Editor;
  mindId: string;
  place: string;
}

// Closing the card by hand, or opening another one, ends it.
useChecks.subscribe(({ openClaim }) => {
  for (const [place, { markKey }] of Object.entries(useWalking.getState().at))
    if (openClaim[place] !== markKey) setWalking(place, null);
});

/** How far down its room a sentence goes whose card opens under it: the card needs the rest (#5040). */
const ABOVE_ITS_CARD = 0.25;

/**
 * Puts the selection at a place and scrolls it to the middle of the room there is, or `share` of
 * the way down it: by its own position, not its paragraph's, which can be taller than the page, and
 * clear of the fade and the badge at the page's foot.
 */
export function scrollToPlace(
  editor: Editor,
  selection: Selection,
  at: number,
  card: Element | null = null,
  share = 0.5,
): void {
  editor.view.dispatch(editor.state.tr.setSelection(selection));
  editor.view.focus();
  const scroller = editor.view.dom.closest(".mind-scroller");
  if (!scroller) return;
  const caret = editor.view.coordsAtPos(at);
  const { top, bottom } = roomBeside(
    scroller.getBoundingClientRect(),
    card?.getBoundingClientRect() ?? null,
    editor.view.dom.getBoundingClientRect(),
  );
  scroller.scrollTop += (caret.top + caret.bottom) / 2 - (top + (bottom - top) * share);
}

const claimOver = (state: EditorState, at: number): ShownClaim | undefined =>
  shownClaims(state).findLast((each) => each.sentence.from <= at && at < each.sentence.to);

/**
 * Goes to the sentence at `pos` and opens its card. `walk`: it is one of the places being gone
 * through, and what takes the focus there. `card`: the check card one comes from.
 */
export function goToSentence(
  { editor, mindId, place }: NoteShown,
  pos: number,
  { walk, card = null }: { walk?: WalkFocus; card?: Element | null } = {},
): void {
  const { doc } = editor.state;
  const at = Math.min(pos, doc.content.size);
  const claim = claimOver(editor.state, at);
  const marker = footnoteMarkerAt(editor, at);
  const selection = marker
    ? NodeSelection.create(doc, marker.at)
    : TextSelection.near(doc.resolve(at));
  // The sentence's own card takes the check card's place.
  if (claim && claim.kind !== "chart")
    scrollToPlace(editor, selection, marker?.at ?? at, null, ABOVE_ITS_CARD);
  else scrollToPlace(editor, selection, marker?.at ?? at, card);
  if (!claim) {
    // A table's figures have no card of their own: the walk goes on from the caret there.
    if (walk) {
      setWalking(place, null);
      setOpenClaim(place, null);
    }
    // In the Note's first lines, or a pane the card nearly fills, no scroll clears the sentence:
    // the card makes way, and the caret stays at the sentence, where the walk goes on (#3677).
    if (card && textUnder(editor.view.domAtPos(at).node, card.getBoundingClientRect()))
      setCheckCardOpen(place, false);
    return;
  }
  setCheckCardOpen(place, false);
  if (claim.kind === "chart") {
    void openFigureSchedule(mindId).catch(useAppStore.getState().reportError);
    return;
  }
  const markKey = markKeyOf(editor.state, claim);
  setWalking(place, walk ? { markKey, focus: walk } : null);
  setOpenClaim(place, markKey);
  if (walk === "card" || walk === "next") setClaimFocus(place, markKey);
}

const indexOfClaim = (state: EditorState, places: readonly number[], claim: ShownClaim): number => {
  const key = markKeyOf(state, claim);
  return places.findIndex((at) => {
    const over = claimOver(state, at);
    return over !== undefined && markKeyOf(state, over) === key;
  });
};

const around = (places: readonly number[], index: number): number | undefined =>
  places[(index + places.length) % places.length];

/** Previous and Next on the card of a place that needs a look, and which of them it is. */
export function useLooksBeside(note: NoteShown, claim: ShownClaim): PlacesBeside | null {
  const { editor } = note;
  const looks = useLooks(editor);
  // While a change waits for its count the places are where they were before it: the card keeps
  // saying what it said.
  const read = useRef({ index: -1, count: 0 });
  if (looks && looks.doc === editor.state.doc)
    read.current = {
      index: indexOfClaim(editor.state, looks.places, claim),
      count: looks.places.length,
    };
  const { index, count } = read.current;
  if (index < 0 || count < 2) return null;
  const go = (step: number) => () => {
    const now = looksOf(editor);
    const from = indexOfClaim(editor.state, now, claim);
    const next = around(now, (from < 0 ? index : from) + step);
    if (next !== undefined) goToSentence(note, next, { walk: "next" });
  };
  return { next: go(1), previous: go(-1), at: { place: index + 1, count } };
}

/** The next or previous place that needs a look, from the open card's sentence or else the caret's. */
export function goToLook(note: NoteShown, step: 1 | -1): void {
  const { editor, place } = note;
  const places = looksOf(editor);
  const open = useChecks.getState().openClaim[place];
  const claim = shownClaims(editor.state).find((each) => markKeyOf(editor.state, each) === open);
  const from = claim ? indexOfClaim(editor.state, places, claim) : -1;
  const { head } = editor.state.selection;
  const next =
    from >= 0
      ? around(places, from + step)
      : step > 0
        ? (places.find((at) => at > head) ?? places[0])
        : (places.findLast((at) => at < head) ?? places.at(-1));
  if (next !== undefined) goToSentence(note, next, { walk: "next" });
}

/** ⌘Z on the decision, while one still goes through the places, brings one back to its sentence. */
function returnOnUndo(note: NoteShown, checkId: string): void {
  const { editor, place } = note;
  const history = undoStackOf(editor);
  const step = history?.undoStack.at(-1);
  if (!history || !step) return;
  const stop = () => {
    history.off("stack-item-popped", popped);
    editor.off("destroy", stop);
  };
  const popped = (event: { stackItem: unknown; type: "undo" | "redo" }) => {
    if (event.type !== "undo" || event.stackItem !== step) return;
    stop();
    if (!useWalking.getState().at[place] && !useChecks.getState().cardOpen[place]) return;
    // The step's words and its check are both back once every listener of the Undo has run.
    requestAnimationFrame(() => {
      if (editor.isDestroyed) return;
      const claim = shownClaims(editor.state).find((each) => each.check.id === checkId);
      if (!claim) return;
      goToSentence(note, claim.sentence.from, { walk: "card" });
    });
  };
  history.on("stack-item-popped", popped);
  editor.on("destroy", stop);
}

/**
 * Makes a decision on a sentence and, where its card was reached from the check card or from
 * another place, opens the next one that still needs a look, or the check card after the last.
 * False where the card only closes: it was opened by hand, or the decision was refused and changed
 * nothing.
 */
export function decideAndGoOn(
  note: NoteShown,
  claim: ShownClaim,
  decide: () => void,
  close: () => void,
): boolean {
  const { editor, place } = note;
  const walking = walkingAt(place, markKeyOf(editor.state, claim)) !== null;
  const index = walking ? indexOfClaim(editor.state, looksOf(editor), claim) : -1;
  const lastStep = () => undoStackOf(editor)?.undoStack.at(-1);
  const before = lastStep();
  decide();
  if (index < 0 || lastStep() === before) return false;
  returnOnUndo(note, claim.check.id);
  close();
  const left = looksOf(editor);
  const now = shownClaims(editor.state).find((each) => each.check.id === claim.check.id);
  const still = now ? indexOfClaim(editor.state, left, now) : -1;
  const next = still < 0 ? (left[index] ?? left[0]) : (left[still + 1] ?? left[0]);
  if (next === undefined || (still >= 0 && left.length === 1)) setCheckCardOpen(place, true);
  else goToSentence(note, next, { walk: "card" });
  return true;
}
