import type * as Y from "yjs";
import type { Verification } from "../../../shared/verification";
import type { ClaimCheckAttributes, JudgedWith } from "../../api";
import { numbersNow } from "./citedNumbers";
import { contextGiven, contextNow, type DeliveredContext } from "./contextStanding";
import { rowGivenWith } from "./fileTableFrame";
import { questionGiven, questionNow } from "./formLines";
import { linksGiven, linksNow, savedPagesOf } from "./linkedDocuments";
import { clausesNow } from "./namedClauses";
import type { SelectedSentence } from "./sentences";
import { unitsCacheFor, unitsGiven, unitsNow } from "./unitLinesAbove";
import { createTableCache, type TableCache, wholeRowOf } from "./verifyTables";
import { sumNowReader } from "./workNow";

/**
 * What a result was given beside its sentence, as it is now: its totals' rows, the clauses it names,
 * the entries its numbers stand for, the pages it links to, surrounding context and the question it answers.
 */
export function besideNowReader(
  blocks: Y.XmlFragment,
  verification: Verification | null,
  title = "",
): (
  check: ClaimCheckAttributes,
  place: { element: Y.XmlElement; from: number; to: number },
) => JudgedWith {
  const sumNow = sumNowReader(blocks, verification);
  const tableCache = createTableCache();
  return (check, { element, from, to }) => {
    const { judgedWith, text } = check;
    const row = () => wholeRowOf({ element, text }, verification, tableCache);
    return {
      ...questionNow(judgedWith, { element, from, text }),
      ...sumNow(judgedWith, { element, text }),
      ...clausesNow(judgedWith, blocks, text, row),
      ...numbersNow(check, blocks, row),
      // Only a file's rows are judged whole, and keep their results in the Note made from it (#5152).
      ...linksNow(judgedWith, { element, from, to, text }, () =>
        verification || judgedWith?.file !== undefined ? row() : null,
      ),
      ...unitsNow(judgedWith, { element, from }, unitsCacheFor(tableCache)),
      ...contextNow(judgedWith, { element, from, to, text }, verification, title, tableCache),
    };
  };
}

/** The question, linked pages, own-section unit lines and surrounding context a sentence is judged with. */
export const besideGiven = (
  sentence: Pick<SelectedSentence, "element" | "from" | "to" | "text" | "figures">,
  verification: Verification | null,
  tableCache: TableCache,
  versions: ReadonlyMap<string, string>,
  delivered?: DeliveredContext,
): JudgedWith =>
  verification?.sheets
    ? {}
    : {
        ...questionGiven(sentence),
        ...linksGiven(
          sentence,
          () => verification && wholeRowOf(sentence, verification, tableCache),
          savedPagesOf(versions),
        ),
        ...(!verification?.slides &&
          unitsGiven(
            sentence,
            (verification && wholeRowOf(sentence, verification, tableCache)) || sentence.text,
            unitsCacheFor(tableCache),
          )),
        ...contextGiven(sentence, verification, tableCache, delivered),
      };

/** Builds the complete `judgedWith` record for a landed outside verdict. */
export const outsideJudgedWith = (
  sentence: Pick<SelectedSentence, "element" | "from" | "to" | "text" | "figures">,
  verification: Verification | null,
  tableCache: TableCache,
  versions: ReadonlyMap<string, string>,
  delivered: DeliveredContext | undefined,
  basis: string,
  readBy?: string,
): JudgedWith => ({
  ...besideGiven(sentence, verification, tableCache, versions, delivered),
  ...(verification
    ? {
        file: basis,
        ...(!verification.sheets && rowGivenWith(sentence.element, tableCache)),
        ...(readBy !== undefined && { rows: readBy }),
      }
    : { frame: basis }),
});
