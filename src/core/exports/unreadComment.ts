import { child, elements, parseXml, walk, type XmlElement } from "../documents/formats/xml";
import { applySplices, endOf, startOf } from "./packagePatch/text";
import { commentEnd, commentStart } from "./wordml";

/** The first run with words that stands in a paragraph itself, not in a link, a change or a box. */
function firstRun(body: XmlElement): XmlElement | undefined {
  for (const element of walk(body, (each) => each.name !== "w:p")) {
    if (element.name !== "w:p") continue;
    const run = elements(element).find(
      (each) => each.name === "w:r" && child(each, "w:t") !== undefined,
    );
    if (run) return run;
  }
  return undefined;
}

/** The main part with a comment on its first words, `add` making it; as it is when it has none. */
export function commentOnFirstWords(text: string, add: () => number, reference: string): string {
  const body = child(parseXml(text), "w:body");
  const run = body && firstRun(body);
  if (!run) return text;
  const id = add();
  return applySplices(text, [
    { from: startOf(run), to: startOf(run), text: commentStart(id) },
    { from: endOf(run), to: endOf(run), text: commentEnd(id, reference) },
  ]);
}
