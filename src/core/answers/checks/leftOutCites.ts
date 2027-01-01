/**
 * An outside agent's result that cites the item being checked, a copy of it or an earlier draft
 * the User checked: those words are what is being checked, so nothing said on them stands (#5070).
 */
import type {
  Citation,
  ClaimCheckFailure,
  ClaimCheckResult,
  EvidenceExclusion,
  LeftOutDocument,
} from "../../api";
import type { JudgedSentence, JudgedVerdict } from "./judgedOutside";

/** What leaves a Document out for what it is; "own-workings" is the User's own word on it, told apart. */
const NO_SOURCE: ReadonlySet<EvidenceExclusion> = new Set([
  "checked-document",
  "same-text",
  "shared-text",
  "own-note",
  "own-file",
]);

/** What a check's Tools never give out and its results never rest on, of all its scope leaves out. */
export const noSourceOf = (
  excluded: ReadonlyMap<string, EvidenceExclusion>,
): ReadonlyMap<string, EvidenceExclusion> =>
  new Map([...excluded].filter(([, reason]) => NO_SOURCE.has(reason)));

const RESTS_ON_QUOTES: ReadonlySet<JudgedVerdict> = new Set([
  "supported",
  "contradicted",
  "overstated",
  "partly-supported",
]);

const runCitesOf = ({ worked }: JudgedSentence): readonly Citation[] =>
  worked?.ok ? worked.backing.evidence : [];

/**
 * The Documents left out that a verdict resting on quotes cites, whatever else it cites: its
 * explanation was given for all of them, so it never stands on the rest alone.
 */
export function leftOutCites(
  judged: JudgedSentence,
  leftOut: ReadonlyMap<string, EvidenceExclusion>,
): LeftOutDocument[] {
  if (leftOut.size === 0 || !RESTS_ON_QUOTES.has(judged.verdict)) return [];
  const { unsureQuotes = [], noTextQuotes = [] } = judged.cantCheckCites ?? {};
  const cited = [
    ...judged.evidence,
    ...(judged.otherwise ?? []),
    ...(judged.replaced ?? []),
    ...(judged.dropped ?? []),
    ...unsureQuotes,
    ...noTextQuotes,
    ...runCitesOf(judged),
  ];
  return [
    ...new Map(
      cited.flatMap(({ documentId, documentName }): [string, LeftOutDocument][] => {
        const reason = leftOut.get(documentId);
        return reason ? [[documentId, { documentId, documentName, reason }]] : [];
      }),
    ).values(),
  ];
}

/** A result that says nothing was found is as good without a run over what is left out. */
export const withoutLeftOutRun = (
  judged: JudgedSentence,
  leftOut: ReadonlyMap<string, EvidenceExclusion>,
): JudgedSentence =>
  !RESTS_ON_QUOTES.has(judged.verdict) &&
  runCitesOf(judged).some(({ documentId }) => leftOut.has(documentId))
    ? { ...judged, worked: undefined }
    : judged;

/** Why a sentence whose results were refused ends Not checked, and the left-out Documents it cited. */
export interface EndedUnkept {
  readonly reason: Extract<
    ClaimCheckFailure,
    "evidence-unkept" | "cites-itself" | "number-not-worked-out"
  >;
  readonly cited: readonly LeftOutDocument[];
}

export const endedUnkeptFor = (cited: readonly LeftOutDocument[]): EndedUnkept => ({
  reason: cited.length === 0 ? "evidence-unkept" : "cites-itself",
  cited,
});

/** How a sentence ends whose quote gives another amount, however often it was called supported (#5125). */
export const OTHER_AMOUNT = {
  kind: "unkept",
  cite: { document: "", pageFrom: null, pageTo: null },
  reason: "number-not-worked-out",
  why: { reason: "number-not-worked-out", cited: [] },
} as const;

/** Its card names what the User may take for a source; the item itself needs no naming there. */
const NAMED: ReadonlySet<EvidenceExclusion> = new Set(["same-text", "shared-text", "own-file"]);

export const endedUnkeptResult = ({ reason, cited }: EndedUnkept): ClaimCheckResult => ({
  verdict: "not-checked",
  reason,
  detail: null,
  versions: [],
  excluded: cited.filter((each) => NAMED.has(each.reason)),
});
