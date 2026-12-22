import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import {
  PROPOSAL_ATTRIBUTE,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
  WORD_ATOM_NODE,
} from "../../../core/api";
import { readProposalAttribute, readProposalRef } from "../../../shared/proposals";
import { readWordAtom, wordAtomText } from "../../../shared/wordFiles";
import type { PendingProposal } from "./proposalReview";

export interface ExcerptPart {
  text: string;
  kind: "same" | "insert" | "delete";
}

const BEFORE_WORDS = 5;
const BEFORE_CHARACTERS = 32;
// CJK characters are about twice as wide.
const BEFORE_CJK_CHARACTERS = 14;
const AFTER_CHARACTERS = 240;
const CHANGE_CHARACTERS = 2000;

export const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

/**
 * A clause or heading number typed at the start of a paragraph, as contracts
 * number theirs: "1.2", "3.", "(a)", "(iv)", "一、", "（二）", "第三条",
 * "Clause 8". A bare number without a dot ("2026 was…") isn't one.
 */
const TYPED_NUMBER =
  /^\s*((?:\d{1,3}\.)+\d{0,3}|\((?:\d{1,3}|[a-z]{1,2}|[ivxlc]{1,6})\)|[一二三四五六七八九十百]+、|（[一二三四五六七八九十百]+）|第[一二三四五六七八九十百千\d]+条|(?:Clause|Section|Article)\s+\d{1,3}(?:\.\d{1,3})*)(?=\s|$|(?<=[、）条]))/iu;

/** A paragraph's typed number, without a dot it ends with, and the text after it. */
export function splitNumber(text: string): { number: string | null; rest: string } {
  const found = TYPED_NUMBER.exec(text);
  if (!found?.[1]) return { number: null, rest: text };
  const number = found[1].replace(/(?<=\d)\.$/, "").replace(/、$/, "");
  return { number, rest: text.slice(found[0].length).replace(/^\s+/, "") };
}

function inlineText(node: ProseMirrorNode): string {
  if (node.isText) return node.text ?? "";
  if (node.type.name === "hardBreak") return " ";
  if (node.type.name === WORD_ATOM_NODE) return wordAtomText(readWordAtom(node.attrs));
  return "";
}

function textblockText(node: ProseMirrorNode): string {
  let line = "";
  node.forEach((inline) => {
    line += inlineText(inline);
  });
  return line;
}

function blockText(node: ProseMirrorNode): string {
  if (node.isInline) return inlineText(node);
  if (node.isTextblock) return textblockText(node);
  const lines: string[] = [];
  node.descendants((child) => {
    if (!child.isTextblock) return true;
    lines.push(textblockText(child));
    return false;
  });
  return lines.join(" ");
}

/** The number of the clause or heading a place is in: its paragraph's own, its list's, or its section heading's. */
export function clauseAt(doc: ProseMirrorNode, pos: number): string | null {
  const $pos = doc.resolve(Math.min(Math.max(pos, 0), doc.content.size));
  const own = $pos.parent.isTextblock ? $pos.parent : doc.nodeAt(pos);
  const typed = own ? splitNumber(blockText(own)).number : null;
  if (typed) return typed;
  const listed: number[] = [];
  for (let depth = 1; depth <= $pos.depth; depth++) {
    const node = $pos.node(depth);
    if (node.type.name === "orderedList") {
      listed.push((Number(node.attrs.start) || 1) + $pos.index(depth));
    }
  }
  if (listed.length > 0) return listed.join(".");
  for (let index = $pos.index(0) - 1; index >= 0; index--) {
    const block = doc.child(index);
    if (block.type.name === "heading") return splitNumber(blockText(block)).number;
  }
  return null;
}

function partOf(node: ProseMirrorNode, id: string): ExcerptPart["kind"] | null {
  if (node.isText) {
    const added = node.marks.find((mark) => mark.type.name === PROPOSAL_INSERT_MARK);
    const removed = node.marks.find((mark) => mark.type.name === PROPOSAL_DELETE_MARK);
    if (added && readProposalRef(added.attrs)?.id === id) return "insert";
    if (removed && readProposalRef(removed.attrs)?.id === id) return "delete";
    // Another change's words aren't the Mind's until it is accepted.
    return added ? null : "same";
  }
  const attribute = readProposalAttribute(node.attrs[PROPOSAL_ATTRIBUTE]);
  if (attribute?.id === id) return attribute.kind;
  return attribute?.kind === "insert" ? null : "same";
}

function push(parts: ExcerptPart[], kind: ExcerptPart["kind"], text: string): void {
  if (text === "") return;
  const last = parts.at(-1);
  if (last?.kind === kind) last.text += text;
  else parts.push({ text, kind });
}

const cut = (text: string, most: number) => (text.length > most ? `${text.slice(0, most)}…` : text);

function lead(text: string): string {
  const cjk = CJK.test(text.slice(-BEFORE_CHARACTERS));
  if (cjk) {
    return text.length > BEFORE_CJK_CHARACTERS ? `…${text.slice(-BEFORE_CJK_CHARACTERS)}` : text;
  }
  const tokens = text.split(/(\s+)/);
  let kept = "";
  let words = 0;
  for (let index = tokens.length - 1; index >= 0; index--) {
    const token = tokens[index] ?? "";
    const word = token.trim() !== "";
    if (word && (words === BEFORE_WORDS || kept.length + token.length > BEFORE_CHARACTERS)) break;
    if (word) words++;
    kept = token + kept;
  }
  if (kept.trim() === "") kept = text.slice(-BEFORE_CHARACTERS);
  return kept.length < text.length ? `…${kept.replace(/^\s+/, "")}` : text;
}

/** A change's card: its clause number, and its words with a few before and after them. */
export function excerptOf(
  doc: ProseMirrorNode,
  proposal: Pick<PendingProposal, "id" | "from" | "block" | "ranges">,
): { clause: string | null; excerpt: ExcerptPart[] } {
  if (proposal.block) {
    const words = { delete: "", insert: "" };
    for (const { from, node: kind } of proposal.ranges) {
      const block = kind ? doc.nodeAt(from) : null;
      const text = block ? blockText(block) : "";
      if (kind && text) words[kind] += words[kind] ? ` ${text}` : text;
    }
    const removed = splitNumber(words.delete);
    const added = splitNumber(words.insert);
    const renumbered = removed.number && added.number && removed.number !== added.number;
    const excerpt: ExcerptPart[] = [];
    push(excerpt, "delete", cut(renumbered ? words.delete : removed.rest, CHANGE_CHARACTERS));
    push(excerpt, "insert", cut(renumbered ? words.insert : added.rest, CHANGE_CHARACTERS));
    return {
      clause: removed.number ?? added.number ?? clauseAt(doc, proposal.from + 1),
      excerpt,
    };
  }
  const $from = doc.resolve(proposal.from);
  const paragraph = $from.parent;
  const parts: ExcerptPart[] = [];
  paragraph.forEach((child) => {
    const kind = partOf(child, proposal.id);
    if (kind) push(parts, kind, inlineText(child));
  });
  const first = parts.findIndex((part) => part.kind !== "same");
  const last = parts.findLastIndex((part) => part.kind !== "same");
  if (first < 0) return { clause: clauseAt(doc, proposal.from), excerpt: [] };
  const before = parts
    .slice(0, first)
    .map((part) => part.text)
    .join("");
  const { number, rest } = splitNumber(before);
  const after = parts
    .slice(last + 1)
    .map((part) => part.text)
    .join("");
  const excerpt: ExcerptPart[] = [];
  push(excerpt, "same", lead(rest));
  for (const part of parts.slice(first, last + 1)) {
    push(excerpt, part.kind, part.kind === "same" ? part.text : cut(part.text, CHANGE_CHARACTERS));
  }
  push(excerpt, "same", cut(after, AFTER_CHARACTERS));
  return { clause: number ?? clauseAt(doc, proposal.from), excerpt };
}
