import * as Y from "yjs";
import type { NodeJSON } from "../../shared/blockJson";
import { resolveProposals } from "../../shared/proposals";
import { wordFingerprint } from "../../shared/wordFiles";
import { createElement, nodeOf } from "../answers/blocks";
import { BLOCK_ID_ATTRIBUTE, MIND_CONTENT_FIELD } from "../api";
import { contentKeyOf } from "./content";
import type { Unit } from "./diffBlocks";
import { linesOf } from "./lines";

const BETWEEN = "redline-between";

const between = (): NodeJSON => ({
  type: "paragraph",
  attrs: { [BLOCK_ID_ATTRIBUTE]: BETWEEN },
  content: [{ type: "text", text: BETWEEN }],
});

/** The units as a Note holds them once all their changes are accepted, or rejected, one list of Blocks each. */
function decided(units: readonly Unit[], outcome: "accept" | "reject"): Y.XmlElement[][] {
  const doc = new Y.Doc();
  const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
  doc.transact(() => {
    blocks.insert(0, units.flatMap((unit) => [between(), ...unit.shown]).map(createElement));
  });
  doc.transact(() => resolveProposals(blocks, () => true, outcome));
  const held: Y.XmlElement[][] = [];
  for (const block of blocks.toArray()) {
    if (!(block instanceof Y.XmlElement)) continue;
    if (block.getAttribute(BLOCK_ID_ATTRIBUTE) === BETWEEN) held.push([]);
    else held.at(-1)?.push(block);
  }
  return held;
}

function notePrints(element: Y.XmlElement, prints: Map<string, string>): void {
  const id = element.getAttribute(BLOCK_ID_ATTRIBUTE);
  if (typeof id === "string") prints.set(id, wordFingerprint(element));
  for (const child of element.toArray()) {
    if (child instanceof Y.XmlElement) notePrints(child, prints);
  }
}

const sameLines = (a: readonly NodeJSON[], b: readonly NodeJSON[]) =>
  JSON.stringify(a.flatMap(linesOf)) === JSON.stringify(b.flatMap(linesOf));

export interface CheckedUnits {
  /** The units, of those given, that don't come back as one of the drafts has them. */
  wrong: Unit[];
  /**
   * What each node with an id reads as with every change accepted (`wordFingerprint`): as draft
   * 2's file has it, so a Word file made of the accepted redline writes none of it again.
   */
  prints: Map<string, string>;
}

/**
 * Accepts, and rejects, all of the units' changes as the Note's own buttons do, and tells which
 * units then differ from draft 2, or from draft 1.
 */
export function checkUnits(units: readonly Unit[]): CheckedUnits {
  const accepted = decided(units, "accept");
  const rejected = decided(units, "reject");
  const prints = new Map<string, string>();
  const reads = (elements: readonly Y.XmlElement[] | undefined, as: readonly NodeJSON[]) =>
    contentKeyOf((elements ?? []).map(nodeOf)) === contentKeyOf(as);
  const wrong = units.filter((unit, at) => {
    const back = unit.wordsOnly
      ? sameLines((rejected[at] ?? []).map(nodeOf), unit.before)
      : reads(rejected[at], unit.before);
    const right = back && reads(accepted[at], unit.after);
    if (right) for (const element of accepted[at] ?? []) notePrints(element, prints);
    return !right;
  });
  return { wrong, prints };
}
