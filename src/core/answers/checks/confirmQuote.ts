import { isFileCheckTarget } from "../../../shared/fileCheckTarget";
import { samePlace, unsureQuotesOf, withPageChecked } from "../../../shared/scanConfirmed";
import type { CitationAttributes, ConfirmCheckQuoteInput } from "../../api";
import { InvalidInputError, isRecord } from "../../errors";
import type { CheckContent } from "./fileChecks";
import { updateCheck } from "./sentences";

function parse(given: unknown): ConfirmCheckQuoteInput {
  if (
    isRecord(given) &&
    typeof given.targetId === "string" &&
    isFileCheckTarget(given.targetId) &&
    typeof given.checkId === "string" &&
    typeof given.matches === "boolean" &&
    isRecord(given.quote)
  ) {
    const { targetId, checkId, matches } = given;
    return { targetId, checkId, matches, quote: given.quote as unknown as CitationAttributes };
  }
  throw new InvalidInputError({ key: "error.check.item" });
}

/** See `CoreApi.confirmCheckQuote`. */
export function confirmCheckQuote(content: Pick<CheckContent, "edit">, given: unknown): boolean {
  const { targetId, checkId, quote, matches } = parse(given);
  let kept = false;
  content.edit(targetId, (blocks) =>
    updateCheck(blocks, checkId, (check) => {
      if (check.state !== "not-checked" || check.reason !== "unsure-word" || !check.given)
        return check;
      if (!unsureQuotesOf(check).some((each) => samePlace(each, quote))) return check;
      kept = true;
      return withPageChecked(check, quote, matches);
    }),
  );
  return kept;
}
