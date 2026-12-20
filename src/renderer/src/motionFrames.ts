export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

export const boxOf = (rect: DOMRectReadOnly | Box): Box => ({
  left: rect.left,
  top: rect.top,
  width: rect.width,
  height: rect.height,
});

export const differ = (a: Box, b: Box) =>
  Math.max(
    Math.abs(a.left - b.left),
    Math.abs(a.top - b.top),
    Math.abs(a.width - b.width),
    Math.abs(a.height - b.height),
  ) >= 0.5;

/**
 * A panel's box at `progress` of its move from `from` to `to`, as a transform
 * of the box laid out at `to` (origin top left): moved by x and y, scaled by
 * scaleX and scaleY. Its content takes the inverse scale, so it keeps its size.
 */
export function frameAt(from: Box, to: Box, progress: number) {
  const along = (a: number, b: number) => a + (b - a) * progress;
  return {
    x: along(from.left, to.left) - to.left,
    y: along(from.top, to.top) - to.top,
    scaleX: Math.max(0.02, along(from.width, to.width) / to.width),
    scaleY: Math.max(0.02, along(from.height, to.height) / to.height),
  };
}

/** Direct children of `parent` that have boxes of their own, stepping through `display: contents`. */
export function boxedChildren(parent: Element): HTMLElement[] {
  return Array.from(parent.children).flatMap((child) => {
    if (!(child instanceof HTMLElement)) return [];
    return getComputedStyle(child).display === "contents" ? boxedChildren(child) : [child];
  });
}
