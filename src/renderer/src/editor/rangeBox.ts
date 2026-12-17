import type { Editor } from "@tiptap/core";
import type { ChangeBarBox } from "./changeBarPlace";

export const toBox = (rect: DOMRect): ChangeBarBox => ({
  left: rect.left,
  top: rect.top,
  right: rect.right,
  bottom: rect.bottom,
});

export const unionBox = (a: ChangeBarBox, b: ChangeBarBox): ChangeBarBox => ({
  left: Math.min(a.left, b.left),
  top: Math.min(a.top, b.top),
  right: Math.max(a.right, b.right),
  bottom: Math.max(a.bottom, b.bottom),
});

/** The box around the lines a range shows; text hidden by its style has none. */
export function rangeBox(editor: Editor, from: number, to: number): ChangeBarBox | null {
  try {
    const start = editor.view.domAtPos(from);
    const end = editor.view.domAtPos(to);
    const range = document.createRange();
    range.setStart(start.node, start.offset);
    range.setEnd(end.node, end.offset);
    let box: ChangeBarBox | null = null;
    for (const rect of range.getClientRects()) {
      if (rect.width < 1 || rect.height < 1) continue;
      box = box ? unionBox(box, toBox(rect)) : toBox(rect);
    }
    return box;
  } catch {
    return null;
  }
}
