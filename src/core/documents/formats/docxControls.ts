/** What a Word import reads of content controls: those nobody filled in, and tables with some in them. */
import type { WordAtomInfo } from "../../api";
import { child, descendants, elements, onOff, textOf, type XmlElement } from "./xml";

/** Whether a control still shows its prompt: a field to fill in, not the writer's words (#4978). */
export const isUnfilled = (sdt: XmlElement): boolean => {
  const properties = child(sdt, "w:sdtPr");
  return onOff(properties && child(properties, "w:showingPlcHdr")) === true;
};

export const holdsUnfilled = (element: XmlElement): boolean =>
  [element, ...descendants(element, "w:sdt")].some(isUnfilled);

/** What the import keeps of a control: that nobody filled it in, that it is a drop-down. */
export function controlInfo(sdt: XmlElement, prompt = isUnfilled(sdt)): WordAtomInfo | null {
  const properties = child(sdt, "w:sdtPr") ?? sdt;
  const choice = ["w:dropDownList", "w:comboBox"].some((name) => child(properties, name));
  return prompt || choice ? { ...(prompt && { prompt }), ...(choice && { choice }) } : null;
}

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

const signOf = (ticked: boolean) => (ticked ? "☒" : "☐");

/** What a legacy check box under `field` shows, ☒ or ☐; undefined where there is none. */
export function legacyBoxIn(field: XmlElement): string | undefined {
  const box = descendants(field, "w:checkBox")[0];
  return box && signOf(onOff(child(box, "w:checked") ?? child(box, "w:default")) ?? false);
}

/** What a check box control shows where its sign is a symbol, which has no text; undefined for any other. */
export function symbolBoxOf(sdt: XmlElement): string | undefined {
  const box = descendants(sdt, "w14:checkbox")[0];
  if (!box || descendants(sdt, "w:t").some((words) => textOf(words).trim() !== ""))
    return undefined;
  const checked = child(box, "w14:checked")?.attrs["w14:val"];
  return signOf(checked === "1" || checked === "true");
}
