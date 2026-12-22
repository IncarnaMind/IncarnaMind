import type { AgentPassage } from "./access";
import type { FitCheckResult } from "./fitWorkbookPassages";
import { type ResultBound, resultSize } from "./resultBound";
import { workbookRowKeyOf } from "./workbookPageSize";
import type { WorkbookSentencePassages } from "./workbookRowPassages";

/** The Passages left out of each cell still to be given of a row that took more than one page. */
export type FigureRowRest = Map<string, ReadonlySet<string>>;

/** A page, and whether it took the whole bound because its share beside the sheets was too small. */
interface FittedPage extends FitCheckResult {
  readonly tookSheetsRoom: boolean;
}

interface PageWay {
  /** Cuts a row too long for its share beside the sheets, and keeps the sheets as they are. */
  readonly cutRowBesideSheets?: boolean;
  /** Leaves the line that lists the results held out of the page's size. */
  readonly withoutHeldLine?: boolean;
}

type Entry = WorkbookSentencePassages;

/** `bound` with room for `text` besides. */
export function boundBeside(bound: ResultBound, text: string | undefined): ResultBound {
  if (text === undefined) return bound;
  const { tokens, bytes } = resultSize({ text }, bound);
  return { ...bound, tokens: bound.tokens + tokens, bytes: bound.bytes + bytes };
}

function rowsOf(entries: readonly Entry[]): Entry[][] {
  const rows: Entry[][] = [];
  let last: string | null = null;
  for (const entry of entries) {
    const key = workbookRowKeyOf(entry.sentence.cell);
    const row = rows.at(-1);
    if (row && key !== null && key === last) row.push(entry);
    else rows.push([entry]);
    last = key;
  }
  return rows;
}

/** The picked Passages `page` left out of each cell it reached. */
function leftOutOf(row: readonly Entry[], page: FitCheckResult): Map<Entry, ReadonlySet<string>> {
  const idOf = new Map(page.passages.map((each) => [each.ref, each.passageId]));
  const sentAs = new Map(page.sentences.map((each) => [each.n, each]));
  return new Map(
    row.slice(0, page.consumed).map((entry) => {
      const given = new Set(sentAs.get(entry.sentence.n)?.passages?.map((ref) => idOf.get(ref)));
      const out = entry.passages.map((each) => each.passageId).filter((id) => !given.has(id));
      return [entry, new Set(out)];
    }),
  );
}

/**
 * Fits a page whose cells have the Passages that hold their figure beside those their own search
 * picked (#4232). What a row's own Passages alone would leave each cell is worked out first, by
 * `pageOf`, and stays; the row is cut over two pages when the figures' Passages need the room.
 * That leaves out the line of results held, which grows with each page those Passages add.
 * The rest of the picked Passages go in, shortened, while they cost no cell its place.
 */
export function fitFigurePage(
  entries: readonly Entry[],
  rest: FigureRowRest,
  pageOf: (entries: Entry[], way: PageWay) => FittedPage,
): FitCheckResult {
  if (!entries.some((each) => each.figure)) return pageOf([...entries], {});
  let tookSheetsRoom = false;
  const leftOut = new Map<Entry, ReadonlySet<string>>();
  const [firstRow, ...laterRows] = rowsOf(entries);
  for (const row of [firstRow ?? [], ...laterRows]) {
    if (!row.some((each) => each.figure)) continue;
    const fresh: Entry[] = [];
    for (const each of row) {
      const known = rest.get(each.sentence.cell ?? "");
      if (known) leftOut.set(each, known);
      else fresh.push(each);
    }
    if (fresh.length === 0) continue;
    const alone = pageOf(fresh, { withoutHeldLine: true });
    if (row === firstRow && alone.tookSheetsRoom) tookSheetsRoom = true;
    for (const [each, out] of leftOutOf(fresh, alone)) leftOut.set(each, out);
  }
  const cutRowBesideSheets =
    !tookSheetsRoom && firstRow?.some((each) => each.figure !== undefined) === true;
  const room = entries.flatMap((each) => {
    const out = leftOut.get(each);
    if (!out) return [];
    const own = new Set(each.passages.map((one) => one.passageId).filter((id) => !out.has(id)));
    return (each.figure?.ifRoom ?? []).filter((one) => !own.has(one.passageId));
  });
  const withRoomFor = (count: number): FittedPage => {
    const extra = new Set(room.slice(0, count));
    return pageOf(
      entries.map((each) => {
        const out = leftOut.get(each);
        if (!out) return each;
        const own = each.passages.filter((one) => !out.has(one.passageId));
        const passages: AgentPassage[] = [
          ...own,
          ...(each.figure?.holding ?? []),
          ...(each.figure?.ifRoom ?? []).filter((one) => extra.has(one)),
        ];
        return { ...each, passages, required: new Set(passages) };
      }),
      { cutRowBesideSheets },
    );
  };
  const least = withRoomFor(0);
  let best = least;
  let low = 0;
  let high = room.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    const next = withRoomFor(middle);
    const costsNothing =
      next.consumed >= least.consumed &&
      next.tookSheetsRoom === least.tookSheetsRoom &&
      !next.evidenceOmitted;
    if (costsNothing) {
      low = middle;
      best = next;
    } else high = middle - 1;
  }
  for (const [at, each] of entries.entries()) {
    const out = at < best.consumed ? undefined : leftOut.get(each);
    if (out) rest.set(each.sentence.cell ?? "", out);
    else rest.delete(each.sentence.cell ?? "");
  }
  return best;
}
