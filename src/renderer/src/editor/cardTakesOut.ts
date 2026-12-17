import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { GENERATED_MARK, PROPOSAL_DELETE_MARK, PROPOSAL_INSERT_MARK } from "../../../core/api";
import { MOST_OF_YOUR_TEXT, notWrittenBack, wordCharacters } from "../../../shared/askedChanges";
import { readProposalRef } from "../../../shared/proposals";
import type { PendingProposal } from "./proposalReview";

const isOwn = (text: ProseMirrorNode) =>
  !text.marks.some(
    (mark) => mark.type.name === GENERATED_MARK || mark.type.name === PROPOSAL_INSERT_MARK,
  );

function ownWords(node: ProseMirrorNode): number {
  let words = 0;
  node.descendants((child) => {
    if (child.isText && isOwn(child)) words += wordCharacters(child.text ?? "");
  });
  return words;
}

/** The id of the change whose mark `name` the text carries, if one of `ids`. */
function markedBy(text: ProseMirrorNode, name: string, ids: ReadonlySet<string>): string | null {
  const mark = text.marks.find((each) => each.type.name === name);
  const ref = mark ? readProposalRef(mark.attrs) : null;
  return ref && ids.has(ref.id) ? ref.id : null;
}

/**
 * Whether a card's changes take out most of the User's own words in the paragraphs they touch, as
 * the core measures a request's (`ownTextRemoved`): words written back don't count, and a Block
 * taken out whole counts in full.
 */
export function takesOutMost(
  doc: ProseMirrorNode,
  card: { proposals: readonly Pick<PendingProposal, "id" | "ranges">[] },
): boolean {
  const ids = new Set(card.proposals.map((each) => each.id));
  const paragraphs = new Map<number, ProseMirrorNode>();
  let words = 0;
  let removed = 0;
  for (const range of card.proposals.flatMap((each) => each.ranges)) {
    if (range.node === "insert") continue;
    if (range.node === "delete") {
      const node = doc.nodeAt(range.from);
      const own = node ? ownWords(node) : 0;
      words += own;
      removed += own;
      continue;
    }
    const at = doc.resolve(range.from);
    if (at.parent.isTextblock) paragraphs.set(at.start(), at.parent);
  }
  const changes = new Map<string, { out: string; back: string }>();
  const changeOf = (id: string) => {
    const change = changes.get(id) ?? { out: "", back: "" };
    changes.set(id, change);
    return change;
  };
  for (const paragraph of paragraphs.values()) {
    paragraph.descendants((text) => {
      if (!text.isText) return;
      const back = markedBy(text, PROPOSAL_INSERT_MARK, ids);
      if (back) changeOf(back).back += text.text ?? "";
      if (!isOwn(text)) return;
      words += wordCharacters(text.text ?? "");
      const out = markedBy(text, PROPOSAL_DELETE_MARK, ids);
      if (out) changeOf(out).out += text.text ?? "";
    });
  }
  for (const { out, back } of changes.values()) removed += notWrittenBack(out, back);
  return words > 0 && removed / words > MOST_OF_YOUR_TEXT;
}
