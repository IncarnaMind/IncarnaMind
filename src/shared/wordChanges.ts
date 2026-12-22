import {
  PROPOSAL_ATTRIBUTE,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
  type ProposalAttribute,
  type ProposalRef,
  WORD_CHANGE_ID,
} from "../core/api";
import { markValueOf } from "./markKeys";
import { readProposalAttribute, readProposalRef } from "./proposals";

export type TextChange = Pick<ProposalAttribute, "kind"> & { ref: ProposalRef };

/**
 * What the changes on some words mean for a check (#4978): it reads a Word file's own tracked
 * changes as if accepted, so what they delete is "removed" and what they insert is read as any
 * words are; a change made in the app is "waiting" for the User, and no check reads its sentence.
 */
export function changeForChecks(changes: readonly TextChange[]): "waiting" | "removed" | null {
  if (changes.some(({ ref }) => !ref.id.startsWith(WORD_CHANGE_ID))) return "waiting";
  return changes.some(({ kind }) => kind === "delete") ? "removed" : null;
}

const change = (kind: TextChange["kind"], ref: ProposalRef | null): TextChange[] =>
  ref ? [{ kind, ref }] : [];

/** The changes on a stretch of stored text, by its attributes. */
export const changesOnText = (attributes: Record<string, unknown> | undefined): TextChange[] => [
  ...change("insert", readProposalRef(markValueOf(PROPOSAL_INSERT_MARK, attributes))),
  ...change("delete", readProposalRef(markValueOf(PROPOSAL_DELETE_MARK, attributes))),
];

/** The change on a whole Block or inline node, by its attributes. */
export function changesOnNode(attributes: Record<string, unknown>): TextChange[] {
  const whole = readProposalAttribute(attributes[PROPOSAL_ATTRIBUTE]);
  return whole ? change(whole.kind, whole) : [];
}

/** `changeForChecks` of a node of the window's document. */
export const changeOf = (node: {
  attrs: Record<string, unknown>;
  marks: readonly { type: { name: string }; attrs: Record<string, unknown> }[];
}): ReturnType<typeof changeForChecks> =>
  changeForChecks([
    ...changesOnNode(node.attrs),
    ...node.marks.flatMap(({ type, attrs }) =>
      type.name === PROPOSAL_INSERT_MARK
        ? change("insert", readProposalRef(attrs))
        : type.name === PROPOSAL_DELETE_MARK
          ? change("delete", readProposalRef(attrs))
          : [],
    ),
  ]);
