import type { PrintedLine } from "./lineWrap";

/** An empty stretch between two pieces of text on a line, in points from the page's left edge. */
export interface Gap {
  from: number;
  to: number;
}

/** Between columns, in font sizes: a space, justified text's too, is narrower. */
const COLUMN_GAP = 0.9;
/** This many lines in a row, empty at one place, are rows: text the page wrapped leaves none. */
const SEVERAL = 3;
/** A contents entry's dots, which lead to its page number. */
const LEADER = /(?<![.．·…‥]\s?)(?:[.．·…‥]\s?){6,}\s*[\divxlc]+\s*$/iu;

const wide = ({ from, to }: Gap, size: number) => to - from >= COLUMN_GAP * size;

export function columnGaps(pieces: readonly { left: number; right: number }[], size: number) {
  const gaps: Gap[] = [];
  let from = Number.POSITIVE_INFINITY;
  for (const { left, right } of [...pieces].sort((a, b) => a.left - b.left)) {
    if (wide({ from, to: left }, size)) gaps.push({ from, to: left });
    from = from === Number.POSITIVE_INFINITY ? right : Math.max(from, right);
  }
  return gaps;
}

/** The places where all of `lines` are empty, when each is set under the one before. */
function sharedGaps(lines: readonly PrintedLine[]): Gap[] {
  let shared: Gap[] | undefined;
  for (const [index, line] of lines.entries()) {
    const above = lines[index - 1]?.baseline ?? Number.POSITIVE_INFINITY;
    if (line.baseline === undefined || line.baseline >= above) return [];
    const gaps = line.gaps ?? [];
    shared = (shared ?? gaps).flatMap((one) =>
      gaps
        .map((other) => ({ from: Math.max(one.from, other.from), to: Math.min(one.to, other.to) }))
        .filter((both) => wide(both, line.size)),
    );
  }
  return shared ?? [];
}

/**
 * The lines of a page, by index, that end there because they are a table's or a contents list's
 * rows, or stand right above them. The last row ends there unless the line under it may be its
 * last cell's; with one gap it may be a list's number, whose text goes on at the page's margin.
 */
export function rowEnds(page: readonly PrintedLine[]): ReadonlySet<number> {
  const ends = new Set<number>();
  for (const [index, line] of page.entries()) {
    if (LEADER.test(line.text)) ends.add(index);
    const gaps = sharedGaps(page.slice(index, index + SEVERAL));
    const lastGap = gaps.at(-1);
    if (page.length < index + SEVERAL || !lastGap) continue;
    const last = index + SEVERAL - 1;
    for (let at = Math.max(0, index - 1); at < last; at++) ends.add(at);
    const under = page[last + 1];
    if (gaps.length > 1 && (under?.left ?? Number.POSITIVE_INFINITY) < lastGap.from) ends.add(last);
  }
  return ends;
}
