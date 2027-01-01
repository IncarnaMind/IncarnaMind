/**
 * Export report helpers for Word round-trip exports: deleted comment ranges, kept furniture
 * headers/footers, and unknown package content types.
 */
import type { NodeJSON } from "../../../shared/blockJson";
import { readWordAtom } from "../../../shared/wordFiles";
import type { MindComment, WordExportLoss } from "../../api";
import { elements } from "../../documents/formats/xml";
import type { PackageWriter } from "../packagePatch/package";
import { changedBy, type Review } from "../wordReview";
import { isFurniture } from "./mind";

const KNOWN_TYPES = [
  /^application\/vnd\.openxmlformats-/,
  /^application\/vnd\.ms-(word|office|package|opentype|excel|powerpoint)/,
  /^image\//,
  /^application\/(xml|pdf|x-emf|x-msmetafile|x-font[\w.-]*)$/,
  /^text\/xml$/,
];

/**
 * The comments whose text is gone. Tracking keeps a deleted paragraph in the file, the file's own
 * comment's range with it; a comment made here has no range in the original, so it is reported even
 * when the edits are `tracked`. `unmarked`: the original's own the export couldn't place, by `w:id`,
 * their words having moved from the paragraph that held them.
 */
export function commentLosses(
  blocks: readonly NodeJSON[],
  comments: readonly MindComment[],
  tracked: boolean,
  unmarked: ReadonlySet<string>,
  unwritten: readonly MindComment[],
): WordExportLoss[] {
  const marked = new Set<string>();
  const visit = (node: NodeJSON) => {
    for (const mark of node.marks ?? []) {
      const id = mark.type === "comment" ? mark.attrs?.id : undefined;
      if (typeof id === "string") marked.add(id);
    }
    for (const each of node.content ?? []) visit(each);
  };
  for (const block of blocks) visit(block);
  for (const { id } of unwritten) marked.delete(id);
  return comments
    .filter(
      ({ id, word }) =>
        (word && unmarked.has(String(word.id))) ||
        (!marked.has(id) && !(tracked && word !== undefined)),
    )
    .map((comment) => ({
      key: `comment:${comment.id}`,
      kind: "comment" as const,
      author: comment.author,
      text: comment.text.slice(0, 120),
    }));
}

/** Whether the body or a note written holds an edit of the User's as a tracked change. */
export function holdsUserEdits(
  review: Review,
  body: string,
  notes: readonly { text: string }[],
): boolean {
  const user = review.user("insert");
  const by = user && changedBy(user);
  return by !== null && (body.includes(by) || notes.some(({ text }) => text.includes(by)));
}

export function keptFurniture(
  base: readonly NodeJSON[],
  current: readonly NodeJSON[],
): ("header" | "footer")[] {
  const kinds = (blocks: readonly NodeJSON[]) =>
    new Set(blocks.filter(isFurniture).map((node) => node.attrs?.kind as string));
  const now = kinds(current);
  return [...kinds(base)].filter(
    (kind): kind is "header" | "footer" =>
      (kind === "header" || kind === "footer") && !now.has(kind),
  );
}

export function furnitureParts(base: readonly NodeJSON[], current: readonly NodeJSON[]): string[] {
  const sources = (blocks: readonly NodeJSON[]) =>
    blocks.filter(isFurniture).flatMap((node) => readWordAtom(node.attrs ?? {}).source ?? []);
  const now = new Set(sources(current));
  return sources(base).filter((source) => !now.has(source));
}

export async function unknownParts(writer: PackageWriter): Promise<string[]> {
  const types = await writer.part("[Content_Types].xml");
  if (!types) return [];
  const overrides = new Map<string, string>();
  const defaults = new Map<string, string>();
  for (const each of elements(types.root)) {
    if (each.name.endsWith("Override") && each.attrs.PartName) {
      overrides.set(each.attrs.PartName.slice(1), each.attrs.ContentType ?? "");
    } else if (each.name.endsWith("Default") && each.attrs.Extension) {
      defaults.set(each.attrs.Extension.toLowerCase(), each.attrs.ContentType ?? "");
    }
  }
  return writer.zip.names().filter((name) => {
    if (name.endsWith("/") || name === "[Content_Types].xml") return false;
    const type =
      overrides.get(name) ?? defaults.get(name.slice(name.lastIndexOf(".") + 1).toLowerCase());
    return type !== undefined && !KNOWN_TYPES.some((known) => known.test(type));
  });
}
