import * as Y from "yjs";
import type { Verification } from "../../../shared/verification";
import { BLOCK_ID_ATTRIBUTE, CITATION_NODE, FOOTNOTE_NODE } from "../../api";
import { isLeftOut } from "../../leftOut";
import { layout } from "../../proposals/write";
import { clipLabel, outerListOf, outsideTable } from "./figureOccurrences";
import { isFootnote, notedSentence } from "./footnotes";
import { type OutsideWallGate, type OutsideWallOmit, walledDetailOfSpan } from "./outsideWall";
import { plainWords, textOf } from "./readText";
import { type SelectedSentence, wordsOf } from "./sentences";
import { slideNumberOf } from "./slideFrames";

const MAX_TABLE_NOTE = 300;
const MAX_NOTES = 400;

const TABLE_NOTE_MARK =
  /^(?:(?:notes?|sources?|footnotes?)\s*[:：.—–-]|(?:注\s*\d*|说明|备注|资料来源|数据来源|来源)\s*[:：]|(?:\*{1,3}|†+|‡+|※|[¹²³⁴⁵⁶⁷⁸⁹]+|[1-9][.)、]\s|\([1-9]\)|（[1-9]）|\[[1-9]\]))/iu;

const DOUBLE_STAR_REF = /(?<=\S)\*\*(?!\*)(?=$|[\s.,;:!?)\]，。；：！？）】])/u;
const SINGLE_STAR_REF = /(?<=\S)(?<!\*)\*(?!\*)(?=$|[\s.,;:!?)\]，。；：！？）】])/u;

export function clipLines(parts: readonly string[], max: number): string {
  const cleaned = parts.map((each) => each.replace(/\s+/g, " ").trim()).filter(Boolean);
  if (cleaned.length === 0) return "";
  const kept: string[] = [];
  let len = 0;
  for (const part of cleaned) {
    const sep = kept.length > 0 ? 1 : 0;
    if (len + sep + part.length <= max) {
      kept.push(part);
      len += sep + part.length;
    } else {
      const room = max - len - sep;
      if (room >= 4) kept.push(clipLabel(part, room));
      break;
    }
  }
  return kept.join("\n");
}

function hasWalledCitation(
  element: Y.XmlElement,
  from: number,
  to: number,
  gate: OutsideWallGate | null | undefined,
): boolean {
  if (!gate || gate.seesAllDocuments) return false;
  for (const entry of layout(element)) {
    if (entry.start + entry.size <= from || entry.start >= to) continue;
    if (entry.node instanceof Y.XmlElement && entry.node.nodeName === CITATION_NODE) {
      const docId = entry.node.getAttribute("documentId");
      if (typeof docId === "string" && gate.keptInside(docId) !== null) return true;
    }
  }
  return false;
}

export function isHiddenBlock(
  element: Y.XmlElement,
  omit?: OutsideWallOmit,
  gate?: OutsideWallGate | null,
): boolean {
  if (isLeftOut(element) || omit?.elements.has(element) || omit?.wholeElements.has(element)) {
    return true;
  }
  const activeGate = gate ?? omit?.gate ?? null;
  if (!activeGate || activeGate.seesAllDocuments) return false;
  const end = textOf(element).length;
  return (
    walledDetailOfSpan(element, 0, end, activeGate) !== null ||
    hasWalledCitation(element, 0, end, activeGate)
  );
}

export function isHiddenSpan(
  element: Y.XmlElement,
  from: number,
  to: number,
  omit?: OutsideWallOmit,
  gate?: OutsideWallGate | null,
): boolean {
  if (isLeftOut(element) || omit?.wholeElements.has(element)) return true;
  const activeGate = gate ?? omit?.gate ?? null;
  if (!activeGate || activeGate.seesAllDocuments) return false;
  return (
    walledDetailOfSpan(element, from, to, activeGate) !== null ||
    hasWalledCitation(element, from, to, activeGate)
  );
}

export function enclosingHeadingOf(
  block: Y.XmlElement,
  cache?: Map<Y.XmlElement, Y.XmlElement | null>,
): Y.XmlElement | null {
  if (!cache) {
    for (let at = block.prevSibling; at; at = at.prevSibling) {
      if (at instanceof Y.XmlElement && at.nodeName === "heading") return at;
    }
    return null;
  }
  const hit = cache.get(block);
  if (hit !== undefined) return hit;
  const chain: Y.XmlElement[] = [block];
  let found: Y.XmlElement | null = null;
  for (let at = block.prevSibling; at; at = at.prevSibling) {
    if (!(at instanceof Y.XmlElement)) continue;
    if (at.nodeName === "heading") {
      found = at;
      break;
    }
    const known = cache.get(at);
    if (known !== undefined) {
      found = known;
      break;
    }
    chain.push(at);
  }
  for (const node of chain) cache.set(node, found);
  return found;
}

/** Contiguous note-marked paragraph(s) directly under `table`, at most 300 characters. */
export function tableNoteUnder(
  table: Y.XmlElement,
  verification: Verification | null,
  cache: Map<Y.XmlElement, string>,
  omit?: OutsideWallOmit,
  gate?: OutsideWallGate | null,
): string {
  const hit = cache.get(table);
  if (hit !== undefined) return hit;
  const tableSlide = slideNumberOf(table, verification);
  const collected: string[] = [];
  let total = 0;
  for (let next = table.nextSibling; next instanceof Y.XmlElement; next = next.nextSibling) {
    if (tableSlide !== null && slideNumberOf(next, verification) !== tableSlide) break;
    if (next.nodeName !== "paragraph") break;
    const raw = plainWords(next, false).trim();
    if (!raw || !TABLE_NOTE_MARK.test(raw)) break;
    if (isHiddenBlock(next, omit, gate)) continue;
    const shown = plainWords(next, true).trim();
    if (!shown) continue;
    collected.push(shown);
    total += shown.length + (collected.length > 1 ? 1 : 0);
    if (total >= MAX_TABLE_NOTE) break;
  }
  const result = clipLines(collected, MAX_TABLE_NOTE);
  cache.set(table, result);
  return result;
}

function markersIn(text: string): string[] {
  const found: string[] = [];
  if (DOUBLE_STAR_REF.test(text)) found.push("**");
  if (SINGLE_STAR_REF.test(text)) found.push("*");
  if (text.includes("†")) found.push("†");
  if (text.includes("‡")) found.push("‡");
  if (text.includes("※")) found.push("※");
  return found;
}

function startsWithMarker(text: string, marker: string): boolean {
  if (marker === "**") return /^\*\*(?!\*)/u.test(text);
  if (marker === "*") return /^\*(?!\*)/u.test(text);
  if (marker === "†") return /^†(?!†)/u.test(text);
  return text.startsWith(marker);
}

function tableRowOf(element: Y.XmlElement): Y.XmlElement | null {
  for (
    let at: Y.XmlElement | null = element;
    at;
    at = at.parent instanceof Y.XmlElement ? at.parent : null
  ) {
    if (at.nodeName === "tableRow") return at;
  }
  return null;
}

function collectFootnotesInElement(
  holder: Y.XmlElement,
  range: { from: number; to: number } | null,
  omit: OutsideWallOmit | undefined,
  gate: OutsideWallGate | null | undefined,
  out: string[],
): void {
  if (holder.length === 0) return;
  if (holder.length === 1 && holder.get(0) instanceof Y.XmlText) return;
  for (const child of holder.toArray()) {
    if (!(child instanceof Y.XmlElement)) continue;
    if (child.nodeName !== FOOTNOTE_NODE) {
      if (range === null) collectFootnotesInElement(child, null, omit, gate, out);
      continue;
    }
    if (range !== null) {
      const span = notedSentence(child);
      if (!span || span.from >= range.to || span.to <= range.from) continue;
    }
    if (isHiddenBlock(child, omit, gate)) continue;
    const text = wordsOf(child).trim();
    if (text && !out.includes(text)) out.push(text);
  }
}

function blockPageOf(element: Y.XmlElement, verification: Verification | null): number | null {
  if (!verification) return null;
  for (
    let at: Y.XmlElement | null = element;
    at;
    at = at.parent instanceof Y.XmlElement ? at.parent : null
  ) {
    const id = at.getAttribute(BLOCK_ID_ATTRIBUTE);
    if (typeof id === "string" && verification.pages[id] !== undefined) {
      return verification.pages[id] ?? null;
    }
  }
  return null;
}

const ANY_MARKER_START = /^(?:\*\*|\*|†|‡|※)/u;

export interface SectionMarkerIndex {
  readonly order: ReadonlyMap<Y.XmlElement, number>;
  readonly notes: readonly {
    readonly order: number;
    readonly page: number | null;
    readonly slide: number | null;
    readonly raw: string;
    readonly shown: string;
  }[];
}

function sectionMarkerIndexOf(
  anchor: Y.XmlElement,
  heading: Y.XmlElement | null,
  verification: Verification | null,
  cache: Map<Y.XmlElement | null, SectionMarkerIndex> | undefined,
  omit?: OutsideWallOmit,
  gate?: OutsideWallGate | null,
): SectionMarkerIndex {
  const hit = cache?.get(heading);
  if (hit !== undefined) return hit;
  let first: Y.XmlElement | null =
    heading?.nextSibling instanceof Y.XmlElement ? heading.nextSibling : null;
  if (!heading) {
    let at: Y.XmlElement = anchor;
    while (at.prevSibling instanceof Y.XmlElement) at = at.prevSibling;
    first = at;
  }
  const order = new Map<Y.XmlElement, number>();
  const notes: SectionMarkerIndex["notes"][number][] = [];
  for (
    let at: unknown = first, index = 0;
    at instanceof Y.XmlElement;
    at = at.nextSibling, index++
  ) {
    if (at.nodeName === "heading") break;
    order.set(at, index);
    if (at.nodeName !== "paragraph") continue;
    const raw = plainWords(at, false).trim();
    if (!raw || !ANY_MARKER_START.test(raw) || isHiddenBlock(at, omit, gate)) continue;
    const shown = plainWords(at, true).trim();
    if (shown) {
      notes.push({
        order: index,
        page: blockPageOf(at, verification),
        slide: slideNumberOf(at, verification),
        raw,
        shown,
      });
    }
  }
  const built: SectionMarkerIndex = { order, notes };
  cache?.set(heading, built);
  return built;
}

/** Inline footnote text and matching same-section/page asterisk or dagger notes for `line`. */
export function notesForLine(
  line: Pick<SelectedSentence, "element" | "from" | "to" | "text">,
  rowText: string | null,
  tableNote: string | undefined,
  verification: Verification | null,
  headings?: Map<Y.XmlElement, Y.XmlElement | null>,
  markerNotes?: Map<Y.XmlElement | null, SectionMarkerIndex>,
  omit?: OutsideWallOmit,
  gate?: OutsideWallGate | null,
): string | undefined {
  if (isFootnote(line.element)) return undefined;
  const collected: string[] = [];
  const row = rowText !== null ? tableRowOf(line.element) : null;
  if (row) {
    collectFootnotesInElement(row, null, omit, gate, collected);
  } else {
    collectFootnotesInElement(
      line.element,
      { from: line.from, to: line.to },
      omit,
      gate,
      collected,
    );
  }

  const markers = markersIn(rowText || line.text);
  if (markers.length > 0) {
    const block = outsideTable(line.element);
    const anchor = outerListOf(block) ?? block;
    const heading = enclosingHeadingOf(anchor, headings);
    const anchorPage = blockPageOf(anchor, verification);
    const anchorSlide = slideNumberOf(anchor, verification);
    const index = sectionMarkerIndexOf(anchor, heading, verification, markerNotes, omit, gate);
    const anchorOrder = index.order.get(anchor) ?? -1;
    for (const note of index.notes) {
      if (note.order <= anchorOrder) continue;
      if (anchorSlide !== null && note.slide !== anchorSlide) continue;
      if (anchorPage !== null && note.page !== null && note.page !== anchorPage) continue;
      if (!markers.some((marker) => startsWithMarker(note.raw, marker))) continue;
      if (!tableNote?.includes(note.shown) && !collected.includes(note.shown)) {
        collected.push(note.shown);
      }
    }
  }
  const result = clipLines(collected, MAX_NOTES);
  return result || undefined;
}
