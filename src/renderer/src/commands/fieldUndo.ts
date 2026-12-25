import { files } from "../core";

/*
 * Chromium keeps one Undo history for every text in the window. Past a text box's own steps it
 * would take back typing in another box, a footnote or a Note, and move the cursor there; a Note's
 * and a footnote's own Undo would never hear of it.
 */

/**
 * Refuses that history's Undo and Redo in any text but the focused one, and in an editor with a
 * history of its own; a slide's text has only this one. Returns what ends it.
 */
export function keepUndoInItsBox(): () => void {
  const refuse = (event: InputEvent) => {
    if (event.inputType !== "historyUndo" && event.inputType !== "historyRedo") return;
    const { target } = event;
    if (
      target !== document.activeElement ||
      (target instanceof HTMLElement && target.classList.contains("ProseMirror"))
    )
      event.preventDefault();
  };
  document.addEventListener("beforeinput", refuse, true);
  return () => document.removeEventListener("beforeinput", refuse, true);
}

/**
 * The focused box's own Undo or Redo, for the menu and ⌘K. `execCommand` sends no `beforeinput` to
 * refuse, so every other text takes no edits meanwhile, and a step of its own passes it by.
 */
export function undoInField(step: "undo" | "redo"): void {
  const field = document.activeElement;
  const box =
    field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement ? field : null;
  const { value, selectionStart, selectionEnd } = box ?? {};
  const others = <T extends HTMLElement>(selector: string) =>
    [...document.querySelectorAll<T>(selector)].filter((each) => each !== field);
  const texts = others<HTMLElement>('[contenteditable="true"]');
  const boxes = others<HTMLInputElement | HTMLTextAreaElement>(
    "input:not([readonly]), textarea:not([readonly])",
  );
  for (const each of texts) each.contentEditable = "false";
  for (const each of boxes) each.readOnly = true;
  document.execCommand(step);
  for (const each of texts) each.contentEditable = "true";
  for (const each of boxes) each.readOnly = false;
  // Another text's step passed over leaves the box without its caret.
  if (box && box.value === value && typeof selectionStart === "number")
    box.setSelectionRange(selectionStart, selectionEnd ?? selectionStart);
}

/** Undo and Redo in a window that has text boxes and nothing else to undo; returns what ends it. */
export function undoInFieldsAlone(): () => void {
  const stopRefusing = keepUndoInItsBox();
  const stopMenu = files.onMenuCommand((command) => {
    if (!(document.activeElement instanceof HTMLTextAreaElement)) return;
    if (command === "edit.undo") undoInField("undo");
    if (command === "edit.redo") undoInField("redo");
  });
  return () => {
    stopRefusing();
    stopMenu();
  };
}
