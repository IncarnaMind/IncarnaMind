/**
 * Formatting helpers for section and clause headings (#1381): self-naming headings ("Article 5",
 * "Note 12", "第四条 保密") take no "§ " prefix, and a sheet or section label that merely repeats
 * the Document's own name ("Name, § Name") is stripped.
 */
import type { CitationAttributes, CitationLocation } from "../core/api";
import {
  citationLocation,
  englishPrintedLocation,
  formatLocation,
  parseLocation,
  type SpeakerWording,
  type Translate,
} from "./locations";
import { isPrintedName } from "./units";

/** Drops a PDF page's `section` when comparing whether a Citation stayed on the same page (#1381). */
export const withoutPageSection = (location: CitationLocation): CitationLocation => {
  if (location.kind !== "page" || location.section === undefined) return location;
  const { section: _section, ...rest } = location;
  return rest;
};

/** Formats a Citation's Location for an AI tool or request: omits PDF `section` and keeps `§ ` on self-naming headings. */
export function agentCitedLocation(
  attributes: Partial<Pick<CitationAttributes, "location" | "pageFrom" | "pageTo" | "quote">>,
  t: Translate,
  wording: SpeakerWording = {},
): string | null {
  const location = citationLocation(attributes);
  if (!location) return null;
  return formatLocation(withoutPageSection(location), t, {
    ...wording,
    ...(typeof attributes.quote === "string" && { quote: attributes.quote }),
    plainSection: true,
  });
}

const isCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 1;

function parsePrinted(value: unknown): { from: string; to: string } | null {
  if (typeof value !== "object" || value === null || !("from" in value) || !("to" in value))
    return null;
  const { from, to } = value;
  return isPrintedName(from) && isPrintedName(to) ? { from, to } : null;
}

function parsePrintedLines(value: unknown): { from: number; to: number } | null {
  if (typeof value !== "object" || value === null || !("from" in value) || !("to" in value))
    return null;
  const { from, to } = value;
  return isCount(from) && isCount(to) ? { from, to } : null;
}

/**
 * Headings that already name their own structural unit ("Article 5", "Note 12", "Section 4.2",
 * "Clause 6", "Item 7A", "第四条 保密", "第三章 第二节", "附注七") take no "§ " prefix (#1381).
 */
const SELF_NAMING_SECTION =
  /^(?:§|(?:Section|Sec\.|Article|Art\.|Clauses?|Cl\.|Item|Note|Part|Chapter|Ch\.|Appendix|Annex|Schedule|Exhibit|Rule|Regulation|Paragraph|Para\.)\s+(?:\d|[IVXLC]+\b|[A-Z]\b)|第[零〇一二两三四五六七八九十百千\d]+[编篇章节目条款项]|(?:附注|附件|附录|注释)\s*(?:[零〇一二两三四五六七八九十百千\d]|[（(][零〇一二两三四五六七八九十百千\d]+[）)]|[A-Z]\b))/iu;

/** Parses a requested page range, including section-prefixed labels like "§ 4. Confidentiality, p. 1" or "第四条，第 1 页". */
export function parseRequestedPage(
  text: string,
): { kind: "page"; from: number; to: number } | null {
  const num = String.raw`(\d{1,7})(?:\s*(?:-|–|—|to|and)\s*(\d{1,7}))?`;
  const match =
    new RegExp(String.raw`^(?:.+?[,，]\s*)?(?:pp?\.?|pages?)\s*${num}$`, "i").exec(text) ??
    new RegExp(String.raw`^(?:.+?[,，]\s*)?第\s*${num}\s*页$`, "u").exec(text);
  if (!match) return null;
  const a = Number(match[1]);
  const b = match[2] === undefined ? a : Number(match[2]);
  return { kind: "page", from: Math.min(a, b), to: Math.max(a, b) };
}

/** Parses the page-specific fields (printed, lines, section) of a stored `kind: "page"` Location. */
export function parsePageFields(
  location: Record<string, unknown>,
  from: number,
  to: number,
): Extract<CitationLocation, { kind: "page" }> {
  const printed = parsePrinted(location.printed);
  const lines = parsePrintedLines(location.lines);
  const section = typeof location.section === "string" ? location.section.trim() : "";
  return {
    kind: "page",
    from,
    to,
    ...(printed ? { printed } : {}),
    ...(lines ? { lines } : {}),
    ...(section ? { section } : {}),
  };
}

/** A Citation as plain text, e.g. "[Attention Is All You Need, p. 3]", for copying as text. */
export function citationReference(attributes: Partial<CitationAttributes>): string {
  const location = citationLocation(attributes);
  if (location?.kind === "screen") return `[${englishPrintedLocation(location)}]`;
  const name = attributes.documentName;
  if (!name) return "";
  const shown = locationForDocument(location, name);
  return shown ? `[${name}, ${englishPrintedLocation(shown)}]` : `[${name}]`;
}

/** Formats a section or clause heading with "§ " only when its own text doesn't already name it. */
export function formatSectionHeading(heading: string, t: Translate): string {
  const trimmed = heading.trim();
  return SELF_NAMING_SECTION.test(trimmed) ? trimmed : t("location.section", { heading: trimmed });
}

/** Formats a PDF page location, prepending its corroborated clause/section when present (#1381). */
export function formatPageLocation(
  location: Extract<CitationLocation, { kind: "page" }>,
  t: Translate,
): string {
  const { from, to } = location.printed ?? location;
  const range = to !== from ? `${from}–${to}` : `${from}`;
  const base =
    location.lines && from !== to
      ? t("location.pageLines.across", {
          fromPage: from,
          fromLine: location.lines.from,
          toPage: to,
          toLine: location.lines.to,
        })
      : (() => {
          const page = t("location.page", { range });
          if (!location.lines) return page;
          const lineRange =
            location.lines.to !== location.lines.from
              ? `${location.lines.from}–${location.lines.to}`
              : `${location.lines.from}`;
          const lineKey =
            location.lines.to !== location.lines.from
              ? "location.lines.other"
              : "location.lines.one";
          return `${page} · ${t(lineKey, { range: lineRange })}`;
        })();
  return location.section
    ? t("location.sectionPage", { section: formatSectionHeading(location.section, t), page: base })
    : base;
}

function matchesDocumentName(heading: string, documentName: string): boolean {
  const norm = (value: string) => value.trim().replace(/\s+/g, " ").toLowerCase();
  const cleanDoc = norm(documentName);
  if (!cleanDoc) return false;
  const withoutExt = cleanDoc.replace(/\.[a-z0-9]{1,8}$/i, "");
  const cleanHeading = norm(heading).replace(/^§+\s*/, "");
  return cleanHeading === cleanDoc || cleanHeading === withoutExt;
}

/**
 * Strips a sheet or section label that merely repeats the Document's own name ("Name, § Name",
 * #1381), keeping page/paragraph/row numbers where present or returning null when nothing else remains.
 */
export function locationForDocument(
  location: CitationLocation | null,
  documentName: string | null | undefined,
): CitationLocation | null {
  if (!location || !documentName) return location;
  if (
    location.kind === "rows" &&
    location.sheet !== null &&
    matchesDocumentName(location.sheet, documentName)
  ) {
    return { ...location, sheet: null };
  }
  if (
    location.kind === "section" &&
    location.heading !== null &&
    matchesDocumentName(location.heading, documentName)
  ) {
    const stripped: CitationLocation = { ...location, heading: null };
    return stripped.start ||
      stripped.notes ||
      stripped.paragraphs ||
      stripped.figure ||
      stripped.comment ||
      stripped.area
      ? stripped
      : null;
  }
  if (
    location.kind === "page" &&
    location.section &&
    matchesDocumentName(location.section, documentName)
  ) {
    const { section: _section, ...rest } = location;
    return rest;
  }
  return location;
}

/** Whether a stored annotation location matches `location` on the same version, ignoring a newly gained PDF `section`. */
export function sameStoredPageLocation(
  stored: string | null,
  location: CitationLocation,
  sameVersion: boolean,
): boolean {
  const locationText = JSON.stringify(location);
  if (stored === locationText) return true;
  if (!sameVersion) return false;
  const parsed = parseLocation(stored);
  return (
    parsed !== null &&
    JSON.stringify(withoutPageSection(parsed)) === JSON.stringify(withoutPageSection(location))
  );
}
