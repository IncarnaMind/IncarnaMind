/**
 * What became of the lines that needed a look in the last checked version of a file, once a later
 * one is checked too (#5002): fixed, when the line that took one's place reads otherwise and is
 * supported; removed, when nothing took its place. A line that needs a look only now is added when
 * the earlier version didn't say it. One whose follower isn't known for sure is in no count.
 */
import type * as Y from "yjs";
import { foldRadicals } from "../../../shared/text";
import { verificationOf } from "../../../shared/verification";
import type { FixedSince } from "../../api";
import { diffSteps, splitWords } from "../../proposals/diff";
import type { FileChecks } from "./fileChecks";
import { everySentence, markOn, marksByElement } from "./sentences";
import { fileCheckLines, isPerCellWorkbook, workbookCellsOf } from "./standing";
import { createTableCache, workbookCellHeadings } from "./verifyTables";
import { cellBlockIdOf } from "./workbookCellTree";

/** How alike two lines among several must read for one to be the other, corrected. */
const ALIKE = 0.5;
/** The same where a line stands exactly where the other stood. */
const ALIKE_IN_PLACE = 0.3;

export interface FileLine {
  text: string;
  state: "look" | "supported" | null;
  /** A sheet's cell, by what names it: its place moves with the rows above it. */
  cell?: { sheet: string; row: string; column: string };
}

const wordsIn = (text: string): ReadonlySet<string> =>
  new Set(
    splitWords(text)
      .map((word) => word.toLowerCase())
      .filter((word) => /[\p{L}\p{N}]/u.test(word)),
  );

const placeOf = ({ cell }: FileLine) => cell && [cell.sheet, cell.row, cell.column].join("\u0000");

/** The cells two lines of one version share: they name no line in either version. */
function sharedPlaces(lines: readonly FileLine[]): string[] {
  const seen = new Set<string>();
  return lines.flatMap((line) => {
    const place = placeOf(line);
    if (place === undefined) return [];
    if (seen.has(place)) return [place];
    seen.add(place);
    return [];
  });
}

const byPlace = (
  lines: readonly FileLine[],
  shared: ReadonlySet<string>,
): ReadonlyMap<string, FileLine> =>
  new Map(
    lines.flatMap((line) => {
      const place = placeOf(line);
      return place === undefined || shared.has(place) ? [] : [[place, line]];
    }),
  );

const sharesOf = (words: ReadonlySet<string>, other: ReadonlySet<string>) =>
  [...words].filter((word) => other.has(word)).length;

interface Read {
  line: FileLine;
  words: ReadonlySet<string>;
}

const readOf = (line: FileLine): Read => ({ line, words: wordsIn(line.text) });

const alike = (one: Read, other: Read): number =>
  (2 * sharesOf(one.words, other.words)) / (one.words.size + other.words.size || 1);

export function fixedAmong(before: readonly FileLine[], after: readonly FileLine[]) {
  let fixed = 0;
  let removed = 0;
  /** Each line of `after` that took an earlier one's place, with that one. */
  const from = new Map<FileLine, FileLine>();
  const follow = (line: FileLine, next: FileLine) => {
    from.set(next, line);
    if (line.state === "look" && next.text !== line.text && next.state === "supported") fixed++;
  };

  const shared = new Set([...sharedPlaces(before), ...sharedPlaces(after)]);
  const cellsBefore = byPlace(before, shared);
  const cellsAfter = byPlace(after, shared);
  const sheets = (lines: readonly FileLine[]) => {
    const names = new Set<string>();
    for (const { cell } of lines) {
      if (!cell) continue;
      names.add(cell.sheet);
      names.add(`${cell.sheet}\u0000row\u0000${cell.row}`);
      names.add(`${cell.sheet}\u0000column\u0000${cell.column}`);
    }
    return names;
  };
  const namesBefore = sheets(before);
  const newNames = [...sheets(after)].filter((name) => !namesBefore.has(name));
  /** Whether a row, a column or a sheet has a name it didn't have: a cell may have gone there. */
  const mayBeRenamed = (sheet: string) =>
    newNames.some((name) => !name.includes("\u0000") || name.startsWith(`${sheet}\u0000`));
  for (const [place, line] of cellsBefore) {
    const next = cellsAfter.get(place);
    if (next) follow(line, next);
    else if (line.state === "look" && line.cell && !mayBeRenamed(line.cell.sheet)) removed++;
  }

  const inOrder = (lines: readonly FileLine[], cells: ReadonlyMap<string, FileLine>) =>
    lines.filter((line) => cells.get(placeOf(line) ?? "") !== line).map(readOf);
  const olds = inOrder(before, cellsBefore);
  const news = inOrder(after, cellsAfter);
  const gaps: { olds: Read[]; news: Read[] }[] = [{ olds: [], news: [] }];
  let old = 0;
  let next = 0;
  for (const step of diffSteps(
    olds.map(({ line }) => line.text),
    news.map(({ line }) => line.text),
  )) {
    const gap = gaps.at(-1);
    const was = olds[old];
    const to = news[next];
    if (step !== "insert") old++;
    if (step !== "delete") next++;
    if (step === "equal") {
      if (was && to) follow(was.line, to.line);
      gaps.push({ olds: [], news: [] });
    } else if (step === "delete" && was) gap?.olds.push(was);
    else if (step === "insert" && to) gap?.news.push(to);
  }
  const written = gaps.flatMap((gap) => gap.news);
  /** The one of `among` that reads most like `line`; null when two do as much. */
  const nearest = (line: Read, among: readonly Read[]) => {
    const by = among.map((each) => alike(line, each));
    const most = Math.max(0, ...by);
    return by.filter((each) => each === most).length === 1 ? by.indexOf(most) : null;
  };
  for (const gap of gaps) {
    const takenBy = (at: number) => {
      const to = gap.news[at];
      return (to && nearest(to, gap.olds)) ?? null;
    };
    const follower = (line: Read, at: number): Read | null => {
      const to = nearest(line, gap.news);
      const found = to === null ? undefined : gap.news[to];
      if (to === null || !found || takenBy(to) !== at) return null;
      const inPlace = gap.olds.length === gap.news.length && to === at;
      return alike(line, found) >= (inPlace ? ALIKE_IN_PLACE : ALIKE) ? found : null;
    };
    const followers = gap.olds.map(follower);
    const allTaken = gap.news.every((each) => followers.includes(each));
    gap.olds.forEach((line, at) => {
      const found = followers[at];
      if (found) follow(line.line, found.line);
      else if (line.line.state !== "look") return;
      // Its words may stand elsewhere now: moved, or made part of another line.
      else if (
        allTaken &&
        !(line.line.cell && mayBeRenamed(line.line.cell.sheet)) &&
        !written.some((each) => 2 * sharesOf(line.words, each.words) >= line.words.size)
      )
        removed++;
    });
  }
  return { fixed, removed, added: addedAmong(before, after, from) };
}

/** How many lines of `after` need a look and are said for the first time, by what each came `from`. */
function addedAmong(
  before: readonly FileLine[],
  after: readonly FileLine[],
  from: ReadonlyMap<FileLine, FileLine>,
): number {
  const said = new Set(before.map(({ text }) => text));
  const followed = new Set(from.values());
  const lost = before.filter((line) => !followed.has(line)).map((line) => readOf(line));
  return after.filter((line) => {
    if (line.state !== "look") return false;
    if (!line.cell && said.has(line.text)) return false;
    const was = from.get(line);
    if (was) return was.state !== "look" && was.text !== line.text;
    const read = readOf(line);
    // It may be one of the lines nothing is known to follow: moved, or corrected and still wrong.
    return !lost.some(
      (other) =>
        other.line.text === line.text ||
        (other.line.state === "look" && (line.cell || alike(read, other) >= ALIKE_IN_PLACE)),
    );
  }).length;
}

/** A checked version's lines in reading order, each with how its result stands. */
function linesOf(
  blocks: Y.XmlFragment,
  look: ReadonlySet<string>,
  supported: ReadonlySet<string>,
): FileLine[] {
  const verification = blocks.doc && verificationOf(blocks.doc);
  if (!verification) return [];
  const marks = marksByElement(blocks);
  const tableCache = createTableCache();
  const stateOf = (line: Parameters<typeof markOn>[1]): FileLine["state"] => {
    const id = markOn(marks, line)?.check.id;
    if (id === undefined) return null;
    return look.has(id) ? "look" : supported.has(id) ? "supported" : null;
  };
  const { workbook } = verification;
  if (!workbook || !isPerCellWorkbook(verification)) {
    return fileCheckLines(blocks, verification, tableCache).map((line) => ({
      // A PDF's check made before #5023 holds its radicals, which are no change of the file's.
      text: foldRadicals(line.said),
      state: stateOf(line),
    }));
  }
  const cells = workbookCellsOf(verification);
  const formulas = new Set(workbook.formulaBlocks);
  const differs = new Set(workbook.differs.map(({ blockId }) => blockId));
  return everySentence(blocks, { headings: true, figures: false }).map((line) => {
    const { cell, row, column } = workbookCellHeadings(line.element, cells, tableCache);
    const id = cellBlockIdOf(line.element, workbook.cells);
    // With one left as it is, which formulas were worked out isn't known.
    const worked = formulas.has(id) && workbook.unchecked === 0 ? "supported" : null;
    return {
      text: line.text,
      state: differs.has(id) ? "look" : (stateOf(line) ?? worked),
      ...(cell &&
        (row || column) && {
          cell: {
            sheet: cell.slice(0, cell.lastIndexOf("!")),
            row: row ?? "",
            column: column ?? "",
          },
        }),
    };
  });
}

export interface FixedSinceOptions {
  fileChecks: Pick<FileChecks, "find" | "ofDocuments" | "isUntouched" | "content">;
  marked(targetId: string): {
    judged: number;
    needLook: readonly { result: string; checkId: string }[];
    supportedIds: readonly string[];
    formulas: { differ: readonly unknown[] } | null;
  };
}

/** Null where there is nothing to say: this version or no earlier one was checked, or neither has what needs a look. */
export function createFixedSince({ fileChecks, marked }: FixedSinceOptions) {
  const read = (targetId: string) => {
    const { judged, needLook, supportedIds, formulas } = marked(targetId);
    const look = new Set(
      needLook.filter(({ result }) => result !== "not-checked").map(({ checkId }) => checkId),
    );
    return {
      judged,
      look: look.size + (formulas?.differ.length ?? 0),
      lines: () =>
        fileChecks.content.read(targetId, (blocks) => linesOf(blocks, look, new Set(supportedIds))),
    };
  };
  return (documentId: string, contentHash: string): FixedSince | null => {
    const check = fileChecks.find(documentId, contentHash);
    if (!check || fileChecks.isUntouched(check.targetId)) return null;
    const checks = fileChecks.ofDocuments([documentId]);
    const earlier = checks.slice(checks.findIndex(({ id }) => id === check.id) + 1);
    for (const { targetId } of earlier) {
      if (fileChecks.isUntouched(targetId)) continue;
      const before = read(targetId);
      if (before.judged === 0) continue;
      const found = fixedAmong(before.lines(), read(check.targetId).lines());
      return before.look === 0 && found.added === 0 ? null : { ...found, of: before.look };
    }
    return null;
  };
}
