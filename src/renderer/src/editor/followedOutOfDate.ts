import { outOfDateTogether } from "../../../shared/proposalChanges";
import type { PendingProposal } from "./proposalReview";

/**
 * Puts out of date, as `outOfDateProposals` does in the core, each Proposal drawn from one out of
 * date (`follows`, #3958), and every Proposal of a change inside one Block with any of them (#4392).
 */
export function outOfDateWithFollowed(
  found: ReadonlyMap<string, PendingProposal>,
  follows: ReadonlyMap<string, readonly string[]>,
  changes: readonly (readonly string[])[],
): void {
  const outOfDate = (id: string) => found.get(id)?.outOfDate === true;
  const mark = (id: string) => {
    const proposal = found.get(id);
    if (proposal) proposal.outOfDate = true;
  };
  for (const [id, made] of follows) if (made.some(outOfDate)) mark(id);
  outOfDateTogether(changes, outOfDate, mark);
}
