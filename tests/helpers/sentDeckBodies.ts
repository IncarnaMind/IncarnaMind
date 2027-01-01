/** A deck's text as letters, each with the look and the run it has: what a correction may change and what not. */
import {
  child,
  descendants,
  elements,
  local,
  parseXml,
  walk,
  type XmlElement,
} from "../../src/core/documents/formats/xml";
import type { EditedParagraph, RunSource } from "../../src/core/exports/pptxPatch/shapeEdit";
import type { Parts } from "./sentPackage";

/** Where words stand: a shape of a slide, a cell of its table, or its speaker notes. */
export interface Place {
  slide: number;
  part: string;
  shape: string;
  cell?: readonly [row: number, column: number];
}

export interface Letter {
  letter: string;
  source: RunSource | null;
  /** Its run's properties as written; null for what nobody has said yet. */
  look: string | null;
  /** In a field, which PowerPoint fills in itself. */
  field: boolean;
}

export interface Line {
  source: number | null;
  look: string | null;
  letters: Letter[];
}

export const wordsOf = (line: Line) => line.letters.map((each) => each.letter).join("");

export const xmlOf = (parts: Parts, name: string) => parts.get(name)?.toString("utf8") ?? "";

const slice = (xml: string, element: XmlElement | undefined) =>
  element ? xml.slice(element.start ?? 0, element.end ?? 0) : "";

const named = (root: XmlElement, shape: string) =>
  [...walk(root)].filter(
    (each) =>
      ["sp", "graphicFrame", "pic", "grpSp"].includes(local(each.name)) &&
      elements(each).some(
        (own) => /^nv/.test(local(own.name)) && child(own, "cNvPr")?.attrs.id === shape,
      ),
  );

/** The text body of a place, once for each copy an older PowerPoint draws from. */
function bodiesAt(root: XmlElement, { shape, cell }: Place): XmlElement[] {
  return named(root, shape).flatMap((each) => {
    if (!cell) return child(each, "txBody") ?? [];
    const row = descendants(each, "a:tr")[cell[0]];
    const body = row && child(descendants(row, "a:tc")[cell[1]] ?? row, "txBody");
    return body ?? [];
  });
}

const paragraphsIn = (body: XmlElement) => descendants(body, "a:p");

/** The shape's box transform (`a:xfrm`), for text boxes whose position or size matters to fit. */
export function boxAt(xml: string, place: Place): string {
  if (place.cell) return "";
  return named(parseXml(xml), place.shape)
    .map((shape) => {
      const holder = child(shape, "spPr") ?? child(shape, "grpSpPr") ?? shape;
      return slice(xml, child(holder, "xfrm"));
    })
    .join("");
}

/** How a place's text is fitted into its box. */
export function fitAt(xml: string, place: Place): string {
  if (place.cell) return "";
  return bodiesAt(parseXml(xml), place)
    .map((body) => slice(xml, child(body, "bodyPr")))
    .join("");
}

/** The lines of each copy of a place's text. */
export function linesAt(xml: string, place: Place): Line[][] {
  return bodiesAt(parseXml(xml), place).map((body) =>
    paragraphsIn(body).map((paragraph, at) => {
      const pieces = elements(paragraph).filter((each) =>
        ["r", "br", "fld"].includes(local(each.name)),
      );
      return {
        source: at,
        look: slice(xml, child(paragraph, "pPr")) + slice(xml, child(paragraph, "endParaRPr")),
        letters: pieces.flatMap((piece, index) => {
          const kind = local(piece.name);
          const text = kind === "br" ? "\n" : (child(piece, "t")?.children.join("") ?? "");
          return [...text].map((letter) => ({
            letter,
            source: { paragraph: at, run: index },
            look:
              kind +
              (piece.attrs.id ?? "") +
              slice(xml, child(piece, "rPr")).replace(/<\/?a:rPr/g, ""),
            field: kind === "fld",
          }));
        }),
      };
    }),
  );
}

/** Every place of a slide the User can write in, merged cells left out. */
export function placesOf(xml: string, slide: number, part: string): Place[] {
  const places: Place[] = [];
  const root = parseXml(xml);
  const seen = new Set<string>();
  for (const each of walk(root)) {
    const kind = local(each.name);
    if (kind !== "sp" && kind !== "graphicFrame") continue;
    const holder = elements(each).find((own) => /^nv/.test(local(own.name)));
    const shape = (holder && child(holder, "cNvPr")?.attrs.id) ?? "";
    if (seen.has(shape)) continue;
    seen.add(shape);
    if (kind === "sp") {
      if (child(each, "txBody")) places.push({ slide, part, shape });
      continue;
    }
    descendants(each, "a:tr").forEach((row, at) => {
      descendants(row, "a:tc").forEach((cell, column) => {
        if (!cell.attrs.hMerge && !cell.attrs.vMerge)
          places.push({ slide, part, shape, cell: [at, column] });
      });
    });
  }
  return places;
}

/** The lines as the slide's editor hands them over. */
export function editedOf(lines: readonly Line[]): EditedParagraph[] {
  return lines.map(({ source, letters }) => {
    const runs: EditedParagraph["runs"] = [];
    let last: Letter | null = null;
    for (const each of letters) {
      const run = runs.at(-1);
      const same =
        run !== undefined &&
        each.letter !== "\n" &&
        last?.letter !== "\n" &&
        last?.source?.paragraph === each.source?.paragraph &&
        last?.source?.run === each.source?.run;
      if (same) run.text += each.letter;
      else runs.push({ source: each.source, text: each.letter });
      last = each;
    }
    return { source, runs };
  });
}

/** What is to be left out of a comparison: the words of a place, and its shape's own place or fit. */
export interface Changed {
  place: Place;
  words?: boolean;
  box?: boolean;
  fit?: boolean;
}

/** The slide without what was changed: the rest is to stand letter for letter. */
export function restOf(xml: string, changed: readonly Changed[]): string {
  const root = parseXml(xml);
  const cuts: [number, number][] = [];
  for (const { place, words, box, fit } of changed) {
    for (const body of bodiesAt(root, place)) {
      const lines = paragraphsIn(body);
      if (words) cuts.push([lines[0]?.start ?? 0, lines.at(-1)?.end ?? 0]);
      const own = fit && child(body, "bodyPr");
      if (own) cuts.push([own.start ?? 0, own.end ?? 0]);
    }
    if (!box && !fit) continue;
    for (const shape of named(root, place.shape)) {
      const holder = child(shape, "spPr") ?? child(shape, "grpSpPr") ?? shape;
      const own = child(holder, "xfrm");
      if (own) {
        for (const name of ["off", "ext"]) {
          const each = child(own, name);
          if (each) cuts.push([each.start ?? 0, each.end ?? 0]);
        }
      }
    }
  }
  let rest = xml;
  for (const [from, to] of cuts.sort((a, b) => b[0] - a[0]))
    rest = `${rest.slice(0, from)}${rest.slice(to)}`;
  return rest.replaceAll("<a:xfrm></a:xfrm>", "").replaceAll("<p:spPr></p:spPr>", "<p:spPr/>");
}
