import { encodingDisplayName, noTextReason } from "../../shared/unreadFiles";
import type { Document, DocumentKind, UnreadFile, UnreadParts } from "../api";

const fmt = (n: number): string => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ",");

const MAX_NAME_CHARS = 40;
const MAX_SHOWN_PAGE_RANGES = 3;
const shortName = (name: string): string =>
  name.length <= MAX_NAME_CHARS ? name : `${name.slice(0, MAX_NAME_CHARS - 1)}…`;

function pageRangeClause(pages: readonly number[], withForms = false): string | null {
  const unique = [...new Set(pages.filter((page) => Number.isInteger(page) && page >= 1))].sort(
    (a, b) => a - b,
  );
  if (unique.length === 0) return null;
  const ranges: [number, number][] = [];
  for (const page of unique) {
    const prev = ranges.at(-1);
    if (prev && page === prev[1] + 1) prev[1] = page;
    else ranges.push([page, page]);
  }
  const shown = ranges.slice(0, MAX_SHOWN_PAGE_RANGES);
  const shownCount = shown.reduce((sum, [from, to]) => sum + (to - from + 1), 0);
  const more = unique.length - shownCount;
  const parts = shown.map(([from, to]) => (from === to ? String(from) : `${from} to ${to}`));
  const label = unique.length === 1 ? "Page" : "Pages";
  if (more > 0) {
    return withForms
      ? `${label} ${parts.join(", ")}, ${more} more ${more === 1 ? "page" : "pages"}, and some form fields`
      : `${label} ${parts.join(", ")}, and ${more} more`;
  }
  return withForms
    ? `${label} ${parts.join(", ")} and some form fields`
    : `${label} ${parts.join(", ")}`;
}

/**
 * One short line saying which pages or form fields of a PDF weren't read (#3995), bounded to one
 * short line however many pages there are.
 */
export function notReadLineOfPages(pages: readonly number[], forms = false): string {
  const clause = pageRangeClause(pages, forms);
  if (forms) {
    if (clause === null) {
      return "Some form fields not read: PDF form fields couldn't be read.";
    }
    const singular = clause.startsWith("Page ");
    return `${clause} not read: ${singular ? "scanned page" : "scanned pages"} and PDF form fields couldn't be read.`;
  }
  if (clause === null) {
    return "Some scanned pages not read: scanned pages the text reader couldn't read.";
  }
  const singular = clause.startsWith("Page ");
  return `${clause} not read: ${singular ? "scanned page" : "scanned pages"} the text reader couldn't read.`;
}

/** One short line saying which of a PDF's scanned pages are still being read (#3289). */
export function stillReadingLineOfPages(pages: readonly number[]): string {
  const clause = pageRangeClause(pages) ?? "Some pages";
  const one = clause.startsWith("Page ");
  return `${clause} not read yet: ${one ? "its picture is" : "their pictures are"} still being read.`;
}

/**
 * One short line saying what parts of a Document were not read (#3962); null when everything was
 * read. Stays bounded to one short line regardless of how many sheets or files were left out.
 */
export function notReadLineOfParts(
  parts: UnreadParts | null | undefined,
  unknown = false,
  options?: { atWholeLimit?: boolean },
): string | null {
  const said = [
    sheetsNotReadLine(parts, unknown, options),
    damagedLine(parts?.damagedSheets ?? []),
    chartSheetsLine(parts?.chartSheets ?? []),
    parts ? otherPartsLine(parts) : null,
  ].filter((each): each is string => each !== null);
  return said.length > 0 ? said.join(" ") : null;
}

function chartSheetsLine(sheets: readonly string[]): string | null {
  if (sheets.length === 0) return null;
  if (sheets.length === 1) return `1 chart sheet ("${shortName(sheets[0] ?? "")}") not read.`;
  return `${sheets.length} chart sheets not read.`;
}

/** The sheets whose part is missing or broken (#3963): read up to the damage, or not at all. */
function damagedLine(sheets: readonly string[]): string | null {
  if (sheets.length === 0) return null;
  const which =
    sheets.length === 1 ? `The sheet "${shortName(sheets[0] ?? "")}"` : `${sheets.length} sheets`;
  return `${which} couldn't be read whole: the file may be damaged.`;
}

/** What else of a file wasn't read (#4032): its characters that may be wrong, and the files in it. */
function otherPartsLine(parts: UnreadParts): string | null {
  const sentences: string[] = [];
  if (parts.characters) {
    sentences.push(
      "Some characters may be misread: the file's text encoding couldn't be told for sure.",
    );
  } else if (parts.encoding) {
    sentences.push(
      `Read as ${encodingDisplayName(parts.encoding)}; the file's text encoding couldn't be told for sure.`,
    );
  }
  for (const [names, where] of [
    [parts.attachments ?? [], "attached to it"],
    [parts.embedded ?? [], "embedded in it"],
  ] as const) {
    if (names.length === 1) {
      sentences.push(`The file "${shortName(names[0] ?? "")}" ${where} wasn't read.`);
    } else if (names.length > 1) sentences.push(`${names.length} files ${where} weren't read.`);
  }
  if (parts.hiddenText) sentences.push("Its hidden text wasn't read.");
  if (parts.headers)
    sentences.push("The page header, the line repeated at the top of its pages, wasn't read.");
  if (parts.footers)
    sentences.push("The page footer, the line repeated at the foot of its pages, wasn't read.");
  if (parts.slideFooters) sentences.push("Its slide footers weren't read.");
  if ((parts.notWorkedFormulas ?? 0) > 0) {
    const n = parts.notWorkedFormulas ?? 0;
    sentences.push(
      n === 1
        ? "1 formula result couldn't be worked out."
        : `${fmt(n)} formula results couldn't be worked out.`,
    );
  }
  return sentences.length > 0 ? sentences.join(" ") : null;
}

function sheetsNotReadLine(
  parts: UnreadParts | null | undefined,
  unknown: boolean,
  options?: { atWholeLimit?: boolean },
): string | null {
  const atWholeLimit = options?.atWholeLimit === true;
  if (!parts) {
    return unknown
      ? "Part of this file wasn't read for search; use run_analysis to read up to 200,000 rows / 2,000,000 cells."
      : null;
  }
  const clauses: string[] = [];
  if (parts.rowsCut.length === 1) {
    const first = parts.rowsCut[0];
    if (first) {
      clauses.push(
        first.sheet === ""
          ? `rows from ${fmt(first.from)}`
          : `rows from ${fmt(first.from)} of "${shortName(first.sheet)}"`,
      );
    }
  } else if (parts.rowsCut.length > 1) {
    clauses.push(`${parts.rowsCut.length} sheets cut short`);
  }
  if (parts.sheetsNotRead.length === 1) {
    clauses.push(`1 other sheet ("${shortName(parts.sheetsNotRead[0] ?? "")}")`);
  } else if (parts.sheetsNotRead.length > 1) {
    clauses.push(`${parts.sheetsNotRead.length} other sheets`);
  }
  const hiddenOnly = clauses.length === 0;
  if (parts.hiddenSheets.length === 1) {
    clauses.push(`1 hidden sheet ("${shortName(parts.hiddenSheets[0] ?? "")}")`);
  } else if (parts.hiddenSheets.length > 1) {
    clauses.push(`${parts.hiddenSheets.length} hidden sheets`);
  }
  if (clauses.length === 0) return null;
  const joined =
    clauses.length === 1 ? clauses[0] : `${clauses.slice(0, -1).join(", ")} and ${clauses.at(-1)}`;
  const lead = joined ? `${joined.charAt(0).toUpperCase()}${joined.slice(1)}` : "";
  if (hiddenOnly) return `${lead} not read.`;
  return atWholeLimit
    ? `${lead} past the 200,000-row / 2,000,000-cell limit and not read.`
    : `${lead} not read for search; use run_analysis to read up to 200,000 rows / 2,000,000 cells.`;
}

/** One short line for a Document's unread parts or unread PDF pages/forms, or null when read whole. */
export function notReadLineOfDocument(
  document: Pick<Document, "fileStatus" | "unreadParts" | "unreadPartsUnknown"> &
    Partial<Pick<Document, "kind" | "status" | "failure" | "stillReading">>,
  options?: { hasPassages?: boolean },
): string | null {
  if (document.fileStatus === "missing") return null;
  const line = unreadLineOf(document, options);
  // Usable while its scanned pages are read (#3289): a quote not found may be on one of them.
  const pending = document.stillReading?.pages ?? [];
  if (pending.length === 0) return line;
  const still = stillReadingLineOfPages(pending);
  return line === null ? still : `${line} ${still}`;
}

function unreadLineOf(
  document: Pick<Document, "unreadParts" | "unreadPartsUnknown"> &
    Partial<Pick<Document, "kind" | "status" | "failure">>,
  options?: { hasPassages?: boolean },
): string | null {
  const partsLine = notReadLineOfParts(document.unreadParts, document.unreadPartsUnknown);
  if (partsLine !== null) {
    return document.status === "no-text" && document.kind
      ? withNoText(document.kind, partsLine, document.unreadParts)
      : partsLine;
  }
  if (
    options?.hasPassages !== false &&
    document.kind !== "image" &&
    document.status === "failed" &&
    (document.failure?.reason === "pages-unread" || document.failure?.reason === "forms-unread")
  ) {
    return notReadLineOfPages(
      document.failure.pages ?? [],
      document.failure.reason === "forms-unread",
    );
  }
  return null;
}

/** Why a Document with no text has none, as the list says it (`noTextReason`). */
const NO_TEXT: Readonly<Record<string, string>> = {
  scan: "A scan with no text that could be recognized.",
  picture: "A picture whose text couldn't be recognized.",
  "empty-sheets": "Its sheets have no cells with anything in them.",
  "empty-pictures": "There's no text in it; text inside pictures isn't read.",
  empty: "There's no text in it.",
};

/**
 * What else of a Document with no text wasn't read, after why it has none (#4032): a scan's
 * attached files are never said as if the rest of it had been read. A workbook whose unread parts
 * include sheets (such as a hidden sheet holding its only words) isn't called empty.
 */
export function withNoText(
  kind: DocumentKind,
  line: string | null,
  parts?: UnreadParts | null,
): string | null {
  if (line === null) return null;
  if (
    kind === "xlsx" &&
    parts &&
    (parts.hiddenSheets.length > 0 ||
      parts.sheetsNotRead.length > 0 ||
      (parts.chartSheets?.length ?? 0) > 0 ||
      (parts.damagedSheets?.length ?? 0) > 0)
  ) {
    return line;
  }
  return `${NO_TEXT[noTextReason(kind)] ?? NO_TEXT.empty} ${line}`;
}

export const MAX_NAMED_PARTIAL = 3;

/**
 * One short line summarizing partially read Documents in a multi-Document surface (`search`,
 * `check_mind_yourself`, built-in checks and Answers); null when every Document was read whole.
 */
export function notReadSummary(
  entries: readonly { name: string; notRead: string }[],
): string | null {
  if (entries.length === 0) return null;
  const shown = entries
    .slice(0, MAX_NAMED_PARTIAL)
    .map(({ name, notRead }) => `"${shortName(name)}" (${notRead.replace(/\.$/, "")})`);
  const more = entries.length - shown.length;
  return `Read in part: ${shown.join("; ")}${more > 0 ? `; and ${more} more` : ""}.`;
}

/** Same one-line summary for `UnreadFile` entries read in part (workbooks and PDFs with Passages and unread pages or forms). */
export function partialUnreadNote(unread: readonly UnreadFile[]): string {
  const entries = unread.flatMap((file) => {
    if (file.reason === "parts") {
      const line = notReadLineOfParts(file.parts, file.parts === undefined);
      return line ? [{ name: file.name, notRead: line }] : [];
    }
    if (file.reason === "pages" && file.partial === true) {
      return [{ name: file.name, notRead: notReadLineOfPages(file.pages, file.forms === true) }];
    }
    return [];
  });
  return notReadSummary(entries) ?? "";
}
