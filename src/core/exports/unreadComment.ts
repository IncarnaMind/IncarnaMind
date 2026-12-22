import { child, elements, parseXml, walk, type XmlElement } from "../documents/formats/xml";
import { applySplices, endOf, startOf } from "./packagePatch/text";
import { commentEnd, commentStart } from "./wordml";

/**
 * The first paragraph's child with words to comment on: a run of its own, or in a file with none, a
 * link; never a change or a box.
 */
function firstWords(body: XmlElement): XmlElement | undefined {
  const paragraphs = [...walk(body, (each) => each.name !== "w:p")].filter(
    (each) => each.name === "w:p",
  );
  const holdsWords = (each: XmlElement) => each.name === "w:r" && child(each, "w:t") !== undefined;
  return (
    firstOf(paragraphs, holdsWords) ??
    firstOf(paragraphs, (each) => each.name === "w:hyperlink" && elements(each).some(holdsWords))
  );
}

function firstOf(
  paragraphs: readonly XmlElement[],
  is: (each: XmlElement) => boolean,
): XmlElement | undefined {
  for (const paragraph of paragraphs) {
    const found = elements(paragraph).find(is);
    if (found) return found;
  }
  return undefined;
}

/** The main part with a comment on its first words, `add` making it; as it is when it has none. */
export function commentOnFirstWords(text: string, add: () => number, reference: string): string {
  const body = child(parseXml(text), "w:body");
  const run = body && firstWords(body);
  if (!run) return text;
  const id = add();
  return applySplices(text, [
    { from: startOf(run), to: startOf(run), text: commentStart(id) },
    { from: endOf(run), to: endOf(run), text: commentEnd(id, reference) },
  ]);
}
