import type { MarkJSON, NodeJSON } from "../../shared/blockJson";
import { NODE_CHARACTER } from "../../shared/proposals";
import {
  PROPOSAL_ATTRIBUTE,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
  type ProposalRef,
} from "../api";
import { diffSteps, type Hunk, hunksOf, JOINED_CHARS, splitWords } from "../proposals/diff";
import type { Changes } from "./changes";
import { contentKey, contentKeyOf, isUnseen, targetTextOf } from "./content";

/** Less of two paragraphs' words in common than this reads as one written in place of the other. */
export const ALIKE = 0.25;

/** A word, a mark of punctuation, a run of spaces, or a node among the words, which is kept or not as one. */
interface Token {
  /** What it says; a node among the words is told apart by all it holds. */
  says: string;
  /** What it says and how: equal in two tokens a Note shows the same. */
  key: string;
  /** Its text in pieces of one formatting each, or its node; and what is not seen, in its place. */
  nodes: NodeJSON[];
  node: boolean;
}

const slice = (node: NodeJSON, from: number, to: number): NodeJSON => ({
  ...node,
  text: (node.text ?? "").slice(from, to),
});

/** How two texts are compared: all a Note shows, or, where one draft is kept as plain text, only the words. */
export type Compared = "all" | "words";

const plainWord = (word: string) => word.replaceAll("\u2011", "-").replaceAll("\u00a0", " ");

const isPassedOver = (node: NodeJSON, compared: Compared) =>
  isUnseen(node) || (compared === "words" && node.type !== "text" && node.type !== "hardBreak");

/** `loose` is what is not seen in content with no words to hold it. */
function tokensOf(
  content: readonly NodeJSON[],
  compared: Compared,
): { tokens: Token[]; loose: NodeJSON[] } {
  const tokens: Token[] = [];
  let texts: NodeJSON[] = [];
  const closeText = () => {
    const words = splitWords(texts.map((node) => node.text ?? "").join(""));
    let index = 0;
    let at = 0;
    for (const word of words) {
      const nodes: NodeJSON[] = [];
      let left = word.length;
      while (left > 0) {
        const node = texts[index];
        if (!node) break;
        const length = (node.text ?? "").length;
        if (length === at) {
          if (node.type !== "text") nodes.push(node);
          index++;
          at = 0;
          continue;
        }
        const taken = Math.min(left, length - at);
        nodes.push(slice(node, at, at + taken));
        at += taken;
        left -= taken;
      }
      const says = compared === "words" ? plainWord(word) : word;
      const key = compared === "words" ? says : contentKeyOf(nodes);
      tokens.push({ says, key, nodes, node: false });
    }
    const rest = texts.slice(index).filter((node) => node.type !== "text");
    texts = [];
    return rest;
  };
  for (const node of content) {
    if (node.type === "text" || isPassedOver(node, compared)) texts.push(node);
    else {
      const unseen = closeText();
      const key = contentKey(node);
      tokens.push({ says: `${NODE_CHARACTER}${key}`, key, nodes: [...unseen, node], node: true });
    }
  }
  const unseen = closeText();
  const last = tokens.at(-1);
  last?.nodes.push(...unseen);
  return { tokens, loose: last ? [] : unseen };
}

const isBreak = (token: Token) => token.nodes.some((node) => node.type === "hardBreak");

/** Whether the word change can carry what a hunk takes out and puts in: text and line breaks, and not their formatting alone. */
function carried(removed: readonly Token[], added: readonly Token[]): boolean {
  if ([...removed, ...added].some((each) => each.node && !isBreak(each))) {
    return false;
  }
  const before = new Map<string, Set<string>>();
  for (const { says, key } of removed) {
    before.set(says, (before.get(says) ?? new Set()).add(key));
  }
  return added.every(({ says, key }) => before.get(says)?.has(key) ?? true);
}

function hunksBy(
  before: readonly Token[],
  after: readonly Token[],
  by: (token: Token) => string,
): Hunk[] {
  return hunksOf(diffSteps(before.map(by), after.map(by)), (from, to) => {
    const kept = before.slice(from, to);
    if (kept.some((token) => token.node)) return false;
    const text = kept.map((token) => token.says).join("");
    return text.replace(/\s+/g, "").length <= JOINED_CHARS;
  });
}

/** Whether what lies outside the hunks is the same in both, formatting too. */
function keptAlike(
  before: readonly Token[],
  after: readonly Token[],
  hunks: readonly Hunk[],
): boolean {
  let old = 0;
  let now = 0;
  for (const hunk of [
    ...hunks,
    { oldFrom: before.length, oldTo: 0, newFrom: after.length, newTo: 0 },
  ]) {
    while (now < hunk.newFrom) if (before[old++]?.key !== after[now++]?.key) return false;
    old = hunk.oldTo;
    now = hunk.newTo;
  }
  return true;
}

const withMark = (node: NodeJSON, type: string, ref: ProposalRef): NodeJSON => {
  const mark: MarkJSON = { type, attrs: { ...ref } };
  return { ...node, marks: [...(node.marks ?? []), mark] };
};

function changedNodes(
  tokens: readonly Token[],
  kind: "insert" | "delete",
  ref: ProposalRef,
  compared: Compared,
): NodeJSON[] {
  return tokens
    .flatMap((token) => token.nodes)
    .flatMap((node) => {
      if (node.type === "text") {
        return [
          withMark(node, kind === "insert" ? PROPOSAL_INSERT_MARK : PROPOSAL_DELETE_MARK, ref),
        ];
      }
      if (isPassedOver(node, compared)) return kind === "insert" ? [node] : [];
      return [{ ...node, attrs: { ...node.attrs, [PROPOSAL_ATTRIBUTE]: { ...ref, kind } } }];
    });
}

const wordsIn = (tokens: readonly Token[]) =>
  tokens
    .flatMap((token) => token.nodes)
    .filter((node) => node.type === "text" || node.type === "hardBreak");

/** Text of one formatting cut into tokens, as one text again. */
function rejoined(nodes: readonly NodeJSON[]): NodeJSON[] {
  const out: NodeJSON[] = [];
  for (const node of nodes) {
    const last = out.at(-1);
    if (
      node.type === "text" &&
      last?.type === "text" &&
      JSON.stringify(last.marks ?? []) === JSON.stringify(node.marks ?? [])
    ) {
      out[out.length - 1] = { ...last, text: `${last.text}${node.text}` };
    } else out.push(node);
  }
  return out;
}

/**
 * `before`'s words turned into `after`'s, each change marked where it is, or null where more than
 * words differs: formatting, or a node among them. `alike` says how much the two have in common:
 * little, and all the words are one change.
 */
export function diffWords(
  before: readonly NodeJSON[],
  after: readonly NodeJSON[],
  changes: Changes,
  alike: number,
  compared: Compared = "all",
): NodeJSON[] | null {
  const { tokens: was } = tokensOf(before, compared);
  const { tokens: is, loose } = tokensOf(after, compared);
  let hunks = hunksBy(was, is, (token) => token.says);
  if (!keptAlike(was, is, hunks)) {
    hunks = hunksBy(was, is, (token) => token.key);
    if (!keptAlike(was, is, hunks)) return null;
  }
  if (alike < ALIKE && hunks.length > 1 && ![...was, ...is].some((token) => token.node)) {
    hunks = [{ oldFrom: 0, oldTo: was.length, newFrom: 0, newTo: is.length }];
  }
  const parts = hunks.map((hunk) => ({
    hunk,
    removed: was.slice(hunk.oldFrom, hunk.oldTo),
    added: is.slice(hunk.newFrom, hunk.newTo),
  }));
  if (parts.length === 0 || !parts.every(({ removed, added }) => carried(removed, added))) {
    return null;
  }
  const out: NodeJSON[] = [...loose];
  let at = 0;
  for (const { hunk, removed, added } of parts) {
    out.push(...is.slice(at, hunk.newFrom).flatMap((token) => token.nodes));
    const ref = changes.next(targetTextOf(wordsIn(removed)));
    out.push(...changedNodes(removed, "delete", ref, compared));
    out.push(...changedNodes(added, "insert", ref, compared));
    at = hunk.newTo;
  }
  out.push(...is.slice(at).flatMap((token) => token.nodes));
  return rejoined(out);
}
