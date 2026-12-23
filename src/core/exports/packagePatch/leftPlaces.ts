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
    if (local(element.name) !== "numCache" && local(element.name) !== "strCache") continue;
    for (const each of walk(element))
      if (local(each.name) === "v")
        places.push({
          kind,
          text: textOf(each),
          ...(local(element.name) === "numCache" && { plotted: true as const }),
        });
  }
  return places;
}

/** The title in the file's properties. */
export async function titlePlaces(writer: PackageWriter): Promise<PlaceText[]> {
  const properties = (await writer.relationshipsOf("")).existing.find(
    (each) => !each.external && each.type.endsWith(CORE_PROPERTIES),
  );
  const core = properties && (await writer.part(properties.target).catch(() => null));
  if (!core) return [];
  return elements(core.root).flatMap((each) =>
    local(each.name) === "title" ? [{ kind: "title" as const, text: textOf(each) }] : [],
  );
}
