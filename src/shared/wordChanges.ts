import { type ProposalAttribute, type ProposalRef, WORD_CHANGE_ID } from "../core/api";

type Change = Pick<ProposalAttribute, "kind"> & { ref: ProposalRef | null };

/**
 * What the changes on some words mean for a check (#4978): it reads a Word file's own tracked
 * changes as if accepted, so what they delete is "removed" and what they insert is read as any
 * words are; a change made in the app is "waiting" for the User, and no check reads its sentence.
 */
export function changeForChecks(changes: readonly Change[]): "waiting" | "removed" | null {
  const made = changes.flatMap(({ kind, ref }) =>
    ref ? [{ kind, fromFile: ref.id.startsWith(WORD_CHANGE_ID) }] : [],
  );
  if (made.some(({ fromFile }) => !fromFile)) return "waiting";
  return made.some(({ kind }) => kind === "delete") ? "removed" : null;
}
