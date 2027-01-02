import type { Editor } from "@tiptap/core";
import * as Y from "yjs";
import type { UndoStack, UndoStep } from "./editorUndo";
import { takeOutOfHistory } from "./takenOut";

/** A composition open on a Note's history: its top step and Redo as it began, and what waits on it. */
interface Open {
  doc: Y.Doc;
  below: UndoStep | undefined;
  redo: UndoStep[];
  ifKept: (() => void)[];
}

const open = new WeakMap<UndoStack, Open>();

/** A composition's end not read yet, which ⌘Z or ⇧⌘Z pressed at once reads first. */
export const compositionEnds = new WeakMap<Editor, () => void>();

/**
 * Runs `then` now, or, while a composition is open on `stack`, once it ends kept: a step it makes
 * waits for its end, as one the User cancels leaves the Note as it was (#4105).
 */
export function unlessCancelled(stack: UndoStack, then: () => void): void {
  const entry = open.get(stack);
  if (entry) entry.ifKept.push(then);
  else then();
}

export function compositionStarted(stack: UndoStack, doc: Y.Doc): void {
  open.set(stack, { doc, below: stack.undoStack.at(-1), redo: [...stack.redoStack], ifKept: [] });
}

/**
 * Ends the composition open on `stack` (#4105), given what the input method `committed` (null when
 * it never said). Told by its own step only, the one right above the top it began on: when it
 * committed nothing and left none of its own words, the User cancelled it. Then it leaves no step
 * and the Redo it found, and `undoTop` gives back words it was typed over; without `undoTop` those
 * stay taken, as a kept composition's would.
 */
export function compositionEnded(
  stack: UndoStack,
  committed: string | null,
  undoTop: (() => void) | null,
  placeholderIds: ReadonlySet<string> = new Set(),
): void {
  const entry = open.get(stack);
  if (!entry) return;
  const step = stack.undoStack.at(-1);
  const own = step !== undefined && step !== entry.below && stack.undoStack.at(-2) === entry.below;
  const left = own && !committed ? leftBy(entry.doc, step, placeholderIds) : "kept";
  const cancelled = left === "nothing" || (left === "typedOver" && undoTop !== null);
  if (left === "nothing" && step) takeOutOfHistory(stack, new Set([step]));
  else if (cancelled && step && undoTop) undoOnly(stack, step, undoTop);
  open.delete(stack);
  if (!cancelled) {
    for (const then of entry.ifKept) then();
    return;
  }
  stack.redoStack = keptForRedo(entry.doc, entry.redo) ? entry.redo : [];
}

/**
 * Undoes `step` alone: one Yjs can no longer put back is dropped, never the step below it. Either
 * way it leaves the history, and what orders the Note's steps hears so.
 */
function undoOnly(stack: UndoStack, step: UndoStep, undo: () => void): void {
  const below = stack.undoStack.slice(0, -1);
  stack.undoStack = [step];
  try {
    undo();
  } finally {
    stack.undoStack = below;
  }
  takeOutOfHistory(stack, new Set([step]));
}

/** An emptied paragraph keeps the text it was given, empty: that is nothing left. */
const emptyText = (item: Y.Item) =>
  item.content instanceof Y.ContentType &&
  item.content.type instanceof Y.XmlText &&
  item.content.type.length === 0;

// Another window can write into a placeholder; the history's delete filter keeps those words.
function compositionPlaceholder(item: Y.Item, ids: ReadonlySet<string>): boolean {
  if (!ids.size) return false;
  const node =
    item.content instanceof Y.ContentType && item.content.type instanceof Y.XmlElement
      ? item.content.type
      : item.parentSub !== null ||
          (item.content instanceof Y.ContentType && item.content.type instanceof Y.XmlText)
        ? item.parent
        : null;
  return (
    node instanceof Y.XmlElement &&
    node.nodeName === "paragraph" &&
    ids.has(node.getAttribute("id") ?? "")
  );
}

/**
 * What `step` left in the Note: words of its own, words it took that were there, or nothing.
 * Words it wrote again elsewhere, as joining two paragraphs moves the second's, aren't its own.
 */
function leftBy(
  doc: Y.Doc,
  step: UndoStep,
  placeholderIds: ReadonlySet<string>,
): "kept" | "typedOver" | "nothing" {
  const written: string[] = [];
  let other = false;
  let placeholder = false;
  const taken = new Set<Y.Item>();
  doc.transact((tr) => {
    Y.iterateDeletedStructs(tr, step.insertions, (struct) => {
      if (!(struct instanceof Y.Item) || struct.deleted || !struct.countable || emptyText(struct)) {
        return;
      }
      if (struct.content instanceof Y.ContentString) written.push(struct.content.str);
      else if (compositionPlaceholder(struct, placeholderIds)) placeholder = true;
      else other = true;
    });
    Y.iterateDeletedStructs(tr, step.deletions, (struct) => {
      if (
        struct instanceof Y.Item &&
        struct.countable &&
        !Y.isDeleted(step.insertions, struct.id)
      ) {
        taken.add(struct);
      }
    });
  });
  const words = inOrder(taken);
  if (other || !written.every((each) => words.includes(each))) return "kept";
  return taken.size > 0 || placeholder ? "typedOver" : "nothing";
}

/** The words of `items` as the Note reads them, each paragraph's on a line of its own. */
function inOrder(items: ReadonlySet<Y.Item>): string {
  const parents = new Set<Y.AbstractType<unknown>>();
  for (const item of items) if (item.parent instanceof Y.AbstractType) parents.add(item.parent);
  const lines: string[] = [];
  for (const parent of parents) {
    let line = "";
    for (let item = parent._start; item; item = item.right) {
      if (items.has(item) && item.content instanceof Y.ContentString) line += item.content.str;
    }
    lines.push(line);
  }
  return lines.join("\n");
}

/**
 * Holds again what Redo brings back, which Yjs let go of when the composition's first write cleared
 * Redo; false when some of it is gone already, as no Redo is better than a broken one.
 */
function keptForRedo(doc: Y.Doc, steps: readonly UndoStep[]): boolean {
  const items: Y.Item[] = [];
  let whole = true;
  doc.transact((tr) => {
    for (const step of steps) {
      Y.iterateDeletedStructs(tr, step.deletions, (struct) => {
        if (struct instanceof Y.Item) items.push(struct);
        else whole = false;
      });
    }
  });
  if (!whole) return false;
  for (const each of items) {
    let item: Y.Item | null = each;
    while (item && !item.keep) {
      item.keep = true;
      item = item.parent instanceof Y.AbstractType ? item.parent._item : null;
    }
  }
  return true;
}
