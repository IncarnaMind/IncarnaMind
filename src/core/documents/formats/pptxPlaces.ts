/** Where a slide's shapes sit, their groups' transforms applied (./pptx). */
import { cropOf, type ShownImage } from "./drawnPicture";
import { child, type XmlElement } from "./xml";

/** A rectangle in a slide's own units (EMU), as the slide's shape tree places it. */
export interface Rect {
  x: number;
  y: number;
  cx: number;
  cy: number;
}

/** How a group maps its children's rectangles to its parent's: the identity at the slide itself. */
export type Placing = (rect: Rect) => Rect;
export const SLIDE: Placing = (rect) => rect;

export const numberAttr = (element: XmlElement | undefined, name: string): number | null => {
  const value = Number(element?.attrs[name]);
  return element && Number.isFinite(value) ? value : null;
};

/** A transform's rectangle (a:off and a:ext), or its children's (a:chOff and a:chExt). */
function rectOf(xfrm: XmlElement | undefined, children = false): Rect | null {
  const off = xfrm && child(xfrm, children ? "a:chOff" : "a:off");
  const ext = xfrm && child(xfrm, children ? "a:chExt" : "a:ext");
  const x = numberAttr(off, "x");
  const y = numberAttr(off, "y");
  const cx = numberAttr(ext, "cx");
  const cy = numberAttr(ext, "cy");
  return x === null || y === null || cx === null || cy === null ? null : { x, y, cx, cy };
}

/** A shape's own rectangle on the slide, its groups' transforms applied; null where it has none. */
export function placeOf(shape: XmlElement, placing: Placing): Rect | null {
  const properties = child(shape, "p:spPr") ?? child(shape, "p:grpSpPr");
  const xfrm = properties ? child(properties, "a:xfrm") : child(shape, "p:xfrm");
  const rect = rectOf(xfrm);
  return rect ? placing(rect) : null;
}

/** How a slide shows a picture in its rectangle: what it cuts off, and whether it is turned or mirrored. */
export function shownAs(picture: XmlElement): Pick<ShownImage, "crop" | "turned"> {
  const crop = cropOf(picture);
  const xfrm = child(child(picture, "p:spPr") ?? picture, "a:xfrm");
  const turned =
    (numberAttr(xfrm, "rot") ?? 0) !== 0 ||
    [xfrm?.attrs.flipH, xfrm?.attrs.flipV].some((flip) => flip === "1" || flip === "true");
  return { ...(crop && { crop }), ...(turned && { turned }) };
}

/** How a group places its children: their rectangles mapped from its child space to its own. */
export function groupPlacing(group: XmlElement, placing: Placing): Placing {
  const xfrm = child(child(group, "p:grpSpPr") ?? group, "a:xfrm");
  const outer = rectOf(xfrm);
  const inner = rectOf(xfrm, true);
  if (!outer || !inner) return placing;
  const sx = inner.cx === 0 ? 1 : outer.cx / inner.cx;
  const sy = inner.cy === 0 ? 1 : outer.cy / inner.cy;
  return (rect) =>
    placing({
      x: outer.x + (rect.x - inner.x) * sx,
      y: outer.y + (rect.y - inner.y) * sy,
      cx: rect.cx * sx,
      cy: rect.cy * sy,
    });
}
