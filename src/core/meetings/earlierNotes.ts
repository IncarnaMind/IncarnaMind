import * as Y from "yjs";
import type { NodeJSON } from "../../shared/blockJson";
import { targetHash } from "../../shared/proposals";
import { nodeOf } from "../answers/blocks";
import {
  BLOCK_ID_ATTRIBUTE,
  CLAIM_CHECK_MARK,
  PROPOSAL_ATTRIBUTE,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
} from "../api";
import type { OwnAiTemplateEntry, StoredMeetingFill } from "./ownAiTemplate";
import { type FillVersion, fillFingerprint } from "./refill";

/**
 * The notes an earlier press of Write notes put in a meeting's Note (#4319): what writing them
 * again may replace, and nothing else. A Block counts while it is as it landed, whatever its kind:
 * a word typed in it, a formula changed or a comment added makes it the User's. A Check's result
 * on its sentences doesn't.
 */
export type EarlierNotes = (element: Y.XmlElement) => boolean;

const isCheckMark = (type: string) =>
  type === CLAIM_CHECK_MARK || type.startsWith(`${CLAIM_CHECK_MARK}--`);

function withoutChecks(node: NodeJSON): NodeJSON {
  const { [CLAIM_CHECK_MARK]: _check, ...attrs } = node.attrs ?? {};
  const marks = node.marks?.filter((mark) => !isCheckMark(mark.type));
  return {
    type: node.type,
    ...(node.attrs && { attrs }),
    ...(node.text !== undefined && { text: node.text }),
    ...(marks && marks.length > 0 && { marks }),
    ...(node.content && { content: node.content.map(withoutChecks) }),
  };
}

/** A Block's content as it stands, leaving out what a Check marks on it. */
export function notesFingerprint(element: Y.XmlElement): string {
  return targetHash(
    JSON.stringify(withoutChecks(nodeOf(element)), (_key, value: unknown) =>
      typeof value === "object" && value !== null && !Array.isArray(value)
        ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
        : value,
    ),
  );
}

function findById(parent: Y.XmlFragment | Y.XmlElement, id: string): Y.XmlElement | null {
  for (const child of parent.toArray()) {
    if (!(child instanceof Y.XmlElement)) continue;
    if (child.getAttribute(BLOCK_ID_ATTRIBUTE) === id) return child;
    const nested = findById(child, id);
    if (nested) return nested;
  }
  return null;
}

/** The Blocks a press wrote, by id: those it added and those it wrote over. */
const idsOf = (entry: OwnAiTemplateEntry) => [
  ...new Set([...entry.addedIds, ...Object.keys(entry.rewrittenBefore ?? {})]),
];

const isProposalMark = (type: string) =>
  [PROPOSAL_INSERT_MARK, PROPOSAL_DELETE_MARK].some(
    (mark) => type === mark || type.startsWith(`${mark}--`),
  );

/** Whether part of it is still a change waiting to be accepted. */
const waits = (node: NodeJSON): boolean =>
  node.attrs?.[PROPOSAL_ATTRIBUTE] != null ||
  (node.marks?.some((mark) => isProposalMark(mark.type)) ?? false) ||
  (node.content?.some(waits) ?? false);

/**
 * What a press wrote as it landed, to tell later whether it is still as it was; null while part
 * of it still waits, as it does between the first of its changes accepted and the last.
 */
export function landedFingerprints(
  entry: OwnAiTemplateEntry,
  blocks: Y.XmlFragment,
): Record<string, string> | null {
  const landed: [string, string][] = [];
  for (const id of idsOf(entry)) {
    const element = findById(blocks, id);
    if (!element) continue;
    if (waits(nodeOf(element))) return null;
    landed.push([id, notesFingerprint(element)]);
  }
  return Object.fromEntries(landed);
}

/**
 * The earlier notes of a meeting, from what its stored fill records: every press of Write notes on
 * the User's own AI that is in the Note now, and notes the built-in model wrote before. A press
 * recorded before #4319 kept no fingerprints: its Blocks count while every word in them is the AI's.
 */
export function earlierNotes(
  stored: StoredMeetingFill | null,
  wholeAiText: (element: Y.XmlElement) => boolean,
): EarlierNotes {
  const checks = new Map<string, (element: Y.XmlElement) => boolean>();
  const fills = [stored, stored?.refill?.previous].filter(
    (fill): fill is FillVersion => fill?.fingerprints !== undefined,
  );
  for (const fill of fills) {
    for (const id of fill.blocks) {
      const landed = fill.fingerprints?.[id];
      if (landed) checks.set(id, (element) => fillFingerprint(element) === landed);
    }
  }
  for (const entry of stored?.ownAiTemplates ?? []) {
    if (entry.state !== "applied") continue;
    for (const id of idsOf(entry)) {
      // Recorded before #4319 (undefined), or still landing (null).
      const landed = entry.written?.[id];
      checks.set(
        id,
        entry.written === undefined
          ? wholeAiText
          : landed === undefined
            ? () => false
            : (element) => notesFingerprint(element) === landed,
      );
    }
  }
  // A list item counts as the list it is in when the press recorded the list.
  return (element) => {
    for (let at: Y.XmlElement | Y.XmlFragment | null = element; at instanceof Y.XmlElement; ) {
      const id = at.getAttribute(BLOCK_ID_ATTRIBUTE);
      const check = typeof id === "string" ? checks.get(id) : undefined;
      if (check) return check(at);
      at = at.parent instanceof Y.XmlElement ? at.parent : null;
    }
    return false;
  };
}
