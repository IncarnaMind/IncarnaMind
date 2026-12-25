/** The hidden text of a Word file (`w:vanish`), which its pages don't show and nothing reads (#5198). */
import type { WordStyleTable } from "./wordStyleTable";
import { child, elements, onOff, type XmlElement } from "./xml";
import { openPackage } from "./zip";

/** Whether the words of a run with `rPr` are hidden, in a paragraph of the style `paragraphStyle`. */
export type HidesRun = (rPr: XmlElement | undefined, paragraphStyle: string | undefined) => boolean;

const hiddenIn = (rPr: XmlElement | undefined) => onOff(rPr && child(rPr, "w:vanish"));

export function hidesRuns(table: WordStyleTable): HidesRun {
  const known = new Map<string, boolean>();
  const styleHides = (type: "paragraph" | "character", id: string | null): boolean => {
    const key = `${type}:${id}`;
    let hides = known.get(key);
    if (hides === undefined) {
      const said = table.chain(type, id).map(({ element }) => hiddenIn(child(element, "w:rPr")));
      hides = said.find((each) => each !== undefined) === true;
      known.set(key, hides);
    }
    return hides;
  };
  const defaults = table.docDefaults && child(table.docDefaults, "w:rPrDefault");
  const byDefault = hiddenIn(defaults && child(defaults, "w:rPr")) === true;
  return (rPr, paragraphStyle) => {
    const direct = hiddenIn(rPr);
    if (direct !== undefined) return direct;
    const paragraph = styleHides("paragraph", paragraphStyle ?? table.defaultOf("paragraph"));
    const character = styleHides(
      "character",
      (rPr && child(rPr, "w:rStyle")?.attrs["w:val"]) ?? null,
    );
    // Each level of styles that hides switches what the levels before it gave (ECMA-376 §17.7.3).
    return byDefault !== (paragraph !== character);
  };
}

const WORDS = new Set([
  "w:t",
  "w:tab",
  "w:ptab",
  "w:br",
  "w:cr",
  "w:noBreakHyphen",
  "w:softHyphen",
  "w:sym",
]);
const BESIDES = new Set(["w:rPr", "w:lastRenderedPageBreak", "w:commentReference"]);

/** Whether a run holds words, and nothing else but a comment's mark: no field's, note's or picture. */
export const holdsOnlyWords = (run: XmlElement): boolean =>
  elements(run).some(({ name }) => name === "w:t") &&
  elements(run).every(({ name }) => WORDS.has(name) || BESIDES.has(name));

const HIDES = /<(?:[\w.-]+:)?vanish[\s/>]/u;
/** Parts that hold no words of the file's own. */
const NOT_TEXT = /(?:^|\/)(?:media|embeddings|fonts)\//u;

/** Whether a .docx says anywhere that text is hidden: in its words, its styles or its numbering. */
export async function mayHideText(bytes: Uint8Array): Promise<boolean> {
  try {
    const zip = openPackage(bytes);
    for (const name of zip.names()) {
      if (!NOT_TEXT.test(name) && HIDES.test((await zip.readText(name)) ?? "")) return true;
    }
    return false;
  } catch {
    return true;
  }
}
