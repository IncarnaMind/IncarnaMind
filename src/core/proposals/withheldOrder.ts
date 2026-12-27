import * as Y from "yjs";
import { hasMarkIn } from "../../shared/markKeys";
import { readProposalAttribute } from "../../shared/proposals";
import { INLINE_NODE, sentenceSpans } from "../../shared/sentences";
import type { AgentWallContext } from "../agents/namedReadRich";
import {
  BLOCK_ID_ATTRIBUTE,
  CITATION_NODE,
  PROPOSAL_ATTRIBUTE,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
} from "../api";
import { gateCitation } from "../checkRecord/wallGate";
import { splitWords } from "./diff";
import type { Selection } from "./write";

interface TextDeltaRun {
  insert?: unknown;
  attributes?: Record<string, unknown>;
}

const WORD_CHAR = /[\p{L}\p{N}]/u;

const sentenceWords = (text: string): string[] =>
  splitWords(text.replaceAll(INLINE_NODE, ""))
    .filter((token) => WORD_CHAR.test(token))
    .map((token) => token.toLowerCase());

function overlapCount(oldWords: readonly string[], candidateWords: readonly string[]): number {
  const counts = new Map<string, number>();
  for (const word of candidateWords) counts.set(word, (counts.get(word) ?? 0) + 1);
  let matched = 0;
  for (const word of oldWords) {
    const left = counts.get(word) ?? 0;
    if (left > 0) {
      matched += 1;
      counts.set(word, left - 1);
    }
  }
  return matched;
}

/** Whether the rewrite takes the element out: it, or a Block it is in, is a change that removes it. */
export function takenOut(element: Y.XmlElement): boolean {
  if (element._item?.deleted) return true;
  for (let at: unknown = element; at instanceof Y.XmlElement; at = at.parent) {
    if (readProposalAttribute(at.getAttribute(PROPOSAL_ATTRIBUTE))?.kind === "delete") return true;
  }
  return false;
}

const isInserted = (element: Y.XmlElement): boolean =>
  readProposalAttribute(element.getAttribute(PROPOSAL_ATTRIBUTE))?.kind === "insert";

function liveCitationIn(
  parent: Y.XmlElement,
  original: Y.XmlElement,
  attrs: Record<string, unknown> | undefined,
): Y.XmlElement | null {
  if (!takenOut(original) && original.parent === parent) return original;
  const id = attrs?.[BLOCK_ID_ATTRIBUTE];
  for (const child of parent.toArray()) {
    if (!(child instanceof Y.XmlElement) || child.nodeName !== CITATION_NODE || takenOut(child)) {
      continue;
    }
    if (typeof id === "string") {
      if (child.getAttribute(BLOCK_ID_ATTRIBUTE) === id) return child;
    } else if (
      attrs &&
      child.getAttribute("documentId") === attrs.documentId &&
      child.getAttribute("quote") === attrs.quote &&
      child.getAttribute("pageFrom") === attrs.pageFrom
    ) {
      return child;
    }
  }
  return null;
}

function sentenceAt(text: string, offset: number): { index: number; sentences: string[] } | null {
  const spans = sentenceSpans(text);
  if (spans.length === 0) return null;
  let index = spans.findIndex((span) => span.from <= offset && offset < span.to);
  if (index < 0) index = spans.findLastIndex((span) => span.from <= offset);
  if (index < 0) index = 0;
  return { index, sentences: spans.map((span) => text.slice(span.from, span.to)) };
}

function paragraphTextAround(
  element: Y.XmlElement,
  target: Y.XmlElement,
  side: "before" | "after",
): { text: string; offset: number } | null {
  const skipMark = side === "before" ? PROPOSAL_INSERT_MARK : PROPOSAL_DELETE_MARK;
  const skipElement = side === "before" ? isInserted : takenOut;
  let text = "";
  let offset = -1;
  for (const child of element.toArray()) {
    if (child === target) {
      offset = text.length;
      text += INLINE_NODE;
      continue;
    }
    if (child instanceof Y.XmlText) {
      for (const run of child.toDelta() as TextDeltaRun[]) {
        if (typeof run.insert !== "string") continue;
        if (hasMarkIn(skipMark, run.attributes)) continue;
        text += run.insert;
      }
      continue;
    }
    if (child instanceof Y.XmlElement && !skipElement(child)) text += INLINE_NODE;
  }
  return offset < 0 ? null : { text, offset };
}

/**
 * 1-based number of the first kept withheld Citation that an edit deleted or moved onto a sentence
 * that is not its own; null when every kept withheld Citation stayed with its sentence.
 */
export function movedWithheldCitation(
  selection: Selection,
  omitted?: ReadonlySet<string>,
): number | null {
  if (!selection.withheld?.length) return null;
  const withheldMarkers = new Set(selection.withheld.map((each) => each.marker));
  for (let i = 0; i < selection.citedElements.length; i++) {
    const marker = `[${i + 1}]`;
    if (!withheldMarkers.has(marker) || omitted?.has(marker)) continue;
    const node = selection.citedElements[i];
    if (!node) return i + 1;
    const segment = selection.segments.find((each) =>
      each.tokens.some((token) => token.shown === marker),
    );
    if (!segment) continue;
    const live = liveCitationIn(segment.element, node, selection.citations[i]);
    if (!live) return i + 1;
    const before = paragraphTextAround(segment.element, node, "before");
    const after = paragraphTextAround(segment.element, live, "after");
    const oldPlace = before ? sentenceAt(before.text, before.offset) : null;
    const newPlace = after ? sentenceAt(after.text, after.offset) : null;
    if (!oldPlace || !newPlace) continue;
    const oldWords = sentenceWords(oldPlace.sentences[oldPlace.index] ?? "");
    const ownScore = overlapCount(
      oldWords,
      sentenceWords(newPlace.sentences[newPlace.index] ?? ""),
    );
    let bestOther = 0;
    for (let j = 0; j < newPlace.sentences.length; j++) {
      if (j === newPlace.index) continue;
      const score = overlapCount(oldWords, sentenceWords(newPlace.sentences[j] ?? ""));
      if (score > bestOther) bestOther = score;
    }
    if (bestOther > ownScore) return i + 1;
    const oldBefore = oldPlace.index;
    const oldAfter = oldPlace.sentences.length - 1 - oldPlace.index;
    const newBefore = newPlace.index;
    const newAfter = newPlace.sentences.length - 1 - newPlace.index;
    const shifted =
      (newBefore > oldBefore && newAfter < oldAfter) ||
      (newBefore < oldBefore && newAfter > oldAfter);
    if (
      shifted &&
      oldWords.length > 0 &&
      (ownScore === 0 || (ownScore * 2 < oldWords.length && ownScore <= bestOther))
    ) {
      return i + 1;
    }
  }
  return null;
}

export const movedWithheldCitations = (
  selection: Selection,
  omitted?: ReadonlySet<string>,
): boolean => movedWithheldCitation(selection, omitted) !== null;

/** Handle (`[kept:N]`) of the first kept withheld Citation removed or moved off its sentence; null if none. */
export function movedKeptWithheld(selection: Selection, kept: readonly string[]): string | null {
  if (!selection.withheld?.length) return null;
  const keptSet = new Set(kept);
  const omitted = new Set(
    selection.withheld.map((each) => each.marker).filter((marker) => !keptSet.has(marker)),
  );
  const moved = movedWithheldCitation(selection, omitted);
  return moved === null ? null : `[kept:${moved}]`;
}

/** Citation-only withhold reader for `readSelection` when `propose_changes` runs with a wall. */
export function wallCitationFor(
  wall: AgentWallContext | null | undefined,
): ((node: Y.XmlElement) => string | null) | undefined {
  if (!wall) return undefined;
  return (node: Y.XmlElement): string | null => {
    if (node.nodeName !== CITATION_NODE) return null;
    const gated = gateCitation(node.getAttributes(), wall.gate);
    return gated.ownBlocked ? wall.withheldLabel(gated.own.walledFolder ?? "") : null;
  };
}
