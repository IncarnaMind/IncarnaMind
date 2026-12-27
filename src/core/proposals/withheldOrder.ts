import * as Y from "yjs";
import { readProposalAttribute } from "../../shared/proposals";
import type { AgentWallContext } from "../agents/namedReadRich";
import { CITATION_NODE, PROPOSAL_ATTRIBUTE, PROPOSAL_DELETE_MARK } from "../api";
import { gateCitation } from "../checkRecord/wallGate";
import type { Selection } from "./write";

const SENTENCE_STOP = /[.!?。！？](?=\s|$)/gu;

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

const countStops = (text: string): number => (text.match(SENTENCE_STOP) ?? []).length;

function stopsAroundElement(element: Y.XmlElement, target: Y.XmlElement): [number, number] {
  let before = "";
  let after = "";
  let passed = false;
  for (const child of element.toArray()) {
    if (child === target) {
      passed = true;
      continue;
    }
    if (child instanceof Y.XmlText) {
      for (const run of child.toDelta() as TextDeltaRun[]) {
        if (typeof run.insert !== "string") continue;
        if (run.attributes && PROPOSAL_DELETE_MARK in run.attributes) continue;
        if (passed) after += run.insert;
        else before += run.insert;
      }
    }
  }
  return [countStops(before), countStops(after)];
}

/**
 * True when an edit deleted, dropped, or moved any kept withheld Citation across sentence stops
 * inside its paragraph. `omitted` names markers whose paragraph was left untouched or intentionally dropped.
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
    const oldBefore = countStops(
      segment.tokens
        .slice(0, oldAt)
        .map((t) => t.text ?? "")
        .join(""),
    );
    const oldAfter = countStops(
      segment.tokens
        .slice(oldAt + 1)
        .map((t) => t.text ?? "")
        .join(""),
    );
    const [newBefore, newAfter] = stopsAroundElement(parent, node);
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
