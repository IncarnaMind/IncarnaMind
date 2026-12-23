import * as Y from "yjs";
import { decisionsOn, pendingProposals, readProposalAttribute } from "../../shared/proposals";
import { BLOCK_ID_ATTRIBUTE, type Meeting, PROPOSAL_ATTRIBUTE } from "../api";
import type { MindContent } from "../mindContent";
import {
  type EarlierNotes,
  earlierNotes,
  idsOf,
  type RewriteWords,
  rewriteLanded,
  writtenRecord,
} from "./earlierNotes";
import { type FillVersion, fillFingerprint, type Refill } from "./refill";
import type { LabelledSentence } from "./speakerLabels";

/**
 * One landed or held own-AI `meeting-notes` turn tracked against the meeting Note's Blocks so
 * `writeupTemplateId` stays in sync with landing, Undo, Redo, Apply, and Discard in core (#4270).
 */
export interface OwnAiTemplateEntry {
  turnId: string;
  previousTemplateId: string | null;
  templateId: string | null;
  /** Newly added Block IDs from this turn. */
  addedIds: string[];
  /** Before-write fingerprints of Blocks rewritten in place. */
  rewrittenBefore?: Record<string, string>;
  /** Request IDs created by this turn (used to see whether a held change is still pending). */
  requests: string[];
  state: "pending-apply" | "held" | "applied" | "undone";
  /** What it wrote as it landed, by Block id (`writtenRecord`); absent before #4319. */
  written?: Record<string, string>;
  /** The AI's words in the Blocks it rewrote, before and after (`writtenRecord`). */
  words?: Record<string, RewriteWords>;
  /** The sentences it wrote that name a Speaker by label, by Block id (#5036). */
  labels?: Record<string, LabelledSentence[]>;
}

export type StoredMeetingFill = FillVersion & {
  unwritten?: true;
  refill?: Refill;
  ownAiTemplates?: OwnAiTemplateEntry[];
};

function findBlockById(parent: Y.XmlFragment | Y.XmlElement, id: string): Y.XmlElement | null {
  for (const child of parent.toArray()) {
    if (!(child instanceof Y.XmlElement)) continue;
    if (child.getAttribute(BLOCK_ID_ATTRIBUTE) === id) return child;
    const nested = findBlockById(child, id);
    if (nested) return nested;
  }
  return null;
}

/** Whether `element` waits in the Note as part of an inserted Block, a list item's paragraph included. */
const isPendingInsert = (element: Y.XmlElement): boolean => {
  for (let node: unknown = element; node instanceof Y.XmlElement; node = node.parent) {
    if (readProposalAttribute(node.getAttribute(PROPOSAL_ATTRIBUTE))?.kind === "insert")
      return true;
  }
  return false;
};

/**
 * Whether this turn's written Blocks are currently accepted and present in `blocks`. A rewrite
 * `landing` holds what the AI wrote: one rejected and then typed in is no longer as it was, and
 * still never applied (#4319).
 */
function isEntryAcceptedInBlocks(
  entry: OwnAiTemplateEntry,
  blocks: Y.XmlFragment,
  landing = false,
): boolean {
  if (entry.addedIds.length > 0) {
    return entry.addedIds.some((id) => {
      const element = findBlockById(blocks, id);
      return element !== null && !isPendingInsert(element);
    });
  }
  const rewritten = entry.rewrittenBefore;
  if (!rewritten) return false;
  return Object.entries(rewritten).some(([id, before]) => {
    const element = findBlockById(blocks, id);
    if (!element || isPendingInsert(element)) return false;
    const wrote = landing ? entry.written?.[id] : undefined;
    if (wrote === undefined) return fillFingerprint(element) !== before;
    const own = new Set(entry.requests);
    if (pendingProposals(element).some((ref) => own.has(ref.request))) return false;
    const accepted = () =>
      entry.requests.some((request) => blocks.doc && decisionsOn(blocks.doc, request).accepted > 0);
    return rewriteLanded(element, wrote, entry.words?.[id], accepted);
  });
}

function hasPendingRequests(entry: OwnAiTemplateEntry, blocks: Y.XmlFragment): boolean {
  if (entry.requests.length === 0) return false;
  const want = new Set(entry.requests);
  return pendingProposals(blocks).some((ref) => want.has(ref.request));
}

/** The template of the notes the Note shows: changes still waiting in it don't count (#4319). */
function activeTemplateOf(
  entries: readonly OwnAiTemplateEntry[],
  fallback: string | null,
): string | null {
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const entry = entries[i];
    if (entry?.state === "applied") return entry.templateId;
  }
  const first = entries.find((each) => each.state === "undone");
  return first ? first.previousTemplateId : fallback;
}

/**
 * Records a finished own-AI `meeting-notes` turn that either landed changes (`changedCount > 0`)
 * or left held changes waiting (`waitingCount > 0`). Returns the updated fill and template id.
 */
export function recordOwnAiTemplateTurn(
  stored: StoredMeetingFill | null,
  currentTemplateId: string | null,
  blocks: Y.XmlFragment,
  turn: {
    turnId: string;
    templateId: string | null;
    changedCount: number;
    waitingCount: number;
    addedIds: readonly string[];
    rewrittenBefore?: Readonly<Record<string, string>>;
    requests: readonly string[];
    proposed?: readonly string[];
  },
): { fill: StoredMeetingFill; templateId?: string | null } | null {
  if (turn.changedCount <= 0 && turn.waitingCount <= 0) return null;
  const { addedIds, requests } = turn;
  const base: StoredMeetingFill = stored ?? {
    state: "own-ai",
    mode: null,
    local: false,
    problem: null,
    blocks: [],
  };
  const entries = base.ownAiTemplates ?? [];
  // A change Accepted while its turn still ran moved the control already: the turn's template
  // replaced the one from before it, not the one it set itself.
  const same = entries.find((each) => each.turnId === turn.turnId);
  const previousTemplateId = same ? same.previousTemplateId : currentTemplateId;
  const existing = entries.filter((each) => each.turnId !== turn.turnId);
  // Drop only the redo tail after the latest active entry (keeping earlier superseded entries).
  let activeHistory = existing;
  if (turn.changedCount > 0) {
    let lastActive = -1;
    for (let i = existing.length - 1; i >= 0; i -= 1) {
      const item = existing[i];
      if (item && item.state !== "undone") {
        lastActive = i;
        break;
      }
    }
    activeHistory = existing.slice(0, lastActive + 1);
  }
  const rewritten =
    turn.rewrittenBefore && Object.keys(turn.rewrittenBefore).length > 0
      ? { ...turn.rewrittenBefore }
      : undefined;
  const draft: OwnAiTemplateEntry = {
    turnId: turn.turnId,
    previousTemplateId,
    templateId: turn.templateId,
    addedIds: [...new Set(addedIds)],
    ...(rewritten && { rewrittenBefore: rewritten }),
    requests: [...new Set(requests)],
    state: "pending-apply",
  };
  // Taken as each proposal is written, so nothing the User does while the AI still runs counts.
  const proposed = new Set(turn.proposed ?? []);
  const kept = <T>(record: Record<string, T> | undefined) =>
    Object.entries(record ?? {}).filter(([id]) => !proposed.has(id));
  const known = kept(same?.written);
  const fresh = idsOf(draft).filter((id) => !known.some(([was]) => was === id));
  const record = writtenRecord(fresh, Object.keys(rewritten ?? {}), draft.requests, blocks);
  draft.written = { ...Object.fromEntries(known), ...record.written };
  const words = { ...Object.fromEntries(kept(same?.words)), ...record.words };
  if (Object.keys(words).length > 0) draft.words = words;
  const labels = { ...Object.fromEntries(kept(same?.labels)), ...record.labels };
  if (Object.keys(labels).length > 0) draft.labels = labels;
  const acceptedNow = isEntryAcceptedInBlocks(draft, blocks, true);
  const state: OwnAiTemplateEntry["state"] =
    turn.changedCount > 0 ? (acceptedNow ? "applied" : "pending-apply") : "held";
  const entry: OwnAiTemplateEntry = { ...draft, state };
  const ownAiTemplates = [...activeHistory, entry];
  const fill: StoredMeetingFill = { ...base, ownAiTemplates };
  const desired = activeTemplateOf(ownAiTemplates, currentTemplateId);
  return desired !== currentTemplateId ? { fill, templateId: desired } : { fill };
}

/**
 * Reconciles `ownAiTemplates` against the Note's current Yjs `blocks` after any edit, Undo, Redo,
 * Apply, or Discard. Returns updated fill/templateId only when state or templateId changed. A press
 * whose changes are gone is kept as undone, never dropped: the window's Accept sets the changes
 * aside before it writes them accepted, and they come back (#4319).
 */
export function syncOwnAiTemplateWithBlocks(
  stored: StoredMeetingFill | null,
  currentTemplateId: string | null,
  blocks: Y.XmlFragment,
): { fill: StoredMeetingFill; templateId?: string | null } | null {
  const entries = stored?.ownAiTemplates;
  if (!stored || !entries || entries.length === 0) return null;
  let dirty = false;
  const next: OwnAiTemplateEntry[] = [];
  for (const entry of entries) {
    const accepted = isEntryAcceptedInBlocks(entry, blocks, entry.state !== "applied");
    if (entry.state === "held") {
      if (hasPendingRequests(entry, blocks)) {
        next.push(entry);
      } else {
        next.push({ ...entry, state: accepted ? "applied" : "undone" });
        dirty = true;
      }
      continue;
    }
    if (entry.state === "pending-apply") {
      // A rewrite of several Blocks moves the control once the last of its changes is decided.
      if (hasPendingRequests(entry, blocks) || (!accepted && entry.requests.length === 0)) {
        next.push(entry);
      } else {
        next.push({ ...entry, state: accepted ? "applied" : "undone" });
        dirty = true;
      }
      continue;
    }
    if (entry.state === "applied" && !accepted) {
      next.push({ ...entry, state: "undone" });
      dirty = true;
      continue;
    }
    if (entry.state === "undone" && accepted) {
      next.push({ ...entry, state: "applied" });
      dirty = true;
      continue;
    }
    next.push(entry);
  }
  const desired = activeTemplateOf(next, currentTemplateId);
  const templateChanged = desired !== currentTemplateId;
  if (!dirty && !templateChanged) return null;
  const { ownAiTemplates: _old, ...rest } = stored;
  const fill: StoredMeetingFill = next.length > 0 ? { ...rest, ownAiTemplates: next } : rest;
  return templateChanged ? { fill, templateId: desired } : { fill };
}

/** Tracks own-AI `meeting-notes` landing, Undo, Redo, Apply, and Discard in core (#4270). */
export function createOwnAiTemplateTracker(
  content: Pick<MindContent, "read">,
  meetings: {
    list?(): Meeting[];
    storedFill(meetingId: string): StoredMeetingFill | null;
    setFill(meetingId: string, fill: StoredMeetingFill | null, templateId?: string | null): Meeting;
  },
  isClosed: () => boolean,
) {
  const stoppedMeetingOf = (mindId: string): Meeting | null => {
    const meeting = meetings.list?.().find((each) => each.mindId === mindId) ?? null;
    return meeting && meeting.kind === "meeting" && meeting.status === "stopped" ? meeting : null;
  };
  return {
    recordOwnAiTurn(turn: {
      mindId: string;
      turnId: string;
      templateId: string | null;
      changedCount: number;
      waitingCount: number;
      addedIds: readonly string[];
      rewrittenBefore?: Readonly<Record<string, string>>;
      requests: readonly string[];
      proposed?: readonly string[];
    }): void {
      const meeting = stoppedMeetingOf(turn.mindId);
      if (!meeting) return;
      const stored = meetings.storedFill(meeting.id);
      const next = content.read(turn.mindId, (blocks) =>
        recordOwnAiTemplateTurn(stored, meeting.writeupTemplateId ?? null, blocks, turn),
      );
      if (!next) return;
      if (next.templateId !== undefined) meetings.setFill(meeting.id, next.fill, next.templateId);
      else meetings.setFill(meeting.id, next.fill);
    },

    /** What writing this meeting's notes again may replace (#4319); null for a Note of no stopped meeting. */
    earlierNotes(
      mindId: string,
      wholeAiText: (element: Y.XmlElement) => boolean,
    ): EarlierNotes | null {
      const meeting = stoppedMeetingOf(mindId);
      return meeting ? earlierNotes(meetings.storedFill(meeting.id), wholeAiText) : null;
    },

    syncOwnAiTemplate(mindId: string): void {
      if (isClosed()) return;
      const meeting = stoppedMeetingOf(mindId);
      if (!meeting) return;
      const stored = meetings.storedFill(meeting.id);
      if (!stored?.ownAiTemplates || stored.ownAiTemplates.length === 0) return;
      const next = content.read(mindId, (blocks) =>
        syncOwnAiTemplateWithBlocks(stored, meeting.writeupTemplateId ?? null, blocks),
      );
      if (!next) return;
      if (next.templateId !== undefined) meetings.setFill(meeting.id, next.fill, next.templateId);
      else meetings.setFill(meeting.id, next.fill);
    },
  };
}
