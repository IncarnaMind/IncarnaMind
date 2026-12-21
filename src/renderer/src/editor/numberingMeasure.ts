import type { PluginKey } from "@tiptap/pm/state";
import { DecorationSet, type EditorView } from "@tiptap/pm/view";

/**
 * Lazily builds the 2D canvas measurer and schedules font-based marker re-measurement only once
 * the Note actually contains an `orderedList` (#1741).
 */
export function attachNumberingMeasure(
  view: EditorView,
  key: PluginKey<DecorationSet>,
  setMeasure: (fn: (text: string) => number) => void,
) {
  let canvas: CanvasRenderingContext2D | null | undefined;
  let font = "";
  let frame = 0;
  let measuredFont = false;
  setMeasure((text) => {
    if (canvas === undefined) canvas = document.createElement("canvas").getContext("2d");
    if (!canvas) return 0;
    if (canvas.font !== font) canvas.font = font;
    return canvas.measureText(text).width;
  });
  const ensureFont = (current: EditorView) => {
    if (measuredFont || frame || typeof requestAnimationFrame !== "function") return;
    if (key.getState(current.state) === DecorationSet.empty) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      if (current.isDestroyed) return;
      measuredFont = true;
      const style = getComputedStyle(current.dom);
      font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
      current.dispatch(current.state.tr.setMeta(key, true));
    });
  };
  ensureFont(view);
  return {
    update: (current: EditorView) => ensureFont(current),
    destroy: () => {
      if (frame) cancelAnimationFrame(frame);
    },
  };
}
