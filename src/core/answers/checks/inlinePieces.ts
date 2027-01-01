/** A Block's inline content as checks read it, with what changes still waiting do to it. */
import * as Y from "yjs";
import type { WaitingProposalRange } from "../../../shared/claimSentences";
import { type InlineTextPiece, nodePiece } from "../../../shared/inlineText";
import { INLINE_NODE } from "../../../shared/sentences";
import {
  changeForChecks,
  changesOnNode,
  changesOnText,
  type TextChange,
} from "../../../shared/wordChanges";
import { PROPOSAL_ATTRIBUTE } from "../../api";
import { layout } from "../../proposals/write";
import { readRaised, verticalIn } from "../../raisedDigits";

export interface Run {
  insert: unknown;
  attributes?: Record<string, unknown>;
}

interface Stretch {
  /** Its text, an embedded thing in it as U+FFFC; null for an inline node. */
  text: string | null;
  said?: string;
  node: Y.XmlText | Y.XmlElement;
  from: number;
  to: number;
  changes: TextChange[];
}

const changeOn = (element: Y.XmlElement): TextChange[] =>
  changesOnNode({ [PROPOSAL_ATTRIBUTE]: element.getAttribute(PROPOSAL_ATTRIBUTE) });

const changesAround = (element: Y.XmlElement): TextChange[] => {
  const found: TextChange[] = [];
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
        said: readRaised(text, verticalIn(attributes)),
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
  return change === "waiting" ? changes.every(({ kind }) => kind === "delete") : change === null;
}

/** Whether a Word file's own tracked change deletes a Block, or what holds it. */
export const isRemoved = (element: Y.XmlElement): boolean =>
  changeForChecks(changesAround(element)) === "removed";

export function inlinePieces(
  element: Y.XmlElement,
  options: { documentChipWords?: boolean } = {},
): InlineTextPiece[] {
  const gone = isRemoved(element);
  const pieces: InlineTextPiece[] = [];
  for (const { text, said, node, from, to, changes } of stretchesOf(element)) {
    const last = pieces.at(-1);
    if (gone || changeForChecks(changes) === "removed")
      pieces.push({ kind: "removed", text: text ?? INLINE_NODE, from, to });
    else if (node instanceof Y.XmlElement)
      pieces.push(nodePiece(node.nodeName, node.getAttributes(), { from, to }, options));
    else if (last?.kind === "text" && last.to === from)
      pieces.splice(-1, 1, {
        ...last,
        text: last.text + text,
        said: (last.said ?? last.text) + (said ?? text),
        to,
      });
    else pieces.push({ kind: "text", text: text ?? "", ...(said && { said }), from, to });
  }
  return pieces;
}

const waitingIn = (changes: TextChange[]): string[] =>
  changes.flatMap((change) => (changeForChecks([change]) === "waiting" ? [change.ref.id] : []));

/** Bitmask of ancestor change states (`waiting` app Proposal and `removed` Word deletion). */
export const ancestorChangeState = (element: Y.XmlElement): number => {
  const around = changesAround(element);
  return (waitingIn(around).length > 0 ? 1 : 0) | (changeForChecks(around) === "removed" ? 2 : 0);
};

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
