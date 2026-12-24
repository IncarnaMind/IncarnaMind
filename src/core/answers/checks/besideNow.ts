import type * as Y from "yjs";
import type { Verification } from "../../../shared/verification";
import type { ClaimCheckAttributes, JudgedWith } from "../../api";
import { questionNow } from "./formLines";
import { clausesNow } from "./namedClauses";
import { createTableCache, wholeRowOf } from "./verifyTables";
import { sumNowReader } from "./workNow";

/**
 * What a result was given beside its sentence, as it is now: its totals' rows, the clauses it names
 * and the question it answers.
 */
export function besideNowReader(
  blocks: Y.XmlFragment,
  verification: Verification | null,
): (check: ClaimCheckAttributes, place: { element: Y.XmlElement; from: number }) => JudgedWith {
  const sumNow = sumNowReader(blocks, verification);
  const tableCache = createTableCache();
  return ({ judgedWith, text }, { element, from }) => ({
    ...questionNow(judgedWith, { element, from, text }),
    ...sumNow(judgedWith, { element, text }),
    ...clausesNow(judgedWith, blocks, text, () =>
      wholeRowOf({ element, text }, verification, tableCache),
    ),
  });
}
