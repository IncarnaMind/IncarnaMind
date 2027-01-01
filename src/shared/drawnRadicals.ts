/**
 * The radicals macOS's Songti and Heiti map to another ideograph's glyph (#5023). In a PDF printed
 * with one, every 口 on the page is ⼜ (又) in its text: which character it is shows only in the
 * font's name.
 */
import type { PDFPageProxy } from "pdfjs-dist";
import type { TextContent } from "pdfjs-dist/types/src/display/api";

const DRAWN_AS: readonly (readonly [font: RegExp, ideographs: ReadonlyMap<string, string>])[] = [
  [/STSong/, new Map([["\u2f1c", "口"]])],
  [
    /STHeiti/,
    new Map([
      ["\u2f32", "广"],
      ["\u2fb6", "飘"],
      ["\u2fd0", "鼸"],
    ]),
  ],
  // Noto/Source Han SC draws 户 (U+6237) with the glyph of radical ⼾ (U+2F3E), whose NFKC is 戶 (U+6236).
  [
    /Noto\s*(?:Sans|Serif)\s*(?:CJK\s*)?SC|Source\s*Han\s*(?:Sans|Serif)\s*(?:SC|CN)/i,
    new Map([["\u2f3e", "户"]]),
  ],
];

const EVERY = new Map(DRAWN_AS.flatMap(([, ideographs]) => [...ideographs]));
const REDRAWN = new RegExp(`[${[...EVERY.keys()].join("")}]`, "gu");
const READ_AS = new Map(
  [...EVERY].flatMap(([radical, drawn]) => {
    const read = radical.normalize("NFKC");
    return [[radical, read] as const, [drawn, read] as const];
  }),
);
const EITHER = new RegExp(`[${[...READ_AS.keys()].join("")}]`, "gu");
const RADICAL = /[\u2f00-\u2fd5]/u;

/** The ideograph `font` draws for a radical, if it is one of these. */
export const drawnIdeograph = (radical: string, font: string): string | undefined =>
  DRAWN_AS.find(([name]) => name.test(font))?.[1].get(radical);

const holdsRedrawn = (text: string) => text.search(REDRAWN) >= 0;

/** How long a page's fonts are waited for: one that never comes leaves its text as it is. */
const FONT_WAIT_MS = 5_000;

/**
 * The name in the file of a font of the page: pdf.js gives it only with what the page draws, and
 * only for a PDF opened with `fontExtraProperties`.
 */
async function fontName(page: PDFPageProxy, id: string): Promise<string> {
  if (!page.commonObjs.has(id)) await page.getOperatorList();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const font = await Promise.race([
    new Promise<unknown>((resolve) => page.commonObjs.get(id, resolve)),
    new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), FONT_WAIT_MS);
    }),
  ]);
  clearTimeout(timer);
  return typeof font === "object" && font !== null && "name" in font ? String(font.name) : "";
}

/** A page's text layer, those radicals as the ideographs the page shows. */
export async function pageTextContent(page: PDFPageProxy): Promise<TextContent> {
  const content = await page.getTextContent();
  const ids = new Set(
    content.items.flatMap((item) => ("str" in item && holdsRedrawn(item.str) ? item.fontName : [])),
  );
  if (ids.size === 0) return content;
  const names = new Map<string, string>();
  for (const id of ids) names.set(id, await fontName(page, id));
  return {
    ...content,
    items: content.items.map((item) =>
      "str" in item && holdsRedrawn(item.str)
        ? {
            ...item,
            str: item.str.replace(
              REDRAWN,
              (radical) => drawnIdeograph(radical, names.get(item.fontName) ?? "") ?? radical,
            ),
          }
        : item,
    ),
  };
}

/** A text with 口 and ⼜ alike as 又, to compare words read before the radicals were with words read since. Same length. */
export const drawnAlike = (text: string): string =>
  text.replace(EITHER, (char) => READ_AS.get(char) ?? char);

/**
 * A text as it was read before: a Citation or highlight made then quotes 出又 or 出⼜ where the page
 * shows 出口. Null for a text that isn't from such a PDF: its other radicals show it (⽐ for 比), or
 * the quote's own.
 */
export function asReadBefore(text: string, quote: string): string | null {
  if (!RADICAL.test(text) && !holdsRedrawn(quote)) return null;
  const before = drawnAlike(text);
  return before === text ? null : before;
}
