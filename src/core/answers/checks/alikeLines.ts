/** The lines of the same file read again, and the results on them (#5047). */
import type * as Y from "yjs";
import { drawnAlike } from "../../../shared/drawnRadicals";
import { foldRadicals, onlyGainedLines } from "../../../shared/text";
import type { Verification } from "../../../shared/verification";
import type { ClaimCheckAttributes } from "../../api";
import { everySentence, markOn, marksByElement, type SelectedSentence } from "./sentences";
import { standsOn } from "./standing";
import { fingerprintOf } from "./standingDigest";
import { createTableCache, type TableCache } from "./verifyTables";

/**
 * A line's words and what frames them, the same however the same characters were read: a PDF's 口
 * was read ⼜ before #5023. Any other difference in what is read is another line.
 */
export const alikeRead = (text: string): string => drawnAlike(foldRadicals(text));

/** A file's results by what each stands on, `alikeRead`, for the same file read again (#5047). */
export function readBefore(
  blocks: Y.XmlFragment,
  verification: Verification,
  carries: (check: ClaimCheckAttributes) => boolean,
) {
  const landed = new Map<string, ClaimCheckAttributes[]>();
  const tableCache = createTableCache();
  const marks = marksByElement(blocks);
  const seen = new Set<string>();
  for (const line of everySentence(blocks, { headings: true })) {
    const check = markOn(marks, line)?.check;
    if (!check || seen.has(check.id) || !carries(check)) continue;
    seen.add(check.id);
    const key = alikeKeyOf(line, verification, tableCache);
    landed.set(key, [...(landed.get(key) ?? []), check]);
  }
  return landed;
}

export const alikeKeyOf = (
  line: SelectedSentence,
  verification: Verification,
  tableCache: TableCache,
) => {
  const { claim, context } = standsOn(line, verification, undefined, undefined, tableCache);
  return fingerprintOf({ claim: alikeRead(claim), context: alikeRead(context) });
};

/**
 * The later reading of the same file, with each slide that only gained lines framed as it was: its
 * box didn't change, more of it is read, so the results of its other lines stay (#5099).
 */
export function framedAsBefore(now: Verification, before: Verification): Verification {
  if (!now.slides || !before.slides) return now;
  const slides = Object.entries(now.slides).map(([page, text]) => {
    const earlier = before.slides?.[page];
    return [page, earlier !== undefined && onlyGainedLines(earlier, text) ? earlier : text];
  });
  return { ...now, slides: Object.fromEntries(slides) };
}
