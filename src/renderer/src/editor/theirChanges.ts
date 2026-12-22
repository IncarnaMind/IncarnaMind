import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type * as Y from "yjs";
import { MIND_PROPOSAL_REQUESTS_FIELD, WORD_ATOM_NODE, WORD_CHANGE_ID } from "../../../core/api";
import type { Language } from "../../../core/language";
import { formatDate } from "../../../shared/dates";
import { gap, type MessageKey, type MessageParams } from "../../../shared/i18n";
import { proposalRequestOf, type ResolvedProposal } from "../../../shared/proposals";
import { readWordAtom } from "../../../shared/wordFiles";
import { CJK, clauseAt, type ExcerptPart, excerptOf } from "./changeExcerpt";
import { type PendingProposal, proposalsIn } from "./proposalReview";

/**
 * Someone's change from the Word file: waiting, decided here, or one kept as
 * it is in the file (a field, a picture or a note's mark in it), which only
 * Word can accept or reject.
 */
export interface ChangeItem {
  kind: "change";
  id: string;
  author: string | null;
  date: string | null;
  /** The clause or heading number it is in ("1.2"), when it has one. */
  clause: string | null;
  excerpt: ExcerptPart[];
  state: "waiting" | "accepted" | "rejected" | "kept";
  outOfDate: boolean;
  /** Where it is in the editor; a decided one where it was, an empty range. */
  from: number;
  to: number;
}

export type ReviewItem = ChangeItem;

/** What the Mind keeps of someone's change once it is decided, for its card. */
export interface DecidedChange {
  outcome: "accept" | "reject";
  clause: string | null;
  excerpt: ExcerptPart[];
  /** The paragraph it was in, or the one before it when it took its paragraph with it. */
  blockId: string | null;
  offset: number;
}

// Beside the author and date in the change's record (`MIND_PROPOSAL_REQUESTS_FIELD`), which older versions keep as it is.
const DECIDED_KEY = "decided";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

function readDecided(value: unknown): DecidedChange | null {
  if (!isRecord(value)) return null;
  const { outcome, clause, excerpt, blockId, offset } = value;
  if (outcome !== "accept" && outcome !== "reject") return null;
  if (!Array.isArray(excerpt)) return null;
  const parts = excerpt.filter(
    (part): part is ExcerptPart =>
      isRecord(part) &&
      typeof part.text === "string" &&
      (part.kind === "same" || part.kind === "insert" || part.kind === "delete"),
  );
  return {
    outcome,
    clause: typeof clause === "string" ? clause : null,
    excerpt: parts,
    blockId: typeof blockId === "string" ? blockId : null,
    offset: typeof offset === "number" && Number.isFinite(offset) ? offset : 0,
  };
}

function textblocksById(doc: ProseMirrorNode): Map<string, { pos: number; size: number }> {
  const found = new Map<string, { pos: number; size: number }>();
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    const id = node.attrs.id;
    if (typeof id === "string") found.set(id, { pos, size: node.content.size });
    return false;
  });
  return found;
}

function placeOf(
  doc: ProseMirrorNode,
  blocks: () => Map<string, { pos: number; size: number }>,
  decided: DecidedChange,
): number {
  const block = decided.blockId ? blocks().get(decided.blockId) : undefined;
  if (!block) return doc.content.size;
  return block.pos + 1 + Math.min(decided.offset, block.size);
}

function textblockAt(
  doc: ProseMirrorNode,
  pos: number,
): { id: string | null; start: number } | null {
  const $pos = doc.resolve(Math.min(pos + (doc.nodeAt(pos)?.isBlock ? 1 : 0), doc.content.size));
  if ($pos.parent.isTextblock) return { id: idOf($pos.parent), start: $pos.start() };
  let found: { id: string | null; start: number } | null = null;
  doc.nodesBetween(pos, Math.min(pos + 2, doc.content.size), (node, at) => {
    if (found) return false;
    if (!node.isTextblock) return true;
    found = { id: idOf(node), start: at + 1 };
    return false;
  });
  return found;
}

const idOf = (node: ProseMirrorNode) => (typeof node.attrs.id === "string" ? node.attrs.id : null);

function textblockBefore(doc: ProseMirrorNode, pos: number): { id: string; offset: number } | null {
  let found: { id: string; offset: number } | null = null;
  doc.nodesBetween(0, pos, (node, at) => {
    if (at >= pos) return false;
    if (!node.isTextblock) return true;
    const id = idOf(node);
    if (id && at + node.nodeSize <= pos) found = { id, offset: node.content.size };
    return false;
  });
  return found;
}

function decisionsOf(
  doc: ProseMirrorNode,
  proposals: readonly PendingProposal[],
  outcome: "accept" | "reject",
): Map<string, DecidedChange> {
  const kept = new Map<string, DecidedChange>();
  for (const proposal of proposals) {
    if (!proposal.theirs) continue;
    const { clause, excerpt } = excerptOf(doc, proposal);
    const takesItsBlock =
      proposal.block !== null && (proposal.block === "insert") !== (outcome === "accept");
    // A card whose paragraph goes with the change waits at the end of the paragraph before.
    const block = takesItsBlock ? null : textblockAt(doc, proposal.from);
    const place =
      block?.id != null
        ? { id: block.id, offset: Math.max(0, proposal.from - block.start) }
        : textblockBefore(doc, proposal.from);
    kept.set(proposal.id, {
      outcome,
      clause,
      excerpt,
      blockId: place?.id ?? null,
      offset: place?.offset ?? 0,
    });
  }
  return kept;
}

/**
 * Keeps, in the Mind's record of each of someone's changes just decided,
 * what its card shows (`DECIDED_KEY`), so the reviewing pane lists it as
 * Accepted or Rejected. `before` is the editor's document as it was before
 * the decision. In the caller's Yjs transaction, so Undo takes it back with
 * the decision.
 */
export function keepDecisions(
  ydoc: Y.Doc,
  before: ProseMirrorNode,
  resolved: readonly ResolvedProposal[],
  outcome: "accept" | "reject",
): void {
  const ids = new Set(
    resolved.flatMap((each) => (each.id.startsWith(WORD_CHANGE_ID) ? [each.id] : [])),
  );
  if (ids.size === 0) return;
  const decided = decisionsOf(
    before,
    proposalsIn(before).filter((each) => ids.has(each.id)),
    outcome,
  );
  const requests = ydoc.getMap<unknown>(MIND_PROPOSAL_REQUESTS_FIELD);
  for (const each of resolved) {
    const kept = decided.get(each.id);
    const made = requests.get(each.request);
    if (kept && isRecord(made)) requests.set(each.request, { ...made, [DECIDED_KEY]: kept });
  }
}

function decidedIn(
  ydoc: Y.Doc,
): { id: string; author: string | null; date: string | null; decided: DecidedChange }[] {
  const out: { id: string; author: string | null; date: string | null; decided: DecidedChange }[] =
    [];
  ydoc.getMap<unknown>(MIND_PROPOSAL_REQUESTS_FIELD).forEach((value, id) => {
    if (!id.startsWith(WORD_CHANGE_ID) || !isRecord(value)) return;
    const made = proposalRequestOf(ydoc, id);
    const decided = readDecided(value[DECIDED_KEY]);
    if (made?.source === "word-change" && decided) {
      out.push({ id, author: made.author, date: made.date, decided });
    }
  });
  return out;
}

const readItems = new WeakMap<ProseMirrorNode, { ydoc: Y.Doc | null; items: ReviewItem[] }>();

/**
 * Everything the reviewing pane lists, in the Mind's order: someone's changes
 * from the Word file, waiting, decided here, or kept as they are. A decided
 * change goes where its paragraph is now. A file's comments are the Note's
 * comments, shown beside their words, not cards here (#328).
 */
export function reviewItemsIn(doc: ProseMirrorNode, ydoc: Y.Doc | null): readonly ReviewItem[] {
  const cached = readItems.get(doc);
  if (cached && cached.ydoc === ydoc) return cached.items;
  const items = readReviewItems(doc, ydoc);
  readItems.set(doc, { ydoc, items });
  return items;
}

function readReviewItems(doc: ProseMirrorNode, ydoc: Y.Doc | null): ReviewItem[] {
  const items: ReviewItem[] = [];
  const waiting = new Set<string>();
  for (const proposal of proposalsIn(doc)) {
    if (!proposal.theirs) continue;
    waiting.add(proposal.id);
    const made = ydoc ? proposalRequestOf(ydoc, proposal.request) : null;
    const who = made?.source === "word-change" ? made : null;
    items.push({
      kind: "change",
      id: proposal.id,
      author: who?.author ?? null,
      date: who?.date ?? null,
      ...excerptOf(doc, proposal),
      state: "waiting",
      outOfDate: proposal.outOfDate,
      from: proposal.from,
      to: proposal.to,
    });
  }
  doc.descendants((node, pos) => {
    if (node.type.name !== WORD_ATOM_NODE) return true;
    const atom = readWordAtom(node.attrs);
    const author = atom.info?.author || null;
    const date = atom.info?.date || null;
    const at = { from: pos, to: pos + node.nodeSize };
    const id = atom.source ?? String(pos);
    if (atom.kind === "insertion" || atom.kind === "deletion") {
      items.push({
        kind: "change",
        id: `kept:${id}`,
        author,
        date,
        clause: clauseAt(doc, pos),
        excerpt: [
          { text: atom.label || atom.text, kind: atom.kind === "insertion" ? "insert" : "delete" },
        ],
        state: "kept",
        outOfDate: false,
        ...at,
      });
    }
    return false;
  });
  if (ydoc) {
    let blocks: Map<string, { pos: number; size: number }> | null = null;
    const byId = () => {
      blocks ??= textblocksById(doc);
      return blocks;
    };
    for (const { id, author, date, decided } of decidedIn(ydoc)) {
      // Undone, or a Version from before it restored: it waits again.
      if (waiting.has(id)) continue;
      const at = placeOf(doc, byId, decided);
      items.push({
        kind: "change",
        id,
        author,
        date,
        clause: decided.clause,
        excerpt: decided.excerpt,
        state: decided.outcome === "accept" ? "accepted" : "rejected",
        outOfDate: false,
        from: at,
        to: at,
      });
    }
  }
  return items.sort((a, b) => a.from - b.from);
}

export const waitingChanges = (items: readonly ReviewItem[]): ChangeItem[] =>
  items.filter((item): item is ChangeItem => item.kind === "change" && item.state === "waiting");

/** A person's initials, as their card shows them: "DK" for Dana Kim, "审" for 审核人甲. */
export function initialsOf(name: string | null): string {
  const words = (name ?? "").split(/[\s,]+/).filter(Boolean);
  const first = [...(words[0] ?? "")][0];
  if (!first) return "?";
  const last = words.length > 1 ? [...(words.at(-1) ?? "")][0] : undefined;
  return (CJK.test(first) || !last ? first : first + last).toLocaleUpperCase();
}

type Translate = (key: MessageKey, params?: MessageParams) => string;

/** Who made someone's change and when, as the file says: "Dana Kim, 2 Oct 2026". */
export function madeByLine(
  made: { author: string | null; date: string | null },
  t: Translate,
  language: Language,
): string {
  const author = made.author ?? t("proposal.unknownAuthor");
  const date = made.date ? new Date(made.date) : null;
  if (!date || Number.isNaN(date.getTime())) return author;
  // The day the file names, not the day it falls on here: Word writes its own clock's time.
  return t("proposal.madeBy", { author, date: formatDate(date, language, { timeZone: "UTC" }) });
}

/** People's names as one list: "Dana Kim and Luis Ortega", "Dana Kim 和 Luis Ortega". */
export function namesList(names: readonly string[], language: Language): string {
  const parts = new Intl.ListFormat(language, { type: "conjunction" }).formatToParts(names);
  return parts
    .map((part, index) => {
      if (part.type !== "literal" || language !== "zh-CN") return part.value;
      const literal = part.value.trim();
      const before = parts[index - 1]?.value ?? "";
      const after = parts[index + 1]?.value ?? "";
      return gap(language, before, literal) + literal + gap(language, literal, after);
    })
    .join("");
}
