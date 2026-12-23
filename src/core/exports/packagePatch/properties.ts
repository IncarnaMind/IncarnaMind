import { elements, local, textOf, walk, type XmlElement } from "../../documents/formats/xml";
import { escapeXml } from "../wordml";
import type { PackageWriter } from "./package";
import { applySplices, closeTag, endOf, openTag, startOf } from "./text";

const METADATA = "/metadata/";
export const CORE_PROPERTIES = `${METADATA}core-properties`;
const EXTENDED_PROPERTIES = "/extended-properties";

/**
 * What a title or heading of the file reads now, for the words it read before: "" once it is gone,
 * null while the words still stand, or never did.
 */
export type Reworded = (words: string) => string | null;

/** Two titles that read the same and now read differently can't be told apart, so neither is followed. */
export function addReworded(titles: Map<string, string | null>, words: string, now: string): void {
  titles.set(words, titles.has(words) && titles.get(words) !== now ? null : now);
}

/** Words as the file's properties and fields repeat them: a line break there is a space, or escaped. */
export const plainWords = (words: string): string =>
  words.replace(/_x000[abd]_|\s+/giu, " ").trim();

/**
 * What a changed file says of itself outside its pages: its title and headings follow the pages,
 * and the picture of its first page goes, as it shows what was there before. Without this a figure
 * corrected on the page is sent on in the file's properties. Word and PowerPoint draw the picture
 * and list the headings again when they save.
 */
export async function updateProperties(
  writer: PackageWriter,
  reworded: Reworded | null,
): Promise<void> {
  if (writer.changedParts().length === 0) return;
  const relationships = await writer.relationshipsOf("");
  const picture = relationships.existing.find(
    (each) => !each.external && each.type.endsWith(`${METADATA}thumbnail`),
  );
  if (picture) {
    relationships.remove(picture.id);
    if (writer.has(picture.target)) writer.remove(picture.target);
  }
  if (!reworded) return;
  const reword = async (type: string, repeats: (root: XmlElement) => XmlElement[]) => {
    const name = relationships.existing.find(
      (each) => !each.external && each.type.endsWith(type),
    )?.target;
    // Office reads the file without these parts, so a damaged one stays as it is.
    const part = name ? await writer.part(name).catch(() => null) : null;
    if (!name || !part) return;
    const splices = [];
    for (const each of repeats(part.root)) {
      const words = plainWords(textOf(each));
      const now = words === "" ? null : reworded(words);
      if (now === null) continue;
      splices.push({
        from: startOf(each),
        to: endOf(each),
        text: `${openTag(part.text, each)}${escapeXml(now)}${closeTag(each)}`,
      });
    }
    if (splices.length > 0) writer.set(name, applySplices(part.text, splices));
  };
  await reword(CORE_PROPERTIES, (root) =>
    elements(root).filter((each) => local(each.name) === "title"),
  );
  await reword(EXTENDED_PROPERTIES, (root) =>
    elements(root)
      .filter((each) => local(each.name) === "TitlesOfParts")
      .flatMap((each) => [...walk(each)].filter((inner) => local(inner.name) === "lpstr")),
  );
}
