import {
  AFTER_LIST,
  ARXIV_IN_TEXT,
  checkableReferences,
  DOI_IN_TEXT,
  ENTRY_START,
  endsReference,
  isReferenceHeading,
  type ListBlock,
  NAME,
  NUMBERED,
  PARTICLES,
  YEARS,
} from "./referenceList";

const GB_TYPE_TAG = /\[(?:J|M|C|D|R|S|P|N|EB\/OL|Z)\]/i;
const ENTRY_BIB_SIGN = new RegExp(
  [
    YEARS.source,
    DOI_IN_TEXT.source,
    ARXIV_IN_TEXT.source,
    "https?://",
    "\\bin press\\b",
    "\\bn\\.\\s?d\\.",
    GB_TYPE_TAG.source,
  ].join("|"),
  "i",
);
const AUTHOR_YEAR_MARK =
  /\((?:1[5-9]\d\d|20\d\d)[a-z]?(?:\s*[-–—]\s*(?:1[5-9]\d\d|20\d\d)|-\d{2}-\d{2})?\)|\((?:in press|n\.\s?d\.)\)/i;
const PROSE_AFTER_AUTHOR = new RegExp(
  `^${PARTICLES}${NAME},\\s+(?:\\p{Lu}\\.\\s*)+(?:(?!and\\b|et\\s+al\\b|${PARTICLES}\\p{Lu})\\p{Ll})`,
  "u",
);
const NUMBERED_ENTRY = /^(?:\[(\d{1,3})\]|(\d{1,3})([.)])(?!\d))\s*(.*)$/;

type EntryListStyle =
  | { kind: "bracket" | "dot" | "paren"; last: number }
  | { kind: "author" }
  | null;

const hasBibliographicForm = (text: string): boolean =>
  DOI_IN_TEXT.test(text) ||
  ARXIV_IN_TEXT.test(text) ||
  GB_TYPE_TAG.test(text) ||
  AUTHOR_YEAR_MARK.test(text) ||
  endsReference(text);

function stepStrictEntry(part: string, style: EntryListStyle): EntryListStyle | "stop" {
  const numMatch = NUMBERED_ENTRY.exec(part);
  if (numMatch) {
    const num = Number(numMatch[1] ?? numMatch[2]);
    const kind = numMatch[1] ? "bracket" : numMatch[3] === "." ? "dot" : "paren";
    const body = (numMatch[4] ?? "").trim();
    if (style !== null && (style.kind === "author" || style.kind !== kind || num <= style.last)) {
      return "stop";
    }
    if (
      !ENTRY_BIB_SIGN.test(body) ||
      PROSE_AFTER_AUTHOR.test(body) ||
      !(hasBibliographicForm(body) || ENTRY_START.test(body))
    ) {
      return "stop";
    }
    return { kind, last: num };
  }
  if (style !== null && style.kind !== "author") return "stop";
  if (
    !ENTRY_START.test(part) ||
    !ENTRY_BIB_SIGN.test(part) ||
    PROSE_AFTER_AUTHOR.test(part) ||
    !hasBibliographicForm(part)
  ) {
    return "stop";
  }
  return { kind: "author" };
}

/**
 * Narrow block ids to leave out of claim checking: only top-level blocks that the reference check
 * itself parses as checkable entries and that are strictly entry-shaped; any non-entry block ends
 * the list so prose under or after a heading is always checked.
 */
export function referenceBlockIds(blocks: readonly ListBlock[]): Set<string> {
  const topLevel = blocks.filter((block) => !block.inTable);
  const parsedIds = new Set(checkableReferences(topLevel).map((entry) => entry.blockId));
  if (parsedIds.size === 0) return new Set();
  const skipped = new Set<string>();
  let listing = false;
  let headingId: string | null = null;
  let style: EntryListStyle = null;
  for (const block of topLevel) {
    const text = block.text.replace(/\s+/g, " ").trim();
    if (!text) continue;
    if (block.heading || isReferenceHeading(text)) {
      listing = isReferenceHeading(text);
      headingId = listing ? block.id : null;
      style = null;
      continue;
    }
    if (!listing) continue;
    if (AFTER_LIST.test(text) || !parsedIds.has(block.id)) {
      listing = false;
      headingId = null;
      style = null;
      continue;
    }
    const parts = text
      .split(NUMBERED)
      .map((part) => part.trim())
      .filter(Boolean);
    let nextStyle: EntryListStyle = style;
    let ok = parts.length > 0;
    for (const part of parts) {
      const stepped = stepStrictEntry(part, nextStyle);
      if (stepped === "stop") {
        ok = false;
        break;
      }
      nextStyle = stepped;
    }
    if (!ok) {
      listing = false;
      headingId = null;
      style = null;
      continue;
    }
    style = nextStyle;
    if (headingId !== null) {
      skipped.add(headingId);
      headingId = null;
    }
    skipped.add(block.id);
  }
  return skipped;
}
