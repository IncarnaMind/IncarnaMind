/**
 * The months of a year, a half or a quarter that have no workbook. The others add to less than the
 * period, so a true figure of it looks wrong beside them, and a model that adds them up says so
 * (#5122).
 */
import type { MessageKey } from "../../shared/i18n";
import type { JudgedVerdict, Worked } from "../answers/checks/judgedOutside";
import type { Citation } from "../api";

export const MANY_MONTHS =
  /\b(?:average|mean|best|worst|strongest|weakest|highest|lowest|peak|every month|each month|monthly)\b|平均|最[高低多少好差强弱佳]|每月|各月|月度|冠军|垫底/i;

/** "2026-11" of a month counted from the year 0. */
export const monthLabel = (at: number) =>
  `${Math.floor(at / 12)}-${String((at % 12) + 1).padStart(2, "0")}`;

/** A period a sentence is about, its months counted from the year 0. */
export interface AskedSpan {
  readonly months: readonly number[];
  /** Those there must be a workbook for: a text for November can't know December's. */
  readonly needed: readonly number[];
}

/** A month's workbook, and what its name says besides the month. */
export interface FileOfMonth {
  readonly at: number;
  readonly kind: string;
}

/** What a sentence about more than a month can be worked out from. */
export interface MonthsHeld {
  readonly text: string;
  readonly spans: readonly AskedSpan[];
  readonly files: ReadonlyMap<string, FileOfMonth>;
  /** The single months the sentence names itself. */
  readonly named: readonly number[];
  /** The workbooks that are there and hold nothing to read, by their month. */
  readonly unread: ReadonlyMap<number, UnreadMonth>;
}

export interface UnreadMonth {
  readonly name: string;
  readonly reading: boolean;
}

/** The months `spans` need and `held` hasn't, in order; none of a span it holds one month of. */
export const missingOf = (
  spans: readonly AskedSpan[],
  held: ReadonlySet<number>,
): readonly number[] =>
  [
    ...new Set(
      spans.flatMap(({ months, needed }) =>
        months.filter((each) => held.has(each)).length < 2
          ? []
          : needed.filter((each) => !held.has(each)),
      ),
    ),
  ].sort((a, b) => a - b);

/** The months a result adds up or compares without having all of a period it is about; or none. */
function lackingIn(
  held: MonthsHeld,
  verdict: "supported" | "contradicted",
  documentIds: readonly string[],
  worked: boolean,
): readonly number[] {
  const used = documentIds.flatMap((id) => held.files.get(id) ?? []);
  const months = new Set(used.map(({ at }) => at));
  const summed = worked || months.size > 1;
  if (months.size === 0 || (!summed && used.length < documentIds.length)) return [];
  const many = MANY_MONTHS.test(held.text);
  if (!summed && !many) return [];
  const own = [...months].every((each) => held.named.includes(each));
  if (own && (verdict === "contradicted" || !many)) return [];
  const all = [...held.files.values()];
  const monthsOfKind = (kind: string) =>
    new Set(all.filter((each) => each.kind === kind).map(({ at }) => at));
  // One file named unlike the rest can be the missing month's; one of another series can't.
  const alone = used.filter(({ kind }) => monthsOfKind(kind).size === 1);
  const lacking = [...new Set(used.map(({ kind }) => kind))].flatMap((kind) => {
    const there = monthsOfKind(kind);
    if (there.size === 1 && used.length > alone.length) return [];
    const has = new Set([...there, ...alone.map(({ at }) => at)]);
    return used
      .filter((each) => each.kind === kind)
      .flatMap(({ at }) => {
        const gaps = held.spans
          .filter(({ months: within }) => within.includes(at))
          .map(({ needed }) => needed.filter((each) => !has.has(each)));
        return gaps.some((gap) => gap.length === 0) ? [] : gaps.flat();
      });
  });
  return [...new Set(lacking)].sort((a, b) => a - b);
}

const RULE =
  "So a total, an average, a growth, or a best or worst month of any period that holds a month missing here can't be worked out from the other months, and they don't show it to be wrong either, however close or far their sum is. Where a Document states the period's own figure, that decides; otherwise the sentence is `not found`, and its explanation names the missing month. A period that has all its months is judged as usual.";

/** What a page says of the months missing for its sentences, a line each kind of gap. */
export function gapLines(gaps: ReadonlyMap<number, UnreadMonth | null>): string[] {
  const inOrder = [...gaps].sort(([a], [b]) => a - b);
  const none = inOrder.flatMap(([at, unread]) => (unread ? [] : [monthLabel(at)]));
  const unread = inOrder.flatMap(([at, file]) =>
    file
      ? [
          `${monthLabel(at)}: ${JSON.stringify(file.name)} is there but ${file.reading ? "is still being read" : "could not be read"}.`,
        ]
      : [],
  );
  if (inOrder.length === 0) return [];
  return [
    ...(none.length > 0 ? [`No workbook like these is there for ${none.join(", ")}.`] : []),
    ...unread,
    RULE,
  ];
}

interface Resting {
  readonly n: number;
  readonly verdict: JudgedVerdict;
  readonly evidence: readonly Citation[];
  readonly worked?: Worked | null;
}

/** Keeps, for each task a connection was given, the months its sentences can be worked out from. */
export function createMonthGaps(t: (key: MessageKey, params?: Record<string, string>) => string) {
  const byTask = new Map<string, ReadonlyMap<number, MonthsHeld>>();
  return {
    given(
      task: string,
      entries: readonly { sentence: { n: number }; months?: { held: MonthsHeld } }[],
    ) {
      const held = entries.flatMap(({ sentence, months }) =>
        months ? [[sentence.n, months.held] as const] : [],
      );
      if (held.length > 0) byTask.set(task, new Map(held));
    },
    /** The results to land: none that rests on some of a period's months, however often it is given. */
    standing<R extends Resting>(
      task: string,
      results: readonly R[],
      workings: { n: number; problem: string }[],
    ): R[] {
      const given = byTask.get(task);
      if (!given) return [...results];
      return results.filter(({ n, verdict, evidence, worked }) => {
        const held = given.get(n);
        if (!held || (verdict !== "supported" && verdict !== "contradicted")) return true;
        const documentIds = worked?.ok
          ? worked.backing.documentIds
          : evidence.map(({ documentId }) => documentId);
        const lacking = lackingIn(held, verdict, [...new Set(documentIds)], worked?.ok === true);
        if (lacking.length === 0) return true;
        const months = lacking.map((at) => {
          const file = held.unread.get(at);
          return file
            ? t("agents.check.monthUnread", { month: monthLabel(at), name: file.name })
            : monthLabel(at);
        });
        const kept = workings.filter((each) => each.n !== n);
        const problem = t("agents.check.monthMissing", { months: months.join(", ") });
        workings.splice(0, workings.length, ...kept, { n, problem });
        return false;
      });
    },
  };
}
