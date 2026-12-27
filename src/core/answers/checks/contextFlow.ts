import * as Y from "yjs";
import type { Verification } from "../../../shared/verification";
import { CHART_NODE, PAGE_BREAK_NODE } from "../../api";
import { isLeftOut } from "../../leftOut";
import { enclosingHeadingOf, isHiddenBlock, isHiddenSpan } from "./contextNotes";
import { clipLabel, outerListOf, outsideTable, saysOfText } from "./figureOccurrences";
import { isFootnote } from "./footnotes";
import type { OutsideWallGate, OutsideWallOmit } from "./outsideWall";
import { plainWords, readTextOf, sentenceSpansIn } from "./readText";
import { frameKeyOf, type SentenceFrame } from "./sentenceFraming";
import type { SelectedSentence } from "./sentences";

const MAX_SECTION_OPENING = 300;
const MAX_BEFORE = 200;

const LIST_NODES = new Set(["bulletList", "orderedList", "taskList"]);
const LIST_ITEMS = new Set(["listItem", "taskItem"]);

export interface SectionOpening {
  readonly block: Y.XmlElement;
  readonly text: string;
}

/** First prose paragraph at the top of `element`'s section, for long sections that span draws. */
export function sectionOpeningOf(
  element: Y.XmlElement,
  verification: Verification | null,
  title: string,
  cache: Map<Y.XmlElement | null, SectionOpening | null>,
  headings?: Map<Y.XmlElement, Y.XmlElement | null>,
  omit?: OutsideWallOmit,
  gate?: OutsideWallGate | null,
): SectionOpening | null {
  if (
    verification?.sheets ||
    verification?.slides ||
    isFootnote(element) ||
    element.nodeName === "heading"
  ) {
    return null;
  }
  const block = outsideTable(element);
  const anchor = outerListOf(block) ?? block;
  const heading = enclosingHeadingOf(anchor, headings);
  if (!heading) return null;
  const skipTitle = title.trim();
  if (
    skipTitle !== "" &&
    heading.prevSibling === null &&
    plainWords(heading, false).trim() === skipTitle
  ) {
    return null;
  }
  let opening = cache.get(heading);
  if (opening === undefined) {
    const first = heading.nextSibling instanceof Y.XmlElement ? heading.nextSibling : null;
    opening = null;
    for (let at: unknown = first; at instanceof Y.XmlElement; at = at.nextSibling) {
      if (
        at.nodeName === "heading" ||
        at.nodeName === "table" ||
        at.nodeName === CHART_NODE ||
        LIST_NODES.has(at.nodeName)
      ) {
        break;
      }
      if (at.nodeName === PAGE_BREAK_NODE) continue;
      if (at.nodeName !== "paragraph" || !saysOfText(at)) break;
      const raw = plainWords(at, false).trim();
      if (!raw) continue;
      if (!isHiddenBlock(at, omit, gate)) {
        const visible = plainWords(at, true).trim();
        if (visible && !visible.endsWith(":") && !visible.endsWith("：")) {
          const shown = clipLabel(visible, MAX_SECTION_OPENING);
          if (shown) opening = { block: at, text: shown };
        }
      }
      break;
    }
    cache.set(heading, opening);
  }
  return opening && opening.block !== anchor ? opening : null;
}

function lastNonEmptyParagraph(node: Y.XmlElement): Y.XmlElement | null {
  const children = node.toArray();
  for (let i = children.length - 1; i >= 0; i--) {
    const child = children[i];
    if (!(child instanceof Y.XmlElement)) continue;
    if (child.nodeName === PAGE_BREAK_NODE) continue;
    if (child.nodeName === "paragraph") {
      if (plainWords(child, false).trim() !== "") return child;
      continue;
    }
    if (LIST_ITEMS.has(child.nodeName) || LIST_NODES.has(child.nodeName)) {
      const nested = lastNonEmptyParagraph(child);
      if (nested) return nested;
      return null;
    }
    return null;
  }
  return null;
}

function previousParagraphInSection(element: Y.XmlElement): Y.XmlElement | null {
  for (let prev = element.prevSibling; prev; prev = prev.prevSibling) {
    if (!(prev instanceof Y.XmlElement)) continue;
    if (prev.nodeName === PAGE_BREAK_NODE) continue;
    if (prev.nodeName === "paragraph") {
      if (plainWords(prev, false).trim() === "") continue;
      return prev;
    }
    return null;
  }
  const parent = element.parent;
  if (parent instanceof Y.XmlElement && LIST_ITEMS.has(parent.nodeName)) {
    for (let prev = parent.prevSibling; prev; prev = prev.prevSibling) {
      if (!(prev instanceof Y.XmlElement) || !LIST_ITEMS.has(prev.nodeName)) return null;
      const found = lastNonEmptyParagraph(prev);
      if (found) return found;
    }
  }
  return null;
}

/** Sentence immediately preceding `line` in the same section, clipped to 200 characters. */
export function previousSentenceOf(
  line: Pick<SelectedSentence, "element" | "from" | "to">,
  verification: Verification | null,
  omit?: OutsideWallOmit,
  gate?: OutsideWallGate | null,
): string | undefined {
  if (
    verification?.sheets ||
    verification?.slides ||
    isFootnote(line.element) ||
    line.element.nodeName === "heading" ||
    outsideTable(line.element).nodeName === "table"
  ) {
    return undefined;
  }
  if (!isLeftOut(line.element) && !omit?.wholeElements.has(line.element)) {
    const read = readTextOf(line.element);
    const spans = sentenceSpansIn(line.element, read);
    let earlier: { from: number; to: number } | null = null;
    for (const span of spans) {
      if (read.at(span.to) <= line.from) earlier = span;
      else break;
    }
    if (earlier) {
      const rawFrom = read.at(earlier.from);
      const rawTo = read.at(earlier.to);
      if (isHiddenSpan(line.element, rawFrom, rawTo, omit, gate)) return undefined;
      const text = clipLabel(
        read.text.slice(earlier.from, earlier.to).replaceAll("\uFFFC", ""),
        MAX_BEFORE,
      );
      return text || undefined;
    }
  }
  const prev = previousParagraphInSection(line.element);
  if (!prev || isLeftOut(prev) || omit?.elements.has(prev) || omit?.wholeElements.has(prev)) {
    return undefined;
  }
  const read = readTextOf(prev);
  const spans = sentenceSpansIn(prev, read);
  const last = spans[spans.length - 1];
  if (last) {
    const rawFrom = read.at(last.from);
    const rawTo = read.at(last.to);
    if (isHiddenSpan(prev, rawFrom, rawTo, omit, gate)) return undefined;
    const text = clipLabel(
      read.text.slice(last.from, last.to).replaceAll("\uFFFC", ""),
      MAX_BEFORE,
    );
    return text || undefined;
  }
  if (isHiddenBlock(prev, omit, gate)) return undefined;
  const fallback = clipLabel(plainWords(prev, true), MAX_BEFORE);
  return fallback || undefined;
}

/** Deduplicates frames for a drawn sentence list, attaching `before` for the first item and `sectionOpening` only when the section continues across draws. */
export function buildTaskFrames<
  C extends { frame?: SentenceFrame; sectionOpening?: SectionOpening },
>(
  sentences: readonly Pick<SelectedSentence, "element" | "from" | "to">[],
  contexts: readonly C[],
  slides: Readonly<Record<string, string>> | undefined,
  verification: Verification | null,
  omit?: OutsideWallOmit,
  gate?: OutsideWallGate | null,
): {
  frames: (SentenceFrame & { id: number })[];
  frameOfIndex: (number | undefined)[];
  firstBefore: string | undefined;
} {
  const firstLine = sentences[0];
  const rawBefore = firstLine ? previousSentenceOf(firstLine, verification, omit, gate) : undefined;
  const firstBefore =
    rawBefore && !contexts[0]?.frame?.above?.endsWith(rawBefore) ? rawBefore : undefined;
  const drawnBlocks = new Set<Y.XmlElement>();
  for (const sentence of sentences) {
    drawnBlocks.add(sentence.element);
    drawnBlocks.add(outsideTable(sentence.element));
  }
  const frames: (SentenceFrame & { id: number })[] = [];
  const frameIds = new Map<string, number>();
  const frameOfIndex = contexts.map((ctx, index) => {
    let frame: SentenceFrame | undefined = ctx.frame ? { ...ctx.frame } : undefined;
    if (frame?.slide !== undefined && slides?.[String(frame.slide)] === undefined) {
      const { slide: _slide, ...rest } = frame;
      frame = Object.keys(rest).length > 0 ? rest : undefined;
    }
    const opening = ctx.sectionOpening;
    if (opening && !drawnBlocks.has(opening.block)) {
      const alreadyShown =
        frame?.above?.includes(opening.text) === true ||
        frame?.opening?.includes(opening.text) === true ||
        (sentences.length === 1 && index === 0 && firstBefore === opening.text);
      if (!alreadyShown) {
        frame = { ...frame, sectionOpening: opening.text };
      }
    }
    if (!frame || Object.keys(frame).length === 0) return undefined;
    const key = frameKeyOf(frame);
    const existing = frameIds.get(key);
    if (existing !== undefined) return existing;
    const id = frames.length + 1;
    frameIds.set(key, id);
    frames.push({ id, ...frame });
    return id;
  });
  return { frames, frameOfIndex, firstBefore };
}

/** Whether this page or a later page of the same check can carry a frame (including `sectionOpening`). */
export function hasTaskFrame<
  S,
  C extends { frame?: SentenceFrame; sectionOpening?: SectionOpening },
>(
  frames: readonly unknown[],
  contexts: readonly C[],
  more: readonly S[],
  contextOf: (sentence: S) => C,
): boolean {
  if (frames.length > 0) return true;
  if (contexts.some((ctx) => ctx.sectionOpening !== undefined)) return true;
  return more.some((sentence) => {
    const ctx = contextOf(sentence);
    return ctx.frame !== undefined || ctx.sectionOpening !== undefined;
  });
}
