import { translate } from "../../../shared/i18n";
import { gap, unitsOf } from "../../../shared/i18n/join";
import type { MessageKey } from "../../../shared/i18n/types";
import type { CheckShare, CheckTask } from "../../answers/checks/judgedOutside";
import type { Language } from "../../language";
import type { AccessStage3 } from "./base";
import type { createCheckTargets } from "./checkTargets";
import type { DrawnPart } from "./checkTypes";
import type { createCitationCore } from "./citationCore";
import { HELD_CHARS } from "./constants";
import type { AdmittedPairing } from "./noteTypes";

export function createCheckFacts(
  base: AccessStage3,
  citationCoreMod: ReturnType<typeof createCitationCore>,
  checkTargetsMod: ReturnType<typeof createCheckTargets>,
) {
  const { deps, tasksGiven } = base;
  const { checkReach } = citationCoreMod;
  const { libraryVersionOf } = checkTargetsMod;
  let lastHolds: { key: string; text: string } | null = null;
  const sentenceIdOf = (each: {
    n: number;
    text: string;
    id?: string;
    cell?: string;
    row?: string;
    column?: string;
  }) =>
    each.id ??
    `${each.cell ?? ""}\u0000${each.row ?? ""}\u0000${each.column ?? ""}\u0000${each.n}\u0000${each.text}`;
  /** A Note's sentences as a check reads them now, drawing no task: all, or those still to judge. */
  const sentencesNow = (
    pairing: AdmittedPairing,
    mindId: string,
    all: boolean,
    scopeMindId: string,
    runKey: string,
  ) => {
    const sentences = deps.checkTask(
      mindId,
      checkReach(pairing),
      all,
      libraryVersionOf(pairing, scopeMindId),
      undefined,
      true,
      runKey,
    );
    return sentences.ok ? sentences.value : null;
  };
  /**
   * Whether a result a check `landed` stands as its own: its sentence is in the Note as it was
   * judged and holds that result still (`now`, the result each sentence holds by its id), and
   * isn't still to judge. An edit gives the sentence another id; a result the User took off, or
   * one whose Document changed, leaves it to judge; any later check's result has another id.
   */
  const standsAmong = (
    now: ReadonlyMap<string, string | null>,
    toJudge: readonly Parameters<typeof sentenceIdOf>[0][],
    landed: ReadonlyMap<string, string | null>,
  ): ((id: string) => boolean) => {
    const open = new Set(toJudge.map(sentenceIdOf));
    return (id) => {
      const result = landed.get(id);
      return result !== undefined && now.has(id) && !open.has(id) && now.get(id) === result;
    };
  };
  /** The result each sentence in the Note holds now, by its id: none for one no check judges. */
  const resultsNow = ({ sentences, skippedIds = [] }: CheckTask) =>
    new Map<string, string | null>([
      ...skippedIds.map((id) => [id, null] as const),
      ...sentences.map((each) => [sentenceIdOf(each), each.result ?? null] as const),
    ]);
  /** "1–34, 40": each run of following numbers as its first and last. */
  const numberRuns = (numbers: readonly number[], language: Language = deps.language()): string => {
    const sorted = [...new Set(numbers)].sort((a, b) => a - b);
    const runs: string[] = [];
    let first: number | undefined;
    let last: number | undefined;
    for (const n of [...sorted, Number.NaN]) {
      if (last !== undefined && n === last + 1) {
        last = n;
        continue;
      }
      if (first !== undefined && last !== undefined) {
        runs.push(first === last ? String(first) : `${first}–${last}`);
      }
      first = n;
      last = n;
    }
    return unitsOf(runs, language);
  };
  const checkFacts = (
    held: readonly { task: string; numbers: readonly number[] }[],
    page: { task: string; numbers: readonly number[]; total: number; left?: number } | null,
  ): string | undefined => {
    const language = deps.language();
    const say = (key: MessageKey, params?: Record<string, string | number>) =>
      translate(language, key, params);
    const count = held.reduce((sum, each) => sum + each.numbers.length, 0);
    const separator = language === "zh-CN" ? "；" : "; ";
    // A page is sized at many lengths, each saying the same results held (#1741).
    const holds = (): string => {
      const key = `${language}\0${held.map((each) => `${each.task}:${each.numbers.join(",")}`).join(";")}`;
      if (lastHolds?.key === key) return lastHolds.text;
      const text = holdsOf();
      lastHolds = { key, text };
      return text;
    };
    const holdsOf = (): string => {
      const sentences = held
        .map(({ task, numbers }) =>
          say("agents.check.holdsOfTask", { numbers: numberRuns(numbers, language), task }),
        )
        .join(separator);
      if (sentences.length <= HELD_CHARS) {
        return say(count === 1 ? "agents.check.holds.one" : "agents.check.holds.other", {
          count,
          sentences,
        });
      }
      const counted = held
        .map(({ task, numbers }) =>
          say(
            numbers.length === 1
              ? "agents.check.holdsCountOfTask.one"
              : "agents.check.holdsCountOfTask.other",
            { count: numbers.length, task },
          ),
        )
        .join(separator);
      return counted.length <= HELD_CHARS
        ? say("agents.check.holdsCounted", { count, sentences: counted })
        : say("agents.check.holdsOfTasks", { count, tasks: held.length });
    };
    const nextKey = (numbers: readonly number[], left: number | undefined): MessageKey => {
      const one = numbers.length === 1;
      if (left === undefined) {
        return one ? "agents.check.nextOfCheck.one" : "agents.check.nextOfCheck.other";
      }
      if (left === 0) {
        return one ? "agents.check.nextOfCheck.last.one" : "agents.check.nextOfCheck.last.other";
      }
      return one ? "agents.check.nextOfCheck.more.one" : "agents.check.nextOfCheck.more.other";
    };
    const lines = [
      ...(count > 0
        ? [
            holds(),
            say(count === 1 ? "agents.check.holdsGiven.one" : "agents.check.holdsGiven.other"),
          ]
        : []),
      ...(page && page.numbers.length > 0
        ? [
            say(nextKey(page.numbers, page.left), {
              count: page.numbers.length,
              total: page.total,
              numbers: numberRuns(page.numbers, language),
              task: page.task,
              ...(page.left !== undefined && page.left > 0 && { left: page.left }),
            }),
          ]
        : []),
    ];
    return lines.length > 0
      ? lines.reduce((text, line) => `${text}${gap(language, text, line)}${line}`)
      : undefined;
  };
  /**
   * The `landed` results that stand, by the task that gave each sentence last, in the order the
   * `tasks` (each number's sentence, by its id) were given.
   */
  const heldIn = (
    tasks: ReadonlyMap<string, ReadonlyMap<number, string>>,
    landed: Iterable<string>,
    stands: (id: string) => boolean = () => true,
  ) => {
    const taskOf = new Map<string, { task: string; n: number }>();
    for (const [task, numbers] of tasks) {
      for (const [n, id] of numbers) taskOf.set(id, { task, n });
    }
    const byTask = new Map<string, number[]>();
    for (const id of landed) {
      const at = taskOf.get(id);
      if (!at || !stands(id)) continue;
      const numbers = byTask.get(at.task);
      if (numbers) numbers.push(at.n);
      else byTask.set(at.task, [at.n]);
    }
    return [...tasks.keys()].flatMap((task) => {
      const numbers = byTask.get(task);
      return numbers ? [{ task, numbers }] : [];
    });
  };
  /**
   * The facts a part of a shared check this run draws leads with, of the tasks this run drew: on a
   * part a report hands on always, on one a call draws once this run holds a result.
   */
  const sharedFacts = (share: CheckShare, part: DrawnPart, handed: boolean): string | undefined => {
    const drawn = new Map<string, Map<number, string>>();
    for (const task of tasksGiven) {
      const entry = share.tasks.get(task);
      if (!entry) continue;
      const numbers = new Map<number, string>();
      entry.numbers.forEach((n, at) => {
        const line = entry.lines[at];
        if (line !== undefined) numbers.set(n, line);
      });
      drawn.delete(task);
      drawn.set(task, numbers);
    }
    const held = heldIn(drawn, share.landedResults.keys());
    if (!handed && held.length === 0) return undefined;
    return checkFacts(held, {
      task: part.task,
      numbers: part.sentences.map((each) => each.n),
      total: share.all.size,
    });
  };
  return {
    sentenceIdOf,
    sentencesNow,
    standsAmong,
    resultsNow,
    numberRuns,
    checkFacts,
    heldIn,
    sharedFacts,
  };
}
