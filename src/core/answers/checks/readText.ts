/** A Block's words as checks read them: a Word file's own tracked changes as if accepted (#4978). */
import * as Y from "yjs";
import { chartCheckText, readChart } from "../../../shared/charts";
import { perElement } from "../../../shared/memo";
import { sentenceSpansWith } from "../../../shared/sentenceCuts";
import { INLINE_NODE } from "../../../shared/sentences";
import {
  CALCULATED_FIGURE_NODE,
  CHART_NODE,
  DOCUMENT_CHIP_NODE,
  FOOTNOTE_NODE,
  GENERATED_MARK,
  WORD_ATOM_NODE,
  WORD_BLOCK_NODE,
} from "../../api";
import { leftOut } from "../../leftOut";
import { plainText } from "../../mindText";
import { layout } from "../../proposals/write";
import { earlierCutsOf } from "./earlierCuts";
import { inlinePieces, isInText, isRemoved, type Run } from "./inlinePieces";

/** A Block's whole text, an inline node as U+FFFC and a line break as "\n": what every place in it counts by. */
export const textOf = perElement((element): string => {
  if (element.nodeName === CHART_NODE) return chartCheckText(readChart(element.getAttributes()));
  return layout(element)
    .map(({ node }) =>
      node instanceof Y.XmlText
        ? (node.toDelta() as Run[])
            .map((run) => (typeof run.insert === "string" ? run.insert : INLINE_NODE))
            .join("")
        : node.nodeName === "hardBreak"
          ? "\n"
          : INLINE_NODE,
    )
    .join("");
});

/** Whether any direct `Y.XmlText` child of `element` carries `GENERATED_MARK`. */
export const hasGeneratedMark = perElement((element): boolean => {
  for (const child of element.toArray()) {
    if (!(child instanceof Y.XmlText)) continue;
    for (const run of child.toDelta() as Run[]) {
      if (typeof run.insert === "string" && run.attributes?.[GENERATED_MARK] != null) return true;
    }
  }
  return false;
});

/** `textOf` with what a Word file's own tracked changes delete left out, and its places in `textOf` (#4978). */
export interface ReadText {
  text: string;
  /** Where the character at `offset` starts in `textOf`. */
  at(offset: number): number;
  /** The offset of `textOf`'s `at`; null for a place in what is left out. */
  offsetOf(at: number): number | null;
  /** The text of `from`..`to` of `textOf`. */
  within(from: number, to: number): string;
}

export function readTextOf(element: Y.XmlElement): ReadText {
  const raw = textOf(element);
  const removed = inlinePieces(element).filter((piece) => piece.kind === "removed");
  if (removed.length === 0)
    return {
      text: raw,
      at: (offset) => offset,
      offsetOf: (at) => at,
      within: (from, to) => raw.slice(from, to),
    };
  const starts: number[] = [];
  let next = 0;
  for (const { from, to } of [...removed, { from: raw.length, to: raw.length }]) {
    for (; next < from; next++) starts.push(next);
    next = Math.max(next, to);
  }
  const offsets = new Map(starts.map((at, offset) => [at, offset]));
  return {
    text: starts.map((at) => raw[at]).join(""),
    at: (offset) => starts[offset] ?? raw.length,
    offsetOf: (at) => offsets.get(at) ?? null,
    within: (from, to) => starts.flatMap((at) => (at >= from && at < to ? [raw[at]] : [])).join(""),
  };
}

/** Where a Block's calculated figures are in `read`, its text. */
export const figuresIn = (element: Y.XmlElement, read: ReadText): number[] =>
  layout(element).flatMap(({ node, start }) =>
    node instanceof Y.XmlElement && node.nodeName === CALCULATED_FIGURE_NODE
      ? (read.offsetOf(start) ?? [])
      : [],
  );

/** The sentences of `read`, a Block's text, by their offsets in it. */
export function sentenceSpansIn(element: Y.XmlElement, read: ReadText) {
  if (element.nodeName === CHART_NODE) return [{ from: 0, to: 1 }];
  const kept = earlierCutsOf(element).flatMap(({ from, to }) => {
    const [start, last] = [read.offsetOf(from), read.offsetOf(to - 1)];
    return start === null || last === null ? [] : [{ from: start, to: last + 1 }];
  });
  return sentenceSpansWith(read.text, kept, figuresIn(element, read));
}

/** Nodes whose words aren't those of the nodes in them. */
const SAID_WHOLE: ReadonlySet<string> = new Set([
  CALCULATED_FIGURE_NODE,
  DOCUMENT_CHIP_NODE,
  FOOTNOTE_NODE,
  WORD_ATOM_NODE,
  WORD_BLOCK_NODE,
]);

/**
 * `plainText`, with a Word file's own tracked changes accepted; `given`, with nothing the User left
 * out of what a model is given (ADR-0022).
 */
export function plainWords(node: Y.XmlElement | Y.XmlText, given = false): string {
  if (node instanceof Y.XmlText)
    return (node.toDelta() as Run[])
      .map(({ insert, attributes }) =>
        typeof insert === "string" && isInText(attributes) ? insert : "",
      )
      .join("");
  if (isRemoved(node) || (given && leftOut(node))) return "";
  if (SAID_WHOLE.has(node.nodeName)) return plainText(node);
  return node
    .toArray()
    .map((child) =>
      child instanceof Y.XmlText || (child instanceof Y.XmlElement && isInText(child))
        ? plainWords(child, given)
        : "",
    )
    .join("");
}
