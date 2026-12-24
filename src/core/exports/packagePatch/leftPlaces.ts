/**
 * What an Office file says where the User can't reach it on the page: in its charts and diagrams,
 * its pictures' descriptions and its properties.
 */
import { elements, local, textOf, walk, type XmlElement } from "../../documents/formats/xml";
import type { PlaceText } from "./leftFigures";
import type { PackageWriter } from "./package";
import { CORE_PROPERTIES } from "./properties";

/** The descriptions of a part's pictures and shapes, which a screen reader reads out. */
export const descriptionsIn = (root: XmlElement, holder: "wp:docPr" | "p:cNvPr"): PlaceText[] =>
  [...walk(root)].flatMap((each) =>
    each.name === holder && each.attrs.descr
      ? [{ kind: "description" as const, text: each.attrs.descr }]
      : [],
  );

/** What a chart draws, kept from its data sheet or typed into the chart itself. */
const CHART_DATA: Readonly<Record<string, "numbers" | "words">> = {
  numCache: "numbers",
  numLit: "numbers",
  strCache: "words",
  strLit: "words",
};

/** A drawing part's own words, a paragraph at a time, and the numbers a chart draws. */
export function drawnPlaces(root: XmlElement, kind: PlaceText["kind"]): PlaceText[] {
  const places: PlaceText[] = [];
  for (const element of walk(root)) {
    if (element.name === "a:p")
      places.push({
        kind,
        text: [...walk(element)]
          .flatMap((each) => (each.name === "a:t" ? textOf(each) : []))
          .join(""),
      });
    const holds = CHART_DATA[local(element.name)];
    if (!holds) continue;
    for (const each of walk(element))
      if (local(each.name) === "v")
        places.push({
          kind,
          text: textOf(each),
          ...(holds === "numbers" && { plotted: true as const }),
        });
  }
  return places;
}

const PROPERTY_KINDS: Readonly<Record<string, PlaceText["kind"]>> = {
  title: "title",
  subject: "subject",
  keywords: "keywords",
  description: "comments",
};

/** What the author wrote in the file's properties. */
export async function propertyPlaces(writer: PackageWriter): Promise<PlaceText[]> {
  const properties = (await writer.relationshipsOf("")).existing.find(
    (each) => !each.external && each.type.endsWith(CORE_PROPERTIES),
  );
  const core = properties && (await writer.part(properties.target).catch(() => null));
  if (!core) return [];
  return elements(core.root).flatMap((each) => {
    const kind = PROPERTY_KINDS[local(each.name)];
    return kind ? [{ kind, text: textOf(each) }] : [];
  });
}
