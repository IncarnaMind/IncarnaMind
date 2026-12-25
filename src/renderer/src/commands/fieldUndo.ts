/**
 * A text box's own Undo or Redo. The window keeps one history for every text in it, so past the
 * box's own steps it would change what was typed in a Note, whose own undo wouldn't know of it.
 * `execCommand` fires no `beforeinput` a Note could refuse (`noteUndoKeys.ts`): the Note takes no
 * edits meanwhile.
 */
export function undoInField(step: "undo" | "redo"): void {
  const field = document.activeElement;
  const box =
    field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement ? field : null;
  const { value, selectionStart, selectionEnd } = box ?? {};
  const notes = [...document.querySelectorAll<HTMLElement>('[contenteditable="true"]')].filter(
    (each) => each !== field,
  );
  for (const note of notes) note.contentEditable = "false";
  document.execCommand(step);
  for (const note of notes) note.contentEditable = "true";
  // A Note's step passed over leaves the box without its caret.
  if (box && box.value === value && typeof selectionStart === "number")
    box.setSelectionRange(selectionStart, selectionEnd ?? selectionStart);
}
