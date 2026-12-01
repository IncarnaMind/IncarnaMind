import type { Document, UnreadFile, UnreadParts } from "../api";

const fmt = (n: number): string => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ",");

const MAX_NAME_CHARS = 40;
const shortName = (name: string): string =>
  name.length <= MAX_NAME_CHARS ? name : `${name.slice(0, MAX_NAME_CHARS - 1)}…`;

/**
 * One short line saying what parts of a Document were not read (#3962); null when everything was
 * read (or, unless `includeHidden` is set, when only hidden sheets were left out). Stays bounded
 * to one short line regardless of how many sheets were left out.
 */
export function notReadLineOfParts(
  parts: UnreadParts | null | undefined,
  unknown = false,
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
  document: Pick<Document, "fileStatus" | "unreadParts" | "unreadPartsUnknown">,
): string | null {
  if (document.fileStatus === "missing") return null;
  return notReadLineOfParts(document.unreadParts, document.unreadPartsUnknown);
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
