import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import {
  PROPOSAL_ATTRIBUTE,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
  type ProposalAttribute,
} from "../../../core/api";
import { readProposalAttribute, readProposalRef } from "../../../shared/proposals";
import { changeForChecks } from "../../../shared/wordChanges";

const KINDS: Partial<Record<string, ProposalAttribute["kind"]>> = {
  [PROPOSAL_INSERT_MARK]: "insert",
  [PROPOSAL_DELETE_MARK]: "delete",
};

/** What the changes on a node of the document mean for a check, as the core reads them (#4978). */
export function changeOf(node: ProseMirrorNode): ReturnType<typeof changeForChecks> {
  const whole = readProposalAttribute(node.attrs[PROPOSAL_ATTRIBUTE]);
  const changes = node.marks.flatMap(({ type, attrs }) => {
    const kind = KINDS[type.name];
    return kind ? [{ kind, ref: readProposalRef(attrs) }] : [];
  });
  return changeForChecks(whole ? [...changes, { kind: whole.kind, ref: whole }] : changes);
}
