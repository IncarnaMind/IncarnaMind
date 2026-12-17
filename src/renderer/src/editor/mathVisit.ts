import type { Editor } from "@tiptap/core";
import { isChangeOrigin } from "@tiptap/extension-collaboration";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Selection, type Transaction } from "@tiptap/pm/state";
import {
  absolutePositionToRelativePosition,
  relativePositionToAbsolutePosition,
  ySyncPluginKey,
} from "@tiptap/y-tiptap";
import { type UndoStep, undoStackOf } from "./editorUndo";
import { MATH_TYPES } from "./noteSchema";
import { takeOutOfHistory } from "./takenOut";

export function mathAt(doc: ProseMirrorNode, pos: number): ProseMirrorNode | null {
  const node = pos >= 0 && pos < doc.content.size ? doc.nodeAt(pos) : null;
  return node && MATH_TYPES.includes(node.type.name) ? node : null;
}

/**
 * A document position that stays on the same spot through edits: this
 * editor's own, mapped step by step, and those the core pushes, which replace
 * the whole document and are followed through Yjs instead.
 */
class TrackedPosition {
  private relative: ReturnType<typeof absolutePositionToRelativePosition> | null = null;

  constructor(
    private readonly editor: Editor,
    public pos: number,
  ) {
    this.remember();
  }

  follow(transaction: Transaction): void {
    if (!transaction.docChanged) return;
    const sync = ySyncPluginKey.getState(this.editor.state);
    if (isChangeOrigin(transaction) && sync?.binding && this.relative) {
      this.pos =
        relativePositionToAbsolutePosition(
          sync.doc,
          sync.type,
          this.relative,
          sync.binding.mapping,
        ) ?? -1;
    } else {
      this.pos = transaction.mapping.map(this.pos);
    }
    this.remember();
  }

  /** Where the spot is now, read through Yjs, as after an Undo that brought back what held it. */
  now(): number | null {
    const sync = ySyncPluginKey.getState(this.editor.state);
    if (!sync?.binding || !this.relative) return null;
    return relativePositionToAbsolutePosition(
      sync.doc,
      sync.type,
      this.relative,
      sync.binding.mapping,
    );
  }

  private remember(): void {
    const sync = ySyncPluginKey.getState(this.editor.state);
    this.relative = sync?.binding
      ? absolutePositionToRelativePosition(this.pos, sync.type, sync.binding.mapping)
      : null;
  }
}

/**
 * One visit to a formula's LaTeX field, kept as one step of the Note's Undo (#4105): what made the
 * formula, if the visit did, and every change from the field. Once another step of this editor
 * comes between them, what follows is a step of its own.
 */
export interface MathVisit {
  /** Whether the visit made its formula, in place of what was typed to ask for it. */
  readonly made: boolean;
  /** Makes the formula: `change` returns where it is, or null if it couldn't. */
  make(change: () => number | null): number | null;
  edit(change: () => void): void;
  /** Takes the visit's step back, leaving nothing to Redo; false when other steps came between. */
  takeBack(): boolean;
  /** What the Note does next is a step of its own. */
  end(): void;
}

export function visitMath(editor: Editor): MathVisit {
  const history = undoStackOf(editor);
  history?.stopCapturing();
  let step: UndoStep | undefined;
  let whole = true;
  let made = false;
  // The caret just after what was typed to ask for the formula, where taking it back leaves it.
  let asked: TrackedPosition | null = null;
  const edit = <T>(change: () => T): T => {
    if (!history) return change();
    const top = history.undoStack.at(-1);
    if (step && top === step) {
      // The step gathers changes made soon after its last (as in ../appliedEdits.ts).
      history.lastChange = Date.now();
    } else {
      if (step) whole = false;
      history.stopCapturing();
    }
    const result = change();
    const now = history.undoStack.at(-1);
    if (now !== top) step = now;
    // Only the visit's own changes join its step: one typed in the Note meanwhile is its own.
    history.stopCapturing();
    return result;
  };
  return {
    get made() {
      return made;
    },
    make(change) {
      asked = new TrackedPosition(editor, editor.state.selection.head);
      const pos = edit(change);
      made = pos !== null;
      return pos;
    },
    edit,
    takeBack() {
      if (!history) return false;
      if (!step) return whole;
      if (!whole || history.undoStack.at(-1) !== step) return false;
      const before = history.redoStack.at(-1);
      history.undo();
      const left = history.redoStack.at(-1);
      if (left && left !== before) takeOutOfHistory(history, new Set([left]));
      step = undefined;
      const caret = made ? asked?.now() : null;
      if (caret != null) editor.commands.setTextSelection(caret);
      return true;
    },
    end() {
      history?.stopCapturing();
    },
  };
}

/** What a key pressed in the field does: nothing while its input method composes, which owns them. */
export function fieldKey(event: {
  key: string;
  shiftKey: boolean;
  nativeEvent: { isComposing: boolean };
}): "submit" | "cancel" | null {
  if (event.nativeEvent.isComposing) return null;
  if (event.key === "Enter" && !event.shiftKey) return "submit";
  return event.key === "Escape" ? "cancel" : null;
}

/** Makes a formula with `make`, in place of what was typed to ask for it, and opens its field. */
export function openNewMath(editor: Editor, make: () => number | null): void {
  const visit = visitMath(editor);
  const pos = visit.make(make);
  if (pos === null || !editor.commands.editMath(pos, visit)) visit.end();
}

/**
 * A formula's LaTeX field at work: what is typed shows in the formula straight away. Enter or a
 * press elsewhere keeps it, Esc puts back what was there, and a formula left empty is removed, or,
 * when the visit made it, gives back what it replaced.
 */
export class MathField {
  private readonly position: TrackedPosition;
  readonly original: string;

  constructor(
    private readonly editor: Editor,
    pos: number,
    private readonly visit: MathVisit = visitMath(editor),
  ) {
    this.position = new TrackedPosition(editor, pos);
    this.original = String(mathAt(editor.state.doc, pos)?.attrs.latex ?? "");
  }

  get pos(): number {
    return this.position.pos;
  }

  /** Follows the formula through `transaction`; false once it is no longer in the Note. */
  follow(transaction: Transaction): boolean {
    this.position.follow(transaction);
    return this.formula() !== null;
  }

  write(value: string): void {
    if (!this.formula()) return;
    this.visit.edit(() =>
      this.editor.commands.command(({ tr }) => {
        tr.setNodeAttribute(this.position.pos, "latex", value);
        return true;
      }),
    );
  }

  /** Enter, or a press elsewhere: keeps `value`, with the caret after the formula on `refocus`. */
  submit(value: string, refocus: boolean): void {
    const node = this.formula();
    if (!node) return;
    const at = this.position.pos;
    if (!value.trim()) {
      if (this.visit.made && this.visit.takeBack()) return;
      this.visit.edit(() => {
        if (node.type.name === "blockMath") this.editor.commands.deleteBlock(at);
        else this.editor.commands.deleteInlineMath({ pos: at });
      });
      return;
    }
    if (value !== node.attrs.latex) this.write(value);
    if (refocus) this.caretAfter();
  }

  /** Esc: puts back what the visit changed, or else the formula's text as it was. */
  cancel(): void {
    if (!this.formula()) return;
    if (!this.visit.takeBack()) this.submit(this.original, true);
    else if (!this.visit.made) this.caretAfter();
  }

  private caretAfter(): void {
    const node = this.formula();
    if (!node) return;
    const after = this.position.pos + node.nodeSize;
    this.editor.commands.command(({ tr }) => {
      tr.setSelection(Selection.near(tr.doc.resolve(after)));
      return true;
    });
  }

  end(): void {
    this.visit.end();
  }

  private formula(): ProseMirrorNode | null {
    return mathAt(this.editor.state.doc, this.position.pos);
  }
}
