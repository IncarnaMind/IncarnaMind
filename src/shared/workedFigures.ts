/**
 * What a result's figures were worked out from, and whether they still are (#5150): recorded with
 * the result (`JudgedWith.work`) and read beside it as the file or Note stands now.
 */
import type { CheckedSum, ClaimCheckAttributes, JudgedWith } from "../core/api";
import { readCheckedSums } from "./checkedSums";
import { isRecord } from "./record";

export interface WorkedFigures {
  /** The figures whose working the User's own AI confirmed; now, every one its line has. */
  figures: CheckedSum[];
  /** The figures they rest on that don't work out themselves. */
  broken: string[];
  /** Recorded: the line is those figures alone, so nothing else of it is left to judge. */
  alone?: true;
  /** Now: a row they rest on is marked wrong. */
  onWrongRow?: true;
}

export function readWork(value: string | undefined): WorkedFigures | null {
  if (value === undefined) return null;
  try {
    const read: unknown = JSON.parse(value);
    if (!isRecord(read) || !Array.isArray(read.broken)) return null;
    return {
      figures: readCheckedSums(read.figures),
      broken: read.broken.filter((each): each is string => typeof each === "string"),
      ...(read.alone === true && { alone: true }),
      ...(read.onWrongRow === true && { onWrongRow: true }),
    };
  } catch {
    return null;
  }
}

const nowOf = (figure: CheckedSum, now: WorkedFigures): CheckedSum | undefined =>
  now.figures.find(({ says, column }) => says === figure.says && column === figure.column);

/**
 * "stands" while each figure works out as it did, from whatever figures; "stale" once one no
 * longer does, or rests on one that no longer does; "settled" where one that didn't now does.
 */
function workState(recorded: WorkedFigures, now: WorkedFigures): "stands" | "settled" | "stale" {
  const pairs = recorded.figures.map((then) => ({ then, live: nowOf(then, now) }));
  const holds = pairs.every(
    ({ then, live }) => live && (!live.differs || (then.differs && live.adds === then.adds)),
  );
  if (!holds || now.broken.some((each) => !recorded.broken.includes(each))) return "stale";
  return pairs.some(({ then, live }) => then.differs && !live?.differs) ? "settled" : "stands";
}

const workOf = (recorded: JudgedWith | undefined, now: JudgedWith | null) => {
  const [then, live] = [readWork(recorded?.work), readWork(now?.work)];
  return then && live ? { then, live, state: workState(then, live) } : null;
};

/** Whether the figures a result confirmed no longer work out as they did. */
export const worksOtherwise = (recorded: JudgedWith, now: JudgedWith): boolean =>
  workOf(recorded, now)?.state === "stale";

/** Whether a figure a result says doesn't work out does now, which needs no new check. */
export const isWorkSettled = (recorded: JudgedWith, now: JudgedWith): boolean =>
  workOf(recorded, now)?.state === "settled";

const sameSum = (a: CheckedSum, b: CheckedSum): boolean =>
  a.of === b.of && a.adds === b.adds && a.differs === b.differs;

/** A result with its figures as they work out now, the same one where nothing of them differs. */
export function withWorkNow(
  check: ClaimCheckAttributes,
  now: JudgedWith | null,
): ClaimCheckAttributes {
  const work = workOf(check.judgedWith, now);
  if (!work || work.state === "stale") return check;
  const confirmed = new Set(work.then.figures.map(({ column, says }) => `${column}|${says}`));
  const sums = (check.sums ?? []).map((each) => {
    const live = confirmed.has(`${each.column}|${each.says}`) ? nowOf(each, work.live) : undefined;
    if (!live || sameSum(live, each)) return each;
    return live.differs || !work.then.alone ? live : { ...live, meant: true as const };
  });
  return sums.every((each, at) => each === check.sums?.[at]) ? check : { ...check, sums };
}

/** Whether a figure a result confirmed rests on a row marked wrong, for its card to say. */
export const onWrongRow = (check: ClaimCheckAttributes, now: JudgedWith | null): boolean =>
  workOf(check.judgedWith, now)?.live.onWrongRow === true;
