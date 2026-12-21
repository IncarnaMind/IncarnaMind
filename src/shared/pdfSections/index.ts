/**
 * PDF clause and section detection (#1381): finds the nearest corroborated numbered clause,
 * section, article, item or note starting at or before a quote's position, on its page or an
 * earlier page. When uncertain, returns null so the Citation shows its page alone.
 */
import type { UnitText } from "../units";
import {
  ATTACHMENT_SCHEMES,
  corroborateCandidates,
  dropConsecutiveSiblingLists,
  type RawCandidate,
} from "./corroborate";
import { formatCandidateLabel, looksLikeHeadingTitle } from "./numerals";
import { parseHeadingLine } from "./parse";

export interface PdfSectionEntry {
  page: number;
  offset: number;
  /** The formatted section label, or null for an unnumbered boundary that ends the previous section. */
  section: string | null;
}

export interface PdfSectionIndex {
  readonly entries: readonly PdfSectionEntry[];
}

const TOC_HEADER = /^(?:table\s+of\s+contents|contents|目录|目\s+录)$/iu;

const WRAPPED_REF_ENDING =
  /(?:§|\b(?:section|sec\.?|article|art\.?|clauses?|cl\.?|paragraph|para\.?|subsection|item|note|part|chapter|ch\.?|schedule|exhibit|appendix|annex|rule|regulation))$/iu;

const WRAPPED_ENDING =
  /(?:,|—|–|\b(?:and|or|in|of|to|for|with|from|by|at|on|under|per|see|as|the|a|an|that|which|into|through|between|including|disclosed|described|discussed|shown|noted|stated|provided|listed|found|given|outlined|referenced|referred|cited))$/iu;

const EXPLICIT_HEADING_HEADER =
  /^(?:part|chapter|ch\.|article|art\.|exhibit|schedule|appendix|annex|section|sec\.|clauses?|cl\.|item|note)\s+\d{1,4}$/i;

function normalizeHeader(line: string): string {
  const trimmed = line.trim();
  if (EXPLICIT_HEADING_HEADER.test(trimmed)) {
    const collapsed = trimmed.replace(/\s+/g, " ");
    return collapsed === collapsed.toUpperCase() ? `UPPER:${collapsed}` : collapsed.toLowerCase();
  }
  return trimmed
    .replace(/\bpage\s+\d+(?:\s+of\s+\d+)?\b/gi, "page #")
    .replace(/第\s*\d+\s*页/g, "第#页")
    .replace(/^\d{1,4}\s+/, "# ")
    .replace(/\s+\d{1,4}$/, " #")
    .replace(/\s+/g, " ")
    .toLowerCase();
}

/** Extracts the first 2 and last 2 non-empty lines of a page without splitting the whole text. */
function edgeLinesOf(text: string): string[] {
  const out: string[] = [];
  let pos = 0;
  while (pos < text.length && out.length < 2) {
    const nl = text.indexOf("\n", pos);
    const end = nl < 0 ? text.length : nl;
    const trimmed = text.slice(pos, end).trim();
    if (trimmed) out.push(trimmed);
    if (nl < 0) break;
    pos = nl + 1;
  }
  let endPos = text.length;
  let tailFound = 0;
  while (endPos > 0 && tailFound < 2) {
    const nl = text.lastIndexOf("\n", endPos - 1);
    const start = nl < 0 ? 0 : nl + 1;
    const trimmed = text.slice(start, endPos).trim();
    if (trimmed) {
      out.push(trimmed);
      tailFound++;
    }
    if (nl < 0) break;
    endPos = nl;
  }
  return out;
}

function runningHeadersOf(pages: readonly UnitText[]): Set<string> {
  const counts = new Map<string, number>();
  for (const unit of pages) {
    const edges = edgeLinesOf(unit.text);
    if (edges.length === 0) continue;
    const edge = new Set<string>();
    for (const line of edges) edge.add(normalizeHeader(line));
    for (const key of edge) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const threshold = pages.length >= 6 ? 3 : pages.length >= 4 ? 2 : Infinity;
  const repeated = new Set<string>();
  for (const [key, count] of counts) {
    if (count >= threshold) repeated.add(key);
  }
  return repeated;
}

function tableRowsOf(unit: UnitText): Set<string> {
  const rows = new Set<string>();
  const tables = unit.label?.tables;
  if (!tables || tables.length === 0) return rows;
  const norm = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();
  for (const table of tables) {
    if (table.headings.length > 0) rows.add(norm(table.headings.join(" ")));
    for (const row of table.rows) {
      const joined = norm(row.join(" "));
      if (joined) rows.add(joined);
      if (row.length >= 2) {
        const prefix = norm(`${row[0] ?? ""} ${row[1] ?? ""}`);
        if (prefix) rows.add(prefix);
      }
    }
  }
  return rows;
}

function isTableLine(line: string, tableRows: ReadonlySet<string>): boolean {
  if (tableRows.size === 0) return false;
  const norm = line.replace(/\s+/g, " ").trim().toLowerCase();
  if (tableRows.has(norm)) return true;
  for (const row of tableRows) {
    if (row.length >= 8 && norm.startsWith(row)) return true;
  }
  return false;
}

function isTocPage(lines: readonly string[]): boolean {
  let seen = 0;
  for (const raw of lines) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    if (TOC_HEADER.test(trimmed)) return true;
    seen++;
    if (seen >= 4) break;
  }
  return false;
}

function cleanNextLineTitle(line: string): string {
  const trimmed = line.replace(/[.:：]+$/u, "").trim();
  if (!trimmed || trimmed.length > 80) return "";
  if (parseHeadingLine(trimmed) !== null) return "";
  return looksLikeHeadingTitle(trimmed) ? trimmed : "";
}

/** Builds a lightweight sorted section index for all pages of a PDF. */
export function indexPdfSections(pages: readonly UnitText[]): PdfSectionIndex {
  const pdfPages = pages.filter((u) => (u.kind ?? "page") === "page" && u.page !== null);
  if (pdfPages.length === 0) return { entries: [] };

  const running = runningHeadersOf(pdfPages);
  const raw: RawCandidate[] = [];
  let segment = 0;
  let inAttachment = false;
  let bodySentenceSinceCandidate = false;

  for (const unit of pdfPages) {
    const page = unit.page as number;
    const lines = unit.text.split("\n");
    if (isTocPage(lines)) continue;
    const tableRows = tableRowsOf(unit);
    const nonEmpty: number[] = [];
    for (let i = 0; i < lines.length; i++) {
      if ((lines[i] ?? "").trim() !== "") nonEmpty.push(i);
    }

    let offset = 0;
    let prevNonEmpty = "";
    let nonEmptyPos = -1;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i] ?? "";
      const lineOffset = offset;
      offset += line.length + 1;
      const trimmed = line.trim();
      if (!trimmed) {
        prevNonEmpty = "";
        continue;
      }
      nonEmptyPos++;
      const prev = prevNonEmpty;
      if (running.has(normalizeHeader(trimmed))) {
        prevNonEmpty = "";
        continue;
      }
      if (isTableLine(trimmed, tableRows)) {
        prevNonEmpty = "";
        continue;
      }
      if (
        (prev !== "" && WRAPPED_REF_ENDING.test(prev)) ||
        (prev.length >= 30 && WRAPPED_ENDING.test(prev))
      ) {
        prevNonEmpty = trimmed;
        if (trimmed.length >= 25 && /[.!?。！？]["”’)]?$/u.test(trimmed)) {
          bodySentenceSinceCandidate = true;
        }
        continue;
      }
      if (page === 1 && nonEmptyPos < 3 && /^Exhibit\s+\d+(?:\.\d+)?$/i.test(trimmed)) {
        prevNonEmpty = "";
        continue;
      }
      const parsed = parseHeadingLine(trimmed);
      if (!parsed) {
        prevNonEmpty = trimmed;
        if (trimmed.length >= 25 && /[.!?。！？]["”’)]?$/u.test(trimmed)) {
          bodySentenceSinceCandidate = true;
        }
        continue;
      }
      prevNonEmpty = "";
      if (parsed.boundary) {
        segment++;
        inAttachment =
          ATTACHMENT_SCHEMES.has(parsed.scheme) || /^(?:syllabus|held)\b/i.test(parsed.numberText);
      }

      let nextLineTitle = "";
      if (parsed.explicit && !parsed.title && !parsed.boundary) {
        for (let j = i + 1; j < Math.min(i + 3, lines.length); j++) {
          const next = (lines[j] ?? "").trim();
          if (!next) continue;
          nextLineTitle = cleanNextLineTitle(next);
          break;
        }
      }
      raw.push({
        ...parsed,
        page,
        offset: lineOffset,
        lineIndex: i,
        nonEmptyPos,
        nonEmptyTotal: nonEmpty.length,
        segment,
        inAttachment,
        bodySentenceBefore: bodySentenceSinceCandidate,
        rawLine: trimmed.replace(/\s+/g, " "),
        nextLineTitle,
      });
      bodySentenceSinceCandidate = false;
    }
  }

  const accepted = corroborateCandidates(dropConsecutiveSiblingLists(raw, pdfPages.length));
  const entries: PdfSectionEntry[] = [];
  let activeChapter: string | null = null;
  let activeCjkTop: string | null = null;

  for (const cand of accepted) {
    if (cand.scheme === "boundary") {
      activeChapter = null;
      activeCjkTop = null;
      entries.push({ page: cand.page, offset: cand.offset, section: null });
      continue;
    }
    if (cand.boundary) {
      activeChapter = null;
      activeCjkTop = null;
    }
    const title = cand.title || cand.nextLineTitle;
    let label: string;
    if (cand.scheme === "zh:章") {
      activeChapter = cand.numberText;
      label = formatCandidateLabel(cand.numberText, title, " ");
    } else if (cand.combinesWithParent === "chapter" && activeChapter) {
      label = formatCandidateLabel(`${activeChapter} ${cand.numberText}`, title, " ");
    } else if (cand.scheme === "zh:dun") {
      activeCjkTop = cand.numberText;
      label = formatCandidateLabel(cand.numberText, title, "");
    } else if (cand.combinesWithParent === "cjkTop" && activeCjkTop) {
      label = formatCandidateLabel(`${activeCjkTop}${cand.numberText}`, title, "");
    } else if (cand.scheme === "zh:paren") {
      label = formatCandidateLabel(cand.numberText, title, "");
    } else if (cand.explicit && cand.scheme.startsWith("kw:") && title) {
      const sep =
        cand.scheme === "kw:clause" ||
        cand.scheme === "kw:appendix" ||
        cand.scheme === "kw:schedule" ||
        cand.scheme === "kw:part"
          ? ": "
          : " ";
      label = formatCandidateLabel(cand.numberText, title, sep);
    } else {
      label = formatCandidateLabel(cand.numberText, title, " ");
    }
    entries.push({ page: cand.page, offset: cand.offset, section: label });
  }
  return { entries };
}

/**
 * Returns the nearest corroborated clause/section label starting at or before `(page, offsetOnPage)`,
 * or null when none applies (before the first heading, after an unnumbered boundary, or unsure).
 */
export function pdfSectionAt(
  index: PdfSectionIndex,
  page: number,
  offsetOnPage: number,
): string | null {
  const { entries } = index;
  if (entries.length === 0) return null;
  let lo = 0;
  let hi = entries.length - 1;
  let best = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const entry = entries[mid] as PdfSectionEntry;
    if (entry.page < page || (entry.page === page && entry.offset <= offsetOnPage)) {
      best = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return best >= 0 ? ((entries[best] as PdfSectionEntry).section ?? null) : null;
}

/** Convenience lookup without caching: builds the index and queries `(page, offsetOnPage)`. */
export function findPdfSection(
  pages: readonly UnitText[],
  page: number,
  offsetOnPage: number,
): string | null {
  return pdfSectionAt(indexPdfSections(pages), page, offsetOnPage);
}
