import * as Y from "yjs";
import type { NodeJSON } from "../../shared/blockJson";
import { nodeOf } from "../answers/blocks";
import {
  FOOTNOTE_NODE,
  MIND_CONTENT_FIELD,
  MIND_SETTINGS_FIELD,
  MIND_WORD_FIELD,
  MIND_WORD_LOOK_FIELD,
  MIND_WORD_SOURCES_FIELD,
  PAGE_BREAK_NODE,
  WORD_ATOM_NODE,
  WORD_LOOK_ATTRIBUTE,
  WORD_RUN_MARK,
  WORD_TAB_MARK,
} from "../api";
import { isRecord } from "../errors";
import { LOOK_ATTRIBUTES, LOOK_MARKS } from "../wordLookBackfill";
import { needsPartsConverted, OLD_KINDS } from "../wordParts";
import { ordered } from "./writtenIn";

/** The Mind's own choices, and what an import keeps beside the text of how and where the file has it. */
const NOT_WRITTEN: ReadonlySet<string> = new Set([
  MIND_SETTINGS_FIELD,
  MIND_WORD_FIELD,
  MIND_WORD_LOOK_FIELD,
  MIND_WORD_SOURCES_FIELD,
]);

/** What a comparison leaves out of a Block. */
interface LeftOut {
  marks: ReadonlySet<string>;
  attributes: ReadonlySet<string>;
  /** The places in the file of the parts compared only by place and words. */
  parts: ReadonlySet<unknown>;
}

const textOf = (node: NodeJSON): string => node.text ?? (node.content ?? []).map(textOf).join("");

const isOldPart = (node: NodeJSON): boolean =>
  node.type === WORD_ATOM_NODE && (OLD_KINDS as ReadonlySet<unknown>).has(node.attrs?.kind);

/** The places in the file of the footnotes, endnotes and page breaks `doc` still holds as read-only atoms (#746). */
function oldParts(doc: Y.Doc): Set<unknown> {
  const places = new Set<unknown>();
  if (!needsPartsConverted(doc)) return places;
  const visit = (node: NodeJSON) => {
    if (isOldPart(node) && typeof node.attrs?.source === "string") places.add(node.attrs.source);
    for (const each of node.content ?? []) visit(each);
  };
  for (const block of blocksOf(doc)) visit(block);
  return places;
}

const blocksOf = (doc: Y.Doc): NodeJSON[] =>
  doc
    .getXmlFragment(MIND_CONTENT_FIELD)
    .toArray()
    .flatMap((each) => (each instanceof Y.XmlElement ? [nodeOf(each)] : []));

/** A part of the file by its place, whether it is an atom or the Note's own: a note with its words. */
const partOf = (node: NodeJSON) => {
  const words =
    node.type === FOOTNOTE_NODE
      ? textOf(node)
      : node.attrs?.kind === "footnote" || node.attrs?.kind === "endnote"
        ? String(node.attrs.text ?? "")
        : "";
  return ["part", node.attrs?.source, words.replace(/\s+/g, "")];
};

function written(node: NodeJSON, left: LeftOut): unknown {
  if (
    left.parts.has(node.attrs?.source) &&
    (node.type === FOOTNOTE_NODE || node.type === PAGE_BREAK_NODE || node.type === WORD_ATOM_NODE)
  )
    return partOf(node);
  const attrs = Object.fromEntries(
    Object.entries(node.attrs ?? {})
      .filter(([name, value]) => !left.attributes.has(name) && value !== null)
      .map(([name, value]) => {
        if (name !== "info" || !isRecord(value)) return [name, value];
        const { looks: _looks, ...info } = value;
        return [name, info];
      }),
  );
  const content: ({ text: string; marks: string } | { node: unknown })[] = [];
  for (const child of node.content ?? []) {
    if (child.type !== "text") {
      content.push({ node: written(child, left) });
      continue;
    }
    const marks = JSON.stringify(
      (child.marks ?? [])
        .filter((mark) => !left.marks.has(mark.type))
        .map((mark) => JSON.stringify(ordered(mark)))
        .sort(),
    );
    const last = content.at(-1);
    if (last && "text" in last && last.marks === marks) last.text += child.text ?? "";
    else content.push({ text: child.text ?? "", marks });
  }
  return [node.type, ordered(attrs), content];
}

/** All the User sees in a Mind but what is `left` out and how and where its Word file has it. */
const contentOf = (doc: Y.Doc, left: LeftOut): string =>
  JSON.stringify([
    blocksOf(doc).map((block) => written(block, left)),
    ...[...doc.share.keys()]
      .filter((name) => name !== MIND_CONTENT_FIELD && !NOT_WRITTEN.has(name))
      .sort()
      .map((name) => [name, ordered(doc.getMap(name).toJSON())] as const)
      .filter(([, value]) => !(isRecord(value) && Object.keys(value).length === 0)),
  ]);

const DRAWN: LeftOut = {
  marks: new Set([WORD_RUN_MARK, WORD_TAB_MARK]),
  attributes: new Set([WORD_LOOK_ATTRIBUTE]),
  parts: new Set(),
};

/** A Mind's content, the same whatever version of its Word file's look it has; formatting counts. */
export const writtenApartFromLook = (doc: Y.Doc): string => contentOf(doc, DRAWN);

/**
 * Whether `redrawn` is `saved` with nothing changed but its look, the formatting that came with it
 * and its file's parts made its own.
 */
export function sameButLook(saved: Y.Doc, redrawn: Y.Doc): boolean {
  const left = { marks: LOOK_MARKS, attributes: new Set(LOOK_ATTRIBUTES), parts: oldParts(saved) };
  return contentOf(saved, left) === contentOf(redrawn, left);
}
