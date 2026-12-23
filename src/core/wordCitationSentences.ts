import { createHash } from "node:crypto";
import type { NodeJSON } from "../shared/blockJson";
import { claimSentenceFrame } from "../shared/claimSentences";
import type { InlineTextPiece } from "../shared/inlineText";
import { readProposalAttribute } from "../shared/proposals";
import { comparableCheckSentence } from "../shared/sentences";
import { readWordAtom, wordAtomText } from "../shared/wordFiles";
import {
  FOOTNOTE_NODE,
  PROPOSAL_ATTRIBUTE,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
  WORD_ATOM_NODE,
} from "./api";

/** The inline nodes a sentence is read without: they stand beside its words. */
const isBesideWords = (node: NodeJSON): boolean => {
  if (node.type === FOOTNOTE_NODE) return true;
  if (node.type !== WORD_ATOM_NODE) return false;
  const atom = readWordAtom(node.attrs ?? {});
  return (
    ["bookmark", "range", "comment", "footnote", "endnote"].includes(atom.kind) ||
    (atom.kind === "field" && atom.info?.field === "NOTEREF")
  );
};

/** What waits on an inline node: an insertion, a deletion, or neither. */
function waitingOn(node: NodeJSON): "insert" | "delete" | null {
  const marks = node.marks ?? [];
  if (marks.some((mark) => mark.type === PROPOSAL_DELETE_MARK)) return "delete";
  if (marks.some((mark) => mark.type === PROPOSAL_INSERT_MARK)) return "insert";
  if (node.type === WORD_ATOM_NODE) {
    const { kind } = readWordAtom(node.attrs ?? {});
    if (kind === "insertion") return "insert";
    if (kind === "deletion") return "delete";
  }
  return readProposalAttribute(node.attrs?.[PROPOSAL_ATTRIBUTE])?.kind ?? null;
}

const shownText = (node: NodeJSON): string => {
  if (node.type === WORD_ATOM_NODE) {
    const atom = readWordAtom(node.attrs ?? {});
    return atom.kind === "deletion" ? atom.text || atom.label : wordAtomText(atom);
  }
  return typeof node.attrs?.latex === "string" ? node.attrs.latex : "";
};

/** Gives the words of the sentence a node of the paragraph stands on, without what `leftOut` waits on. */
function sentenceReader(
  content: readonly NodeJSON[],
  leftOut: "insert" | "delete",
  earlier: boolean,
) {
  let at = 0;
  const starts = new Map<NodeJSON, number>();
  const pieces: InlineTextPiece[] = [];
  for (const node of content) {
    starts.set(node, at);
    if (waitingOn(node) === leftOut) continue;
    const beside = isBesideWords(node);
    const shown = beside ? "" : shownText(node);
    const size = node.type === "text" ? (node.text ?? "").length : 1;
    const place = { from: at, to: at + size };
    at += size;
    if (node.type === "text") pieces.push({ kind: "text", text: node.text ?? "", ...place });
    else if (node.type === "hardBreak") pieces.push({ kind: "break", ...place });
    else if (beside) pieces.push({ kind: "citation", ...place });
    else pieces.push({ kind: "atom", ...place, ...(shown !== "" && { shown }) });
  }
  const frame = claimSentenceFrame(pieces, { earlier });
  return (node: NodeJSON): string => {
    const from = starts.get(node) ?? 0;
    const span = frame.spans.find((each) => each.from <= from && from < each.extent);
    return comparableCheckSentence(span?.text ?? frame.text);
  };
}

const digest = (words: string): string =>
  createHash("sha256").update(words).digest("hex").slice(0, 32);

/** Both readings of a text with someone's changes waiting, or its one reading. */
const bothReadings = (accepted: string, rejected: string): string =>
  accepted === rejected ? accepted : `${accepted}\0${rejected}`;

/** The words of a table row's cells, or of any Block, as one text. */
function wordsWithin(block: NodeJSON): string {
  const without = (leftOut: "insert" | "delete"): string => {
    const of = (node: NodeJSON): string => {
      if (waitingOn(node) === leftOut) return "";
      if (node.type === "text") return node.text ?? "";
      if (isBesideWords(node)) return "";
      return node.content
        ? node.content.map(of).join(node.type === "paragraph" ? "" : "\n")
        : shownText(node);
    };
    return comparableCheckSentence(of(block));
  };
  return bothReadings(without("delete"), without("insert"));
}

/**
 * The words a mark's sentence is compared by. A sentence with someone's changes waiting reads as it
 * was and as it would be, so accepting or rejecting them in Word counts as rewriting it; one in a
 * table's cell reads with its row and the table's first row, which say what the cell is about.
 * `earlier`: its sentence as it was cut before #5013, which a mark saved then is compared by.
 */
export function sentenceWords({ earlier = false } = {}) {
  const readers = new Map<NodeJSON, (node: NodeJSON) => string>();
  const rows = new Map<NodeJSON, string>();
  const rowWords = (row: NodeJSON): string => {
    const known = rows.get(row) ?? digest(wordsWithin(row));
    rows.set(row, known);
    return known;
  };
  const readerOf = (paragraph: NodeJSON) => {
    const known = readers.get(paragraph);
    if (known) return known;
    const content = paragraph.content ?? [];
    const after = sentenceReader(content, "delete", earlier);
    const before = content.some((node) => waitingOn(node) !== null)
      ? sentenceReader(content, "insert", earlier)
      : after;
    const read = (node: NodeJSON) => bothReadings(after(node), before(node));
    readers.set(paragraph, read);
    return read;
  };
  return (node: NodeJSON, paragraph: NodeJSON | null, tableRows: readonly NodeJSON[]): string =>
    digest([paragraph ? readerOf(paragraph)(node) : "", ...tableRows.map(rowWords)].join("\0\0"));
}
