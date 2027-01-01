import { descendants, elements, type XmlElement } from "../../documents/formats/xml";
import type { PackageWriter, PartRelationships } from "../packagePatch/package";
import { applySplices, endOf, type Splice, startOf } from "../packagePatch/text";
import { COMMENTS_EXTENDED_RELATIONSHIP, COMMENTS_RELATIONSHIP } from "../wordml";

/** Word 365's own parts about comments: each entry names a comment's paragraph, or that entry's id. */
const COMMENTS_IDS = "http://schemas.microsoft.com/office/2016/09/relationships/commentsIds";
const COMMENTS_EXTENSIBLE =
  "http://schemas.microsoft.com/office/2018/08/relationships/commentsExtensible";

/** The parts beside the document whose text can carry a comment. */
const NOTES = ["footnotes", "endnotes"].map(
  (part) => `http://schemas.openxmlformats.org/officeDocument/2006/relationships/${part}`,
);

const without = (each: XmlElement): Splice => ({ from: startOf(each), to: endOf(each), text: "" });

/**
 * Takes the comments `ids` (their `w:id`) out of the finished document: their ranges and marks in
 * the text, and their entries in every part about comments. One whose mark isn't in the text, such
 * as one in a footnote, stays whole; "all" takes every comment, those in the notes too. Those in
 * `unmarked` lost their mark with the words they were on: only their entries are left. Says how
 * many of `ids` went.
 */
export async function takeOutComments(
  writer: PackageWriter,
  document: string,
  relationships: PartRelationships,
  ids: ReadonlySet<string> | "all",
  unmarked: ReadonlySet<string> = new Set(),
): Promise<number> {
  const all = ids === "all";
  if (!all && ids.size === 0 && unmarked.size === 0) return 0;
  const placed = new Set(unmarked);
  const parts = [
    document,
    ...(all ? NOTES.flatMap((type) => relationships.ofType(type)?.target ?? []) : []),
  ];
  for (const name of parts) await takeOutMarks(writer, name, ids, placed);
  if (!all && placed.size === 0) return 0;

  const takeFrom = async (
    type: string,
    name: string,
    goes: (each: XmlElement) => boolean,
    { optional = false } = {},
  ) => {
    const target = relationships.ofType(type)?.target;
    const reading = target ? writer.part(target) : null;
    // Word reads the file without these parts, so a damaged one stays as it is (#4812).
    const part = await (optional ? reading?.catch(() => null) : reading);
    if (!target || !part) return [];
    const gone = [...descendants(part.root, name)].filter(goes);
    if (gone.length > 0) writer.set(target, applySplices(part.text, gone.map(without)));
    return gone;
  };
  const named = (each: XmlElement, attribute: string) => each.attrs[attribute]?.toUpperCase() ?? "";
  const comments = await takeFrom(
    COMMENTS_RELATIONSHIP,
    "w:comment",
    (each) => all || placed.has(each.attrs["w:id"] ?? ""),
  );
  const paragraphs = new Set(
    comments
      .flatMap((each) => [...descendants(each, "w:p")])
      .map((each) => named(each, "w14:paraId"))
      .filter((id) => id !== ""),
  );
  await takeFrom(
    COMMENTS_EXTENDED_RELATIONSHIP,
    "w15:commentEx",
    (each) => all || paragraphs.has(named(each, "w15:paraId")),
  );
  const entries = await takeFrom(
    COMMENTS_IDS,
    "w16cid:commentId",
    (each) => all || paragraphs.has(named(each, "w16cid:paraId")),
    { optional: true },
  );
  const durable = new Set(entries.map((each) => named(each, "w16cid:durableId")));
  await takeFrom(
    COMMENTS_EXTENSIBLE,
    "w16cex:commentExtensible",
    (each) => all || durable.has(named(each, "w16cex:durableId")),
    { optional: true },
  );
  return comments.filter((each) => !unmarked.has(each.attrs["w:id"] ?? "")).length;
}

/** Takes the ranges and marks of `ids` out of one part, and adds each whose mark was there to `placed`. */
async function takeOutMarks(
  writer: PackageWriter,
  name: string,
  ids: ReadonlySet<string> | "all",
  placed: Set<string>,
): Promise<void> {
  const part = await writer.part(name);
  if (!part) return;
  const all = ids === "all";
  const here = new Set<string>();
  const marks = new Map<string, Splice[]>();
  const visit = (parent: XmlElement) => {
    for (const each of elements(parent)) {
      const id = each.attrs["w:id"] ?? "";
      const mark = each.name === "w:commentReference";
      if (
        (mark || /^w:commentRange(?:Start|End)$/.test(each.name)) &&
        (ids === "all" || ids.has(id))
      ) {
        const alone =
          mark &&
          parent.name === "w:r" &&
          elements(parent).every((other) => other === each || other.name === "w:rPr");
        marks.set(id, [...(marks.get(id) ?? []), without(alone ? parent : each)]);
        if (mark) here.add(id);
      }
      visit(each);
    }
  };
  visit(part.root);
  const gone = all ? [...marks.values()].flat() : [...here].flatMap((id) => marks.get(id) ?? []);
  if (gone.length > 0) writer.set(name, applySplices(part.text, gone));
  for (const id of here) placed.add(id);
}
