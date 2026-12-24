import { figureResultText } from "../../shared/figures";
import { LIBRARY_FACTS } from "../../shared/libraryFacts";
import { locate } from "../../shared/plainFigures";
import { writtenIn } from "../analysis/tool";
import { endedAs, rowsOf, workingOf } from "../answers/checks/analysisWorking";
import { libraryRead } from "../answers/checks/checkSetup";
import type { Worked } from "../answers/checks/judgedOutside";
import type { AnswerAnalysis, Citation } from "../api";
import { isLibraryList, type LibraryLists } from "../library/lists";
import { type RunFigure, sheetOf } from "./runSource";

/**
 * The numbers a calculation may write for reasons other than data (counting, halves, percentages),
 * as a run's code may: `LEFT_OUT` in src/shared/incarnamind.py, which a test holds equal. Any other
 * number a working or a run writes itself is one no quote gives (#3661).
 */
export const NOT_DATA: readonly number[] = [0, 1, 2, -1, 100];

const TEXTS_AND_COMMENTS = /"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|#.*$/gm;

/** Whether `code` divides by the number `text` or only counts with it, wherever it writes it. */
const countsWith = (text: string, written: string): boolean => {
  const code = written.replace(TEXTS_AND_COMMENTS, '""');
  const number = text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const places = [...code.matchAll(new RegExp(`(?<![\\w.])${number}(?![\\w.])`, "g"))];
  return (
    places.length > 0 &&
    places.every(({ index }) => {
      const before = code.slice(0, index).trimEnd();
      const after = code.slice(index + text.length).trimStart();
      if (/[/÷]$/.test(before)) return true;
      return /(?:[([,:]|[=!<>]=|[<>])$/.test(before) && !/^[-+*/%×÷−]/.test(after);
    })
  );
};

/**
 * Whether a number a working or a run writes itself gives no data: the count of what it read too,
 * where the code divides by it, as an average does, or counts with it (`range(12)`). A price or a
 * rate that happens to equal the count multiplies, is added or is given a name.
 */
export const isNoData = (
  { text, value }: { text: string; value: number },
  inputs: number,
  code: string,
): boolean =>
  NOT_DATA.includes(value) || (inputs > 2 && value === inputs && countsWith(text, code));

/** Whether a number a working or a run wrote itself stands, by its digits, in one of `quotes`. */
export const quoted = (value: number, quotes: readonly string[]) =>
  quotes.some((quote) => locate(value, quote)?.inCharacters === false);

export const versionsOf = (citations: readonly Citation[]) => [
  ...new Map(
    citations.map(({ documentId, contentHash }) => [
      `${documentId}\u0000${contentHash}`,
      { documentId, contentHash },
    ]),
  ).values(),
];

/**
 * What a verdict resting on a run keeps, as the check's own keeps it (./claimCheck): the rows it
 * read and its code, or the Library's lists it counted, and the figures it gave; or why it backs
 * none. A run that read the lists is told only numbers, so a figure is named only as its code
 * writes the name.
 */
export function workedRun(
  run: AnswerAnalysis,
  lists: { lists: LibraryLists; version: string | null; listed: string[] } | null,
  recalculatedOnly: boolean,
): Worked {
  const rows = rowsOf(run);
  const file = rows[0]?.citation.documentName ?? run.title;
  if (run.end.kind !== "done") return { ok: false, reason: endedAs(run), detail: file };
  if (rows.some((each) => each.cut)) {
    return {
      ok: false,
      reason: "rows-cut",
      detail: file,
      versions: versionsOf(rows.map((each) => each.citation)),
    };
  }
  // A figure IncarnaMind worked out again from the cells and found different has no marker: the
  // run's report says it can't be used, and no verdict rests on it.
  const usable = new Set(run.markers.figures.map((each) => each.result));
  const figures = run.output.results.flatMap((each) =>
    each.kind === "figure" && usable.has(each.name) ? [each] : [],
  );
  if (figures.length === 0) return { ok: false, reason: "no-evidence", detail: null };
  // Where the code wrote a number no cited quote gives, any figure IncarnaMind didn't work out again
  // from the cells may rest on it, and which one can't be told: the run backs nothing (#3661).
  const recalculated = new Set((run.recalculations ?? []).map((each) => each.result));
  if (recalculatedOnly && figures.some((each) => !recalculated.has(each.name))) {
    return { ok: false, reason: "number-not-worked-out", detail: null };
  }
  const library = lists ? libraryRead(lists.lists, lists.listed.filter(isLibraryList)) : null;
  // A mark is compared with the lists as the Note's own check counts them, which the window knows.
  const version = lists?.version ?? library?.citation.contentHash ?? null;
  const counted =
    library && version !== null
      ? { ...library.citation, passageId: version, contentHash: version }
      : null;
  const evidence = [...rows.map((each) => each.citation), ...(counted ? [counted] : [])];
  return {
    ok: true,
    backing: {
      evidence,
      working: { ...workingOf(run), ...(library && { library: library.read }) },
      workedOut: figures
        .map((each, at) => {
          const name = !lists
            ? each.label || each.name
            : writtenIn(run.code, each.name)
              ? each.name
              : `result ${at + 1}`;
          return `${name} = ${figureResultText("en", each.value, each.label)}${each.unit ? ` ${each.unit}` : ""}`;
        })
        .join("; "),
      versions: [
        ...versionsOf(rows.map((each) => each.citation)),
        ...(counted ? [{ documentId: LIBRARY_FACTS, contentHash: counted.contentHash }] : []),
      ],
      documentIds: [...new Set(rows.map((each) => each.citation.documentId))],
    },
  };
}

/** What a run gives a sentence that rests on `figures` of it alone: their sheets and no other's. */
export function restingOn(worked: Worked, figures: readonly RunFigure[]): Worked {
  if (!worked.ok) return worked;
  const { backing } = worked;
  const sheets = new Set(figures.flatMap((each) => each.sheets ?? []));
  const evidence = backing.evidence.filter((each) => sheets.has(sheetOf(each)));
  const { working } = backing;
  return {
    ok: true,
    backing: {
      evidence,
      ...(working && {
        working: {
          ...working,
          rows: working.rows.filter(({ citation }) => sheets.has(sheetOf(citation))),
        },
      }),
      workedOut: figures.map((each) => each.shown).join("; "),
      versions: versionsOf(evidence),
      documentIds: [...new Set(evidence.map((each) => each.documentId))],
    },
  };
}

/**
 * What a run's card cites, in order: the sheet the figure comes from, the quotes of the numbers
 * its code wrote, then the other sheets it read (#5093).
 */
export function withBackers(
  worked: Extract<Worked, { ok: true }>,
  sheet: string | null,
  backers: readonly Citation[],
): Worked {
  const { backing } = worked;
  const first = backing.evidence.find((each) => sheetOf(each) === sheet) ?? backing.evidence[0];
  const evidence = [
    ...(first ? [first] : []),
    ...backers,
    ...backing.evidence.filter((each) => each !== first),
  ];
  return {
    ok: true,
    backing: {
      ...backing,
      evidence,
      versions: [...backing.versions, ...versionsOf(backers)],
      documentIds: [
        ...new Set([...backing.documentIds, ...backers.map((each) => each.documentId)]),
      ],
    },
  };
}
