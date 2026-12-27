/**
 * A Note's reference list as the window reads it (#4244), from the same Blocks and by the same
 * rules the core reads it by, so a line its check left out with its Block counts alike in both.
 */
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { FOOTNOTE_NODE } from "../../../core/api";
import { type FormLine, standingAnswers } from "../../../shared/formAnswers";
import { keptBlockOf } from "../../../shared/keptList";
import { skippedNow } from "../../../shared/mindCheck";
import {
  type ReferenceProposal,
  referenceProposalOf,
  standingBlocks,
} from "../../../shared/referenceEntries";
import type { ListBlock } from "../../../shared/referenceList";
import { type RecutKeys, recutKeysOf, withRecuts } from "../../../shared/skippedRecuts";
import { wordBoxSign } from "../../../shared/wordFiles";
import { claimPlaces } from "./claimChecks";
import { isTextBox } from "./rowResults";

/** A Note's text Blocks, as a reference list is read from them. */
export function listBlocksOf(root: ProseMirrorNode): ListBlock[] {
  const blocks: ListBlock[] = [];
  const numbered = new Set<ProseMirrorNode | null>();
  root.descendants((node) => {
    if (node.type.name === "orderedList") {
      for (const item of node.children) numbered.add(item.firstChild);
    }
    const kept = keptBlockOf(node.type.name, node.attrs);
    if (kept) blocks.push(kept);
    if (!node.isTextblock) return true;
    const id: unknown = node.attrs.id;
    if (typeof id === "string") {
      blocks.push({
        id,
        heading: node.type.name === "heading",
        text: node.textContent,
        ...(numbered.has(node) && { numbered: true }),
      });
    }
    return false;
  });
  return blocks;
}

const formLines = new WeakMap<ProseMirrorNode, readonly FormLine[]>();

/** A Note's lines as its check read them for a form's answers and their questions. */
function formLinesOf(root: ProseMirrorNode): readonly FormLine[] {
  const known = formLines.get(root);
  if (known) return known;
  const lines: FormLine[] = [];
  const read = (parent: ProseMirrorNode, inTable: boolean, inNumbered = false) =>
    parent.forEach((node, _offset, at) => {
      if (!node.isTextblock) {
        const numbered = parent.type.name === "orderedList";
        read(node, node.type.name === "table" ? !isTextBox(node) : inTable, numbered);
        return;
      }
      lines.push({
        id: String(node.attrs.id ?? ""),
        text: node.children.map((each) => each.text ?? wordBoxSign(each.attrs) ?? "").join(""),
        apart: inTable || node.type.name === "heading",
        numbered: inNumbered && at === 0,
      });
    });
  read(root, false);
  formLines.set(root, lines);
  return lines;
}

const proposals = new WeakMap<ProseMirrorNode, ReferenceProposal | null>();

/** The Blocks of a Note's reference list code reads as entries, read once for each version. */
export function proposalIn(doc: ProseMirrorNode): ReferenceProposal | null {
  const known = proposals.get(doc);
  if (known !== undefined) return known;
  const read = referenceProposalOf(listBlocksOf(doc));
  proposals.set(doc, read);
  return read;
}

const recuts = new WeakMap<ProseMirrorNode, readonly RecutKeys[]>();
const allRecuts = new WeakMap<ProseMirrorNode, readonly RecutKeys[]>();

function recutKeysIn(node: ProseMirrorNode, allLines: boolean): readonly RecutKeys[] {
  const cache = allLines ? allRecuts : recuts;
  const keys = cache.get(node) ?? recutKeysOf(claimPlaces(node, 0).text, allLines);
  cache.set(node, keys);
  return keys;
}

/** Each of a Note's Blocks with what of it is cut differently since #5013. */
export function recutKeysOn(
  doc: ProseMirrorNode,
  allLines = false,
): { blockId: string; keys: () => readonly RecutKeys[] }[] {
  const found: { blockId: string; keys: () => readonly RecutKeys[] }[] = [];
  doc.descendants((node) => {
    if (node.isTextblock || node.type.name === FOOTNOTE_NODE)
      found.push({ blockId: String(node.attrs.id ?? ""), keys: () => recutKeysIn(node, allLines) });
    return true;
  });
  return found;
}

/** What a Note's last check left out, as the Note stands now: see `skippedNow`. */
export const skippedOn = (
  doc: ProseMirrorNode,
  skipped: Iterable<string>,
  allLines = false,
): Set<string> => {
  const keys = [...skipped];
  if (keys.length === 0) return new Set();
  return withRecuts(
    skippedNow(
      keys,
      () =>
        new Set([
          ...standingBlocks(proposalIn(doc), keys),
          ...standingAnswers(() => formLinesOf(doc), keys),
        ]),
    ),
    recutKeysOn(doc, allLines),
  );
};
