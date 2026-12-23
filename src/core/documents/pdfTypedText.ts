import type { PDFPageProxy } from "pdfjs-dist";
import { SAYS } from "../../shared/inlineText";
import type { PdfJs } from "./pdfjs";

/** What a comment tool puts on a page for its reader to read there; a sticky note opens beside it. */
const TYPED = new Set(["FreeText", "Stamp"]);

const unicodeOf = (glyph: unknown): string =>
  typeof glyph === "object" && glyph !== null && "unicode" in glyph ? String(glyph.unicode) : "";

/** The words of each text box and stamp put on the page, which its own text doesn't hold (#5099). */
export async function typedOnto(
  page: Pick<PDFPageProxy, "getAnnotations" | "getOperatorList">,
  ops: PdfJs["OPS"],
): Promise<string[]> {
  const put = (await page.getAnnotations()).filter(({ subtype }) => TYPED.has(subtype));
  if (put.length === 0) return [];
  const { fnArray, argsArray } = await page.getOperatorList();
  const drawn = new Map<unknown, string>();
  let open: unknown = null;
  fnArray.forEach((op, index) => {
    const args: unknown[] = Array.isArray(argsArray[index]) ? argsArray[index] : [];
    if (op === ops.beginAnnotation) open = args[0];
    else if (op === ops.endAnnotation) open = null;
    else if (op === ops.showText && open !== null)
      drawn.set(open, (drawn.get(open) ?? "") + args.flat().map(unicodeOf).join(""));
  });
  return put
    .map(({ id, textContent }) => drawn.get(id) ?? (textContent ?? []).join("\n"))
    .filter((words) => SAYS.test(words));
}
