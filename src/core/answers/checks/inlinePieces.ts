/** A Block's inline content as checks read it, with what changes still waiting do to it. */
import * as Y from "yjs";
import type { WaitingProposalRange } from "../../../shared/claimSentences";
import { type InlineTextPiece, nodePiece } from "../../../shared/inlineText";
import { markValueOf } from "../../../shared/markKeys";
import { readProposalAttribute, readProposalRef } from "../../../shared/proposals";
import { INLINE_NODE } from "../../../shared/sentences";
import { changeForChecks } from "../../../shared/wordChanges";
import {
  PROPOSAL_ATTRIBUTE,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
  type ProposalAttribute,
  type ProposalRef,
} from "../../api";
import { layout } from "../../proposals/write";

export interface Run {
  insert: unknown;
  attributes?: Record<string, unknown>;
}

interface Stretch {
  /** Its text, an embedded thing in it as U+FFFC; null for an inline node. */
  text: string | null;
  node: Y.XmlText | Y.XmlElement;
  from: number;
  to: number;
  changes: { kind: ProposalAttribute["kind"]; ref: ProposalRef | null }[];
}

const changesOnText = (attributes: Record<string, unknown> | undefined): Stretch["changes"] => [
  { kind: "insert", ref: readProposalRef(markValueOf(PROPOSAL_INSERT_MARK, attributes)) },
  { kind: "delete", ref: readProposalRef(markValueOf(PROPOSAL_DELETE_MARK, attributes)) },
];

function changeOn(element: Y.XmlElement): Stretch["changes"] {
  const change = readProposalAttribute(element.getAttribute(PROPOSAL_ATTRIBUTE));
  return change ? [{ kind: change.kind, ref: change }] : [];
}

const changesAround = (element: Y.XmlElement): Stretch["changes"] => {
  const found: Stretch["changes"] = [];
  for (let at: unknown = element; at instanceof Y.XmlElement; at = at.parent)
    found.push(...changeOn(at));
  return found;
};

function stretchesOf(element: Y.XmlElement): Stretch[] {
  return layout(element).flatMap(({ node, start, size }): Stretch[] => {
    if (node instanceof Y.XmlElement)
      return [{ text: null, node, from: start, to: start + size, changes: changeOn(node) }];
    let from = start;
    return (node.toDelta() as Run[]).map(({ insert, attributes }) => {
      const text = typeof insert === "string" ? insert : INLINE_NODE;
      const stretch = {
        text,
        node,
        from,
        to: from + text.length,
        changes: changesOnText(attributes),
      };
      from = stretch.to;
      return stretch;
    });
  });
}

/** Whether words or a node are part of the Block's text while the changes made in the app wait. */
export function isInText(on: Y.XmlElement | Record<string, unknown> | undefined): boolean {
  const changes = on instanceof Y.XmlElement ? changeOn(on) : changesOnText(on);
  const change = changeForChecks(changes);
  return change === "waiting"
    ? changes.every(({ kind, ref }) => kind === "delete" || ref === null)
    : change === null;
}

/** Whether a Word file's own tracked change deletes a Block, or what holds it. */
export const isRemoved = (element: Y.XmlElement): boolean =>
  changeForChecks(changesAround(element)) === "removed";

export function inlinePieces(element: Y.XmlElement): InlineTextPiece[] {
  const gone = isRemoved(element);
  const pieces: InlineTextPiece[] = [];
  for (const { text, node, from, to, changes } of stretchesOf(element)) {
    const last = pieces.at(-1);
    if (gone || changeForChecks(changes) === "removed")
      pieces.push({ kind: "removed", text: text ?? INLINE_NODE, from, to });
    else if (node instanceof Y.XmlElement)
      pieces.push(nodePiece(node.nodeName, node.getAttributes(), { from, to }));
    else if (last?.kind === "text" && last.to === from)
      pieces.splice(-1, 1, { ...last, text: last.text + text, to });
    else pieces.push({ kind: "text", text: text ?? "", from, to });
  }
  return pieces;
}

const waitingIn = (changes: Stretch["changes"]): string[] =>
  changes.flatMap((change) =>
    change.ref && changeForChecks([change]) === "waiting" ? [change.ref.id] : [],
  );

/** Where changes made in the app still wait for the User. */
export function waitingProposalRanges(element: Y.XmlElement): WaitingProposalRange[] {
  if (waitingIn(changesAround(element)).length > 0)
    return [{ from: 0, to: Number.POSITIVE_INFINITY }];
  return stretchesOf(element).filter(({ changes }) => waitingIn(changes).length > 0);
}

/** Those of them on `from`..`to` of a Block, or on what holds it, by their ids. */
export const waitingChangesIn = (element: Y.XmlElement, from: number, to: number): string[] => [
  ...new Set([
    ...waitingIn(changesAround(element)),
    ...stretchesOf(element).flatMap((each) =>
      each.from < to && each.to > from ? waitingIn(each.changes) : [],
    ),
  ]),
];
