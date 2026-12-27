import { restsOn } from "../../../shared/claimChecks";
import { isLibraryCitation } from "../../../shared/libraryFacts";
import { replyTurnIdOf } from "../../agents/askedChecks";
import type {
  ClaimCheckAttributes,
  ClaimCheckScope,
  JudgedWith,
  RecordAiUseInput,
} from "../../api";
import { retainedVersionProblem } from "../../documents/retention";
import type { CheckVerdictEntry } from "../../ownAiUsage";
import { checkingMark } from "./checkingMark";
import { sumsDigest } from "./standingDigest";
import type { KeptSums } from "./tableTotals";

export interface OutsidePendingMarkInput {
  id: string;
  request: string;
  agent: string;
  modelId?: string | null;
  text: string;
  raised: string | undefined;
  scope: ClaimCheckScope;
  checkedAt: string;
  judgedWith?: JudgedWith;
  /** What the rows above its totals add to (#2994). */
  sums?: KeptSums;
}

/** Builds a pending outside-agent `ClaimCheckAttributes` mark carrying program name and optional model (#4303). */
export function outsidePendingMark(input: OutsidePendingMarkInput): ClaimCheckAttributes {
  const cleanModel = input.modelId?.trim() || null;
  const { sums } = input;
  const judgedWith = sums
    ? {
        ...input.judgedWith,
        ...(sums.read !== undefined && { sum: sumsDigest(sums.read) }),
        ...(sums.work && { work: JSON.stringify(sums.work) }),
      }
    : input.judgedWith;
  return checkingMark({
    id: input.id,
    request: input.request,
    action: "check-against-documents",
    providerId: null,
    modelId: cleanModel,
    agent: input.agent,
    text: input.text,
    raised: input.raised,
    scope: input.scope,
    checkedAt: input.checkedAt,
    outside: true,
    ...(judgedWith && { judgedWith }),
    ...(sums && sums.sums.length > 0 && { sums: sums.sums }),
  });
}

/** Records `ai_use` rows for sentence checks landed by the User's own AI (#4303). */
export function recordOutsideCheckUse<
  T extends {
    ok: boolean;
    value?: { request?: string; verdicts?: readonly CheckVerdictEntry[] };
  },
>(
  result: T,
  mindId: string,
  agent: string,
  reportedModel: string | null | undefined,
  record: (inputs: RecordAiUseInput[]) => void,
  log?: { warn(event: string, data: Readonly<Record<string, string | null>>): void },
): T {
  const verdicts = result.ok && replyTurnIdOf(mindId) === null ? result.value?.verdicts : undefined;
  if (!verdicts?.length) return result;
  const modelId = reportedModel?.trim().slice(0, 200) || null;
  const checkRequest = result.value?.request ?? null;
  const inputs: RecordAiUseInput[] = verdicts
    .filter(({ verdict }) => verdict !== "nothing_to_check")
    .map(({ verdict }) => ({
      mindId,
      kind: verdict === "not_checked" ? "sentence-asked" : "sentence-checked",
      providerId: null,
      modelId,
      agent,
      checkRequest,
      characters: 0,
      blockIds: [],
    }));
  if (inputs.length > 0) {
    try {
      record(inputs);
    } catch (error) {
      log?.warn("checks.outsideAiUse.failed", {
        mindId,
        request: checkRequest,
        error: error instanceof Error ? error.name : "unknown",
      });
    }
  }
  return result;
}

const isPositiveUnit = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 1;

/** Checks a newly built mark's raw evidence before writing it; null when retention accepts every cite. */
export function rawEvidenceProblem(check: ClaimCheckAttributes): {
  cite: { document: string; pageFrom: number | null; pageTo: number | null };
  reason: string;
} | null {
  for (const evidence of restsOn(check)) {
    if (!evidence.documentId || !evidence.contentHash || isLibraryCitation(evidence)) continue;
    const problem = retainedVersionProblem({
      documentId: evidence.documentId,
      contentHash: evidence.contentHash,
      pageFrom: evidence.pageFrom,
      pageTo: evidence.pageTo,
      location: evidence.location,
    });
    if (problem) {
      const from = evidence.pageFrom;
      const to = evidence.pageTo;
      const reason =
        isPositiveUnit(from) && isPositiveUnit(to) && from > to
          ? "reversed-units"
          : (from === null) !== (to === null)
            ? "incomplete-units"
            : from !== null && to !== null && (!isPositiveUnit(from) || !isPositiveUnit(to))
              ? "invalid-units"
              : problem;
      return {
        cite: {
          document: evidence.documentName || evidence.documentId,
          pageFrom: evidence.pageFrom,
          pageTo: evidence.pageTo,
        },
        reason,
      };
    }
  }
  return null;
}

/** First non-library citation on a mark, for naming which cite failed retention (#3961). */
export function firstCiteOf(check: ClaimCheckAttributes): {
  document: string;
  pageFrom: number | null;
  pageTo: number | null;
} {
  for (const evidence of restsOn(check)) {
    if (!evidence.documentId || !evidence.contentHash || isLibraryCitation(evidence)) continue;
    return {
      document: evidence.documentName || evidence.documentId,
      pageFrom: evidence.pageFrom,
      pageTo: evidence.pageTo,
    };
  }
  return { document: "", pageFrom: null, pageTo: null };
}
