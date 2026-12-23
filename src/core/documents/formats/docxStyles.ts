/** What the text of a Word file is read with from its styles: which are headings, and which set a run raised. */
import { headingLevelOfStyleName } from "../../../shared/wordStyles";
import type { WordStyleTable } from "./wordStyleTable";
import { child, type XmlElement } from "./xml";

/**
 * The heading level a paragraph style gives (from 1; 0 for a Title), by its
 * name ("heading N"), so localised style ids work, or its outline level; null
 * for a style that isn't a heading's.
 */
export function headingLevelOf(style: XmlElement): number | null {
  const named = headingLevelOfStyleName(child(style, "w:name")?.attrs["w:val"] ?? "");
  if (named !== null) return named;
  const outline = child(child(style, "w:pPr") ?? style, "w:outlineLvl")?.attrs["w:val"];
  if (outline !== undefined && Number(outline) < 9) return Number(outline) + 1;
  return null;
}

/** A paragraph's heading level: its own outline level wins over its style chain's; level 9 is body text. */
export function paragraphHeadingLevel(
  styles: WordStyleTable,
  styleId: string | null,
  pPr: XmlElement | undefined,
): number | null {
  const outline = pPr && child(pPr, "w:outlineLvl")?.attrs["w:val"];
  if (outline !== undefined) return Number(outline) < 9 ? Number(outline) + 1 : null;
  for (const style of styles.chain("paragraph", styleId)) {
    const level = headingLevelOf(style.element);
    if (level !== null) return level;
  }
  return null;
}

/** Style id → heading level (from 1), and the character styles that set a run raised. */
export interface DocxStyles {
  levels: Map<string, number>;
  raised: Set<string>;
  /** The number drawn before each paragraph of the body that has one. */
  numbers?: ReadonlyMap<XmlElement, string>;
}

const setsRaised = (style: XmlElement): boolean => {
  const rPr = child(style, "w:rPr");
  const align = rPr && child(rPr, "w:vertAlign")?.attrs["w:val"];
  const position = Number((rPr && child(rPr, "w:position")?.attrs["w:val"]) ?? 0);
  return align === "superscript" || position > 0;
};

export function docxStyles(table: WordStyleTable): DocxStyles {
  const levels = new Map<string, number>();
  const raised = new Set<string>();
  for (const style of table.styles) {
    if (style.type === "paragraph") {
      const level = headingLevelOf(style.element);
      if (level !== null) levels.set(style.id, level);
    }
    if (table.chain(style.type, style.id).some((each) => setsRaised(each.element))) {
      raised.add(style.id);
    }
  }
  return { levels, raised };
}
