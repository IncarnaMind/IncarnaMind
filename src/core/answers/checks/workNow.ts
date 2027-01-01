import type * as Y from "yjs";
import { doesntAddUp } from "../../../shared/checkedSums";
import { judgedOtherwise } from "../../../shared/claimChecks";
import { comparableSentence } from "../../../shared/sentences";
import type { Verification } from "../../../shared/verification";
import { type WorkedFigures, withWorkNow } from "../../../shared/workedFigures";
import type { ClaimCheckAttributes, JudgedWith } from "../../api";
import { type BillTable, billTableOf, restsOn } from "./billTables";
import { contextNow } from "./contextStanding";
import { rowGivenWith } from "./fileTableFrame";
import { checkedSentences } from "./sentences";
import { isPerCellWorkbook } from "./standing";
import { sumsDigest } from "./standingDigest";
import { lineSumsReader } from "./tableTotals";
import { createTableCache } from "./verifyTables";

type Line = { element: Y.XmlElement; text: string };

/** The rows and cells of each table a result that still stands says are wrong, read once for a whole Note. */
function wrongIn(
  blocks: Y.XmlFragment,
  verification: Verification | null,
  workOf: (check: ClaimCheckAttributes, element: Y.XmlElement) => string,
) {
  const isWorkbook = isPerCellWorkbook(verification);
  const tableCache = createTableCache();
  const wrong = new Map<BillTable, { row: number; column: number | null }[]>();
  for (const { check, element, sentence, from, to } of checkedSentences(blocks)) {
    const { judgedWith } = check;
    if (check.state !== "contradicted" && !doesntAddUp(check)) continue;
    if (comparableSentence(sentence) !== comparableSentence(check.text)) continue;
    const row =
      judgedWith?.table !== undefined || judgedWith?.firstRow !== undefined
        ? rowGivenWith(element, tableCache)
        : undefined;
    const now: JudgedWith = {
      ...(judgedWith?.work && { work: workOf(check, element) }),
      ...(judgedWith?.table !== undefined && { table: row?.table ?? "none" }),
      ...(judgedWith?.firstRow !== undefined && { firstRow: row?.firstRow ?? "none" }),
      ...contextNow(
        judgedWith,
        { element, from, to, text: check.text },
        verification,
        "",
        tableCache,
      ),
    };
    if (judgedWith && judgedOtherwise(judgedWith, now)) continue;
    if (check.state !== "contradicted" && !doesntAddUp(withWorkNow(check, now))) continue;
    const found = billTableOf(element);
    if (!found) continue;
    const isRow = !isWorkbook && judgedWith?.file !== undefined;
    const column = isRow ? null : found.at.column;
    wrong.set(found.table, [...(wrong.get(found.table) ?? []), { row: found.at.row, column }]);
  }
  return wrong;
}

/**
 * What a line's totals add up now, for a result that keeps what they did (`KeptSums`), and how the
 * figures it confirmed work out now. A Word file's row keeps its one result on its first cell in
 * the Note made from the file, and is read whole there too.
 */
export function sumNowReader(
  blocks: Y.XmlFragment,
  verification: Verification | null,
): (recorded: JudgedWith | undefined, line: Line) => JudgedWith {
  const sums = lineSumsReader(verification);
  const isFile = verification !== null && !isPerCellWorkbook(verification);
  const nowOf = (recorded: JudgedWith, line: Line) =>
    sums(line, isFile || (verification === null && recorded.file !== undefined))?.now();
  const workOf = (check: ClaimCheckAttributes, element: Y.XmlElement): string => {
    const now = nowOf(check.judgedWith ?? {}, { element, text: check.text });
    const work: WorkedFigures = { figures: now?.figures ?? [], broken: [] };
    return JSON.stringify(work);
  };
  let wrong: ReturnType<typeof wrongIn> | undefined;
  return (recorded, line) => {
    if (recorded?.sum === undefined && recorded?.work === undefined) return {};
    const all = nowOf(recorded, line);
    wrong ??= recorded.work === undefined ? undefined : wrongIn(blocks, verification, workOf);
    const at = billTableOf(line.element)?.at.row;
    const table = all?.table;
    const { places, broken } = table ? restsOn(table, all.from) : { places: [], broken: [] };
    const onWrongRow = (table ? (wrong?.get(table) ?? []) : []).some(({ row, column }) =>
      column === null
        ? row !== at && places.some((each) => each.row === row)
        : places.some((each) => each.row === row && each.column === column),
    );
    return {
      ...(recorded.sum !== undefined && { sum: sumsDigest(all?.read ?? "") }),
      ...(recorded.work !== undefined && {
        work: JSON.stringify({
          figures: all?.figures ?? [],
          broken,
          ...(onWrongRow && { onWrongRow }),
        }),
      }),
    };
  };
}
