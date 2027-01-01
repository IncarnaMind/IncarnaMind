/**
 * Gives a figure the source of the period its text is for. A folder that holds a workbook for each
 * month holds the same rows in each, so a search finds any month's as well, and a figure left from
 * last month then stands beside last month's row alone.
 */
import { mindName } from "../../shared/naming";
import { matchingTerms } from "../answers/citing";
import type { Mind } from "../api";
import { keywordTerms } from "../documents/keywords";
import type { AgentAccessDeps, AgentCheckFrame, AgentCheckSentence } from "./access";
import { BEING_READ } from "./access/partPlan";
import { byRank } from "./diversePassages";
import { yieldTurnIfLong } from "./passagesWithPauses";
import {
  answers,
  nameWithoutPeriod,
  partFor,
  periodOfFile,
  periodsNamed,
  periodsOfText,
} from "./periodNames";
import { FIGURE } from "./periodRowPassages";
import { type Period, periodOfCell, periodsIn } from "./statedPeriods";
import { type YearOfText, yearOfText } from "./textYear";
import { FIGURE_SEARCH_PARAMETERS } from "./workbookFigurePassages";
import type { ResolveWorkbookPassagesDeps, WorkbookPassageCandidate } from "./workbookRowPassages";

export const isSheetFile = (kind: string) => kind === "xlsx" || kind === "csv";

/** A workbook, with the folder it is in. */
export interface SheetFile {
  readonly id: string;
  readonly name: string;
  readonly folder?: string;
}

/** What a check knows of the periods its text and its Documents are for. */
export interface TextPeriods {
  readonly own: readonly Period[];
  /** Null where the text counts by a financial year and doesn't say when that runs. */
  readonly year: YearOfText | null;
  periodOf(documentId: string): Period | null;
  /** The workbooks among `documentIds`. */
  workbooks(documentIds: readonly string[]): SheetFile[];
  /** The workbooks the check could read, did they hold anything to read. */
  unread(): (SheetFile & { readonly reading: boolean })[];
}

type Named = Pick<AgentAccessDeps, "documentsNamed" | "placed">;

/** The period a Document is for, as its name or its folder gives it. */
function periodOfDocument(deps: Named, documentId: string): Period | null {
  const [document] = deps.documentsNamed([documentId]);
  return document
    ? periodOfFile(
        document.name,
        deps.placed?.foldersOf(documentId) ?? [],
        () => deps.placed?.foldersOfAlike(documentId) ?? [],
      )
    : null;
}

const periodsKept = new WeakMap<object, Map<string, Period | null>>();

/** `periodOfDocument`, worked out once for all the parts of a check while no Document changes. */
function documentPeriods(deps: Named): (documentId: string) => Period | null {
  const now = deps.placed?.now() ?? {};
  const kept = periodsKept.get(now) ?? new Map<string, Period | null>();
  periodsKept.set(now, kept);
  return (documentId) => {
    const known = kept.get(documentId);
    if (known !== undefined) return known;
    const period = periodOfDocument(deps, documentId);
    kept.set(documentId, period);
    return period;
  };
}

/** Whether `documentIds` are one workbook of several months, one for each: "Sales Jan", "Sales Feb". */
export function areMonthsOfOne(deps: Named, documentIds: readonly string[]): boolean {
  const months = new Set(
    documentIds.map((id) => {
      const period = periodOfDocument(deps, id);
      return period?.part?.startsWith("m") ? `${period.year ?? ""}-${period.part}` : null;
    }),
  );
  // "Berlin/2026-01/Sales" and "Paris/2026-02/Sales" are two series; "2026-01" and "01" name none.
  const kinds = new Set(
    deps
      .documentsNamed(documentIds)
      .map(({ id, name }) =>
        [
          nameWithoutPeriod(name),
          ...(deps.placed?.foldersOf(id) ?? [])
            .map(nameWithoutPeriod)
            .filter((each) => /\p{L}/u.test(each)),
        ].join("/"),
      ),
  );
  return !months.has(null) && months.size === documentIds.length && kinds.size === 1;
}

export function textPeriods(
  deps: Pick<
    AgentAccessDeps,
    "checkedDocumentOf" | "documentsNamed" | "placed" | "textEnds" | "withoutPassages"
  >,
  mind: Mind,
  reach: () => readonly string[],
): TextPeriods {
  const foldersOf = (documentId: string) => deps.placed?.foldersOf(documentId) ?? [];
  const alikeOf = (documentId: string) => deps.placed?.foldersOfAlike(documentId) ?? [];
  const checked = deps.checkedDocumentOf?.(mind.id);
  const begins = deps.textEnds?.(mind.id)?.begins ?? "";
  const workbooks = (documentIds: readonly string[]): SheetFile[] =>
    deps.documentsNamed(documentIds).flatMap(({ id, name, kind }) => {
      const [folder] = foldersOf(id);
      return isSheetFile(kind) ? [{ id, name, ...(folder && { folder }) }] : [];
    });
  return {
    own: periodsOfText(mindName(mind), checked ? foldersOf(checked) : [], begins, () =>
      checked ? alikeOf(checked) : [],
    ),
    year: yearOfText(begins),
    workbooks,
    unread: () => {
      const status = new Map(deps.withoutPassages?.(reach()).map((each) => [each.id, each.status]));
      return workbooks([...status.keys()]).map((file) => {
        const own = status.get(file.id);
        return { ...file, reading: own !== undefined && BEING_READ.has(own) };
      });
    },
    periodOf: documentPeriods(deps),
  };
}

/** The period a table is for, where its caption or its nearest heading gives one with a year. */
function periodOfTable(frame: AgentCheckFrame | undefined): Period | undefined {
  const above = [frame?.table ?? "", ...(frame?.heading?.split(" › ").reverse() ?? [])];
  for (const text of above) {
    const [stated, ...others] = periodsIn(text).periods;
    if (stated?.year !== undefined) return others.length === 0 ? stated : undefined;
  }
  return undefined;
}

/** The periods a sentence's figure may be of: its text's own, and those it names. */
export function periodsAsked(
  sentence: AgentCheckSentence,
  own: readonly Period[],
  frame: AgentCheckFrame | undefined,
): Period[] {
  const named = periodsNamed(sentence.text, own[0]);
  const ofText = FIGURE.test(sentence.text) || named.length > 0 ? [...own, ...named] : [];
  const byTable = periodOfTable(frame) ?? own[0];
  const headed = (cells: readonly (string | undefined)[], table = byTable) =>
    cells.flatMap((cell) => {
      const period = cell ? periodOfCell(cell) : null;
      if (!period || period.unsure) return [];
      return [period.part ? { ...partFor(period.part, table), ...period } : period];
    });
  // "March" under "2025" is March 2025, whatever year the table is for.
  const itsYear = headed([sentence.column, sentence.row]).find((each) => !each.part);
  const ofCell = headed([sentence.column, sentence.row], itsYear);
  const months = ofCell.filter((each) => each.part);
  if (ofCell.length > 0) {
    const its = months.length > 0 ? months : ofCell;
    // "up 5% on the year before" under "2026" is of 2025 too.
    const says = [sentence.column, sentence.row].reduce<string>(
      (text, heading) => (heading ? text.replace(heading, " ") : text),
      sentence.text,
    );
    return [...its, ...its.flatMap((each) => periodsNamed(says, each))];
  }
  // A file's table is asked by the row, so its figures are of every period the columns name.
  return [...headed((frame?.headers ?? frame?.firstRow ?? "").split("|")), ...ofText];
}

/** Puts, among the Passages picked for sentence `at`, those of its periods over the weakest. */
export type PeriodSwap<P> = (
  at: number,
  inScope: ReadonlySet<string>,
  picked: readonly P[],
) => readonly P[];

export async function ownPeriodSwap<P extends WorkbookPassageCandidate>(
  sentences: readonly AgentCheckSentence[],
  found: readonly (readonly P[])[],
  queryOf: (sentence: AgentCheckSentence) => string,
  deps: Pick<
    ResolveWorkbookPassagesDeps<P>,
    "frameById" | "periods" | "scope" | "search" | "sheets"
  >,
): Promise<PeriodSwap<P>> {
  const { periods, scope } = deps;
  const unchanged: PeriodSwap<P> = (_at, _inScope, picked) => picked;
  if (!periods) return unchanged;
  const ofDocument = new Map(scope.map((id) => [id, periods.periodOf(id)]));
  if (![...ofDocument.values()].some(Boolean)) return unchanged;
  const ofSheets = new Map<string, Period[]>();
  const sheetPeriods = (passage: P): Period[] => {
    const known = ofSheets.get(passage.passageId);
    if (known) return known;
    const read = (deps.sheets?.unitsOf(passage) ?? []).flatMap((unit) => {
      const sheet = unit.kind === "rows" ? unit.label?.sheet : undefined;
      const period = sheet ? periodOfFile(sheet, []) : null;
      return period?.part ? [{ ...ofDocument.get(passage.documentId), ...period }] : [];
    });
    ofSheets.set(passage.passageId, read);
    return read;
  };
  const answersBy = (passage: P, asked: Period): number => {
    const sheets = sheetPeriods(passage);
    if (sheets.length > 0) return Math.max(...sheets.map((each) => answers(each, asked)));
    const held = ofDocument.get(passage.documentId);
    return held ? answers(held, asked) : 0;
  };

  let turnStarted = Date.now();
  const hitsOf = new Map<string, readonly P[]>();
  const searched = async (query: string, among: readonly string[]): Promise<readonly P[]> => {
    const key = `${among.join()}:${query}`;
    const known = hitsOf.get(key);
    if (known) return known;
    turnStarted = await yieldTurnIfLong(turnStarted);
    const hits = await deps.search(query, among, FIGURE_SEARCH_PARAMETERS);
    hitsOf.set(key, hits);
    return hits;
  };
  const askedOf = sentences.map((sentence) =>
    periodsAsked(sentence, periods.own, deps.frameById.get(sentence.frame ?? Number.NaN)),
  );
  const best = new Map<number, readonly (readonly [asked: Period, passages: readonly P[]])[]>();
  const sharesWith = (sentence: AgentCheckSentence) => {
    const terms = keywordTerms(queryOf(sentence)).filter((term) => /\p{L}/u.test(term));
    return (passage: P) => matchingTerms(terms, passage.text ?? "").length;
  };
  for (const [at, sentence] of sentences.entries()) {
    const shares = sharesWith(sentence);
    const most = (passages: readonly P[]) => Math.max(0, ...passages.map(shares));
    const forEach: (readonly [Period, readonly P[]])[] = [];
    for (const asked of askedOf[at] ?? []) {
      const holding = scope.filter((id) => {
        const held = ofDocument.get(id);
        return held != null && answers(held, asked) > 0;
      });
      if (holding.length === 0) continue;
      const known = (found[at] ?? []).filter((each) => answersBy(each, asked) === 2);
      // Another month's copy of the sheet can be found where this month's isn't, only its others.
      const enough = known.length > 0 && most(known) >= most(found[at] ?? []);
      const hits = enough ? known : await searched(queryOf(sentence), holding);
      const ranked = byRank(hits)
        .map((passage) => ({ passage, by: answersBy(passage, asked), like: shares(passage) }))
        .filter(({ by }) => by > 0)
        .sort((a, b) => b.by - a.by || b.like - a.like);
      if (ranked.length > 0) forEach.push([asked, ranked.map(({ passage }) => passage)]);
    }
    if (forEach.length > 0) best.set(at, forEach);
  }

  return (at, inScope, picked) => {
    const sentence = sentences[at];
    const wanted = best.get(at);
    if (!sentence || !wanted) return picked;
    const shares = sharesWith(sentence);
    const asked = askedOf[at] ?? [];
    const now = [...picked];
    for (const [period, passages] of wanted) {
      const [own] = passages.filter((each) => inScope.has(each.documentId));
      if (!own) continue;
      const by = answersBy(own, period);
      const given = shares(own);
      const ofPeriod = now.findIndex((each) => answersBy(each, period) >= by);
      if (now.some((each) => answersBy(each, period) >= by && shares(each) >= given)) continue;
      // Another period's Passage gives way to one half as like the sentence: what it shares beyond
      // that is mostly the wording of last month's report. One of a period that holds this one, or
      // of none, can be what the sentence is about, so it gives way only to one as like it.
      const weakest = (ofAnother: boolean) =>
        now.findLastIndex((each, index) => {
          const held = Math.max(...asked.map((one) => answersBy(each, one)));
          if (index === 0 || held === 2) return false;
          const dated = ofDocument.get(each.documentId) != null || sheetPeriods(each).length > 0;
          const another = dated && held === 0;
          return another === ofAnother && given >= Math.max(1, shares(each) / (another ? 2 : 1));
        });
      const place = [ofPeriod, weakest(true), weakest(false)].find((index) => index > 0);
      if (place !== undefined) now[place] = own;
    }
    return now;
  };
}
