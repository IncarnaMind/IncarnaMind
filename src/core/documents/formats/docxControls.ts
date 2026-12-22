/** What a Word import reads of content controls: those nobody filled in, and tables with some in them. */
import { child, descendants, elements, onOff, type XmlElement } from "./xml";

/** Whether a control still shows its prompt: a field to fill in, not the writer's words (#4978). */
export const isUnfilled = (sdt: XmlElement): boolean => {
  const properties = child(sdt, "w:sdtPr");
  return onOff(properties && child(properties, "w:showingPlcHdr")) === true;
};

export const holdsUnfilled = (element: XmlElement): boolean =>
  [element, ...descendants(element, "w:sdt")].some(isUnfilled);

/**
 * A table's rows and each row's cells, past the controls and custom XML that may wrap them; the runs
 * of those nobody filled in go into `prompts`.
 */
export function rowsOf(
  tbl: XmlElement,
  prompts: Set<XmlElement>,
  other: (element: XmlElement) => void,
): { element: XmlElement; cells: XmlElement[] }[] {
  const rows: { element: XmlElement; cells: XmlElement[] }[] = [];
  const unwrap = (node: XmlElement, name: string, into: XmlElement[]) => {
    for (const element of elements(node)) {
      if (element.name === name) into.push(element);
      else if (element.name === "w:sdt") {
        if (isUnfilled(element)) for (const run of descendants(element, "w:r")) prompts.add(run);
        unwrap(child(element, "w:sdtContent") ?? element, name, into);
      } else if (element.name === "w:customXml") unwrap(element, name, into);
      else other(element);
    }
  };
  const trs: XmlElement[] = [];
  unwrap(tbl, "w:tr", trs);
  for (const tr of trs) {
    const cells: XmlElement[] = [];
    unwrap(tr, "w:tc", cells);
    if (cells.length > 0) rows.push({ element: tr, cells });
  }
  return rows;
}
