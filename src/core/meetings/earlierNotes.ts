import * as Y from "yjs";
import type { NodeJSON } from "../../shared/blockJson";
import { resolveProposals, targetHash } from "../../shared/proposals";
import { nodeOf } from "../answers/blocks";
import { BLOCK_ID_ATTRIBUTE, CLAIM_CHECK_MARK, GENERATED_MARK, MIND_CONTENT_FIELD } from "../api";
import type { OwnAiTemplateEntry, StoredMeetingFill } from "./ownAiTemplate";
import { type FillVersion, fillFingerprint } from "./refill";
import { type LabelledSentence, labelledSentences } from "./speakerLabels";

/**
 * The notes an earlier press of Write notes put in a meeting's Note (#4319): what writing them
 * again may replace, and nothing else. A Block counts while it is as it landed, whatever its kind:
 * a word typed in it, a formula changed or a comment added makes it the User's. A Check's result
 * on its sentences doesn't.
 */
export type EarlierNotes = (element: Y.XmlElement) => boolean;

const isCheckMark = (type: string) =>
  type === CLAIM_CHECK_MARK || type.startsWith(`${CLAIM_CHECK_MARK}--`);

const sameRun = (a: NodeJSON, b: NodeJSON) =>
  a.type === "text" &&
  b.type === "text" &&
  JSON.stringify(a.marks ?? []) === JSON.stringify(b.marks ?? []) &&
  JSON.stringify(a.attrs ?? {}) === JSON.stringify(b.attrs ?? {});

/** Text runs a mark split, once the mark is gone, are one run again. */
function joined(content: NodeJSON[]): NodeJSON[] {
  const runs: NodeJSON[] = [];
  for (const node of content) {
    const last = runs.at(-1);
    if (last && sameRun(last, node))
      runs[runs.length - 1] = { ...last, text: `${last.text ?? ""}${node.text ?? ""}` };
    else runs.push(node);
  }
  return runs;
}

/** What the Block says: without what a Check marks on it, the runs its marks split, or empty attributes. */
function settled(node: NodeJSON): NodeJSON {
  const attrs = Object.fromEntries(
    Object.entries(node.attrs ?? {}).filter(
      ([key, value]) => key !== CLAIM_CHECK_MARK && value !== null && value !== undefined,
    ),
  );
  const marks = node.marks?.filter((mark) => !isCheckMark(mark.type));
  return {
    type: node.type,
    ...(Object.keys(attrs).length > 0 && { attrs }),
    ...(node.text !== undefined && { text: node.text }),
    ...(marks && marks.length > 0 && { marks }),
    ...(node.content && { content: joined(node.content.map(settled)) }),
  };
}

/** A Block's content as it stands, leaving out what a Check marks on it. */
export function notesFingerprint(element: Y.XmlElement): string {
  return targetHash(
    JSON.stringify(settled(nodeOf(element)), (_key, value: unknown) =>
      typeof value === "object" && value !== null && !Array.isArray(value)
        ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
        : value,
    ),
  );
}

export function findById(parent: Y.XmlFragment | Y.XmlElement, id: string): Y.XmlElement | null {
  for (const child of parent.toArray()) {
    if (!(child instanceof Y.XmlElement)) continue;
    if (child.getAttribute(BLOCK_ID_ATTRIBUTE) === id) return child;
    const nested = findById(child, id);
    if (nested) return nested;
  }
  return null;
}

/** The Blocks a press wrote, by id: those it added and those it wrote over. */
export const idsOf = (entry: OwnAiTemplateEntry) => [
  ...new Set([...entry.addedIds, ...Object.keys(entry.rewrittenBefore ?? {})]),
];

/** The AI's words in a Block, read together: what the User typed among them doesn't count. */
export function aiWordsOf(element: Y.XmlElement): string {
  const words: string[] = [];
  const walk = (node: NodeJSON) => {
    if (node.marks?.some((mark) => mark.type === GENERATED_MARK)) words.push(node.text ?? "");
    for (const child of node.content ?? []) walk(child);
  };
  walk(nodeOf(element));
  return targetHash(words.join("").replace(/\s+/g, " ").trim());
}

/** The AI's words in a Block a press rewrote, before it and as it wrote them. */
export interface RewriteWords {
  before: string;
  wrote: string;
}

function decidedCopy<T>(
  blocks: Y.XmlFragment,
  requests: readonly string[],
  outcome: "accept" | "reject",
  read: (decided: Y.XmlFragment) => T,
): T {
  const copy = new Y.Doc();
  try {
    if (blocks.doc) Y.applyUpdate(copy, Y.encodeStateAsUpdate(blocks.doc));
    const decided = copy.getXmlFragment(MIND_CONTENT_FIELD);
    const own = new Set(requests);
    resolveProposals(decided, (proposal) => own.has(proposal.request), outcome);
    return read(decided);
  } finally {
    copy.destroy();
  }
}

const byId = <T>(ids: readonly string[], blocks: Y.XmlFragment, read: (e: Y.XmlElement) => T) =>
  ids.flatMap((id): [string, T][] => {
    const element = findById(blocks, id);
    return element ? [[id, read(element)]] : [];
  });

/**
 * What a press wrote, by Block id, as it lands: its own changes taken as accepted, on a copy, so
 * what the User types before accepting them is never counted as the AI's. For the Blocks it
 * rewrote, also the AI's words before and after, and the sentences that name a Speaker by label.
 */
export function writtenRecord(
  ids: readonly string[],
  rewritten: readonly string[],
  requests: readonly string[],
  blocks: Y.XmlFragment,
): {
  written: Record<string, string>;
  words: Record<string, RewriteWords>;
  labels: Record<string, LabelledSentence[]>;
} {
  const ownRewrites = rewritten.filter((id) => ids.includes(id));
  const { written, wrote, labels } = decidedCopy(blocks, requests, "accept", (accepted) => ({
    written: Object.fromEntries(byId(ids, accepted, notesFingerprint)),
    wrote: new Map(byId(ownRewrites, accepted, aiWordsOf)),
    labels: byId(ids, accepted, labelledSentences).filter(([, found]) => found.length > 0),
  }));
  const before = decidedCopy(blocks, requests, "reject", (rejected) =>
    byId(ownRewrites, rejected, aiWordsOf),
  );
  const words = before.flatMap(([id, was]): [string, RewriteWords][] => {
    const now = wrote.get(id);
    return now === undefined ? [] : [[id, { before: was, wrote: now }]];
  });
  return { written, words: Object.fromEntries(words), labels: Object.fromEntries(labels) };
}

/**
 * Whether a Block holds the rewrite a press proposed: as written, or with the User's words among
 * the AI's, or edited by them once accepted (#4319). Set aside, the earlier words come back.
 */
export function rewriteLanded(
  element: Y.XmlElement,
  written: string,
  words: RewriteWords | undefined,
  accepted: () => boolean,
): boolean {
  if (notesFingerprint(element) === written) return true;
  if (!words) return false;
  const now = aiWordsOf(element);
  return now !== words.before && (now === words.wrote || accepted());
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
      // Recorded before #4319: no fingerprints.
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
