import * as Y from "yjs";
import { pendingProposals, proposalRequestOf, readProposalAttribute } from "../../shared/proposals";
import { BLOCK_ID_ATTRIBUTE, type Meeting, PROPOSAL_ATTRIBUTE } from "../api";
import type { MindContent } from "../mindContent";
import { type FillVersion, fillFingerprint, type Refill } from "./refill";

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
  /** Before-write fingerprints of Blocks rewritten in place (used when `addedIds` is empty). */
  rewrittenBefore?: Record<string, string>;
  /** Request IDs created by this turn (used to see whether a held change is still pending). */
  requests: string[];
  state: "pending-apply" | "held" | "applied" | "undone";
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

const isPendingInsert = (element: Y.XmlElement): boolean =>
  readProposalAttribute(element.getAttribute(PROPOSAL_ATTRIBUTE))?.kind === "insert";

/** Whether this turn's written Blocks are currently accepted and present in `blocks`. */
function isEntryAcceptedInBlocks(entry: OwnAiTemplateEntry, blocks: Y.XmlFragment): boolean {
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
    return fillFingerprint(element) !== before;
  });
}

function hasPendingRequests(entry: OwnAiTemplateEntry, blocks: Y.XmlFragment): boolean {
  if (entry.requests.length === 0) return false;
  const want = new Set(entry.requests);
  return pendingProposals(blocks).some((ref) => want.has(ref.request));
}

function activeTemplateOf(
  entries: readonly OwnAiTemplateEntry[],
  fallback: string | null,
): string | null {
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const entry = entries[i];
    if (!entry) continue;
    if (entry.state === "applied" || entry.state === "pending-apply") return entry.templateId;
  }
  const first = entries.find((each) => each.state !== "held");
  return first ? first.previousTemplateId : fallback;
}

function collectPendingInsertedIds(
  parent: Y.XmlFragment | Y.XmlElement,
  requests: ReadonlySet<string>,
  out: string[],
): void {
  for (const child of parent.toArray()) {
    if (!(child instanceof Y.XmlElement)) continue;
    const prop = readProposalAttribute(child.getAttribute(PROPOSAL_ATTRIBUTE));
    const id = child.getAttribute(BLOCK_ID_ATTRIBUTE);
    if (prop?.kind === "insert" && requests.has(prop.request) && typeof id === "string" && id) {
      out.push(id);
    }
    collectPendingInsertedIds(child, requests, out);
  }
}

function pendingOutsideAgentProposals(blocks: Y.XmlFragment): {
  requests: string[];
  addedIds: string[];
} {
  const doc = blocks.doc;
  const requests = new Set<string>();
  for (const ref of pendingProposals(blocks)) {
    const made = doc ? proposalRequestOf(doc, ref.request) : null;
    if (!made || made.source === "outside-agent") requests.add(ref.request);
  }
  if (requests.size === 0) return { requests: [], addedIds: [] };
  const addedIds: string[] = [];
  collectPendingInsertedIds(blocks, requests, addedIds);
  return { requests: [...requests], addedIds: [...new Set(addedIds)] };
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
    swept?: true;
  },
): { fill: StoredMeetingFill; templateId?: string | null } | null {
  if (turn.changedCount <= 0 && turn.waitingCount <= 0) return null;
  if (turn.swept && stored?.ownAiTemplates?.some((each) => each.turnId === turn.turnId)) {
    return null;
  }
  const recovered = turn.swept ? pendingOutsideAgentProposals(blocks) : null;
  if (turn.swept && (!recovered || recovered.requests.length === 0)) return null;
  const addedIds = recovered ? recovered.addedIds : turn.addedIds;
  const requests = recovered ? recovered.requests : turn.requests;
  const base: StoredMeetingFill = stored ?? {
    state: "own-ai",
    mode: null,
    local: false,
    problem: null,
    blocks: [],
  };
  const existing = (base.ownAiTemplates ?? []).filter((each) => each.turnId !== turn.turnId);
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
    addedIds.length === 0 && turn.rewrittenBefore && Object.keys(turn.rewrittenBefore).length > 0
      ? { ...turn.rewrittenBefore }
      : undefined;
  const draft: OwnAiTemplateEntry = {
    turnId: turn.turnId,
    previousTemplateId: currentTemplateId,
    templateId: turn.templateId,
    addedIds: [...new Set(addedIds)],
    ...(rewritten && { rewrittenBefore: rewritten }),
    requests: [...new Set(requests)],
    state: "pending-apply",
  };
  const acceptedNow = isEntryAcceptedInBlocks(draft, blocks);
  const state: OwnAiTemplateEntry["state"] =
    turn.changedCount > 0 ? (acceptedNow ? "applied" : "pending-apply") : "held";
  const entry: OwnAiTemplateEntry = { ...draft, state };
  const ownAiTemplates = [...activeHistory, entry];
  const fill: StoredMeetingFill = { ...base, ownAiTemplates };
  if (turn.changedCount > 0) {
    return { fill, templateId: turn.templateId };
  }
  return { fill };
}

/**
 * Reconciles `ownAiTemplates` against the Note's current Yjs `blocks` after any edit, Undo, Redo,
 * Apply, or Discard. Returns updated fill/templateId only when state or templateId changed.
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
    const accepted = isEntryAcceptedInBlocks(entry, blocks);
    if (entry.state === "held") {
      if (hasPendingRequests(entry, blocks)) {
        next.push(entry);
      } else if (accepted) {
        next.push({ ...entry, state: "applied" });
        dirty = true;
      } else {
        // Discarded without ever applying: drop silently.
        dirty = true;
      }
      continue;
    }
    if (entry.state === "pending-apply") {
      if (accepted) {
        next.push({ ...entry, state: "applied" });
        dirty = true;
      } else if (entry.requests.length === 0 || hasPendingRequests(entry, blocks)) {
        next.push(entry);
      } else {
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
      swept?: true;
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
