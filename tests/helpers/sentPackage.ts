/** What must hold of any Office file that leaves, whatever was done to it before. */
import { homedir, tmpdir } from "node:os";
import { descendants, elements, parseXml, walk } from "../../src/core/documents/formats/xml";
import { resolvePart } from "../../src/core/documents/formats/zip";
import { unzip } from "./docx";

export type Parts = ReadonlyMap<string, Buffer>;

/** Every part with the parts of the workbooks in it, by name, a workbook's own as "book.xlsx!name". */
export function allParts(parts: Parts): Map<string, Buffer> {
  const all = new Map<string, Buffer>();
  for (const [name, data] of parts) {
    all.set(name, data);
    if (!/\.xlsx$/i.test(name)) continue;
    for (const [inner, content] of unzip(data)) all.set(`${name}!${inner}`, content);
  }
  return all;
}

const isXml = (name: string) => /\.(?:xml|rels)$/i.test(name);

/** The ids one element kind may use once in its part. */
const UNIQUE: readonly (readonly [parts: RegExp, elements: RegExp, attribute: string])[] = [
  [/^word\/document\.xml$/, /^w:bookmarkStart$/, "w:id"],
  [/^word\/document\.xml$/, /^w:bookmarkStart$/, "w:name"],
  [/^word\/document\.xml$/, /^wp:docPr$/, "id"],
  [/^word\/comments\.xml$/, /^w:comment$/, "w:id"],
  [/^word\/(?:foot|end)notes\.xml$/, /^w:(?:foot|end)note$/, "w:id"],
  [/^word\/numbering\.xml$/, /^w:num$/, "w:numId"],
  [/^word\/numbering\.xml$/, /^w:abstractNum$/, "w:abstractNumId"],
  [/^word\/styles\.xml$/, /^w:style$/, "w:styleId"],
  [/^ppt\/slides\/[^/]*\.xml$/, /^p:cNvPr$/, "id"],
  [/\.rels$/, /^Relationship$/, "Id"],
];

/** What would make Office offer to repair the file, or drop a part of it. */
export function packageFaults(parts: Parts): string[] {
  const faults: string[] = [];
  const types = parseXml(parts.get("[Content_Types].xml")?.toString("utf8") ?? "<Types/>");
  const extensions = new Set(
    descendants(types, "Default").map((each) => each.attrs.Extension?.toLowerCase()),
  );
  const overrides = descendants(types, "Override").map((each) => each.attrs.PartName ?? "");
  if (new Set(overrides).size !== overrides.length) faults.push("a part's content type twice");
  for (const name of overrides) {
    if (!parts.has(name.slice(1))) faults.push(`a content type for ${name}, which isn't there`);
  }
  for (const [name, data] of parts) {
    if (name === "[Content_Types].xml") continue;
    const extension = name.slice(name.lastIndexOf(".") + 1).toLowerCase();
    if (!overrides.includes(`/${name}`) && !extensions.has(extension)) {
      faults.push(`${name}: no content type`);
    }
    if (!isXml(name)) continue;
    const root = parseXml(data.toString("utf8"));
    // An older program's copy of a shape has the shape's own id.
    const copies = new Set(descendants(root, "mc:Fallback").flatMap((each) => [...walk(each)]));
    for (const [where, element, attribute] of UNIQUE) {
      if (!where.test(name)) continue;
      const seen = new Set<string>();
      for (const each of walk(root)) {
        const value =
          element.test(each.name) && !copies.has(each) ? each.attrs[attribute] : undefined;
        if (value === undefined) continue;
        if (seen.has(value)) faults.push(`${name}: ${each.name} ${attribute}="${value}" twice`);
        seen.add(value);
      }
    }
    // ECMA-376 §17.4.67: w:cellIns, w:cellDel and w:cellMerge are a choice of at most one per w:tcPr.
    if (/^word\/.*\.xml$/i.test(name)) {
      for (const tcPr of descendants(root, "w:tcPr")) {
        if (copies.has(tcPr)) continue;
        const marks = elements(tcPr)
          .filter(
            (each) =>
              each.name === "w:cellIns" || each.name === "w:cellDel" || each.name === "w:cellMerge",
          )
          .map((each) => each.name);
        if (marks.length > 1)
          faults.push(`${name}: w:tcPr has multiple cell changes (${marks.join(", ")})`);
      }
    }
    if (!name.endsWith(".rels")) continue;
    const owner = name.replace("_rels/", "").replace(/\.rels$/, "");
    const ids = new Set<string>();
    for (const { attrs } of descendants(root, "Relationship")) {
      ids.add(attrs.Id ?? "");
      if (attrs.TargetMode === "External") continue;
      const target = resolvePart(owner, attrs.Target ?? "");
      if (!parts.has(target)) faults.push(`${name}: ${attrs.Target} isn't there`);
    }
    const owned = parts.get(owner);
    if (!owned || !isXml(owner)) continue;
    for (const [, id = ""] of owned.toString("utf8").matchAll(/\br:(?:id|embed|link)="([^"]*)"/g)) {
      if (!ids.has(id)) faults.push(`${owner}: ${id} is no relationship of its`);
    }
  }
  return faults;
}

/** What says who wrote the file, on which computer or with what, and wasn't in the one it came from. */
export function tellsAdded(before: Parts, after: Parts, secrets: readonly string[]): string[] {
  const marks = [homedir(), tmpdir(), ...secrets, "incarnamind", "file://"].map((each) =>
    each.toLowerCase(),
  );
  const had = new Map(
    [...allParts(before)].map(([name, data]) => [name, data.toString("utf8").toLowerCase()]),
  );
  return [...allParts(after)].flatMap(([name, data]) => {
    const text = `${name}\n${data.toString("utf8")}`.toLowerCase();
    return marks
      .filter((mark) => text.includes(mark) && !had.get(name)?.includes(mark))
      .map((mark) => `${name} holds ${mark}`);
  });
}
