import { isUserLibraryCheck } from "../../../shared/claimChecks";
import type { CheckRow } from "../../../shared/noteHealth";
import type { ClaimCheckAttributes, ClaimCheckScope, SearchScope } from "../../api";
import type { EvidenceScope } from "../../documents/evidence";
import { readsWithin, type Searched } from "./judgedOutside";

export type ChosenScopeCovered = (chosen: SearchScope) => boolean;

/**
 * Whether every Document in a check mark's chosen Search scope lies within `reach` (#4275).
 * An empty or unresolved chosen scope stays outside reach so marks on deleted or unshared
 * Folders never leak.
 */
export function isChosenScopeWithinReach(
  chosen: SearchScope,
  resolvedIds: readonly string[] | null,
  reach: ReadonlySet<string>,
): boolean {
  if (resolvedIds === null || resolvedIds.length === 0) return false;
  if (chosen.documentIds.some((id) => !reach.has(id))) return false;
  return resolvedIds.every((id) => reach.has(id));
}

/** Whether a check mark's scope lies beyond an outside agent's reach (#4275). */
export function isMarkScopeBeyondReach(
  scope: ClaimCheckScope,
  userLibrary: boolean,
  chosenCovered?: ChosenScopeCovered,
): boolean {
  return (
    scope.widened ||
    userLibrary ||
    (scope.chosen != null && !(chosenCovered?.(scope.chosen) ?? false))
  );
}

/** Picks `theUsers` for a User-made check mark and `theAgents` for one inside `reach` (#4275). */
export function markReaderFor<T>(
  check: ClaimCheckAttributes,
  reach: ReadonlySet<string> | null,
  resolveScope: ((scope: SearchScope, mindId?: string | null) => string[] | null) | undefined,
  mindId: string,
  theUsers: T,
  theAgents: T,
): T {
  const chosenCovered: ChosenScopeCovered | undefined = reach
    ? (c) => isChosenScopeWithinReach(c, resolveScope?.(c, mindId) ?? null, reach)
    : undefined;
  return isMarkScopeBeyondReach(check.scope, isUserLibraryCheck(check), chosenCovered)
    ? theUsers
    : theAgents;
}

/**
 * Admits a Note check's scope for an outside agent with `reach` (#4275).
 * Returns the narrowed Document ids to search, or the `NotAskedReason` to refuse with.
 */
export function admitOutsideCheckDocuments(
  found: { scope: EvidenceScope; marked: { widened: boolean; chosen?: SearchScope } },
  reach: ReadonlySet<string>,
  searched: Searched,
  sent: { widened: ReadonlySet<unknown>; userOwned: ReadonlySet<unknown> },
): { ok: true; documentIds: string[] } | { ok: false; reason: "beyond-reach" | "no-documents" } {
  if (sent.widened.size > 0 || sent.userOwned.size > 0)
    return { ok: false, reason: "beyond-reach" };
  if (found.marked.widened) return { ok: false, reason: "no-documents" };
  const admitted = readsWithin(found.scope, reach, searched, Boolean(found.marked.chosen));
  return admitted === null
    ? { ok: false, reason: "beyond-reach" }
    : { ok: true, documentIds: admitted };
}

/** Told as not checked when the mark's scope lies beyond the agent's reach (#4275). */
export function toldCheckRow(
  item: { scope: ClaimCheckScope; userLibrary?: true; row: CheckRow | null },
  chosenCovered?: ChosenScopeCovered,
): CheckRow | null {
  return isMarkScopeBeyondReach(item.scope, item.userLibrary === true, chosenCovered)
    ? "toCheck"
    : item.row;
}

export interface CountedCheckSummary {
  supported: number;
  needLook: number;
  notChecked: number;
  canBeCited: number;
  ownViews: number;
}

/** Counts a Note's check record rows as an outside agent may be told (#4275). */
export function countNoteCheckRows(
  sentences: readonly { scope: ClaimCheckScope; userLibrary?: true; row: CheckRow | null }[],
  extraNotChecked: number | undefined,
  chosenCovered?: ChosenScopeCovered,
): CountedCheckSummary {
  const counted = (row: CheckRow) =>
    sentences.filter((item) => toldCheckRow(item, chosenCovered) === row).length;
  return {
    supported: counted("supported"),
    needLook: counted("look"),
    notChecked: counted("toCheck") + counted("cantCheck") + (extraNotChecked ?? 0),
    canBeCited: counted("notYetCited"),
    ownViews: counted("ownViews"),
  };
}

/** Whether a sentence overlaps any User-made Library check mark (#2525, #4275). */
export function sentenceHasUserLibraryMark(
  marks: readonly { element: unknown; from: number; to: number; check: ClaimCheckAttributes }[],
  sentence: { element: unknown; from: number; to: number },
): boolean {
  return marks.some(
    (mark) =>
      mark.element === sentence.element &&
      mark.from < sentence.to &&
      mark.to > sentence.from &&
      isUserLibraryCheck(mark.check),
  );
}

/** Builds the check-end counts and needing-a-look list as an outside agent may be told (#4275). */
export function summarizeCheckEnd<
  TItem extends {
    scope: ClaimCheckScope;
    userLibrary?: true;
    row: CheckRow | null;
    text: string;
    result: string;
    verdictWord?: TVerdict;
  },
  TVerdict extends string = NonNullable<TItem["verdictWord"]>,
>(
  sentences: readonly TItem[],
  extraNotChecked: number | undefined,
  chosenCovered: ChosenScopeCovered | undefined,
  firstWords: (text: string) => string,
  claimResultOf: (result: TItem["result"]) => TVerdict,
  lookListed: number,
) {
  const look = sentences.flatMap((item, at) =>
    toldCheckRow(item, chosenCovered) === "look"
      ? [
          {
            n: at + 1,
            words: firstWords(item.text),
            result: item.verdictWord ?? claimResultOf(item.result),
          },
        ]
      : [],
  );
  return {
    counts: countNoteCheckRows(sentences, extraNotChecked, chosenCovered),
    toLook: look.slice(0, lookListed),
    ...(look.length > lookListed && { toLookMore: look.length - lookListed }),
  };
}
