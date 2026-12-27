import { crc32, inflateRawSync } from "node:zlib";
import { DOMParser, type Element, type Node } from "@xmldom/xmldom";
import {
  paragraphNumbers,
  readWordNumbering,
} from "../../src/core/documents/formats/wordNumbering";
import { readStyleTable } from "../../src/core/documents/formats/wordStyleTable";
import {
  child,
  descendants,
  elements,
  parseXml,
  textOf as textOfElement,
  type XmlElement,
} from "../../src/core/documents/formats/xml";

/**
 * The files in a ZIP archive (a .docx), by path. Checks each entry's CRC-32
 * and size, so a broken archive fails here rather than in Word.
 */
export function unzip(data: Uint8Array): Map<string, Buffer> {
  const buffer = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  const end = buffer.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (end < 0) throw new Error("Not a ZIP archive: no end of central directory.");
  const count = buffer.readUInt16LE(end + 10);
  let offset = buffer.readUInt32LE(end + 16);
  const files = new Map<string, Buffer>();
  for (let index = 0; index < count; index++) {
    if (buffer.readUInt32LE(offset) !== 0x02014b50) throw new Error("Bad central directory.");
    const method = buffer.readUInt16LE(offset + 10);
    const checksum = buffer.readUInt32LE(offset + 16);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const size = buffer.readUInt32LE(offset + 24);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const local = buffer.readUInt32LE(offset + 42);
    const name = buffer.toString("utf8", offset + 46, offset + 46 + nameLength);
    if (buffer.readUInt32LE(local) !== 0x04034b50) throw new Error(`Bad local header: ${name}`);
    const start = local + 30 + buffer.readUInt16LE(local + 26) + buffer.readUInt16LE(local + 28);
    const raw = buffer.subarray(start, start + compressedSize);
    const content = method === 8 ? inflateRawSync(raw) : raw;
    if (content.length !== size || crc32(content) !== checksum) {
      throw new Error(`Corrupt entry: ${name}`);
    }
    files.set(name, content);
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return files;
}

/** A text part of a .docx, which must be there. */
export function part(files: Map<string, Buffer>, name: string): string {
  const content = files.get(name);
  if (!content) throw new Error(`The package has no ${name}.`);
  return content.toString("utf8");
}

/** Each paragraph of a .docx with the number Word draws before it: "2.1 The fee…", or its text alone. */
export function numbersIn(data: Uint8Array): string[] {
  const files = unzip(data);
  const styles = readStyleTable(parseXml(part(files, "word/styles.xml")));
  const numbering = readWordNumbering(
    files.has("word/numbering.xml") ? parseXml(part(files, "word/numbering.xml")) : undefined,
    styles,
  );
  const paragraphs = descendants(parseXml(part(files, "word/document.xml")), "w:p");
  return paragraphNumbers(numbering, styles, paragraphs).map((number, index) => {
    const text = textOfElement(paragraphs[index] ?? { name: "", attrs: {}, children: [] });
    return number ? `${number.text} ${text}` : text;
  });
}

/**
 * Throws unless `xml` is well-formed: one root element, tags properly nested,
 * attributes quoted and unique, and no stray "<", ">" or "&" in text.
 */
export function checkWellFormed(xml: string): void {
  const markup =
    /<\?[^?]*\?>|<(\/?)([A-Za-z_][\w:.-]*)((?:\s+[A-Za-z_][\w:.-]*\s*=\s*(?:"[^"<]*"|'[^'<]*'))*)\s*(\/?)>/g;
  const stack: string[] = [];
  let roots = 0;
  let last = 0;
  const checkText = (text: string) => {
    if (/[<>]/.test(text) || /&(?!(amp|lt|gt|quot|apos|#\d+|#x[\da-f]+);)/i.test(text)) {
      throw new Error(`Malformed XML near: ${text.slice(0, 80)}`);
    }
  };
  for (const match of xml.matchAll(markup)) {
    checkText(xml.slice(last, match.index));
    last = match.index + match[0].length;
    if (match[0].startsWith("<?")) continue;
    const [, closing, name, attributes = "", selfClosing] = match;
    const names = [...attributes.matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)].map(
      (attribute) => {
        checkText((attribute[2] ?? attribute[3]) as string);
        return attribute[1];
      },
    );
    if (new Set(names).size !== names.length) throw new Error(`Repeated attribute on <${name}>.`);
    if (closing) {
      const open = stack.pop();
      if (open !== name) throw new Error(`</${name}> closes <${open}>.`);
    } else {
      if (stack.length === 0) roots++;
      if (!selfClosing) stack.push(name as string);
    }
  }
  checkText(xml.slice(last));
  if (stack.length > 0) throw new Error(`Unclosed <${stack.join(">, <")}>.`);
  if (roots !== 1) throw new Error(`Expected one root element, found ${roots}.`);
}

const decodeEntities = (text: string) =>
  text
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&");

/**
 * The text of some WordprocessingML: footnote references as "[n]", tabs and
 * line breaks as "\t" and "\n".
 */
export function textOf(xml: string): string {
  let text = "";
  const pieces =
    /<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>|<w:footnoteReference w:id="(\d+)"\/>|<w:tab\/>|<w:br\/>/g;
  for (const match of xml.matchAll(pieces)) {
    if (match[1] !== undefined) text += decodeEntities(match[1]);
    else if (match[2] !== undefined) text += `[${match[2]}]`;
    else text += match[0] === "<w:tab/>" ? "\t" : "\n";
  }
  return text;
}

export interface DocxParagraph {
  /** Its paragraph style, if it has one. */
  style?: string;
  /** Its list numbering: "numId/level". */
  list?: string;
  text: string;
}

/** The paragraphs of a document body or footnotes part, in order. */
export function paragraphsOf(xml: string): DocxParagraph[] {
  const paragraphs: DocxParagraph[] = [];
  for (const match of xml.matchAll(/<w:p>([\s\S]*?)<\/w:p>|<w:p\/>/g)) {
    const body = match[1] ?? "";
    const paragraph: DocxParagraph = { text: textOf(body) };
    const style = /<w:pStyle w:val="([^"]+)"\/>/.exec(body)?.[1];
    if (style) paragraph.style = style;
    const list = /<w:numPr><w:ilvl w:val="(\d+)"\/><w:numId w:val="(\d+)"\/><\/w:numPr>/.exec(body);
    if (list) paragraph.list = `${list[2]}/${list[1]}`;
    paragraphs.push(paragraph);
  }
  return paragraphs;
}

/** One character of a paragraph as Word shows it, and its run's properties. */
export interface RunCharacter {
  char: string;
  /** Each property written out with its attributes sorted, the properties sorted; a tracked format change left out. */
  format: string[];
  /** In a field's result, which Word writes, rather than in the paragraph's own text. */
  field: boolean;
}

const writtenOut = (element: XmlElement): string =>
  `${element.name}{${Object.entries(element.attrs)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => `${key}=${value}`)
    .join(" ")}}[${elements(element).map(writtenOut).join(",")}]`;

const RUN_CHARACTERS: Readonly<Record<string, string>> = {
  "w:tab": "\t",
  "w:br": "\n",
  "w:cr": "\n",
  "w:noBreakHyphen": "‑",
  "w:softHyphen": "­",
};
const NOT_SHOWN = new Set(["w:p", "w:pPr", "w:del", "w:moveFrom", "w:txbxContent"]);

/**
 * A paragraph's own characters as Word shows them, each with its run's properties: not a nested
 * paragraph's (a text box's), nor deleted text. For telling which formatting an edit kept.
 */
export function runCharacters(p: XmlElement): RunCharacter[] {
  const out: RunCharacter[] = [];
  /** Each complex field open here: whether its result has begun. */
  const open: boolean[] = [];
  const visit = (node: XmlElement, simple: boolean) => {
    for (const each of elements(node)) {
      if (NOT_SHOWN.has(each.name)) continue;
      if (each.name !== "w:r") {
        visit(each, simple || each.name === "w:fldSimple");
        continue;
      }
      const rPr = child(each, "w:rPr");
      const format = (rPr ? elements(rPr) : [])
        .filter((property) => property.name !== "w:rPrChange")
        .map(writtenOut)
        .sort();
      for (const inner of elements(each)) {
        const kind = inner.name === "w:fldChar" ? inner.attrs["w:fldCharType"] : undefined;
        if (kind === "begin") open.push(false);
        else if (kind === "separate" && open.length > 0) open[open.length - 1] = true;
        else if (kind === "end") open.pop();
        const text =
          inner.name === "w:t"
            ? inner.children.filter((piece): piece is string => typeof piece === "string").join("")
            : RUN_CHARACTERS[inner.name];
        const field = simple || open.includes(true);
        for (const char of text ?? "") out.push({ char, format, field });
      }
    }
  };
  visit(p, false);
  return out;
}

/** The text of each footnote in footnotes.xml, by id, leaving out Word's separators. */
export function footnotesOf(xml: string): Record<string, string> {
  const footnotes: Record<string, string> = {};
  for (const match of xml.matchAll(/<w:footnote w:id="(\d+)">([\s\S]*?)<\/w:footnote>/g)) {
    footnotes[match[1] as string] = textOf(match[2] as string).trim();
  }
  return footnotes;
}

const childElements = (node: Node): Element[] => {
  const found: Element[] = [];
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (child.nodeType === 1) found.push(child as Element);
  }
  return found;
};

const named = (node: Node, name: string) =>
  childElements(node).find((each) => each.nodeName === name);

/** Every tracked change accepted, or every one rejected: what each drops, and which text it shows. */
const VIEWS = {
  accepted: { gone: ["w:del", "w:moveFrom"], text: ["w:t"] },
  rejected: { gone: ["w:ins", "w:moveTo"], text: ["w:t", "w:delText"] },
} as const;
type View = keyof typeof VIEWS;

/** A paragraph's text in a view: a footnote's mark as [*], a text box's left out. */
function viewText(paragraph: Element, view: View): string {
  const { gone, text: texts } = VIEWS[view];
  let text = "";
  const visit = (node: Node) => {
    for (const child of childElements(node)) {
      const name = child.nodeName;
      if (
        ["w:pPr", "w:rPr", "w:txbxContent", "mc:Fallback"].includes(name) ||
        (gone as readonly string[]).includes(name)
      )
        continue;
      if ((texts as readonly string[]).includes(name)) text += child.textContent ?? "";
      else if (name === "w:tab") text += "\t";
      else if (name === "w:br") text += "\n";
      else if (name === "w:footnoteReference") text += "[*]";
      else visit(child);
    }
  };
  visit(paragraph);
  return text;
}

/**
 * The body's paragraphs as Word shows them with every tracked change
 * accepted (#107): insertions kept, deletions gone, a row deleted gone, and a
 * paragraph whose mark is deleted run into the next one in its cell or the
 * body. Table cells' paragraphs come in order, row by row. Walked with a
 * stack of its own: a table can nest thousands deep.
 */
export function acceptedParagraphs(documentXml: string): string[] {
  return paragraphsIn(documentXml, "accepted");
}

/** The body's paragraphs with every tracked change rejected: insertions gone, deletions kept, as `acceptedParagraphs` the other way. */
export function rejectedParagraphs(documentXml: string): string[] {
  return paragraphsIn(documentXml, "rejected");
}

function paragraphsIn(documentXml: string, view: View): string[] {
  const goneMark = VIEWS[view].gone[0];
  const document = new DOMParser().parseFromString(documentXml, "text/xml");
  const body = document.documentElement && named(document.documentElement, "w:body");
  const lines: string[] = [];
  let pending: { text: string; parent: Node | null } | null = null;
  const flush = () => {
    if (pending) lines.push(pending.text);
    pending = null;
  };
  const stack: Element[] = body ? childElements(body).reverse() : [];
  while (stack.length > 0) {
    const node = stack.pop() as Element;
    if (node.nodeName === "w:p") {
      if (pending && pending.parent !== node.parentNode) flush();
      const text: string = (pending?.text ?? "") + viewText(node, view);
      const mark = named(named(node, "w:pPr") ?? node, "w:rPr");
      const markGone = mark?.parentNode?.nodeName === "w:pPr" && named(mark, goneMark);
      pending = { text, parent: node.parentNode };
      if (!markGone) flush();
      continue;
    }
    if (node.nodeName === "w:tr") {
      const trPr = named(node, "w:trPr");
      if (trPr && named(trPr, goneMark)) continue;
    }
    if (node.nodeName === "w:tc") {
      const tcPr = named(node, "w:tcPr");
      const cellGone = view === "accepted" ? "w:cellDel" : "w:cellIns";
      if (tcPr && named(tcPr, cellGone)) continue;
    }
    if (["w:tbl", "w:tr", "w:tc", "w:sdt", "w:sdtContent", "w:customXml"].includes(node.nodeName)) {
      if (node.nodeName === "w:tbl") flush();
      stack.push(...childElements(node).reverse());
    }
  }
  flush();
  return lines;
}

/** A field of a part, complex or simple: its instruction, the result it shows, and whether Word is asked to refresh it. */
export interface DocxField {
  instruction: string;
  result: string;
  dirty: boolean;
}

/** Each field of a part, in order, the part written on one line or several. */
export function fieldsOf(xml: string): DocxField[] {
  const texts = (from: string, tag: string) =>
    [...from.matchAll(new RegExp(`<${tag}[^>]*>([^<]*)</${tag}>`, "g"))].map((m) => m[1]).join("");
  const fields: (DocxField & { at: number })[] = [];
  for (const found of xml.matchAll(
    /<w:fldChar w:fldCharType="begin"([^>]*)\/>(.*?)<w:fldChar w:fldCharType="separate"\/>(.*?)<w:fldChar w:fldCharType="end"\/>/gs,
  )) {
    fields.push({
      at: found.index,
      instruction: texts(found[2] ?? "", "w:instrText").trim(),
      result: texts(found[3] ?? "", "w:t"),
      dirty: /w:dirty="(?:true|1)"/.test(found[1] ?? ""),
    });
  }
  for (const found of xml.matchAll(
    /<w:fldSimple w:instr="([^"]*)"([^>]*)>(.*?)<\/w:fldSimple>/gs,
  )) {
    fields.push({
      at: found.index,
      instruction: (found[1] ?? "").trim(),
      result: texts(found[3] ?? "", "w:t"),
      dirty: /w:dirty="(?:true|1)"/.test(found[2] ?? ""),
    });
  }
  return fields.sort((a, b) => a.at - b.at).map(({ at: _at, ...each }) => each);
}

const NOTEREF = /NOTEREF (_Ref\d+) \\f \\h /g;

/** The Word file's cross-references to footnotes, and what they point at and show. */
export function crossReferences(document: string) {
  const bookmarks = [
    ...document.matchAll(
      /<w:bookmarkStart w:id="(\d+)" w:name="([^"]+)"\/>(<w:r><w:rPr><w:rStyle w:val="[^"]*"\/><\/w:rPr><w:footnoteReference w:id="(\d+)"\/><\/w:r>)<w:bookmarkEnd w:id="\1"\/>/g,
    ),
  ].map((found) => ({ id: found[1], name: found[2], note: Number(found[4]) }));
  const results = [
    ...document.matchAll(
      /NOTEREF (_Ref\d+) \\f \\h <\/w:instrText><\/w:r><w:r><w:fldChar w:fldCharType="separate"\/><\/w:r><w:r><w:rPr><w:rStyle w:val="FootnoteReference"\/><\/w:rPr><w:t>(\d+)<\/w:t><\/w:r><w:r><w:fldChar w:fldCharType="end"\/><\/w:r>/g,
    ),
  ].map((found) => ({ name: found[1], shows: Number(found[2]) }));
  return {
    bookmarks,
    results,
    referenced: [...document.matchAll(NOTEREF)].map((found) => found[1]),
    marks: [...document.matchAll(/<w:footnoteReference w:id="(\d+)"\/>/g)].map((found) =>
      Number(found[1]),
    ),
    begins: [...document.matchAll(/w:fldCharType="begin"/g)].length,
    ends: [...document.matchAll(/w:fldCharType="end"/g)].length,
  };
}

/**
 * What the reader sees at every Citation mark in the text, in order: the note it points at, and
 * the number it shows, whether it is the note's own mark or a cross-reference to it.
 */
export function shownMarks(
  document: string,
): { mark: "reference" | "noteref"; note: number; shows: number }[] {
  const bookmarks = new Map(
    crossReferences(document).bookmarks.map((each) => [each.name, each.note]),
  );
  const marks: { mark: "reference" | "noteref"; note: number; shows: number }[] = [];
  const pattern =
    /<w:footnoteReference w:id="(\d+)"\/>|NOTEREF (_Ref\d+) \\f \\h <\/w:instrText><\/w:r><w:r><w:fldChar w:fldCharType="separate"\/><\/w:r><w:r><w:rPr><w:rStyle w:val="FootnoteReference"\/><\/w:rPr><w:t>(\d+)<\/w:t><\/w:r>/g;
  const numbers = new Map<number, number>();
  for (const found of document.matchAll(pattern)) {
    if (found[1] !== undefined) {
      const note = Number(found[1]);
      if (!numbers.has(note)) numbers.set(note, numbers.size + 1);
      marks.push({ mark: "reference", note, shows: numbers.get(note) ?? 0 });
    } else {
      marks.push({
        mark: "noteref",
        note: bookmarks.get(found[2] as string) ?? -1,
        shows: Number(found[3]),
      });
    }
  }
  return marks;
}
