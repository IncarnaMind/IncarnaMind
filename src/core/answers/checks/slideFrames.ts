import * as Y from "yjs";
import type { Verification } from "../../../shared/verification";
import { BLOCK_ID_ATTRIBUTE } from "../../api";
import { holdsLeftOut, isLeftOut } from "../../leftOut";
import {
  outsideTable,
  type SectionsRead,
  type SentenceContext,
  type TableLayouts,
} from "./figureOccurrences";
import { fileLineContext } from "./fileTableFrame";
import {
  type OutsideWallGate,
  type OutsideWallOmit,
  outsideWallOmit,
  walledDetailOfLine,
} from "./outsideWall";
import { plainWords } from "./readText";
import { everySentence } from "./sentences";
import { type TableCache, tableRowFrame } from "./verifyTables";

const NOTES_LINE = "[speaker notes]";

/** Slide number a Block or table cell belongs to in a verified deck; null when none. */
export function slideNumberOf(
  element: Y.XmlElement,
  verification: Verification | null,
): number | null {
  if (!verification?.slides) return null;
  for (
    let at: Y.XmlElement | null = element;
    at;
    at = at.parent instanceof Y.XmlElement ? at.parent : null
  ) {
    const id = at.getAttribute(BLOCK_ID_ATTRIBUTE);
    if (typeof id === "string") {
      const page = verification.pages[id];
      if (page !== undefined && verification.slides[String(page)] !== undefined) return page;
    }
  }
  return null;
}

/**
 * Framing for a line on a deck slide: its slide number (referencing `slides[page]`) plus any
 * same-slide table framing, never pulling headings or lines from an earlier slide (#3455).
 */
export function slideLineContext(
  element: Y.XmlElement,
  verification: Verification,
  layouts: TableLayouts,
  title: string,
  read: SectionsRead,
  tableCache: TableCache,
): SentenceContext {
  const page = slideNumberOf(element, verification);
  if (page === null) return {};
  const outer = outsideTable(element);
  if (outer.nodeName !== "table") return { frame: { slide: page } };
  const row = tableRowFrame(element, tableCache);
  const sameSlideCaption =
    row?.captionBlock !== null &&
    row?.captionBlock !== undefined &&
    slideNumberOf(row.captionBlock, verification) === page;
  const { frame } = fileLineContext(element, layouts, title, read, tableCache);
  return {
    frame: {
      slide: page,
      ...(sameSlideCaption && frame?.table && { table: frame.table }),
      ...(frame?.headers && { headers: frame.headers }),
      ...(frame?.firstRow && { firstRow: frame.firstRow }),
      ...(frame?.rowLine && { rowLine: frame.rowLine }),
    },
  };
}

const normLine = (text: string) => text.replace(/\s+/g, " ").trim();

interface SlideExclusions {
  readonly lines: Set<string>;
  readonly tableRows: Set<string>;
  readonly sentences: Set<string>;
}

function tableRowLine(row: Y.XmlElement): string {
  const cells: string[] = [];
  for (const cell of row.toArray()) {
    if (!(cell instanceof Y.XmlElement)) continue;
    cells.push(normLine(plainWords(cell, false)));
  }
  return normLine(cells.join(" | "));
}

function enclosingTableRowOf(element: Y.XmlElement): Y.XmlElement | null {
  for (
    let at: Y.XmlElement | null = element;
    at;
    at = at.parent instanceof Y.XmlElement ? at.parent : null
  ) {
    if (at.nodeName === "tableRow") return at;
  }
  return null;
}

function addBlockExcludedLines(block: Y.XmlElement, out: SlideExclusions): void {
  if (block.nodeName === "table") {
    for (const row of block.toArray()) {
      if (!(row instanceof Y.XmlElement) || row.nodeName !== "tableRow") continue;
      const joined = tableRowLine(row);
      if (joined) {
        out.lines.add(joined);
        out.tableRows.add(joined);
      }
    }
    return;
  }
  const row = enclosingTableRowOf(block);
  if (row) {
    const joined = tableRowLine(row);
    if (joined) {
      out.lines.add(joined);
      out.tableRows.add(joined);
    }
    return;
  }
  const full = plainWords(block, false);
  for (const part of full.split("\n")) {
    const trimmed = normLine(part);
    if (trimmed) out.lines.add(trimmed);
  }
}

function excludedLinesOnSlides(
  blocks: Y.XmlFragment,
  verification: Verification,
  wanted: ReadonlySet<number>,
  omit?: OutsideWallOmit,
  gate?: OutsideWallGate | null,
): Map<number, SlideExclusions> {
  const bySlide = new Map<number, SlideExclusions>();
  const add = (page: number): SlideExclusions => {
    let entry = bySlide.get(page);
    if (!entry) {
      entry = { lines: new Set(), tableRows: new Set(), sentences: new Set() };
      bySlide.set(page, entry);
    }
    return entry;
  };
  const visit = (node: Y.XmlElement) => {
    const page = slideNumberOf(node, verification);
    const hidden =
      isLeftOut(node) ||
      (omit?.elements.has(node) ?? false) ||
      (omit?.wholeElements.has(node) ?? false);
    if (hidden) {
      if (page !== null && wanted.has(page)) {
        addBlockExcludedLines(node, add(page));
      } else if (node.nodeName === "table") {
        for (const row of node.toArray()) {
          if (!(row instanceof Y.XmlElement)) continue;
          const rowPage = slideNumberOf(row, verification);
          if (rowPage !== null && wanted.has(rowPage)) addBlockExcludedLines(row, add(rowPage));
        }
      }
      return;
    }
    if (holdsLeftOut(node) || (omit && omit.elements.size > 0)) {
      for (const child of node.toArray()) {
        if (child instanceof Y.XmlElement) visit(child);
      }
    }
  };
  for (const child of blocks.toArray()) {
    if (child instanceof Y.XmlElement) visit(child);
  }
  const activeGate = gate ?? omit?.gate ?? null;
  if (activeGate && !activeGate.seesAllDocuments) {
    for (const sentence of everySentence(blocks, { headings: true })) {
      const page = slideNumberOf(sentence.element, verification);
      if (page === null || !wanted.has(page)) continue;
      if (walledDetailOfLine(sentence, activeGate) !== null) {
        const target = add(page);
        const row = enclosingTableRowOf(sentence.element);
        if (row) {
          const joined = tableRowLine(row);
          if (joined) {
            target.lines.add(joined);
            target.tableRows.add(joined);
          }
          continue;
        }
        const text = normLine(sentence.text);
        if (text) {
          target.lines.add(text);
          target.sentences.add(text);
        }
        const full = normLine(plainWords(sentence.element, false));
        if (full && full === text) target.lines.add(full);
      }
    }
  }
  return bySlide;
}

function stripLine(line: string, excluded: SlideExclusions, matchedRows: Set<string>): string {
  const trimmed = normLine(line);
  if (!trimmed) return "";
  if (excluded.lines.has(trimmed)) {
    if (excluded.tableRows.has(trimmed)) matchedRows.add(trimmed);
    return "";
  }
  if (excluded.sentences.size === 0) return trimmed;
  let rest = trimmed;
  for (const each of excluded.sentences) {
    if (each.length > 0 && rest.includes(each)) {
      rest = normLine(rest.replaceAll(each, " "));
      if (!rest) return "";
    }
  }
  return rest;
}

function filterSlideText(raw: string, excluded: SlideExclusions): string {
  if (excluded.lines.size === 0 && excluded.sentences.size === 0) return raw;
  const rows = raw.split("\n");
  const out: string[] = [];
  const matchedRows = new Set<string>();
  let inNotes = false;
  const keptNotes: string[] = [];
  let boxHeader: string | null = null;
  let boxLines: string[] = [];

  const flushBox = () => {
    if (boxHeader === null) return;
    if (boxLines.length > 0) {
      out.push(`${boxHeader} ${boxLines.join("\n  ")}`);
    }
    boxHeader = null;
    boxLines = [];
  };

  for (const row of rows) {
    if (row === NOTES_LINE) {
      flushBox();
      inNotes = true;
      continue;
    }
    if (inNotes) {
      const kept = stripLine(row, excluded, matchedRows);
      if (kept) keptNotes.push(kept);
      continue;
    }
    const headerMatch = /^(\[[^\]]+\])\s?(.*)$/u.exec(row);
    if (headerMatch) {
      flushBox();
      boxHeader = headerMatch[1] ?? "";
      const kept = stripLine(headerMatch[2] ?? "", excluded, matchedRows);
      if (kept) boxLines.push(kept);
    } else if (boxHeader !== null) {
      const kept = stripLine(row, excluded, matchedRows);
      if (kept) boxLines.push(kept);
    }
  }
  flushBox();
  for (const hiddenRow of excluded.tableRows) {
    if (!matchedRows.has(hiddenRow)) return "";
  }
  if (keptNotes.length > 0) {
    out.push(NOTES_LINE, ...keptNotes);
  }
  return out.join("\n");
}

/**
 * Slides referenced by a check task, as `verification.slides` holds them, with any Block the User
 * left out or a Folder keeps inside removed from the slide text.
 */
export function slidesForTask(
  blocks: Y.XmlFragment,
  verification: Verification | null,
  contexts: readonly SentenceContext[],
  gate?: OutsideWallGate | null,
): Record<string, string> | undefined {
  if (!verification?.slides) return undefined;
  const wanted = new Set<number>();
  for (const ctx of contexts) {
    const page = ctx.frame?.slide;
    if (page !== undefined && verification.slides[String(page)] !== undefined) wanted.add(page);
  }
  if (wanted.size === 0) return undefined;
  const omit = outsideWallOmit(blocks, gate ?? null);
  const excludedBySlide = excludedLinesOnSlides(blocks, verification, wanted, omit, gate);
  const out: Record<string, string> = {};
  for (const page of [...wanted].sort((a, b) => a - b)) {
    const raw = verification.slides[String(page)];
    if (raw === undefined) continue;
    const excluded = excludedBySlide.get(page);
    const text =
      excluded && (excluded.lines.size > 0 || excluded.sentences.size > 0)
        ? filterSlideText(raw, excluded)
        : raw;
    if (text) out[String(page)] = text;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}
