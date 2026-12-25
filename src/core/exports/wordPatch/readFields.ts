import { walk, type XmlElement } from "../../documents/formats/xml";
import { parentsOf, startOf } from "../packagePatch/text";

export interface Field {
  /** Its instruction's first word, in capitals: "REF", "NOTEREF". */
  type: string;
  /** All of it: " =SUM(ABOVE) ". */
  instruction: string;
  /** The bookmark it names, for a REF, PAGEREF or NOTEREF. */
  bookmark: string | null;
  switches: Set<string>;
  /** Its `w:fldChar` begin, or its `w:fldSimple`: where it is marked dirty. */
  begin: XmlElement;
  /** Its `w:fldChar` end, or its `w:fldSimple`. */
  end: XmlElement;
  /** Locked against updating (`w:fldLock`): Word keeps its result as it is, and so must an export. */
  locked: boolean;
  /** The texts of its result, its own and not a field's inside it. */
  result: XmlElement[];
  /** Its result holds another field, so it is never written again, only marked. */
  nested: boolean;
}

export const textIn = (element: XmlElement) =>
  element.children.filter((part): part is string => typeof part === "string").join("");

/** A field as a part is read: its instruction, and the texts of its result that are its own. */
interface Read {
  begin: XmlElement;
  end: XmlElement | null;
  instruction: string;
  separated: boolean;
  result: XmlElement[];
  nested: boolean;
}

function fieldOf(read: Read): Field | null {
  const { begin, end, result, nested } = read;
  if (!end) return null;
  const words = read.instruction.trim().split(/\s+/);
  const type = (words[0] ?? "").toUpperCase();
  const switches = new Set<string>();
  for (const [at, word] of words.entries()) {
    if (!word.startsWith("\\")) continue;
    const name = word.slice(1).toLowerCase();
    switches.add(name === "*" ? `*${(words[at + 1] ?? "").toUpperCase()}` : name);
  }
  const bookmark = type === "TOC" ? null : words[1] && !words[1].startsWith("\\") ? words[1] : null;
  const lock = begin.attrs["w:fldLock"];
  const locked = lock !== undefined && !["false", "0", "off"].includes(lock);
  return {
    type,
    instruction: read.instruction,
    bookmark,
    switches,
    begin,
    end,
    locked,
    result,
    nested,
  };
}

/**
 * The fields of a part that have an end, in the order they begin. A text of a result is the
 * innermost field's: a simple field (`w:fldSimple`) holds what is inside it, a complex one what is
 * between its separate and its end.
 */
export function readFields(root: XmlElement): Field[] {
  const parents = parentsOf(root);
  const read: Read[] = [];
  const simple = new Map<XmlElement, Read>();
  const open: Read[] = [];
  /** The field whose result an element is in: the innermost of the simple field around it and the open one. */
  const ownerOf = (element: XmlElement): Read | undefined => {
    let around: Read | undefined;
    for (let at = parents.get(element); at && !around; at = parents.get(at))
      around = simple.get(at);
    const top = open.at(-1);
    const inner = !around || (top && startOf(top.begin) > startOf(around.begin)) ? top : around;
    return inner?.separated ? inner : undefined;
  };
  for (const element of walk(root)) {
    const top = open.at(-1);
    const kind = element.name === "w:fldChar" ? element.attrs["w:fldCharType"] : undefined;
    if (element.name === "w:fldSimple" || kind === "begin") {
      const outer = ownerOf(element);
      if (outer) outer.nested = true;
      const whole = element.name === "w:fldSimple";
      const field: Read = {
        begin: element,
        end: whole ? element : null,
        instruction: whole ? (element.attrs["w:instr"] ?? "") : "",
        separated: whole,
        result: [],
        nested: false,
      };
      read.push(field);
      if (whole) simple.set(element, field);
      else open.push(field);
    } else if (kind === "separate" && top) top.separated = true;
    else if (kind === "end" && top) {
      top.end = element;
      open.pop();
    } else if (element.name === "w:instrText" && top && !top.separated) {
      top.instruction += textIn(element);
    } else if (element.name === "w:t") {
      ownerOf(element)?.result.push(element);
    }
  }
  return read.flatMap((each) => fieldOf(each) ?? []);
}
