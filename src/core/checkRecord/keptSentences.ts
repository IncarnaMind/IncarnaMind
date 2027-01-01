/**
 * A sentence the User kept as it is against what its check found (#4956), as the User's own record
 * lists it: by that result, with what it rests on.
 */
import {
  type ClaimCheckShown,
  keepRecordCites,
  type SentenceResult,
} from "../../shared/claimChecks";
import { checkWithParts } from "../../shared/claimParts";
import type { ClaimCheckAttributes } from "../api";

function withoutKeep(check: ClaimCheckAttributes): ClaimCheckAttributes {
  const { kept: _kept, ...found } = check;
  const figures = found.figures?.map(({ kept: _own, ...figure }) => figure);
  if (!found.parts) {
    const remainder = found.remainder && (({ kept: _rest, ...rest }) => rest)(found.remainder);
    return {
      ...found,
      ...(figures && { figures }),
      ...(remainder && { remainder }),
    };
  }
  const read = checkWithParts(
    found,
    found.parts.map(({ kept: _part, ...part }) => ({
      ...part,
      ...(part.figures && {
        figures: part.figures.map(({ result: { kept: _result, ...result }, ...figure }) => ({
          ...figure,
          result,
        })),
      }),
      ...(part.remainder && {
        remainder: (({ kept: _rest, ...remainder }) => remainder)(part.remainder),
      }),
    })),
  );
  return keepRecordCites(read, check.recordCites);
}

/** A mark's check and how it shows; a kept one, when `listKept`, as if it had never been kept. */
export function asRecorded(
  stored: ClaimCheckAttributes,
  read: (check: ClaimCheckAttributes) => ClaimCheckShown,
  listKept = false,
): { check: ClaimCheckAttributes; shown: ClaimCheckShown; kept: boolean } {
  const shown = read(stored);
  if (!listKept || shown.state !== "kept") return { check: stored, shown, kept: false };
  const check = withoutKeep(stored);
  return { check, shown: read(check), kept: true };
}

/** Whether a check found something wrong with a sentence, whatever moved since. */
export const foundAgainst = (check: ClaimCheckAttributes, result: SentenceResult): boolean =>
  result !== "supported" &&
  result !== "ownView" &&
  result !== "worksOut" &&
  (check.state === "contradicted" ||
    (check.state === "unsupported" && check.unsupported?.word !== "own-view"));
