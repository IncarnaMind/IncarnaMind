import type { AgentPassage } from "./access";
import type { FitCheckResult } from "./fitWorkbookPassages";
import { workbookRowKeyOf } from "./workbookPageSize";
import type { WorkbookSentencePassages } from "./workbookRowPassages";

/** What each cell left over from a row that took more than one page is still to be given, by cell. */
export type FigureRowRest = Map<string, ReadonlySet<string>>;

/** A page, and whether it took the whole bound because its share beside the sheets was too small. */
interface FittedPage extends FitCheckResult {
  readonly tookSheetsRoom: boolean;
}

type Entry = WorkbookSentencePassages;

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

function givenByCell(page: FitCheckResult): FigureRowRest {
  const idOf = new Map(page.passages.map((each) => [each.ref, each.passageId]));
  return new Map(
    page.sentences.map((each) => [
      each.cell ?? "",
      new Set((each.passages ?? []).flatMap((ref) => idOf.get(ref) ?? [])),
    ]),
  );
}

/**
 * Fits a page whose cells have the Passages that hold their figure beside those their own search
 * picked (#4232). What a row's own Passages alone would leave each cell is worked out first, by
 * `pageOf`, and stays; the row is cut over two pages when the figures' Passages need the room.
 * More of those, then the rest of the picked Passages, go in while they cost no cell its place.
 */
export function fitFigurePage(
  entries: readonly Entry[],
  rest: FigureRowRest,
  pageOf: (entries: Entry[], cutRowBesideSheets: boolean) => FittedPage,
): FitCheckResult {
  if (!entries.some((each) => each.figure)) return pageOf([...entries], false);
  let tookSheetsRoom = false;
  const kept = new Map<Entry, ReadonlySet<string>>();
  for (const row of rowsOf(entries)) {
    if (!row.some((each) => each.figure)) continue;
    const known = row.every((each) => rest.has(each.sentence.cell ?? ""));
    const alone = known ? null : pageOf(row, false);
    if (alone?.tookSheetsRoom) tookSheetsRoom = true;
    const given = alone ? givenByCell(alone) : rest;
    for (const each of row) kept.set(each, given.get(each.sentence.cell ?? "") ?? new Set());
  }
  const roomFor = (which: 0 | 1) =>
    entries.flatMap((each) => {
      const known = kept.get(each);
      return known
        ? (each.figure?.ifRoom[which] ?? []).filter((one) => !known.has(one.passageId))
        : [];
    });
  const room = [...roomFor(0), ...roomFor(1)];
  const withRoomFor = (count: number): FittedPage => {
    const extra = new Set(room.slice(0, count));
    return pageOf(
      entries.map((each) => {
        const known = kept.get(each);
        if (!known) return each;
        const own = each.passages.filter((one) => known.has(one.passageId));
        const passages: AgentPassage[] = [
          ...own,
          ...(each.figure?.holding ?? []),
          ...(each.figure?.ifRoom.flat() ?? []).filter((one) => extra.has(one)),
        ];
        return { ...each, passages, required: new Set(passages) };
      }),
      !tookSheetsRoom,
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
    const known = at < best.consumed ? undefined : kept.get(each);
    if (known) rest.set(each.sentence.cell ?? "", known);
    else rest.delete(each.sentence.cell ?? "");
  }
  return best;
}
