/**
 * Formatting helpers for section and clause headings (#1381): self-naming headings ("Article 5",
 * "Note 12", "第四条 保密") take no "§ " prefix, and a sheet or section label that merely repeats
 * the Document's own name ("Name, § Name") is stripped.
 */
import type { CitationAttributes, CitationLocation, TranscriptSpeakers } from "../core/api";
import {
  citationLocation,
  englishPrintedLocation,
  formatLocation,
  type SpeakerWording,
  type Translate,
} from "./locations";
import { partStartOf, speakerOf } from "./speakers";

/** Formats a Citation's Location for an AI tool or request: keeps `§ ` on self-naming headings. */
export function agentCitedLocation(
  attributes: Partial<Pick<CitationAttributes, "location" | "pageFrom" | "pageTo" | "quote">>,
  t: Translate,
  wording: SpeakerWording = {},
): string | null {
  const location = citationLocation(attributes);
  if (!location) return null;
  return formatLocation(location, t, {
    ...wording,
    ...(typeof attributes.quote === "string" && { quote: attributes.quote }),
    plainSection: true,
  });
}

/**
 * Headings that already name their own structural unit ("Article 5", "Note 12", "Section 4.2",
 * "Clause 6", "Item 7A", "第四条 保密", "第三章 第二节", "附注七") take no "§ " prefix (#1381).
 */
const SELF_NAMING_SECTION =
  /^(?:§|(?:Section|Sec\.|Article|Art\.|Clauses?|Cl\.|Item|Note|Part|Chapter|Ch\.|Appendix|Annex|Schedule|Exhibit|Rule|Regulation|Paragraph|Para\.)\s+(?:\d|[IVXLC]+\b|[A-Z]\b)|第[零〇一二两三四五六七八九十百千\d]+[编篇章节目条款项]|(?:附注|附件|附录|注释)\s*(?:[零〇一二两三四五六七八九十百千\d]|[（(][零〇一二两三四五六七八九十百千\d]+[）)]|[A-Z]\b))/iu;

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
  return location;
}

/**
 * Resolves a Transcript Citation's Location into the split part its quote sits in (#138), so two
 * Citations into different speakers of one split line never share one footnote (#1381).
 */
export function resolveTimeLocation(
  location: CitationLocation | null,
  speakers: TranscriptSpeakers | null | undefined,
  quote?: string | null,
): CitationLocation | null {
  if (location?.kind !== "time" || !location.speaker || !speakers) return location;
  const part = partStartOf(speakers, location.from, location.speaker, quote);
  if (part === null) return location;
  const speaker = speakerOf(speakers, part, location.speaker);
  return part === location.from && speaker === location.speaker
    ? location
    : { ...location, from: part, speaker };
}
