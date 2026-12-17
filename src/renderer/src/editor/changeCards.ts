/**
 * Groups waiting Proposals into Change Cards (#3655): one card per change (or per set of changes
 * from one request that belong together), with who proposed it and when, one sentence of what it
 * does, and pure vertical margin stacking that avoids overlapping other cards or comments.
 */
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type * as Y from "yjs";
import { type CitationAttributes, PROPOSAL_ATTRIBUTE } from "../../../core/api";
import type { Language } from "../../../core/language";
import type { AppliedChangeRecord } from "../../../shared/appliedChangeRecord";
import { formatDateTime } from "../../../shared/dates";
import type { MessageKey, MessageParams } from "../../../shared/i18n";
import { followsOf, proposalRequestOf, readProposalAttribute } from "../../../shared/proposals";
import { appliedText } from "./appliedEditLine";
import type { PendingProposal } from "./proposalReview";

export type Translate = (key: MessageKey, params?: MessageParams) => string;

export interface ChangeCardGroup {
  /** Primary proposal id (first in document order). */
  id: string;
  /** Every proposal id in this card, in document order. */
  ids: string[];
  request: string;
  proposals: PendingProposal[];
  from: number;
  to: number;
  end: number;
  ranges: PendingProposal["ranges"];
  removed: string;
  added: string;
  block: "insert" | "delete" | null;
  droppedCitations: number;
  citations: Partial<CitationAttributes>[];
  outOfDate: boolean;
  theirs: boolean;
}

export interface ChangeCardMeta {
  author: string;
  when: string | null;
  createdAt: string | null;
  pairingId: string | null;
  reason: string | null;
  canRegenerate: boolean;
}

const EXCERPT_CHARS = 48;

/** Flattens proposal text for a crisp single-sentence card summary. */
export function clipCardText(text: string, max = EXCERPT_CHARS): string {
  const flat = text
    .replace(/\uFFFC/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (flat.length <= max) return flat;
  return `${flat.slice(0, max - 1).trimEnd()}…`;
}

/** Collects `follows` links from ProseMirror node attributes by proposal id. */
function followsMapIn(doc: ProseMirrorNode): Map<string, Set<string>> {
  const links = new Map<string, Set<string>>();
  doc.descendants((node) => {
    const attr = readProposalAttribute(node.attrs[PROPOSAL_ATTRIBUTE]);
    if (!attr) return true;
    const followed = followsOf(node.attrs[PROPOSAL_ATTRIBUTE]);
    if (followed.length === 0) return false;
    let set = links.get(attr.id);
    if (!set) {
      set = new Set();
      links.set(attr.id, set);
    }
    for (const target of followed) set.add(target);
    return false;
  });
  return links;
}

function topBlockIndexOf(doc: ProseMirrorNode, pos: number): number {
  const safe = Math.max(0, Math.min(pos, doc.content.size));
  const $pos = doc.resolve(safe);
  return $pos.depth > 0 ? $pos.index(0) : Math.min($pos.index(0), Math.max(0, doc.childCount - 1));
}

function linkedByFollows(
  aIds: readonly string[],
  bId: string,
  follows: ReadonlyMap<string, ReadonlySet<string>>,
): boolean {
  const bFollows = follows.get(bId);
  for (const aId of aIds) {
    if (bFollows?.has(aId)) return true;
    if (follows.get(aId)?.has(bId)) return true;
  }
  return false;
}

/**
 * Groups waiting Proposals into Change Cards. Proposals from the same request (non-Word, same
 * out-of-date state) belong on one card when linked by `follows`, inside the same top-level Block,
 * or adjacent whole-Block proposals (e.g. a Block replaced by another, or consecutive added Blocks).
 * When `lockedCards` names card id sets kept separate (the card under review and any card already
 * split from a newly arriving neighbor, #4263), proposals outside a locked set never merge into it.
 */
export function groupChangeCards(
  doc: ProseMirrorNode,
  proposals: readonly PendingProposal[],
  lockedCards?: readonly ReadonlySet<string>[],
): ChangeCardGroup[] {
  if (proposals.length === 0) return [];
  const locks = lockedCards?.filter((set) => set.size > 0) ?? [];
  const lockOf = (id: string) => locks.find((set) => set.has(id)) ?? null;
  const follows = followsMapIn(doc);
  const groups: { group: ChangeCardGroup; lastBlock: number }[] = [];

  for (const proposal of proposals) {
    const firstBlock = topBlockIndexOf(doc, proposal.from);
    const lastBlock = topBlockIndexOf(doc, Math.max(proposal.from, proposal.to - 1));
    const prev = groups.at(-1);
    const prevLock =
      locks.length > 0 && prev !== undefined
        ? (prev.group.ids.map(lockOf).find((each) => each !== null) ?? null)
        : null;
    const propLock = locks.length > 0 ? lockOf(proposal.id) : null;
    const lockedBoundary = prevLock !== propLock;
    const canJoin =
      prev !== undefined &&
      !lockedBoundary &&
      !proposal.theirs &&
      !prev.group.theirs &&
      prev.group.request === proposal.request &&
      prev.group.outOfDate === proposal.outOfDate &&
      (linkedByFollows(prev.group.ids, proposal.id, follows) ||
        firstBlock === prev.lastBlock ||
        (prev.group.block !== null && proposal.block !== null && firstBlock <= prev.lastBlock + 1));

    if (canJoin && prev) {
      const target = prev.group;
      target.ids.push(proposal.id);
      target.proposals.push(proposal);
      target.from = Math.min(target.from, proposal.from);
      target.to = Math.max(target.to, proposal.to);
      target.end = Math.max(target.end, (proposal.ranges.at(-1) ?? proposal).to);
      target.ranges = [...target.ranges, ...proposal.ranges];
      if (proposal.removed) {
        target.removed = target.removed
          ? `${target.removed} ${proposal.removed}`
          : proposal.removed;
      }
      if (proposal.added) {
        target.added = target.added ? `${target.added} ${proposal.added}` : proposal.added;
      }
      target.droppedCitations += proposal.droppedCitations;
      target.citations = [...target.citations, ...proposal.citations];
      if (proposal.block === null) target.block = null;
      prev.lastBlock = Math.max(prev.lastBlock, lastBlock);
      continue;
    }

    const lastRange = proposal.ranges.at(-1) ?? proposal;
    groups.push({
      group: {
        id: proposal.id,
        ids: [proposal.id],
        request: proposal.request,
        proposals: [proposal],
        from: (proposal.ranges[0] ?? proposal).from,
        to: proposal.to,
        end: lastRange.to,
        ranges: [...proposal.ranges],
        removed: proposal.removed,
        added: proposal.added,
        block: proposal.block,
        droppedCitations: proposal.droppedCitations,
        citations: [...proposal.citations],
        outOfDate: proposal.outOfDate,
        theirs: proposal.theirs,
      },
      lastBlock,
    });
  }

  return groups.map((entry) => entry.group);
}

/** Whether the card takes out the Note's words or Blocks, replacing them or not. */
export const takesOut = (group: Pick<ChangeCardGroup, "proposals">): boolean =>
  group.proposals.some((each) => each.removed.trim() !== "" || each.block === "delete");

/** True only when the card removes text or blocks and puts nothing in their place. */
export function removesWithoutReplacing(
  group: Pick<ChangeCardGroup, "removed" | "added" | "block">,
): boolean {
  return group.added.trim() === "" && (group.removed.trim() !== "" || group.block === "delete");
}

/** One plain sentence describing what a waiting Change Card does. */
export function describeChangeCard(
  group: Pick<ChangeCardGroup, "removed" | "added" | "block">,
  t: Translate,
): string {
  const removed = clipCardText(group.removed);
  const added = clipCardText(group.added);
  if (removed && added) return t("proposal.card.replace", { removed, added });
  if (added) return t("proposal.card.add", { added });
  if (removed) return t("proposal.card.remove", { removed });
  if (group.block === "insert") return t("proposal.card.addBlock");
  if (group.block === "delete") return t("proposal.card.removeBlock");
  return t("proposal.card.changeBlock");
}

/** One plain sentence describing a persisted applied AI change. */
export function describeAppliedChange(record: AppliedChangeRecord, t: Translate): string {
  const removed = record.removedText ? clipCardText(record.removedText) : "";
  const added = record.addedText ? clipCardText(record.addedText) : "";
  if (removed && added) return t("proposal.card.replace", { removed, added });
  if (added) return t("proposal.card.add", { added });
  if (removed) return t("proposal.card.remove", { removed });
  const totalParagraphs = record.changed + record.added;
  return appliedText(t, {
    paragraphs: Math.max(totalParagraphs, record.tables === 0 ? 1 : 0),
    tables: record.tables,
    ...(record.added > 0 && record.changed === 0 && { added: true as const }),
    ...(record.namedStart && {
      named: { start: record.namedStart, added: record.namedAdded === true },
    }),
  });
}

/** Extracts who proposed a card, when, whether it came from an outside agent, and its reason. */
export function changeCardMeta(
  yDoc: Y.Doc | null,
  group: Pick<ChangeCardGroup, "request" | "theirs">,
  t: Translate,
  language: Language,
): ChangeCardMeta {
  const made = yDoc ? proposalRequestOf(yDoc, group.request) : null;
  if (made?.source === "outside-agent") {
    return {
      author: made.agent,
      when: formatDateTime(made.createdAt, language) || null,
      createdAt: made.createdAt,
      pairingId: made.pairingId,
      reason: null,
      canRegenerate: false,
    };
  }
  if (made?.source === "word-change") {
    return {
      author: made.author ?? t("proposal.unknownAuthor"),
      when: made.date ? formatDateTime(made.date, language) || null : null,
      createdAt: made.date,
      pairingId: null,
      reason: null,
      canRegenerate: false,
    };
  }
  const createdAt = made && "createdAt" in made ? made.createdAt : null;
  const reason = made?.source === "edit-with-ai" ? (made.reason ?? null) : null;
  return {
    author: t("proposal.byAssistant"),
    when: createdAt ? formatDateTime(createdAt, language) || null : null,
    createdAt,
    pairingId: null,
    reason,
    canRegenerate: !group.theirs,
  };
}

export interface VerticalSlot {
  id: string;
  anchorTop: number;
  height: number;
}

export interface OccupiedBand {
  top: number;
  bottom: number;
}

/**
 * Places margin cards top-to-bottom level with their anchored words, pushing lower cards down by
 * `gap` so no card overlaps another card or any occupied comment band in the same margin.
 */
export function stackMarginCards(
  slots: readonly VerticalSlot[],
  occupied: readonly OccupiedBand[] = [],
  gap = 8,
): { id: string; top: number }[] {
  const sortedOccupied = [...occupied].sort((a, b) => a.top - b.top);
  const placed: { id: string; top: number }[] = [];
  let cursor = Number.NEGATIVE_INFINITY;
  for (const slot of slots) {
    let top = Math.max(0, Math.round(slot.anchorTop), cursor);
    let moved = true;
    while (moved) {
      moved = false;
      const bottom = top + slot.height;
      for (const band of sortedOccupied) {
        if (bottom + gap > band.top && top < band.bottom + gap) {
          top = Math.ceil(band.bottom + gap);
          moved = true;
          break;
        }
      }
    }
    placed.push({ id: slot.id, top });
    cursor = top + slot.height + gap;
  }
  return placed;
}

/** Whether the narrow applied-change dock should show (when neither a narrow card nor the foot bar exposes Undo). */
export const shouldShowNarrowApplied = (
  narrowCardOpen: boolean,
  waitingCardCount: number,
  hasAppliedRecord: boolean,
  hasAppliedLine: boolean,
): boolean => !narrowCardOpen && waitingCardCount < 2 && hasAppliedRecord && !hasAppliedLine;
