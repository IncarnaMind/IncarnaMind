/** Content controls around paragraphs, as the text in them changes (#4978): they keep theirs until all of it goes. */
import type { WordDocument } from "../../documents/formats/docxImport";
import { takesOneParagraph } from "../../documents/formats/wordControls";
import {
  child,
  descendants,
  elements,
  parseXml,
  walk,
  type XmlElement,
} from "../../documents/formats/xml";
import {
  appendInside,
  applySplices,
  endOf,
  type Namespaces,
  parentsOf,
  rescoped,
  type Splice,
  scopeOf,
  sliceOf,
  startOf,
} from "../packagePatch/text";
import type { AtomPlan } from "./atoms";

/** Where what follows a paragraph of `container` is written: past the end of a control that takes only one. */
export function placeAfter(
  paragraph: XmlElement,
  container: XmlElement,
  parents: ReadonlyMap<XmlElement, XmlElement>,
): number {
  let end = endOf(paragraph);
  for (let at = parents.get(paragraph); at && at !== container; at = parents.get(at))
    if (takesOneParagraph(at)) end = endOf(at);
  return end;
}

const WRAPPERS = new Set(["w:sdt", "w:customXml"]);
const BLOCKS = new Set(["w:p", "w:tbl", ...WRAPPERS]);

const contentOf = (wrapper: XmlElement): XmlElement =>
  wrapper.name === "w:sdt" ? (child(wrapper, "w:sdtContent") ?? wrapper) : wrapper;

/**
 * The changes to a container with each control they leave no paragraph in removed whole, as Word
 * can't open an empty one. One that still holds a mark written there keeps an empty paragraph.
 */
export function withoutEmptyControls(
  container: XmlElement,
  splices: readonly Splice[],
  { base, plan }: { base: Pick<WordDocument, "text" | "places">; plan: Pick<AtomPlan, "written"> },
): Splice[] {
  const removed = new Set(
    splices.flatMap(({ from, to, text }) => (from < to && text === "" ? [from] : [])),
  );
  if (removed.size === 0) return [...splices];
  const isEmptied = (wrapper: XmlElement): boolean => {
    const blocks = elements(contentOf(wrapper)).filter(({ name }) => BLOCKS.has(name));
    return (
      blocks.length > 0 &&
      blocks.every(
        (each) => removed.has(startOf(each)) || (WRAPPERS.has(each.name) && isEmptied(each)),
      )
    );
  };
  const holdsMark = (wrapper: XmlElement): boolean =>
    elements(contentOf(wrapper)).some(
      (each) =>
        plan.written(base.places.placeOf(each) ?? "") ||
        (WRAPPERS.has(each.name) && holdsMark(each)),
    );
  const gone: XmlElement[] = [];
  const added: Splice[] = [];
  const visit = (holder: XmlElement) => {
    for (const each of elements(holder)) {
      if (!WRAPPERS.has(each.name) || removed.has(startOf(each))) continue;
      if (each.name !== "w:sdt" || !isEmptied(each)) visit(contentOf(each));
      else if (holdsMark(each)) added.push(appendInside(base.text, contentOf(each), "<w:p/>"));
      else gone.push(each);
    }
  };
  visit(container);
  return [
    ...splices.filter(
      ({ from, to }) =>
        // What is put right before or after a control stands outside it.
        !gone.some((each) =>
          from === to
            ? startOf(each) < from && to < endOf(each)
            : startOf(each) <= from && to <= endOf(each),
        ),
    ),
    ...gone.map((each) => ({ from: startOf(each), to: endOf(each), text: "" })),
    ...added,
  ];
}

const PICTURES = new Set(["w:drawing", "w:pict", "w:object"]);

/** Whether a control in a line can be written twice: a picture's, a note's or a bookmark's id can't be. */
export const holdsOnlyText = (control: XmlElement): boolean =>
  ![...walk(contentOf(control))].some(
    (each) => PICTURES.has(each.name) || each.attrs["w:id"] !== undefined,
  );

/** Tracks continuation-cell elements and moves them into the visible restart cell once one changes. */
export function createExtraMover(
  text: string,
  targetScope: Namespaces,
  parents: ReadonlyMap<XmlElement, XmlElement>,
) {
  const pending: { element: XmlElement; key: string | null; own: Splice[]; apart: boolean }[] = [];
  const movedOut = new Set<string>();
  const flush = (anchor: number, splices: Splice[]) => {
    for (const { element, key, own, apart } of pending.splice(0)) {
      const baseStart = startOf(element);
      const raw = sliceOf(text, element);
      const patched =
        own.length === 0
          ? raw
          : applySplices(
              raw,
              own.map((s) => ({ ...s, from: s.from - baseStart, to: s.to - baseStart })),
            );
      const xml = rescoped(patched, scopeOf(element, parents), targetScope);
      splices.push({ from: anchor, to: anchor, text: apart ? `<w:p/>${xml}` : xml });
      splices.push({ from: baseStart, to: endOf(element), text: "" });
      if (key) movedOut.add(key);
    }
  };
  return {
    movedOut,
    flush,
    push(
      element: XmlElement,
      key: string | null,
      own: Splice[],
      apart: boolean,
      anchor: number,
      splices: Splice[],
    ) {
      pending.push({ element, key, own, apart });
      if (own.length > 0) flush(anchor, splices);
    },
  };
}

/** A control moved with its line or table row is also where it was, as deleted (#5192): there without its id, which must be unique. */
export function withoutCopiedIds(text: string): string {
  if (!text.includes("<w:sdt") || !text.includes("<w:del")) return text;
  const root = parseXml(text);
  const parents = parentsOf(root);
  const isDeletedRow = (element: XmlElement) => {
    const trPr = child(element, "w:trPr");
    return Boolean(trPr && child(trPr, "w:del"));
  };
  const isDeleted = (element: XmlElement) => {
    let at = parents.get(element);
    while (at && at.name !== "w:del" && !(at.name === "w:tr" && isDeletedRow(at)))
      at = parents.get(at);
    return at !== undefined;
  };
  const ids = descendants(root, "w:sdtPr").flatMap((each) => child(each, "w:id") ?? []);
  const standing = new Set(ids.filter((id) => !isDeleted(id)).map((id) => id.attrs["w:val"]));
  return applySplices(
    text,
    ids
      .filter((id) => standing.has(id.attrs["w:val"]) && isDeleted(id))
      .map((id) => ({ from: startOf(id), to: endOf(id), text: "" })),
  );
}
