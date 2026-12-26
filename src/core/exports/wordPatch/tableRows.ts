import { child, elements, type XmlElement } from "../../documents/formats/xml";
import { closeTag, endOf, openTag, type Splice, sliceOf, startOf } from "../packagePatch/text";
import { Properties } from "./properties";

/** CT_TcPr's children, in order. */
const CELL_ORDER = [
  "w:cnfStyle",
  "w:tcW",
  "w:gridSpan",
  "w:hMerge",
  "w:vMerge",
  "w:tcBorders",
  "w:shd",
  "w:noWrap",
  "w:tcMar",
  "w:textDirection",
  "w:tcFitText",
  "w:vAlign",
  "w:hideMark",
  "w:headers",
  "w:cellIns",
  "w:cellDel",
  "w:cellMerge",
  "w:tcPrChange",
];

/** CT_TrPr's children, in schema order. */
const ROW_ORDER = [
  "w:cnfStyle",
  "w:divId",
  "w:gridBefore",
  "w:gridAfter",
  "w:wBefore",
  "w:wAfter",
  "w:cantSplit",
  "w:trHeight",
  "w:tblHeader",
  "w:tblCellSpacing",
  "w:jc",
  "w:hidden",
  "w:ins",
  "w:del",
  "w:trPrChange",
];

/** The properties of a wrapper (a content control's, custom XML's), written when it is opened. */
const WRAPPER_PROPERTIES = new Set(["w:sdtPr", "w:sdtEndPr", "w:customXmlPr"]);

/** Removes a resolved row-level tracked change (`w:ins` or `w:del`) from `tr`'s `w:trPr`. */
export function removeRowMark(text: string, tr: XmlElement, name: "w:ins" | "w:del"): Splice[] {
  const trPr = child(tr, "w:trPr");
  if (!trPr) return [];
  const props = Properties.ofOrder("w:trPr", sliceOf(text, trPr), ROW_ORDER);
  props.remove(name);
  return props.changed ? [{ from: startOf(trPr), to: endOf(trPr), text: props.toXml() }] : [];
}

/**
 * Wrappers (content controls, custom XML) around rows or cells as a table is
 * written again: opened and closed so that exactly those a row or cell was in
 * are open. One closed once isn't opened again, so its id isn't written twice.
 */
export class Wrapping {
  private open: XmlElement[] = [];
  private readonly closed = new Set<XmlElement>();

  constructor(private readonly text: string) {}

  to(chain: readonly XmlElement[]): string {
    const wanted = chain.filter((each) => this.open.includes(each) || !this.closed.has(each));
    let same = 0;
    while (same < this.open.length && same < wanted.length && this.open[same] === wanted[same])
      same++;
    let xml = "";
    for (let at = this.open.length - 1; at >= same; at--) {
      const element = this.open[at] as XmlElement;
      xml += closeTag(element);
      this.closed.add(element);
    }
    for (const element of wanted.slice(same)) {
      xml += openTag(this.text, element);
      for (const each of elements(element)) {
        if (WRAPPER_PROPERTIES.has(each.name)) xml += sliceOf(this.text, each);
      }
    }
    this.open = wanted;
    return xml;
  }
}

/** A cell's properties, changed in place. */
export class CellProperties {
  private readonly properties: Properties;
  constructor(xml: string) {
    this.properties = Properties.ofOrder("w:tcPr", xml, CELL_ORDER);
  }
  set(name: string, xml: string): void {
    this.properties.set(name, xml);
  }
  remove(...names: string[]): void {
    this.properties.remove(...names);
  }
  toXml(): string {
    return this.properties.toXml() || "<w:tcPr/>";
  }
}
