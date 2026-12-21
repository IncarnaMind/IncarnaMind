import type { ClaimCheckAttributes } from "../../api";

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
  | "reachableDocuments"
  | "judgedWith"
>;

export function checkingMark({
  id,
  request,
  action,
  providerId,
  modelId,
  agent,
  text,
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
