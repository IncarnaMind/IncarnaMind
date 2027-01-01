import type { NodeJSON } from "../../../shared/blockJson";
import { descendants, type XmlElement } from "../../documents/formats/xml";
import type { PackageWriter, PartRelationships } from "../packagePatch/package";
import { addReworded, plainWords, type Reworded } from "../packagePatch/properties";
import { applySplices } from "../packagePatch/text";
import { rewritten } from "./fields";
import { readFields, textIn } from "./readFields";

/** Fields that repeat the file's title, or the heading of the page they are on. */
const REPEATS = new Set(["TITLE", "STYLEREF"]);
/** STYLEREF's switches that show the paragraph's number or place, not its words. */
const NOT_WORDS = ["n", "p", "r", "w"];

/** Whether a content control shows the file's title property, as Word's own Title control does. */
const showsTitle = (control: XmlElement): boolean =>
  descendants(control, "w:dataBinding").some((each) =>
    /coreProperties\b.*\btitle\b/.test(each.attrs["w:xpath"] ?? ""),
  );

/**
 * The title and headings a Word file repeats in its page headers, footers and pages, written as they
 * read now. Word works these out again when it shows the page; the other programs, and a preview,
 * show what the file saved.
 */
export async function rewordRepeatedTitles(
  writer: PackageWriter,
  mainPart: string,
  relationships: PartRelationships,
  reworded: Reworded,
): Promise<void> {
  const furniture = relationships.existing.flatMap((each) =>
    !each.external && /\/(?:header|footer)$/.test(each.type) ? [each.target] : [],
  );
  for (const name of new Set([mainPart, ...furniture])) {
    const text = await writer.text(name);
    if (name !== mainPart && !/STYLEREF|TITLE|dataBinding/.test(text ?? "")) continue;
    const part = await writer.part(name);
    if (!part) continue;
    const fields = readFields(part.root);
    const locked = new Set(fields.filter((each) => each.locked).flatMap((each) => each.result));
    const places = [
      ...fields
        .filter(
          (each) =>
            REPEATS.has(each.type) &&
            !each.locked &&
            !each.nested &&
            !NOT_WORDS.some((one) => each.switches.has(one)),
        )
        .map((each) => each.result),
      ...descendants(part.root, "w:sdt")
        .filter(showsTitle)
        .map((each) => descendants(each, "w:t"))
        .filter((shown) => !shown.some((each) => locked.has(each))),
    ];
    const splices = [];
    const written = new Set<XmlElement>();
    for (const shown of places) {
      // A field in a control is both.
      if (shown.some((each) => written.has(each))) continue;
      const now = reworded(plainWords(shown.map(textIn).join("")));
      if (!now) continue;
      splices.push(...rewritten(part.text, shown, now));
      for (const each of shown) written.add(each);
    }
    if (splices.length > 0) writer.set(name, applySplices(part.text, splices));
  }
}

const hasMark = (node: NodeJSON, type: string): boolean =>
  node.marks?.some((mark) => mark.type === type) === true;

const blockProposalKind = (node: NodeJSON): "insert" | "delete" | null => {
  const kind = (node.attrs?.proposal as { kind?: unknown } | undefined)?.kind;
  return kind === "insert" || kind === "delete" ? kind : null;
};

/** A paragraph's words, and those it holds in turn left out: a line break is a space. */
const wordsOf = (node: NodeJSON, drop?: "proposalInsert" | "proposalDelete"): string => {
  const kind = blockProposalKind(node);
  if (
    (drop === "proposalInsert" && kind === "insert") ||
    (drop === "proposalDelete" && kind === "delete")
  )
    return "";
  return plainWords(
    (node.content ?? [])
      .map((each) => {
        if (drop && hasMark(each, drop)) return "";
        return each.type === "hardBreak" ? " " : (each.text ?? "");
      })
      .join(""),
  );
};

export function* paragraphsIn(nodes: readonly NodeJSON[]): Generator<NodeJSON> {
  for (const node of nodes) {
    if (node.type === "paragraph" || node.type === "heading") yield node;
    else yield* paragraphsIn(node.content ?? []);
  }
}

/** What each paragraph of the file as imported, by its place, reads in the Note now. */
export function rewordedParagraphs(
  imported: ReadonlyMap<string, NodeJSON>,
  current: readonly NodeJSON[],
  placeOf: (node: NodeJSON) => string | null,
): Reworded {
  const now = new Map<string, string>();
  const standing = new Set<string>();
  for (const node of paragraphsIn(current)) {
    const accepted = wordsOf(node, "proposalDelete");
    const rejected = wordsOf(node, "proposalInsert");
    if (accepted) standing.add(accepted);
    if (rejected) standing.add(rejected);
    const place = placeOf(node);
    if (place !== null) now.set(place, accepted);
  }
  const then = new Map<string, string | null>();
  for (const [place, node] of imported) {
    const replacement = now.get(place) ?? "";
    const forms = new Set([wordsOf(node, "proposalInsert"), wordsOf(node, "proposalDelete")]);
    for (const before of forms) if (before) addReworded(then, before, replacement);
  }
  return (words) => (standing.has(words) ? null : (then.get(words) ?? null));
}
