import type { CheckShare } from "../answers/checks/judgedOutside";
import {
  numberedAsks,
  type OfferedEntry,
  type ReferenceAsked,
} from "../answers/checks/referenceEntries";
import type { ReferenceQuestionsApi } from "../answers/checks/referenceQuestions";
import { fitWhile, type ResultBound } from "./resultBound";

/**
 * The reference-list entries a page that goes out asks about (#4244): whole entries, in order,
 * in what its sentences leave of `within`, so the question never costs a sentence its page; the
 * rest wait for a later page, and none is asked when none fits. `claim` holds them for `task`.
 */
export function referencesBeside(
  claim: ReferenceQuestionsApi["claimReferences"] | undefined,
  share: CheckShare,
  task: string,
  offered: readonly OfferedEntry[] | undefined,
  pageWith: (references: ReferenceAsked[] | undefined) => object,
  within: ResultBound,
): ReferenceAsked[] | undefined {
  if (!offered || offered.length === 0 || !claim) return undefined;
  const asking = (count: number) =>
    count > 0
      ? numberedAsks(offered.slice(0, count)).map(({ b, text }) => ({ b, text }))
      : undefined;
  const { count } = fitWhile(offered.length, (count) => pageWith(asking(count)), within);
  if (count === 0) return undefined;
  const asked = claim(share, task, offered.slice(0, count));
  return asked.length > 0 ? asked : undefined;
}
