import type * as Y from "yjs";
import type { Verification } from "../../../shared/verification";
import type { ClaimCheckAttributes, JudgedWith } from "../../api";
import { clausesNow } from "./namedClauses";
import { sumNowReader } from "./tableTotals";
import { createTableCache, wholeRowOf } from "./verifyTables";

/** What a result was given beside its sentence, as it is now: its totals' rows and the clauses it names. */
export function besideNowReader(
  blocks: Y.XmlFragment,
  verification: Verification | null,
): (check: ClaimCheckAttributes, element: Y.XmlElement) => JudgedWith {
  const sumNow = sumNowReader(verification);
  const tableCache = createTableCache();
  return ({ judgedWith, text }, element) => ({
    ...sumNow(judgedWith, element),
    ...clausesNow(judgedWith, blocks, text, () =>
      wholeRowOf({ element, text }, verification, tableCache),
    ),
  });
}
