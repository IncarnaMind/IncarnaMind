/** How much of a workbook's rows a check is given, in UTF-8 bytes. */

/** Byte budget matching the 4-part Class 2 commentary cap across cross-sheet framing (#3974). */
export const MAX_CROSS_SHEET_CLASS2_BYTES = 96_000;

/** Row-level UTF-8 byte budget for `rowText` and `rowNeighboursFor` (#3974). */
export const MAX_ROW_UTF8_BYTES = 4_000;
export const ROW_TRUNCATED_MARK = "… [truncated]";
const utf8Encoder = new TextEncoder();

/** UTF-8 byte length of a string (portable across Node and browser). */
export const utf8ByteLength = (text: string): number => utf8Encoder.encode(text).length;

/** Truncates `text` to at most `maxBytes` UTF-8 bytes with a visible mark when cut (#3974). */
export function truncateUtf8Bytes(text: string, maxBytes = MAX_ROW_UTF8_BYTES): string {
  if (utf8ByteLength(text) <= maxBytes) return text;
  const markBytes = utf8ByteLength(ROW_TRUNCATED_MARK);
  const budget = Math.max(0, maxBytes - markBytes);
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    const candidate = text.slice(0, mid);
    if (utf8ByteLength(candidate) <= budget) lo = mid;
    else hi = mid - 1;
  }
  let end = lo;
  if (end > 0) {
    const last = text.charCodeAt(end - 1);
    if (last >= 0xd800 && last <= 0xdbff) end -= 1;
  }
  return `${text.slice(0, Math.max(0, end))}${ROW_TRUNCATED_MARK}`;
}

/**
 * Selects the canonical first `maxBytes` UTF-8 bytes of Class 2 commentary lines across all sheets
 * in sheet order, stopping immediately on the first line that exceeds the cap so a shorter later
 * sheet never slips past an earlier capped sheet (#3974).
 */
export function selectCanonicalClass2Prefix(
  sheets: readonly { class2Lines: readonly string[] }[],
  maxBytes = MAX_CROSS_SHEET_CLASS2_BYTES,
): { included: string[][]; omitted: string[][] } {
  let usedBytes = 0;
  let capped = false;
  const included: string[][] = [];
  const omitted: string[][] = [];
  for (const sheet of sheets) {
    const inc: string[] = [];
    const omi: string[] = [];
    for (const line of sheet.class2Lines) {
      const cost = utf8ByteLength(line) + 1;
      if (!capped && usedBytes + cost <= maxBytes) {
        usedBytes += cost;
        inc.push(line);
      } else {
        capped = true;
        omi.push(line);
      }
    }
    included.push(inc);
    omitted.push(omi);
  }
  return { included, omitted };
}
