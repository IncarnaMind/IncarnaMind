import type { Editor } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { NodeSelection } from "@tiptap/pm/state";
import { IMAGE_NODE, type PageSetup, PICTURE_NODE } from "../../../core/api";
import { MARGIN, PAPER, twipsToPixels } from "../../../core/pageDefaults";
import { asOneStep } from "./editorUndo";

export type PictureCorner = "nw" | "ne" | "sw" | "se";

export interface PictureSize {
  width: number;
  height: number;
}

export const EXPORT_PICTURE_MAX_WIDTH = twipsToPixels(PAPER.a4.width - 2 * MARGIN);
export const MIN_PICTURE_WIDTH = 48;
export const PICTURE_RESIZE_STEP = 24;
export const PICTURE_RESIZE_LARGE_STEP = 64;
export const PICTURE_SIZE_EVENT = "incarnamind:picture-size";

export function openSelectedPictureSize(editor: Editor): void {
  if (!editor.isDestroyed) {
    editor.view.dom.dispatchEvent(new CustomEvent(PICTURE_SIZE_EVENT));
  }
}

export function exportPictureMaxWidth(setup: PageSetup): number {
  const section = setup.sections[0];
  if (!section) return EXPORT_PICTURE_MAX_WIDTH;
  const textTwips = section.width - section.margins.left - section.margins.right;
  return textTwips > 0 ? twipsToPixels(textTwips) : EXPORT_PICTURE_MAX_WIDTH;
}

const CORNER_SIGNS: Readonly<Record<PictureCorner, { sx: 1 | -1; sy: 1 | -1 }>> = {
  nw: { sx: -1, sy: -1 },
  ne: { sx: 1, sy: -1 },
  sw: { sx: -1, sy: 1 },
  se: { sx: 1, sy: 1 },
};

function clampWidth(width: number, minWidth: number, maxWidth: number): number {
  const high = Math.max(1, Math.round(maxWidth));
  const low = Math.min(high, Math.max(1, Math.round(minWidth)));
  return Math.min(high, Math.max(low, Math.round(width)));
}

/**
 * Scales width and height proportionally from a corner drag starting at the drawn size `start`.
 * Outward drags clamp to `[minWidth, maxWidth]` without shrinking a saved size already over
 * `maxWidth`; inward drags follow the pointer down from `start` without growing a size below
 * `minWidth`.
 */
export function sizeFromCornerDrag(
  corner: PictureCorner,
  start: PictureSize,
  delta: { dx: number; dy: number },
  maxWidth: number,
  minWidth = MIN_PICTURE_WIDTH,
  saved: PictureSize = start,
): PictureSize {
  const aspect =
    saved.width > 0 && saved.height > 0
      ? saved.width / saved.height
      : start.width > 0 && start.height > 0
        ? start.width / start.height
        : 1;
  const { sx, sy } = CORNER_SIGNS[corner];
  const rx = start.width > 0 ? (sx * delta.dx) / start.width : 0;
  const ry = start.height > 0 ? (sy * delta.dy) / start.height : 0;
  const change = Math.abs(rx) >= Math.abs(ry) ? rx : ry;
  const high = Math.max(1, Math.round(maxWidth));
  const low = Math.min(high, Math.max(1, Math.round(minWidth)));
  if (change === 0) return saved;
  if (change > 0 && (start.width >= high || saved.width >= high)) return saved;
  if (change < 0 && start.width <= low) return saved;
  const raw = Math.round(start.width * (1 + change));
  const width = change > 0 ? clampWidth(raw, low, high) : Math.max(low, raw);
  const height = Math.max(1, Math.round(width / aspect));
  return { width, height };
}

/** Scales width by `delta` pixels while keeping `aspect` (width / height), clamped to `[minWidth, maxWidth]`. */
export function sizeFromStep(
  current: PictureSize,
  aspect: number,
  delta: number,
  maxWidth: number,
  minWidth = MIN_PICTURE_WIDTH,
): PictureSize {
  const ratio = aspect > 0 && Number.isFinite(aspect) ? aspect : 1;
  const high = Math.max(1, Math.round(maxWidth));
  const low = Math.min(high, Math.max(1, Math.round(minWidth)));
  if (delta === 0) return current;
  if (delta > 0 && current.width >= high) return current;
  if (delta < 0 && current.width <= low) return current;
  const width =
    delta > 0
      ? clampWidth(current.width + delta, low, high)
      : Math.max(low, Math.round(current.width + delta));
  const height = Math.max(1, Math.round(width / ratio));
  return { width, height };
}

export function fitPictureSize(aspect: number, maxWidth: number): PictureSize {
  const ratio = aspect > 0 && Number.isFinite(aspect) ? aspect : 1;
  const width = Math.max(1, Math.round(maxWidth));
  const height = Math.max(1, Math.round(width / ratio));
  return { width, height };
}

export function actualPictureSize(natural: PictureSize, maxWidth: number): PictureSize {
  if (natural.width <= 0 || natural.height <= 0) return fitPictureSize(1, maxWidth);
  const aspect = natural.width / natural.height;
  const width = Math.min(Math.round(natural.width), Math.max(1, Math.round(maxWidth)));
  const height = Math.max(1, Math.round(width / aspect));
  return { width, height };
}

export function isResizablePicture(node: ProseMirrorNode | null | undefined): boolean {
  return node?.type.name === PICTURE_NODE || node?.type.name === IMAGE_NODE;
}

export function selectedResizablePicture(
  editor: Editor,
): { pos: number; node: ProseMirrorNode } | null {
  const { selection } = editor.state;
  if (!(selection instanceof NodeSelection) || !isResizablePicture(selection.node)) return null;
  return { pos: selection.from, node: selection.node };
}

export type PictureResizeAction =
  | { kind: "step"; delta: number }
  | { kind: "fit" }
  | { kind: "actual" };

export function pictureMaxWidth(
  image: HTMLImageElement | null,
  fallback = EXPORT_PICTURE_MAX_WIDTH,
): number {
  const frame = image?.closest<HTMLElement>("[data-export-width]");
  const attrExport = frame ? Number(frame.dataset.exportWidth) : Number.NaN;
  const exportMax =
    Number.isFinite(attrExport) && attrExport > 0 ? attrExport : EXPORT_PICTURE_MAX_WIDTH;
  const block = image?.closest(".mind-picture-block, p, .ProseMirror");
  const measured = block?.clientWidth ?? 0;
  return measured > 0 ? Math.min(measured, exportMax) : Math.min(fallback, exportMax);
}

export function pictureMetrics(
  node: ProseMirrorNode,
  image: HTMLImageElement | null,
): {
  current: PictureSize;
  drawn: PictureSize;
  natural: PictureSize;
  aspect: number;
  minWidth: number;
  maxWidth: number;
} {
  const attrW = typeof node.attrs.width === "number" && node.attrs.width > 0 ? node.attrs.width : 0;
  const attrH =
    typeof node.attrs.height === "number" && node.attrs.height > 0 ? node.attrs.height : 0;
  const natW = image?.naturalWidth || attrW || image?.clientWidth || 320;
  const natH = image?.naturalHeight || attrH || image?.clientHeight || 200;
  const rect = image?.getBoundingClientRect();
  const rectW = Math.round(rect?.width ?? 0);
  const rectH = Math.round(rect?.height ?? 0);
  const curW = attrW || rectW || natW;
  const curH = attrH || rectH || natH;
  const drawnW = rectW || curW;
  const drawnH = rectH || curH;
  const aspect =
    attrW > 0 && attrH > 0
      ? attrW / attrH
      : natW > 0 && natH > 0
        ? natW / natH
        : curW > 0 && curH > 0
          ? curW / curH
          : 1;
  const maxWidth = pictureMaxWidth(image);
  const minWidth = Math.min(MIN_PICTURE_WIDTH, natW);
  return {
    current: { width: curW, height: curH },
    drawn: { width: drawnW, height: drawnH },
    natural: { width: natW, height: natH },
    aspect,
    minWidth,
    maxWidth,
  };
}

/** Applies a resize action to the selected picture in one Undo step. */
export function resizeSelectedPicture(editor: Editor, action: PictureResizeAction): boolean {
  if (!editor.isEditable) return false;
  const picked = selectedResizablePicture(editor);
  if (!picked) return false;
  const dom = editor.view.nodeDOM(picked.pos);
  const image =
    dom instanceof HTMLImageElement
      ? dom
      : dom instanceof Element
        ? dom.querySelector<HTMLImageElement>("img")
        : null;
  const { current, natural, aspect, minWidth, maxWidth } = pictureMetrics(picked.node, image);
  const next =
    action.kind === "step"
      ? sizeFromStep(current, aspect, action.delta, maxWidth, minWidth)
      : action.kind === "fit"
        ? fitPictureSize(aspect, maxWidth)
        : actualPictureSize(natural, maxWidth);
  if (next.width === picked.node.attrs.width && next.height === picked.node.attrs.height) {
    return true;
  }
  asOneStep(editor, () => {
    const tr = editor.state.tr.setNodeMarkup(picked.pos, undefined, {
      ...picked.node.attrs,
      width: next.width,
      height: next.height,
    });
    if (tr.doc.nodeAt(picked.pos)) tr.setSelection(NodeSelection.create(tr.doc, picked.pos));
    editor.view.dispatch(tr);
  });
  return true;
}

/** Handles +, =, -, _ and 0 on a selected picture without interfering with Cmd/Ctrl zoom. */
export function handlePictureResizeKey(editor: Editor, event: KeyboardEvent): boolean {
  if (event.metaKey || event.ctrlKey || event.altKey || event.isComposing) return false;
  const step = event.shiftKey ? PICTURE_RESIZE_LARGE_STEP : PICTURE_RESIZE_STEP;
  if (event.key === "+" || event.key === "=") {
    event.preventDefault();
    event.stopPropagation();
    return resizeSelectedPicture(editor, { kind: "step", delta: step });
  }
  if (event.key === "-" || event.key === "_") {
    event.preventDefault();
    event.stopPropagation();
    return resizeSelectedPicture(editor, { kind: "step", delta: -step });
  }
  if (event.key === "0") {
    event.preventDefault();
    event.stopPropagation();
    return resizeSelectedPicture(editor, { kind: "actual" });
  }
  return false;
}
