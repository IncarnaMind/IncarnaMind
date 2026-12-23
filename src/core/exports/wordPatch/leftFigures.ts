import type { NodeJSON } from "../../../shared/blockJson";
import type { LeftFigures } from "../../api";
import { elements, local, textOf, walk, type XmlElement } from "../../documents/formats/xml";
import { leftFigures, NOT_WORDS, type PlaceText } from "../packagePatch/leftFigures";
import type { PackageWriter, PartRelationships } from "../packagePatch/package";
import { CORE_PROPERTIES } from "../packagePatch/properties";
import { parentsOf } from "../packagePatch/text";
import { readFields, textIn } from "./readFields";
import { paragraphsIn } from "./repeatedTitles";

type Kind = PlaceText["kind"];

/** A paragraph's words as the Note shows them, and those of the notes in it on lines of their own. */
function wordsOf(node: NodeJSON): string {
  const notes: string[] = [];
  const words = (node.content ?? []).map((each) => {
    if (each.type === "hardBreak") return "\n";
    if (each.text !== undefined) return each.text;
    if (each.content) notes.push(wordsOf(each));
    return NOT_WORDS;
  });
  return [words.join(""), ...notes].join("\n");
}

/** What holds a paragraph of the document's own part that the Note doesn't show as text. */
function closedIn(
  paragraph: XmlElement,
  parents: ReadonlyMap<XmlElement, XmlElement>,
): Kind | null {
  let cells = 0;
  let control = false;
  for (let at = parents.get(paragraph); at; at = parents.get(at)) {
    if (at.name === "w:txbxContent") return "textBox";
    if (at.name === "w:sdt") control = true;
    if (at.name === "w:tc") cells++;
  }
  return control ? "control" : cells > 1 ? "table" : null;
}

/** The paragraphs of a Word part by what holds them, without what a field works out or a change took out. */
function wordPlaces(root: XmlElement, kindOf: (paragraph: XmlElement) => Kind | null): PlaceText[] {
  const parents = parentsOf(root);
  const workedOut = new Set(readFields(root).flatMap((each) => each.result));
  const words = new Map<XmlElement, string>();
  for (const element of walk(root)) {
    const text =
      element.name === "w:t"
        ? workedOut.has(element)
          ? NOT_WORDS
          : textIn(element)
        : element.name === "w:tab" || element.name === "w:br" || element.name === "w:cr"
          ? "\n"
          : "";
    if (text === "") continue;
    let holder = parents.get(element);
    while (holder && holder.name !== "w:p" && holder.name !== "w:moveFrom")
      holder = parents.get(holder);
    if (holder?.name === "w:p") words.set(holder, (words.get(holder) ?? "") + text);
  }
  return [...words].flatMap(([paragraph, text]) => {
    const kind = kindOf(paragraph);
    return kind ? [{ kind, text }] : [];
  });
}

/** The descriptions of a Word part's pictures and shapes, which a screen reader reads out. */
const descriptionsIn = (root: XmlElement): PlaceText[] =>
  [...walk(root)].flatMap((each) =>
    each.name === "wp:docPr" && each.attrs.descr
      ? [{ kind: "description" as const, text: each.attrs.descr }]
      : [],
  );

/** A drawing part's own words, a paragraph at a time, and the numbers a chart draws. */
function drawnPlaces(root: XmlElement, kind: Kind): PlaceText[] {
  const places: PlaceText[] = [];
  for (const element of walk(root)) {
    if (element.name === "a:p")
      places.push({
        kind,
        text: [...walk(element)]
          .flatMap((each) => (each.name === "a:t" ? textIn(each) : []))
          .join(""),
      });
    if (local(element.name) !== "numCache" && local(element.name) !== "strCache") continue;
    for (const each of walk(element))
      if (local(each.name) === "v")
        places.push({
          kind,
          text: textIn(each),
          ...(local(element.name) === "numCache" && { plotted: true as const }),
        });
  }
  return places;
}

const PARTS: readonly (readonly [RegExp, Kind])[] = [
  [/\/header$/, "header"],
  [/\/footer$/, "footer"],
  [/\/footnotes$/, "footnote"],
  [/\/endnotes$/, "endnote"],
  [/\/chart$/, "chart"],
  [/\/diagramData$/, "diagram"],
];

/** The figures the User corrected in the Note that the written file still says where the Note doesn't show them. */
export async function leftFiguresOf(
  writer: PackageWriter,
  mainPart: string,
  relationships: PartRelationships,
  imported: ReadonlyMap<string, NodeJSON>,
  current: readonly NodeJSON[],
  placeOf: (node: NodeJSON) => string | null,
): Promise<LeftFigures | null> {
  const now = [...paragraphsIn(current)];
  const changed = now.flatMap((node) => {
    const place = placeOf(node);
    const before = place === null ? undefined : imported.get(place);
    if (!before) return [];
    const each = { before: wordsOf(before), now: wordsOf(node) };
    return each.before === each.now ? [] : [each];
  });
  if (changed.length === 0) return null;
  const places: PlaceText[] = [];
  const main = await writer.part(mainPart);
  if (main) {
    const parents = parentsOf(main.root);
    places.push(
      ...wordPlaces(main.root, (paragraph) => closedIn(paragraph, parents)),
      ...descriptionsIn(main.root),
    );
  }
  for (const { type, external, target } of relationships.existing) {
    const kind = external ? undefined : PARTS.find(([each]) => each.test(type))?.[1];
    // Word shows the file without a damaged part of these, and so does the Note.
    const part = kind && (await writer.part(target).catch(() => null));
    if (!kind || !part) continue;
    places.push(
      ...(kind === "chart" || kind === "diagram"
        ? drawnPlaces(part.root, kind)
        : wordPlaces(part.root, () => kind)),
    );
  }
  const properties = (await writer.relationshipsOf("")).existing.find(
    (each) => !each.external && each.type.endsWith(CORE_PROPERTIES),
  );
  const core = properties && (await writer.part(properties.target).catch(() => null));
  if (core)
    for (const each of elements(core.root))
      if (local(each.name) === "title") places.push({ kind: "title", text: textOf(each) });
  return leftFigures(changed, () => now.map(wordsOf), places);
}
