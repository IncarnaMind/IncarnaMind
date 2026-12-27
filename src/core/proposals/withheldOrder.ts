import * as Y from "yjs";
import { hasMarkIn } from "../../shared/markKeys";
import { readProposalAttribute } from "../../shared/proposals";
import { INLINE_NODE, sentenceSpans } from "../../shared/sentences";
import type { AgentWallContext } from "../agents/namedReadRich";
import { CITATION_NODE, PROPOSAL_ATTRIBUTE, PROPOSAL_DELETE_MARK } from "../api";
import { gateCitation } from "../checkRecord/wallGate";
import type { Selection } from "./write";

interface TextDeltaRun {
  insert?: unknown;
  attributes?: Record<string, unknown>;
}

/** Whether the rewrite takes the element out: it, or a Block it is in, is a change that removes it. */
export function takenOut(element: Y.XmlElement): boolean {
  if (element._item?.deleted) return true;
  for (let at: unknown = element; at instanceof Y.XmlElement; at = at.parent) {
    if (readProposalAttribute(at.getAttribute(PROPOSAL_ATTRIBUTE))?.kind === "delete") return true;
  }
  return false;
}

function sentencePosition(text: string, offset: number): [number, number] | null {
  const spans = sentenceSpans(text);
  if (spans.length === 0) return null;
  let index = spans.findIndex((span) => span.from <= offset && offset < span.to);
  if (index < 0) index = spans.findLastIndex((span) => span.from <= offset);
  if (index < 0) index = 0;
  return [index, spans.length - 1 - index];
}

function proposedTextAround(
  element: Y.XmlElement,
  target: Y.XmlElement,
): { text: string; offset: number } | null {
  let text = "";
  let offset = -1;
  for (const child of element.toArray()) {
    if (child === target) {
      offset = text.length;
      text += INLINE_NODE;
      continue;
    }
    if (child instanceof Y.XmlText) {
      for (const run of child.toDelta() as TextDeltaRun[]) {
        if (typeof run.insert !== "string") continue;
        if (hasMarkIn(PROPOSAL_DELETE_MARK, run.attributes)) continue;
        text += run.insert;
      }
      continue;
    }
    if (child instanceof Y.XmlElement && !takenOut(child)) text += INLINE_NODE;
  }
  return offset < 0 ? null : { text, offset };
}

/**
 * True when an edit deleted, dropped, or moved any kept withheld Citation across sentence
 * boundaries inside its paragraph. `omitted` names markers left untouched or intentionally dropped.
 */
export function movedWithheldCitations(
  selection: Selection,
  omitted?: ReadonlySet<string>,
): boolean {
  if (!selection.withheld?.length) return false;
  const withheldMarkers = new Set(selection.withheld.map((each) => each.marker));
  for (let i = 0; i < selection.citedElements.length; i++) {
    const marker = `[${i + 1}]`;
    if (!withheldMarkers.has(marker) || omitted?.has(marker)) continue;
    const node = selection.citedElements[i];
    if (!node || takenOut(node)) return true;
    const parent = node.parent;
    if (!(parent instanceof Y.XmlElement)) return true;
    const segment = selection.segments.find((each) => each.element === parent);
    if (!segment) continue;
    const oldAt = segment.tokens.findIndex((token) => token.shown === marker);
    if (oldAt < 0) continue;
    let oldText = "";
    let oldOffset = -1;
    for (let idx = 0; idx < segment.tokens.length; idx++) {
      const token = segment.tokens[idx];
      if (idx === oldAt) {
        oldOffset = oldText.length;
        oldText += INLINE_NODE;
      } else if (token?.text !== undefined) {
        oldText += token.text;
      } else {
        oldText += INLINE_NODE;
      }
    }
    const oldPos = sentencePosition(oldText, oldOffset);
    const proposed = proposedTextAround(parent, node);
    const newPos = proposed ? sentencePosition(proposed.text, proposed.offset) : null;
    if (!oldPos || !newPos) continue;
    const [oldBefore, oldAfter] = oldPos;
    const [newBefore, newAfter] = newPos;
    if (
      (newBefore > oldBefore && newAfter < oldAfter) ||
      (newBefore < oldBefore && newAfter > oldAfter)
    ) {
      return true;
    }
  }
  return false;
}

/** True when any kept withheld Citation in `selection` (not omitted from `kept`) was removed or moved. */
export function movedKeptWithheld(selection: Selection, kept: readonly string[]): boolean {
  if (!selection.withheld?.length) return false;
  const keptSet = new Set(kept);
  const omitted = new Set(
    selection.withheld.map((each) => each.marker).filter((marker) => !keptSet.has(marker)),
  );
  return movedWithheldCitations(selection, omitted);
}

/** Citation-only withhold reader for `readSelection` when `propose_changes` runs with a wall. */
export function wallCitationFor(
  wall: AgentWallContext | null | undefined,
): ((node: Y.XmlElement) => string | null) | undefined {
  if (!wall) return undefined;
  return (node: Y.XmlElement): string | null => {
    if (node.nodeName !== CITATION_NODE) return null;
    const gated = gateCitation(node.getAttributes(), wall.gate);
    return gated.ownBlocked ? wall.withheldLabel(gated.own.walledFolder ?? "") : null;
  };
}
