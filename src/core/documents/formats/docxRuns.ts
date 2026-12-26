/** The words a Word paragraph's runs show, and what else stands among them (./docx). */

import { shiftedDigits } from "../tableCells";
import { legacyBoxIn, symbolBoxOf } from "./docxControls";
import { mathText } from "./mathText";
import { child, elements, local, type XmlElement } from "./xml";

/**
 * The comments a paragraph refers to, by id, in order: by their reference marks, and where their
 * ranges start; and what it draws.
 */
export interface RunMarks {
  references: string[];
  starts: string[];
  /** The drawings and older pictures in it. */
  drawings?: XmlElement[];
  /** Chart relationship ids (`c:chart/@r:id`) inside drawings in this paragraph. */
  charts?: string[];
  /** Its text boxes, which are lines of their own; read in place where there is no list for them. */
  boxes?: XmlElement[];
  /** The fields open where it is read: whether the words there are a field's code or its result. */
  fields?: ("code" | "result")[];
  /** Whether a run is hidden, by its properties: its words then go into `hidden`, not into the text. */
  hides?: (rPr: XmlElement | undefined) => boolean;
  hidden?: string[];
}

/** What a run holds that is read as text. */
const RUN_WORDS = new Set(["t", "tab", "br", "cr", "noBreakHyphen", "ffData", "oMath", "drawing"]);

/** The text of run content; the comments it refers to go into `marks`. */
export function runText(
  node: XmlElement,
  marks: RunMarks,
  raisedStyles?: ReadonlySet<string>,
): string {
  let text = "";
  for (const element of elements(node)) {
    const name = local(element.name);
    // A field's code can hold another field, whose result isn't shown: { IF { PAGE } = 1 … }.
    if (RUN_WORDS.has(name) && marks.fields?.includes("code")) continue;
    switch (name) {
      case "t":
        text += element.children.filter((part) => typeof part === "string").join("");
        break;
      case "tab":
        text += "\t";
        break;
      case "br":
      case "cr":
        text += "\n";
        break;
      case "noBreakHyphen":
        text += "-";
        break;
      case "r": {
        const rPr = child(element, "w:rPr");
        if (marks.hides?.(rPr)) {
          marks.fields ??= [];
          const { references, starts, fields } = marks;
          const words = runText(element, { references, starts, fields }, raisedStyles);
          if (words.trim()) marks.hidden?.push(words);
          break;
        }
        const align = rPr && child(rPr, "w:vertAlign")?.attrs["w:val"];
        const styleId = rPr && child(rPr, "w:rStyle")?.attrs["w:val"];
        const position = Number((rPr && child(rPr, "w:position")?.attrs["w:val"]) ?? 0);
        const raised =
          align === "superscript" ||
          position > 0 ||
          (styleId !== undefined && raisedStyles?.has(styleId) === true);
        const lowered = align === "subscript" || position < 0;
        const read = runText(element, marks, raisedStyles);
        text += raised || lowered ? shiftedDigits(read, raised) : read;
        break;
      }
      case "AlternateContent": {
        // The same content twice (DrawingML and a VML fallback): read the first choice only.
        const choice = elements(element)[0];
        if (choice) text += runText(choice, marks, raisedStyles);
        break;
      }
      case "commentReference":
      case "commentRangeStart": {
        const id = element.attrs["w:id"];
        const list = name === "commentReference" ? marks.references : marks.starts;
        if (id !== undefined) list.push(id);
        break;
      }
      case "fldChar": {
        text += runText(element, marks, raisedStyles);
        marks.fields ??= [];
        const { fields } = marks;
        const type = element.attrs["w:fldCharType"];
        if (type === "begin") fields.push("code");
        else if (type === "separate") fields.splice(-1, 1, "result");
        else if (type === "end") fields.pop();
        break;
      }
      case "oMath":
        text += mathText(
          element,
          marks.hides ? { hides: marks.hides, hidden: marks.hidden } : undefined,
        );
        break;
      case "txbxContent":
        if (marks.boxes) marks.boxes.push(element);
        else
          text += elements(element)
            .map((each) => ` ${runText(each, marks, raisedStyles)}`)
            .join("");
        break;
      case "del":
      case "moveFrom":
      case "rt":
      case "delText":
      case "instrText":
      case "pPr":
      case "rPr":
      case "footnoteReference":
      case "endnoteReference":
        break;
      case "ffData":
        text += legacyBoxIn(element) ?? "";
        break;
      case "sdt":
        text += symbolBoxOf(element) ?? runText(element, marks, raisedStyles);
        break;
      case "drawing":
      case "pict":
        marks.drawings?.push(element);
        text += runText(element, marks, raisedStyles);
        break;
      case "chart": {
        const id = element.attrs["r:id"];
        if (id) marks.charts?.push(id);
        break;
      }
      default:
        // r, hyperlink, ins, smartTag, fldSimple, sdtContent, …
        text += runText(element, marks, raisedStyles);
    }
  }
  return text;
}

/** The text of some of a document's XML, as it is read: without deleted text or field instructions. */
export const textIn = (node: XmlElement): string => runText(node, { references: [], starts: [] });
