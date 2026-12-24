import type * as Y from "yjs";
import type { Verification } from "../../../shared/verification";
import type { ClaimCheckAttributes, JudgedWith } from "../../api";
import { numbersNow } from "./citedNumbers";
import { clausesNow } from "./namedClauses";
import { sumNowReader } from "./tableTotals";
import { createTableCache, wholeRowOf } from "./verifyTables";

/** What a result was given beside its sentence, as it is now: its totals' rows, the clauses it names and the entries its numbers stand for. */
export function besideNowReader(
  blocks: Y.XmlFragment,
  verification: Verification | null,
): (check: ClaimCheckAttributes, element: Y.XmlElement) => JudgedWith {
  const sumNow = sumNowReader(verification);
  const tableCache = createTableCache();
  return (check, element) => {
    const { judgedWith, text } = check;
    const row = () => wholeRowOf({ element, text }, verification, tableCache);
    return {
      ...sumNow(judgedWith, element),
      ...clausesNow(judgedWith, blocks, text, row),
      ...numbersNow(check, blocks, row),
    };
  };
}
