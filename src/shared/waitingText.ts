import {
  PROPOSAL_ATTRIBUTE,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
  type ProposalRef,
  WORD_CHANGE_ID,
} from "../core/api";
import type { NodeJSON } from "./blockJson";
import { readProposalAttribute, readProposalRef } from "./proposals";

/**
 * Text still waiting to be accepted isn't the User's yet, but read as the change `drawnWith`
 * leaves it: a chart that change adds is drawn from it (#3429), and a check reads a Word file's own
 * tracked changes as if accepted, by `WORD_CHANGE_ID` (#4978).
 */
export function waits(node: NodeJSON, drawnWith: string | null): boolean {
  const mine = (ref: ProposalRef | null) =>
    ref !== null &&
    (drawnWith === WORD_CHANGE_ID ? ref.id.startsWith(WORD_CHANGE_ID) : ref.request === drawnWith);
  const whole = readProposalAttribute(node.attrs?.[PROPOSAL_ATTRIBUTE]);
  if (whole && (whole.kind === "insert" ? !mine(whole) : mine(whole))) return true;
  return (node.marks ?? []).some((mark) =>
    mark.type === PROPOSAL_INSERT_MARK
      ? !mine(readProposalRef(mark.attrs))
      : mark.type === PROPOSAL_DELETE_MARK && mine(readProposalRef(mark.attrs)),
  );
}
