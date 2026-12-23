import type { Item } from "../../../../core/documents/formats/pptxDrawing";
import type { ShapeBox } from "../../../../core/exports/pptxPatch/shapeEdit";

/** A path's indexes: "3" is the slide's fourth item, "3.1" the second in that group. */
export const indexesOf = (path: string) => path.split(".").map(Number);

/** The item at a path, and where the group it is in starts on the slide. */
export function located(
  items: readonly Item[],
  path: string,
): { item: Item; origin: { x: number; y: number } } | null {
  let origin = { x: 0, y: 0 };
  let list = items;
  let found: Item | undefined;
  for (const [depth, index] of indexesOf(path).entries()) {
    found = list[index];
    if (!found) return null;
    if (depth < indexesOf(path).length - 1) {
      if (found.kind !== "group") return null;
      origin = { x: origin.x + found.box.x, y: origin.y + found.box.y };
      list = found.children;
    }
  }
  return found ? { item: found, origin } : null;
}

/** An item's box on the slide. */
export function slideBox(items: readonly Item[], path: string): ShapeBox | null {
  const at = located(items, path);
  return at
    ? {
        x: at.origin.x + at.item.box.x,
        y: at.origin.y + at.item.box.y,
        w: at.item.box.w,
        h: at.item.box.h,
      }
    : null;
}
