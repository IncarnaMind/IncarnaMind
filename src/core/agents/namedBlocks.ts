/**
 * Named-block traversal and whole-block hashing for `namedNote` (#3429, #4033, #4936).
 */
import * as Y from "yjs";
import { readChart } from "../../shared/charts";
import { hasMarkIn } from "../../shared/markKeys";
import {
  isEmptyLine,
  pendingProposals,
  readProposalAttribute,
  TEXT_BLOCKS,
  targetHash,
} from "../../shared/proposals";
import { enclosingTable } from "../../shared/tableRows";
import {
  BLOCK_ID_ATTRIBUTE,
  CHART_NODE,
  CLAIM_CHECK_MARK,
  NOTE_TAB_NODE,
  NOTE_TAB_TITLE_ATTRIBUTE,
  PICTURE_NODE,
  PROPOSAL_ATTRIBUTE,
  PROPOSAL_INSERT_MARK,
  type ProposalRef,
} from "../api";
import { escapeNames } from "../edits/prompt";
import { codeFence } from "../exports/markdown";
import { PICTURE_IN_NOTE } from "../exports/markdownPictures";
import { layout } from "../proposals/write";
import { readRaised, verticalIn } from "../raisedDigits";
import type { ChosenPart } from "./leftOutNote";
import { type AgentWallContext, inlineNodeShown } from "./namedReadRich";
import { hasOwnProposals, matchesOwnProposal, type OwnProposals } from "./reviseProposal";
import { tabFence } from "./tabs";

/** A held paragraph's words as the Note holds them: what its changes would add left out. */
export function heldWords(
  element: Y.XmlElement,
  wallWriting?: AgentWallContext | null,
  inTable = false,
): string {
  let text = "";
  for (const { node } of layout(element)) {
    if (node instanceof Y.XmlText) {
      for (const run of node.toDelta() as {
        insert: unknown;
        attributes?: Record<string, unknown>;
      }[]) {
        if (typeof run.insert === "string" && !hasMarkIn(PROPOSAL_INSERT_MARK, run.attributes))
          text += readRaised(run.insert, verticalIn(run.attributes));
      }
      continue;
    }
    if (readProposalAttribute(node.getAttribute(PROPOSAL_ATTRIBUTE))?.kind === "insert") continue;
    const shown = inlineNodeShown(node, { wallWriting, inTable, raw: true });
    if (shown) text += shown.text;
  }
  return text.replace(/\s+/g, " ").trim();
}

export const NON_PROSE_BLOCKS: ReadonlySet<string> = new Set([
  "codeBlock",
  "blockMath",
  "horizontalRule",
]);

function codeTextOf(block: Y.XmlElement): string {
  let text = "";
  for (const child of block.toArray()) {
    if (!(child instanceof Y.XmlText)) continue;
    for (const run of child.toDelta() as { insert: unknown }[]) {
      if (typeof run.insert === "string") text += run.insert;
    }
  }
  return text;
}

export function wholeBlockContent(block: Y.XmlElement): string {
  const held = Object.entries(block.getAttributes())
    .filter(
      ([key]) =>
        key !== BLOCK_ID_ATTRIBUTE && key !== PROPOSAL_ATTRIBUTE && key !== CLAIM_CHECK_MARK,
    )
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  if (block.nodeName === "codeBlock") {
    return targetHash(JSON.stringify([held, codeTextOf(block)]));
  }
  return targetHash(JSON.stringify(held));
}

export function wholeBlockLine(block: Y.XmlElement, topLevel: boolean): string | null {
  if (topLevel && block.nodeName === PICTURE_NODE) {
    const src = block.getAttribute("src");
    const alt = block.getAttribute("alt");
    const at =
      typeof src === "string" && src !== "" && !src.startsWith("data:") ? src : PICTURE_IN_NOTE;
    return `![${escapeNames(typeof alt === "string" ? alt : "")}](${at})`;
  }
  if (topLevel && block.nodeName === CHART_NODE) {
    const { kind, title } = readChart(block.getAttributes());
    return ["```chart", JSON.stringify({ kind, title: escapeNames(title) }), "```"].join("\n");
  }
  if (block.nodeName === "codeBlock") {
    const rawLang = block.getAttribute("language");
    const language = typeof rawLang === "string" ? rawLang : "";
    return codeFence(language, escapeNames(codeTextOf(block)));
  }
  if (block.nodeName === "blockMath") {
    const rawLatex = block.getAttribute("latex");
    const latex = typeof rawLatex === "string" ? rawLatex : "";
    return ["$$", escapeNames(latex), "$$"].join("\n");
  }
  if (block.nodeName === "horizontalRule") return "---";
  return null;
}

export function namedBlocksOf(
  block: unknown,
  topLevel: boolean,
): { element: Y.XmlElement; whole: string | null; busy: boolean }[] {
  const found: { element: Y.XmlElement; whole: string | null; busy: boolean }[] = [];
  const visit = (child: unknown, isTop: boolean, inTable: boolean, busy: boolean) => {
    if (!(child instanceof Y.XmlElement) || child.nodeName === "question") return;
    if (TEXT_BLOCKS.has(child.nodeName)) {
      found.push({ element: child, whole: null, busy });
      return;
    }
    if (!inTable) {
      const whole = wholeBlockLine(child, isTop);
      if (whole !== null) {
        found.push({ element: child, whole, busy });
        return;
      }
    }
    const nextBusy =
      busy || (child.nodeName === "answer" && child.getAttribute("status") === "streaming");
    const nextTable = inTable || child.nodeName === "table";
    for (const each of child.toArray()) visit(each, false, nextTable, nextBusy);
  };
  visit(block, topLevel, false, false);
  return found;
}

export function namedBlocks(
  blocks: Y.XmlFragment,
): { element: Y.XmlElement; whole: string | null; busy: boolean }[] {
  return blocks.toArray().flatMap((top) => namedBlocksOf(top, true));
}

export function topElement(element: Y.XmlElement): Y.XmlElement {
  let top: Y.XmlElement = element;
  while (top.parent instanceof Y.XmlElement) top = top.parent;
  return top;
}

export function addingProposal(element: Y.XmlElement) {
  for (let at: unknown = element; at instanceof Y.XmlElement; at = at.parent) {
    const proposal = readProposalAttribute(at.getAttribute(PROPOSAL_ATTRIBUTE));
    if (proposal?.kind === "insert") return proposal;
  }
  return null;
}

export function takenOutBy(element: Y.XmlElement, own: OwnProposals | undefined): boolean {
  const proposal = readProposalAttribute(element.getAttribute(PROPOSAL_ATTRIBUTE));
  return proposal?.kind === "delete" && matchesOwnProposal(proposal, own);
}

/**
 * The Block one of `own`'s requests put in `element`'s place, taking it out whole as one change
 * with the Blocks it added after it: the first of them, which reads under its name (#3970).
 */
export function replacementOf(
  element: Y.XmlElement,
  own: OwnProposals | undefined,
): Y.XmlElement | null {
  const proposal = readProposalAttribute(element.getAttribute(PROPOSAL_ATTRIBUTE));
  if (proposal?.kind !== "delete" || !matchesOwnProposal(proposal, own)) return null;
  const next = element.nextSibling;
  if (!(next instanceof Y.XmlElement)) return null;
  const added = readProposalAttribute(next.getAttribute(PROPOSAL_ATTRIBUTE));
  return added?.kind === "insert" && added.id === proposal.id ? next : null;
}

export const sizeOf = (element: Y.XmlElement) =>
  layout(element).reduce((sum, child) => sum + child.size, 0);

export const wholeOf = (element: Y.XmlElement, blockId: string, part: ChosenPart = "whole") => {
  const [from, to] = part === "whole" ? [0, sizeOf(element)] : part;
  return { from: { blockId, offset: from }, to: { blockId, offset: to } } as const;
};

/**
 * The changes waiting in a paragraph: in its words and inline nodes, on it, and on
 * a Block it is in that a change takes out with it.
 */
export function pendingIn(element: Y.XmlElement): ProposalRef[] {
  const refs: ProposalRef[] = [...pendingProposals(element)];
  for (let at: unknown = element; at instanceof Y.XmlElement; at = at.parent) {
    const proposal = readProposalAttribute(at.getAttribute(PROPOSAL_ATTRIBUTE));
    if (proposal) refs.push(proposal);
  }
  return refs;
}

/** Whether every change waiting in a paragraph is one of `own`, and there is at least one. */
export function onlyOwn(element: Y.XmlElement, own: OwnProposals | undefined): boolean {
  if (!hasOwnProposals(own)) return false;
  const refs = pendingIn(element);
  return refs.length > 0 && refs.every((ref) => matchesOwnProposal(ref, own));
}

export function emptyLines(blocks: Y.XmlFragment): Y.XmlElement[] | null {
  const all = blocks.toArray();
  const lines = all.filter(
    (block): block is Y.XmlElement =>
      block instanceof Y.XmlElement &&
      isEmptyLine(block) &&
      !block.getAttribute(PROPOSAL_ATTRIBUTE),
  );
  return lines.length > 0 && lines.length === all.length ? lines : null;
}

export const isEmptyNoteForFirstWrite = (blocks: Y.XmlFragment): boolean =>
  pendingProposals(blocks).length === 0 &&
  blocks
    .toArray()
    .every(
      (child, index) =>
        child instanceof Y.XmlElement &&
        ((index === 0 && child.nodeName === "heading") || isEmptyLine(child)),
    );

export function namedElements(blocks: Y.XmlFragment): Map<string, Y.XmlElement> {
  const elements = new Map<string, Y.XmlElement>();
  const isDeleted = (element: Y.XmlElement): boolean => {
    for (let at: unknown = element; at instanceof Y.XmlElement; at = at.parent) {
      if (readProposalAttribute(at.getAttribute(PROPOSAL_ATTRIBUTE))?.kind === "delete")
        return true;
    }
    return false;
  };
  const add = (element: Y.XmlElement) => {
    const id = element.getAttribute(BLOCK_ID_ATTRIBUTE);
    if (typeof id !== "string") return;
    const existing = elements.get(id);
    if (!existing || (isDeleted(existing) && !isDeleted(element))) elements.set(id, element);
  };
  for (const { element } of namedBlocks(blocks)) {
    const table = enclosingTable(element);
    if (table) add(table);
    add(element);
  }
  return elements;
}

export function tabLines(
  blocks: Y.XmlFragment,
  untitled: (number: number) => string,
  own?: OwnProposals,
): { at: number; text: string }[] {
  const starts = blocks.toArray().flatMap((block, at) => {
    if (!(block instanceof Y.XmlElement) || block.nodeName !== NOTE_TAB_NODE) return [];
    const adding = addingProposal(block);
    if (adding !== null && !matchesOwnProposal(adding, own)) return [];
    if (takenOutBy(block, own)) return [];
    return [{ block, at }];
  });
  const leading = (starts[0]?.at ?? 0) > 0;
  return starts.map(({ block, at }, index) => {
    const title = block.getAttribute(NOTE_TAB_TITLE_ATTRIBUTE);
    const label = typeof title === "string" ? title.trim() : "";
    return { at, text: tabFence(label || untitled(index + (leading ? 2 : 1))) };
  });
}
