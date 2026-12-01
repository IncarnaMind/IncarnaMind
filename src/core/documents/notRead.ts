import { noTextReason } from "../../shared/unreadFiles";
import type { Document, DocumentKind, UnreadFile, UnreadParts } from "../api";

const fmt = (n: number): string => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ",");

const MAX_NAME_CHARS = 40;
const shortName = (name: string): string =>
  name.length <= MAX_NAME_CHARS ? name : `${name.slice(0, MAX_NAME_CHARS - 1)}…`;

/**
 * One short line saying what parts of a Document were not read (#3962); null when everything was
 * read (or, unless `includeHidden` is set, when only hidden sheets were left out). Stays bounded
 * to one short line regardless of how many sheets or files were left out.
 */
export function notReadLineOfParts(
  parts: UnreadParts | null | undefined,
  unknown = false,
  options?: { atWholeLimit?: boolean; includeHidden?: boolean },
): string | null {
  const sheets = sheetsNotReadLine(parts, unknown, options);
  const others = parts ? otherPartsLine(parts) : null;
  return sheets && others ? `${sheets} ${others}` : (sheets ?? others);
}

/** What else of a file wasn't read (#4032): its characters that may be wrong, and the files in it. */
function otherPartsLine(parts: UnreadParts): string | null {
  const sentences: string[] = [];
  if (parts.characters) {
    sentences.push(
      "Some characters may be misread: the file's text encoding couldn't be told for sure.",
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
  return sentences.length > 0 ? sentences.join(" ") : null;
}

function sheetsNotReadLine(
  parts: UnreadParts | null | undefined,
  unknown: boolean,
  options?: { atWholeLimit?: boolean; includeHidden?: boolean },
): string | null {
  const atWholeLimit = options?.atWholeLimit === true;
  const includeHidden = options?.includeHidden === true;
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
  if (hiddenOnly && !includeHidden) return null;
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

/** One short line for a Document's unread parts, or null when read whole. */
export function notReadLineOfDocument(
  document: Pick<Document, "fileStatus" | "status" | "kind" | "unreadParts" | "unreadPartsUnknown">,
): string | null {
  if (document.fileStatus === "missing") return null;
  const line = notReadLineOfParts(document.unreadParts, document.unreadPartsUnknown);
  return document.status === "no-text" ? withNoText(document.kind, line) : line;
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
 * attached files are never said as if the rest of it had been read.
 */
export function withNoText(kind: DocumentKind, line: string | null): string | null {
  return line === null ? null : `${NO_TEXT[noTextReason(kind)] ?? NO_TEXT.empty} ${line}`;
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

/** Same one-line summary for `UnreadFile` entries whose `reason === "parts"`. */
export function partialUnreadNote(unread: readonly UnreadFile[]): string {
  const entries = unread.flatMap((file) => {
    if (file.reason !== "parts") return [];
    const line = notReadLineOfParts(file.parts, file.parts === undefined);
    return line ? [{ name: file.name, notRead: line }] : [];
  });
  return notReadSummary(entries) ?? "";
}
