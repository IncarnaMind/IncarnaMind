import { unitsOf } from "../../../shared/i18n/join";
import type { MessageKey } from "../../../shared/i18n/types";
import type { CheckShare } from "../../answers/checks/judgedOutside";
import { AgentRefusedError } from "../refusals";
import type { ChangedCite } from "../reportMovedFiles";
import {
  buildSheetFramingPlan,
  orderFramingSheets,
  packWorkbookSheets,
  rowsWithoutFiguresOf,
  type SheetFramingInput,
} from "../sheetParts";
import type { AccessStage3 } from "./base";
import type { createCheckFacts } from "./checkFacts";
import type { createCheckSheets } from "./checkSheets";
import type { DrawnPart, DrawnTask, Redo } from "./checkTypes";
import type { AdmittedPairing } from "./noteTypes";
import type { createReadParts } from "./readParts";

export function createCheckShare(
  base: AccessStage3,
  readPartsMod: ReturnType<typeof createReadParts>,
  checkSheetsMod: ReturnType<typeof createCheckSheets>,
  checkFactsMod: ReturnType<typeof createCheckFacts>,
) {
  const { bound, connection, deps, sheetDelivery, t, tasksGiven } = base;
  const { citeLines } = readPartsMod;
  const { omittedSheetLines, prioritySheetsFor, recordSheetDelivery } = checkSheetsMod;
  const { heldIn, numberRuns, resultsNow, sentenceIdOf, sentencesNow, standsAmong } = checkFactsMod;
  /**
   * The standing results and live sentence total for a conversation check's share, read from the
   * Note once per drawn page (#4057), matching `directPage`'s live `standsAmong` check (#3948).
   */
  const standingShareState = (
    pairing: AdmittedPairing,
    mindId: string,
    scopeMindId: string,
    runKey: string,
    share: CheckShare,
    pending: readonly Parameters<typeof sentenceIdOf>[0][],
  ) => {
    const drawn = new Map<string, Map<number, string>>();
    for (const [task, entry] of share.tasks) {
      if (entry.numbers.length === 0) continue;
      const numbers = new Map<number, string>();
      entry.numbers.forEach((n, at) => {
        const line = entry.lines[at];
        if (line !== undefined) numbers.set(n, line);
      });
      if (numbers.size > 0) drawn.set(task, numbers);
    }
    const inNote = sentencesNow(pairing, mindId, true, scopeMindId, runKey);
    const now = inNote ? resultsNow(inNote) : null;
    const toJudge = now
      ? (sentencesNow(pairing, mindId, false, scopeMindId, runKey)?.sentences ?? null)
      : null;
    const stands = now && toJudge ? standsAmong(now, toJudge, share.landedResults) : () => true;
    const held = heldIn(drawn, share.landedResults.keys(), stands);
    const skippedNow = new Set(inNote?.skippedIds ?? []);
    const total = new Set([
      ...[...share.all].filter(
        (id) =>
          now === null ||
          (now.has(id) && (!skippedNow.has(id) || share.landedResults.get(id) === null)),
      ),
      ...pending.map(sentenceIdOf),
    ]).size;
    return { held, total };
  };
  /** Lines naming sentences to report again first, by their numbers on this page (#3948). */
  const redoLeadOf = (
    redo: Redo | undefined,
    entries: readonly { n: number; id: string }[],
  ): string | undefined => {
    if (!redo) return undefined;
    const line = (why: "unreported" | "unconfirmed", keys: readonly [MessageKey, MessageKey]) => {
      const ns = entries.flatMap((each) => (redo.why.get(each.id) === why ? [each.n] : []));
      return ns.length === 0
        ? []
        : [
            t(ns.length === 1 ? keys[0] : keys[1], {
              sentences: unitsOf(ns.map(String), deps.language()),
            }),
          ];
    };
    const lines = [
      ...line("unreported", [
        "agents.check.redoUnreported.one",
        "agents.check.redoUnreported.other",
      ]),
      ...line("unconfirmed", [
        "agents.check.redoUnconfirmed.one",
        "agents.check.redoUnconfirmed.other",
      ]),
      ...citeLines(
        entries.flatMap((each) => {
          const cite = redo.changedCites.get(each.id);
          return cite ? [{ n: each.n, ...cite }] : [];
        }),
        entries.flatMap((each) => (redo.unknownCites.has(each.id) ? [each.n] : [])),
      ),
      ...entries.flatMap((each) =>
        (redo.problems.get(each.id) ?? []).map((problem) => `${each.n}: ${problem}`),
      ),
    ];
    return lines.length > 0 ? lines.join("\n") : undefined;
  };
  /** A report's sentences to report again, by the ids its task gave them (`byNumber`). */
  const redoOf = (
    byNumber: ReadonlyMap<number, string> | undefined,
    unreported: readonly number[],
    unconfirmed: readonly number[],
    workings: readonly { n: number; problem: string }[],
    cites: {
      changed: readonly ({ n: number } & ChangedCite)[];
      unknown: readonly number[];
    },
  ): Redo => {
    const why = new Map<string, "unreported" | "unconfirmed">();
    for (const n of unreported) {
      const id = byNumber?.get(n);
      if (id !== undefined) why.set(id, "unreported");
    }
    // A result left unmarked for its cites was given, not left out: IncarnaMind couldn't take it.
    for (const n of [...unconfirmed, ...cites.changed.map((each) => each.n), ...cites.unknown]) {
      const id = byNumber?.get(n);
      if (id !== undefined) why.set(id, "unconfirmed");
    }
    const changedCites = new Map<string, ChangedCite>();
    for (const { n, ...cite } of cites.changed) {
      const id = byNumber?.get(n);
      if (id !== undefined) changedCites.set(id, cite);
    }
    const unknownCites = new Set(
      cites.unknown.flatMap((n) => {
        const id = byNumber?.get(n);
        return id === undefined ? [] : [id];
      }),
    );
    const problems = new Map<string, string[]>();
    for (const { n, problem } of workings) {
      const id = byNumber?.get(n);
      if (id !== undefined && why.has(id)) problems.set(id, [...(problems.get(id) ?? []), problem]);
    }
    return { why, problems, changedCites, unknownCites };
  };
  const rowsAsked = (
    sheets: readonly string[] | undefined,
    sheetFraming: readonly SheetFramingInput[] | undefined,
  ): boolean => (sheets?.length ?? 0) > 0 && rowsWithoutFiguresOf(sheetFraming).listed.length > 0;
  /**
   * A draw's result with its workbook's sheets in what is left of the bound, the rest in parts read
   * with `sheetsFrom`, and what was handed out recorded for the task's report (#3974).
   */
  const packDrawn = <R extends object>(
    mindId: string,
    pairingId: string,
    drawn: DrawnTask,
    left: number,
    build: (part: DrawnPart) => R,
  ): R => {
    const { sentences, passages, sheets, framingSheets, sheetFraming, inheritedSheets } = drawn;
    const { task, frames, how, facts, redoLead, references } = drawn;
    const head = {
      task,
      ...(frames && frames.length > 0 && { frames }),
      ...(references && { references }),
      ...(how !== undefined && { how }),
      ...(facts !== undefined && { facts }),
      ...(redoLead !== undefined && { redoLead }),
    };
    if (sheets && sheets.length > 0) {
      const priorities = prioritySheetsFor(sentences);
      const plan =
        sheetFraming && sheetFraming.length > 0
          ? buildSheetFramingPlan(sheetFraming, priorities)
          : undefined;
      const sheetNotes = omittedSheetLines(plan);
      const orderedFraming = orderFramingSheets(framingSheets ?? sheets, priorities);
      const packed = packWorkbookSheets({
        sheets,
        framingSheets: orderedFraming,
        plan,
        withoutFigures: rowsWithoutFiguresOf(sheetFraming),
        from: undefined,
        buildResult: (partSheets, sheetsNext) =>
          build({
            ...head,
            sentences,
            ...(passages !== undefined && { passages }),
            left,
            sheets: partSheets,
            sheetsNext,
            sheetNotes,
          }),
        maxTokens: bound.tokens,
        maxBytes: bound.bytes,
      });
      recordSheetDelivery(
        mindId,
        task,
        pairingId,
        orderedFraming,
        plan,
        packed.totalEntries,
        packed.deliveredEnd,
        packed.usedFraming,
        JSON.stringify(sheets),
      );
      return build({
        ...head,
        sentences,
        ...(passages !== undefined && { passages }),
        left,
        sheets: packed.sheets,
        sheetsNext: packed.sheetsNext,
        sheetNotes,
      });
    }
    if (inheritedSheets) {
      sheetDelivery.record({
        mindId,
        task,
        connection,
        pairingId,
        framingSheets: inheritedSheets.framingSheets,
        plan: inheritedSheets.plan,
        sheetsKey: inheritedSheets.sheetsKey,
        requiredEnd: inheritedSheets.requiredEnd,
        totalEntries: inheritedSheets.totalEntries,
        covered: inheritedSheets.requiredEnd > 0 ? [[0, inheritedSheets.requiredEnd]] : [],
        stale: false,
      });
    }
    return build({ ...head, sentences, ...(passages !== undefined && { passages }), left });
  };
  /**
   * Refuses, whole, a report in a check IncarnaMind started that names a task this connection
   * wasn't given, or a sentence its task doesn't hold: across parties sharing a `CheckShare`, a
   * task and a sentence number together name one sentence, each party sees only its own numbers,
   * and a result meant for another lands on none (#3946, #4057).
   */
  const inItsTask = (share: CheckShare, task: string, numbers: readonly number[]) => {
    const holds = (each: string) => share.tasks.get(each);
    const mine = tasksGiven.filter((each) => holds(each)?.givenBack === false);
    const words = () =>
      mine
        .map((each) => {
          const held = holds(each)?.numbers ?? [];
          return t(held.length === 1 ? "agents.check.taskHolds.one" : "agents.check.taskHolds", {
            task: each,
            sentences: numberRuns(held),
          });
        })
        .join(deps.language() === "zh-CN" ? "；" : "; ");
    const entry = holds(task);
    if (!tasksGiven.includes(task) || !entry) {
      throw mine.length === 0
        ? new AgentRefusedError("changed", t("agents.check.taskChanged"))
        : new AgentRefusedError("invalid", t("agents.check.notYourTask", { task, tasks: words() }));
    }
    if (entry.givenBack) throw new AgentRefusedError("changed", t("agents.check.taskChanged"));
    const foreign = [...new Set(numbers.filter((n) => !entry.numbers.includes(n)))];
    if (foreign.length > 0) {
      throw new AgentRefusedError(
        "invalid",
        t("agents.check.notInTask", {
          sentences: unitsOf(foreign.map(String), deps.language()),
          task,
          tasks: words(),
        }),
      );
    }
  };
  return { standingShareState, redoLeadOf, redoOf, rowsAsked, packDrawn, inItsTask };
}
