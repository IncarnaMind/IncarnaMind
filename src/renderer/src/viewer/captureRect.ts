import { TranslatableError } from "../../../core/errors";
import { files } from "../core";
import { describeError } from "../errors";
import { type KeptPicture, preparePicture } from "../pictureFile";

/**
 * Keeps a localized capture failure from main intact while turning any unexpected failure into the
 * plain area-capture error (#1741).
 */
export function asCaptureError(error: unknown): Error {
  if (describeError(error).wording !== null) {
    return error instanceof Error ? error : new Error(String(error));
  }
  return new TranslatableError({ key: "viewer.area.failed" }, { cause: error });
}

/**
 * Runs viewer capture requests one after another so a second ask waits its turn instead of being
 * silently dropped, and one failure never stalls later asks (#1741).
 */
export function createSerialQueue(): <T>(run: () => Promise<T>) => Promise<T> {
  let tail: Promise<unknown> = Promise.resolve();
  return <T>(run: () => Promise<T>): Promise<T> => {
    const next = tail.then(run, run);
    tail = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  };
}

/**
 * Captures `rect` from the next presented frame of the window and prepares it as a Note picture
 * (#118, #1741). Calls `onCaptured` right after the PNG arrives, before preparing the picture.
 */
export async function captureVisiblePicture(
  rect: DOMRect,
  onCaptured?: () => void,
): Promise<KeptPicture> {
  const bytes = await files.captureArea({
    x: rect.left,
    y: rect.top,
    width: rect.width,
    height: rect.height,
    viewportWidth: window.innerWidth,
    viewportHeight: window.innerHeight,
    devicePixelRatio: window.devicePixelRatio,
  });
  onCaptured?.();
  const buffer = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buffer).set(bytes);
  const prepared = await preparePicture(new Blob([buffer], { type: "image/png" }));
  if ("problem" in prepared) throw new TranslatableError({ key: "viewer.area.failed" });
  return prepared.picture;
}

export interface RelativeRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Captures `rect` as fractions of `element`'s box so a queued capture stays on the same region after scroll, zoom or resize (#1741). */
export function relativeRectOf(element: HTMLElement, rect: DOMRect): RelativeRect | null {
  const box = element.getBoundingClientRect();
  if (box.width <= 0 || box.height <= 0) return null;
  return {
    x: (rect.left - box.left) / box.width,
    y: (rect.top - box.top) / box.height,
    width: rect.width / box.width,
    height: rect.height / box.height,
  };
}

/** Resolves a `RelativeRect` back to viewport coordinates, or throws `outOfView` when `element` detached, collapsed, or the region no longer lies on it (#1741). */
export function resolveRelativeRect(element: HTMLElement, fraction: RelativeRect | null): DOMRect {
  if (!element.isConnected || !fraction) {
    throw new TranslatableError({ key: "viewer.area.outOfView" });
  }
  const box = element.getBoundingClientRect();
  if (box.width <= 0 || box.height <= 0 || fraction.width <= 0 || fraction.height <= 0) {
    throw new TranslatableError({ key: "viewer.area.outOfView" });
  }
  const left = box.left + fraction.x * box.width;
  const top = box.top + fraction.y * box.height;
  const clippedLeft = Math.max(box.left, left);
  const clippedTop = Math.max(box.top, top);
  const clippedRight = Math.min(box.right, left + fraction.width * box.width);
  const clippedBottom = Math.min(box.bottom, top + fraction.height * box.height);
  const width = clippedRight - clippedLeft;
  const height = clippedBottom - clippedTop;
  if (width <= 0 || height <= 0) {
    throw new TranslatableError({ key: "viewer.area.outOfView" });
  }
  return new DOMRect(clippedLeft, clippedTop, width, height);
}

/** Hides area overlays synchronously so main's forced redraw never captures them (#1741). */
export function hideCaptureOverlays(section: HTMLElement | null): void {
  if (!section) return;
  for (const selector of [
    '[data-testid="viewer-area-drawing"]',
    '[data-testid="viewer-area-reading"]',
  ]) {
    const node = section.querySelector<HTMLElement>(selector);
    if (node) node.style.visibility = "hidden";
  }
}

export interface AreaUnit {
  element: HTMLElement;
  /** The Unit's number, from 1; null where the view doesn't know it. */
  number: number | null;
}

/** The Unit under a point, inside `section`: the page, slide or section the area starts on. */
export function unitAt(section: HTMLElement, x: number, y: number): AreaUnit | null {
  const element = window.document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-area-unit]");
  if (!element || !section.contains(element)) return null;
  const number = Number(element.dataset.areaUnit);
  return { element, number: Number.isInteger(number) && number >= 1 ? number : null };
}

/** The first Unit in view, for the keyboard's "select this page". */
export function firstUnitInView(section: HTMLElement): AreaUnit | null {
  const top = section.getBoundingClientRect().top + 44;
  const units = [...section.querySelectorAll<HTMLElement>("[data-area-unit]")]
    .map((element) => ({ element, rect: element.getBoundingClientRect() }))
    .filter(({ rect }) => rect.bottom > top && rect.height > 0)
    .sort((a, b) => a.rect.top - b.rect.top);
  const first = units[0];
  if (!first) return null;
  const number = Number(first.element.dataset.areaUnit);
  return {
    element: first.element,
    number: Number.isInteger(number) && number >= 1 ? number : null,
  };
}

/** The part of an element the viewer actually shows: what a capture may take of it (#118). */
export function visiblePartOf(element: HTMLElement): DOMRect {
  const own = element.getBoundingClientRect();
  const view = element.ownerDocument.defaultView;
  let left = Math.max(own.left, 0);
  let top = Math.max(own.top, 0);
  let right = Math.min(own.right, view?.innerWidth ?? own.right);
  let bottom = Math.min(own.bottom, view?.innerHeight ?? own.bottom);
  for (let node = element.parentElement; node; node = node.parentElement) {
    const style = getComputedStyle(node);
    const clips =
      style.overflowX !== "visible" ||
      style.overflowY !== "visible" ||
      style.overflow !== "visible";
    if (!clips) continue;
    const box = node.getBoundingClientRect();
    left = Math.max(left, box.left);
    top = Math.max(top, box.top);
    right = Math.min(right, box.right);
    bottom = Math.min(bottom, box.bottom);
  }
  return new DOMRect(left, top, Math.max(0, right - left), Math.max(0, bottom - top));
}

/** Measures a queued slide's visible sheet and normalized area at its turn, or throws `outOfView` (#1741). */
export function visibleSlideCapture(element: HTMLElement | undefined): {
  visible: DOMRect;
  area: { x: number; y: number; width: number; height: number };
} {
  if (!element?.isConnected) throw new TranslatableError({ key: "viewer.area.outOfView" });
  const sheet = element.querySelector<HTMLElement>(".viewer-deck-sheet");
  if (!sheet?.isConnected) throw new TranslatableError({ key: "viewer.area.outOfView" });
  const box = element.getBoundingClientRect();
  if (box.width <= 0 || box.height <= 0) {
    throw new TranslatableError({ key: "viewer.area.outOfView" });
  }
  const visible = visiblePartOf(sheet);
  if (visible.width < 8 || visible.height < 8) {
    throw new TranslatableError({ key: "viewer.area.outOfView" });
  }
  return {
    visible,
    area: {
      x: (visible.left - box.left) / box.width,
      y: (visible.top - box.top) / box.height,
      width: visible.width / box.width,
      height: visible.height / box.height,
    },
  };
}
