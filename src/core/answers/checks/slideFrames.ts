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

function collectExcludedTableLines(table: Y.XmlElement, out: Set<string>): void {
  for (const row of table.toArray()) {
    if (!(row instanceof Y.XmlElement) || row.nodeName !== "tableRow") continue;
    const cells: string[] = [];
    for (const cell of row.toArray()) {
      if (!(cell instanceof Y.XmlElement)) continue;
      const text = normLine(plainWords(cell, false));
      cells.push(text);
      if (text) out.add(text);
    }
    const joined = normLine(cells.join(" | "));
    if (joined) out.add(joined);
  }
}

function addBlockExcludedLines(block: Y.XmlElement, out: Set<string>): void {
  if (block.nodeName === "table") {
    collectExcludedTableLines(block, out);
    return;
  }
  if (block.nodeName === "tableRow") {
    const cells: string[] = [];
    for (const cell of block.toArray()) {
      if (!(cell instanceof Y.XmlElement)) continue;
      const text = normLine(plainWords(cell, false));
      cells.push(text);
      if (text) out.add(text);
    }
    const joined = normLine(cells.join(" | "));
    if (joined) out.add(joined);
    return;
  }
  const full = plainWords(block, false);
  for (const part of full.split("\n")) {
    const trimmed = normLine(part);
    if (trimmed) out.add(trimmed);
  }
}

function excludedLinesOnSlides(
  blocks: Y.XmlFragment,
  verification: Verification,
  wanted: ReadonlySet<number>,
  omit?: OutsideWallOmit,
  gate?: OutsideWallGate | null,
): Map<number, Set<string>> {
  const bySlide = new Map<number, Set<string>>();
  const add = (page: number): Set<string> => {
    let set = bySlide.get(page);
    if (!set) {
      set = new Set<string>();
      bySlide.set(page, set);
    }
    return set;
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
        const text = normLine(sentence.text);
        if (text) add(page).add(text);
        const full = normLine(plainWords(sentence.element, false));
        if (full && full === text) add(page).add(full);
      }
    }
  }
  return bySlide;
}

function stripLine(line: string, excluded: ReadonlySet<string>): string {
  const trimmed = normLine(line);
  if (!trimmed || excluded.has(trimmed)) return "";
  let rest = trimmed;
  for (const each of excluded) {
    if (each.length > 0 && rest.includes(each)) {
      rest = normLine(rest.replaceAll(each, " "));
      if (!rest) return "";
    }
  }
  return rest;
}

function filterSlideText(raw: string, excluded: ReadonlySet<string>): string {
  if (excluded.size === 0) return raw;
  const rows = raw.split("\n");
  const out: string[] = [];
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
      const kept = stripLine(row, excluded);
      if (kept) keptNotes.push(kept);
      continue;
    }
    const headerMatch = /^(\[[^\]]+\])\s?(.*)$/u.exec(row);
    if (headerMatch) {
      flushBox();
      boxHeader = headerMatch[1] ?? "";
      const kept = stripLine(headerMatch[2] ?? "", excluded);
      if (kept) boxLines.push(kept);
    } else if (boxHeader !== null) {
      const kept = stripLine(row, excluded);
      if (kept) boxLines.push(kept);
    }
  }
  flushBox();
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
    const text = excluded && excluded.size > 0 ? filterSlideText(raw, excluded) : raw;
    if (text) out[String(page)] = text;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}
