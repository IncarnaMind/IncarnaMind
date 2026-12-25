import type { PDFPageProxy } from "pdfjs-dist";
import { textItemOf } from "./tables";

const levelIn = (items: readonly object[]) =>
  items.reduce((count, item) => count + (textItemOf(item)?.level ? 1 : 0), 0);

/**
 * A page's text items where they stand once the page has the quarter turns it is shown with: a wide
 * page is often stored on its side, so its lines and rows aren't level in the page's own space
 * (#5198). A page whose text is level without its turns keeps its items.
 */
export function itemsAsShown<Item extends object>(page: PDFPageProxy, items: Item[]): Item[] {
  if (page.rotate % 360 === 0) return items;
  const { transform, height } = page.getViewport({ scale: 1 });
  const [a = 1, b = 0, c = 0, d = -1, e = 0, f = 0] = transform.map(Number);
  const turned = items.map((item) => {
    if (!("transform" in item) || !Array.isArray(item.transform)) return item;
    const [ia = 0, ib = 0, ic = 0, id = 0, x = 0, y = 0] = item.transform.map(Number);
    return {
      ...item,
      transform: [
        a * ia + c * ib,
        -b * ia - d * ib,
        a * ic + c * id,
        -b * ic - d * id,
        a * x + c * y + e,
        height - (b * x + d * y + f),
      ],
    };
  });
  return levelIn(turned) > levelIn(items) ? turned : items;
}
