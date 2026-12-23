import { type AskedWords, askedWith, sameWords } from "../../../shared/raisedWords";
import type { ClaimCheckAttributes } from "../../api";
import type { SelectedSentence } from "./sentences";

type CheckingInput = Pick<
  ClaimCheckAttributes,
  | "id"
  | "request"
  | "action"
  | "providerId"
  | "modelId"
  | "text"
  | "scope"
  | "checkedAt"
  | "agent"
  | "outside"
  | "judgedWith"
  | "sums"
> & {
  /** `text` as the check is asked it, where it has raised or lowered digits (`askedIn`). */
  raised: string | undefined;
};

export function checkingMark({
  id,
  request,
  action,
  providerId,
  modelId,
  agent,
  text,
  raised,
  scope,
  checkedAt,
  ...extra
}: CheckingInput): ClaimCheckAttributes {
  return {
    id,
    request,
    action,
    state: "checking",
    reason: null,
    detail: null,
    providerId,
    modelId,
    ...(agent !== undefined && { agent }),
    text,
    ...(raised !== undefined && { raised }),
    evidence: null,
    says: null,
    unsupported: null,
    calculation: null,
    citedCaseUnchecked: false,
    citedCaseFound: false,
    scope,
    versions: [],
    excluded: [],
    checkedAt,
    ...extra,
  };
}

type Sentence = Pick<SelectedSentence, "text" | "projection">;

/** What a new mark on the sentence keeps of its words. */
export const askedIn = ({ text, projection }: Sentence) => askedWith(text, projection?.said);

/** Whether a result was asked about the sentence's words as they are now; false for no result. */
export const askedOf = (check: AskedWords | undefined, sentence: Sentence): boolean =>
  check !== undefined && sameWords(check, askedIn(sentence));
