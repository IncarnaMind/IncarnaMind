import { type EditorState, TextSelection, type Transaction } from "@tiptap/pm/state";
import type { NumberedCitation } from "./citationNumbers";

/**
 * What a key does beside a chip that stands for several Citations (#3654). The Citations it hides
 * take no room, so the caret steps over them with the chip, as one, and Shift with an arrow takes
 * the whole chip into the selection; Backspace or Delete removes the chip with every Citation it
 * stands for, wherever in its run they are; beside a hidden one that another chip stands for, they
 * act on the chip beyond it and leave that one to its own. A chip `chipHidden` says takes no room
 * (#4155) is passed with every Citation it stands for, never removed: past only what isn't seen,
 * Backspace or Delete moves the caret beyond it and acts there as it always does. Null where the
 * key does what it always does, as beside a chip of one Citation.
 */
export function stepPastGroups(
  state: EditorState,
  citations: readonly NumberedCitation[],
  key: string,
  chipHidden: (pos: number) => boolean,
): Transaction | null {
  const { selection } = state;
  const widens = key === "Shift-ArrowRight" || key === "Shift-ArrowLeft";
  if (!selection.empty && !widens) return null;
  const placeAt = new Map(citations.map((each, place) => [each.pos, place]));
  const shows = (pos: number, place: number) =>
    citations[place]?.shownBy === place && !chipHidden(pos);
  const hidden = (pos: number) => {
    const place = placeAt.get(pos);
    return place !== undefined && !shows(pos, place);
  };
  const shownAt = (pos: number) => {
    const place = placeAt.get(pos);
    return place !== undefined && shows(pos, place) ? place : null;
  };
  const step = key === "ArrowRight" || key === "Shift-ArrowRight" || key === "Delete" ? 1 : -1;
  const ahead = (pos: number) => (step === 1 ? pos : pos - 1);
  let at = selection.head;
  let skipped = false;
  // The spaces a run of Citations side by side may hold are passed with the hidden ones they lead to.
  const spaceAt = (pos: number) =>
    pos >= 0 && pos < state.doc.content.size && state.doc.textBetween(pos, pos + 1) === " ";
  const skipHidden = () => {
    for (;;) {
      let past = at;
      while (spaceAt(ahead(past))) past += step;
      if (!hidden(ahead(past))) return;
      at = past + step;
      skipped = true;
    }
  };
  skipHidden();
  if (skipped) {
    let past = at;
    while (spaceAt(ahead(past))) past += step;
    if (shownAt(ahead(past)) !== null) at = past;
  }
  const chip = shownAt(ahead(at));
  if (key === "ArrowRight" || key === "ArrowLeft" || widens) {
    if (chip !== null) {
      at += step;
      skipHidden();
    }
    if (!skipped) return null;
    const anchor = widens ? selection.anchor : at;
    return state.tr.setSelection(TextSelection.create(state.doc, anchor, at));
  }
  if (key !== "Backspace" && key !== "Delete") return null;
  if (chip === null)
    return skipped ? state.tr.setSelection(TextSelection.create(state.doc, at)) : null;
  const stood = citations.filter((each) => each.shownBy === chip).map((each) => each.pos);
  if (stood.length === 1 && !skipped) return null;
  const tr = state.tr;
  for (const pos of stood.sort((a, b) => b - a)) tr.delete(pos, pos + 1);
  return tr.scrollIntoView();
}
