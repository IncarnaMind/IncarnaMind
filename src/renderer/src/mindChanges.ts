/**
 * The Minds an Answer in the assistant changed or made (#202), as its card
 * shows them (`MindChangesCard`): one row for each Mind, with how many of its
 * changes still wait there. Review and Open bring the Mind up at its first
 * change; Accept all and Reject all act on every row at once, with Undo on
 * the Answer's line and ⌘Z. Rejecting a Mind the Answer made deletes it,
 * which closes its tab, unless something else is in it now; Undo brings it
 * back beside the Mind in focus.
 *
 * The card reads and changes each Mind through a copy of its document in this
 * window (./mindCopies), the editor's or not: its counts follow every change
 * made anywhere, and what Accept all or Reject all did is undone there. Only
 * the last few of those steps keep their copies, and can be undone.
 */
import { type EditorState, Selection, TextSelection } from "@tiptap/pm/state";
import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import * as Y from "yjs";
import {
  BLOCK_ID_ATTRIBUTE,
  MIND_CONTENT_FIELD,
  MIND_PROPOSAL_REQUESTS_FIELD,
  MIND_REVISIONS_FIELD,
  type ProposalRef,
} from "../../core/api";
import { originMaps } from "../../shared/blockOrigins";
import { holdsOnlyItsTitle } from "../../shared/madeMind";
import {
  aiUseOfAccepted,
  decideProposals,
  decisionsOn,
  pendingProposals,
} from "../../shared/proposals";
import { nameOlderCitations } from "../../shared/signOffs";
import { type ArrivingInMind, arrivingNow } from "./arrivingChanges";
import type { ChangedMind } from "./changedMinds";
import { readMindHandle } from "./commands/handles";
import { core } from "./core";
import { originOf } from "./editor/blockOrigins";
import { appliedIn, type PendingProposal, pendingIn } from "./editor/proposalReview";
import { blockAt } from "./editor/writingPlace";
import { openMindCopy } from "./mindCopies";
import { useAppStore } from "./store";
import { answerUndoPlace, type Undoable, useUndo } from "./undo";

/** A copy of a Mind's document, shared by everything in the window that reads it through here. */
interface Held {
  users: number;
  doc: Y.Doc | null;
  /** Resolves once the copy has arrived; null when it couldn't be opened. */
  ready: Promise<Y.Doc | null>;
  listeners: Set<() => void>;
  close(): void;
}

const held = new Map<string, Held>();

function hold(mindId: string): Held {
  const found = held.get(mindId);
  if (found) {
    found.users += 1;
    return found;
  }
  let arrived: (doc: Y.Doc | null) => void = () => undefined;
  const entry: Held = {
    users: 1,
    doc: null,
    ready: new Promise((resolve) => {
      arrived = resolve;
    }),
    listeners: new Set(),
    close: () => undefined,
  };
  const changed = () => {
    for (const listener of entry.listeners) listener();
  };
  entry.close = openMindCopy(
    mindId,
    ({ doc }) => {
      entry.doc = doc;
      doc?.on("update", changed);
      arrived(doc);
      changed();
    },
    (error) => {
      useAppStore.getState().reportError(error);
      arrived(null);
    },
  );
  held.set(mindId, entry);
  return entry;
}

function release(mindId: string): void {
  const entry = held.get(mindId);
  if (!entry) return;
  entry.users -= 1;
  if (entry.users > 0) return;
  held.delete(mindId);
  entry.close();
}

const belongsTo = (requests: readonly string[]) => (proposal: ProposalRef) =>
  requests.includes(proposal.request);

/** Changes in a Mind: those of `requests`, or, for null, every change waiting there. */
interface WaitingIn {
  mindId: string;
  requests: readonly string[] | null;
  /** Leave out the changes this window is applying at once, which its copy holds only on the way in (#1325). */
  besidesApplied?: true;
  /** What this window still has on its way in the Mind: the only changes it leaves out. */
  arriving?: ArrivingInMind;
}

/**
 * How many of a row's changes wait in its Mind, counted as the Mind's bar and its change card
 * count them (what Accept and Reject act on), or every change from anyone; null until its copy
 * has arrived. `applying`: how many of the row's changes this window is applying at once.
 */
function waiting(
  row: WaitingIn,
): { count: number; ids: readonly string[]; applying: number; accepted: number } | null {
  const doc = held.get(row.mindId)?.doc;
  if (!doc) return null;
  const belongs = row.requests ? belongsTo(row.requests) : () => true;
  const own = pendingProposals(doc.getXmlFragment(MIND_CONTENT_FIELD)).filter(belongs);
  const applying = new Set(
    own.filter((each) => arrivingNow(doc, each.request, row.arriving)).map((each) => each.id),
  );
  const pending = row.besidesApplied ? own.filter((each) => !applying.has(each.id)) : own;
  const accepted =
    row.requests && row.requests.length > 0
      ? row.requests.reduce((sum, req) => sum + decisionsOn(doc, req).accepted, 0)
      : 0;
  return {
    count: pending.length,
    ids: pending.map((each) => each.id),
    applying: applying.size,
    accepted,
  };
}

/** How many of a row's changes wait in its Mind, and which: a count, "gone" for a Mind deleted, null until its copy arrives. */
export type Waiting = number | "gone" | null;

export interface WaitingRow {
  count: Waiting;
  /** How many of the row's changes this window is applying at once, which its copy holds only while they come in. */
  applying: number;
  /** How many of the row's proposals the User accepted in that Mind. */
  accepted: number;
  /** The changes still waiting there, so a card can tell its copy has taken the ones an apply took. */
  pending: readonly string[];
}

/**
 * How many of each row's changes wait in its Mind, as they change. Holds a
 * copy of each Mind still there while the card is shown.
 */
export function useWaitingChanges(rows: readonly WaitingIn[]): WaitingRow[] {
  const minds = useAppStore((state) => state.minds);
  const live = useMemo(
    () => rows.filter((row) => minds.some((mind) => mind.id === row.mindId)),
    [rows, minds],
  );
  // The Minds held, by id, one a line: the copies change only when they do.
  const key = live.map((row) => row.mindId).join("\n");
  useEffect(() => {
    const ids = key === "" ? [] : key.split("\n");
    for (const id of ids) hold(id);
    return () => {
      for (const id of ids) release(id);
    };
  }, [key]);
  const subscribe = useCallback(
    (listener: () => void) => {
      const entries = (key === "" ? [] : key.split("\n")).flatMap((id) => held.get(id) ?? []);
      for (const entry of entries) entry.listeners.add(listener);
      return () => {
        for (const entry of entries) entry.listeners.delete(listener);
      };
    },
    [key],
  );
  const snapshot = useSyncExternalStore(subscribe, () =>
    rows
      .map((row) => {
        if (!live.includes(row)) return "gone|||";
        const counted = waiting(row);
        return counted
          ? `${counted.count}|${counted.applying}|${counted.accepted}|${counted.ids.join(" ")}`
          : "|||";
      })
      .join(";"),
  );
  return snapshot.split(";").map((each) => {
    const [count = "", applying = "", accepted = "", ids = ""] = each.split("|");
    return {
      count: count === "gone" ? "gone" : count === "" ? null : Number(count),
      applying: Number(applying) || 0,
      accepted: Number(accepted) || 0,
      pending: ids === "" ? [] : ids.split(" "),
    };
  });
}

/** How many changes wait in a Mind, from anyone, as they change. */
export function useWaitingIn(mindId: string | null): Waiting {
  const rows = useMemo(() => (mindId ? [{ mindId, requests: null }] : []), [mindId]);
  return useWaitingChanges(rows)[0]?.count ?? null;
}

export function useWaitingBesidesApplied(
  mindId: string | null,
  arriving?: ArrivingInMind,
): Waiting {
  const rows = useMemo(
    () => (mindId ? [{ mindId, requests: null, besidesApplied: true as const, arriving }] : []),
    [mindId, arriving],
  );
  return useWaitingChanges(rows)[0]?.count ?? null;
}

/** Brings a Mind up beside the focused one, where it is open, else in a new tab. */
const openBeside = (mindId: string) =>
  useAppStore.getState().changeLayout({
    type: "open",
    item: { kind: "mind", mindId },
    where: { in: "place" },
  });

/** Frames to wait for a Mind just opened to show its changes. */
const REVEAL_FRAMES = 60;

const insideBlock = (state: EditorState, pos: number): number =>
  TextSelection.near(state.doc.resolve(Math.min(pos + 1, state.doc.content.size)), 1).from;

const topOfDoc = (state: EditorState): number => Selection.atStart(state.doc).from;

/** Generation counter so opening a new card cancels any in-flight retry chain from an earlier one. */
let revealToken = 0;

/**
 * Puts the cursor in the change `pick` takes from those a Mind open in the editor shows, once it
 * shows them: those waiting, and those this window applies at once, drawn as applied until their
 * Answer ends. Not from the Mind's copy, which holds both alike (#1358).
 */
function revealChange(
  mindId: string,
  pick: (
    pending: readonly PendingProposal[],
    applying: readonly PendingProposal[],
  ) => PendingProposal | undefined,
  frames = REVEAL_FRAMES,
  otherwise?: (state: EditorState) => number | null,
  fallbackTop = false,
  token = ++revealToken,
): void {
  if (token !== revealToken) return;
  const read = readMindHandle.current;
  if (read && read.mindId === mindId && !read.editor.isDestroyed) {
    const first = pick(pendingIn(read.editor.state), appliedIn(read.editor.state));
    const at = first
      ? first.block
        ? insideBlock(read.editor.state, first.from)
        : first.from
      : (otherwise?.(read.editor.state) ?? null);
    if (at !== null) {
      read.revealEditor?.();
      read.editor
        .chain()
        .focus()
        .setTextSelection(Math.min(at, read.editor.state.doc.content.size))
        .scrollIntoView()
        .run();
      return;
    }
    if (fallbackTop && frames === 0) {
      read.revealEditor?.();
      read.editor
        .chain()
        .focus()
        .setTextSelection(topOfDoc(read.editor.state))
        .scrollIntoView()
        .run();
      return;
    }
  }
  if (frames > 0) {
    requestAnimationFrame(() =>
      revealChange(mindId, pick, frames - 1, otherwise, fallbackTop, token),
    );
  }
}

/** Where the first top-level Block the Answer `answerId` wrote starts; null when it wrote none here. */
function firstWrittenAt(state: EditorState, answerId: string): number | null {
  let at: number | null = null;
  state.doc.forEach((node, offset) => {
    if (at !== null) return;
    const anchor = originOf(state, node.attrs[BLOCK_ID_ATTRIBUTE])?.from.anchor;
    if (anchor?.kind === "message" && anchor.messageId === answerId) at = offset + 1;
  });
  return at;
}

/**
 * Review and Open: the Mind, at the Answer's first change that waits, else at its first applying,
 * else, once its changes have applied, at the first Block it wrote there: its reply comes before
 * its check ends, and so does Open (#2830).
 */
export function showChanges(row: ChangedMind, answerId?: string): void {
  useAppStore.getState().openMind(row.mindId);
  const own = belongsTo(row.requests);
  revealChange(
    row.mindId,
    (pending, applying) => pending.find(own) ?? applying.find(own),
    REVEAL_FRAMES,
    answerId === undefined ? undefined : (state) => firstWrittenAt(state, answerId),
  );
}

/** Review beside the Note's count of what waits: the Mind, at the change of this Answer that waits, else at the first of any. */
export function showNoteWaiting(row: ChangedMind): void {
  useAppStore.getState().openMind(row.mindId);
  revealChange(row.mindId, (pending) => pending.find(belongsTo(row.requests)) ?? pending[0]);
}

/** Review, where changes waiting kept the assistant from changing a Mind: the Mind, at its first change. */
export function showWaitingChanges(mindId: string): void {
  useAppStore.getState().openMind(mindId);
  revealChange(mindId, (pending) => pending[0]);
}

/**
 * Opens a Note from a conversation reply's card and scrolls to the first place THIS reply changed:
 * a matching waiting/applying Proposal for `requests` first (never another turn's), else the first
 * surviving Block in `blockIds`, else the Note's top (never leaving the old cursor). `defer` waits
 * one frame so an upward conversation panel finishes folding before scrolling.
 */
export function showNoteChange(
  mindId: string,
  {
    requests = [],
    blockIds = [],
    defer = false,
  }: {
    requests?: readonly string[];
    blockIds?: readonly string[];
    defer?: boolean;
  } = {},
): void {
  const alreadyOpen = readMindHandle.current?.mindId === mindId;
  useAppStore.getState().openMind(mindId);
  const own = requests.length > 0 ? belongsTo(requests) : null;
  const pick = own
    ? (pending: readonly PendingProposal[], applying: readonly PendingProposal[]) =>
        pending.find(own) ?? applying.find(own)
    : () => undefined;
  const hasTargets = requests.length > 0 || blockIds.length > 0;
  const otherwise = (state: EditorState): number | null => {
    for (const id of blockIds) {
      const found = blockAt(state.doc, id);
      if (found) return insideBlock(state, found.pos);
    }
    return hasTargets ? null : topOfDoc(state);
  };
  const token = ++revealToken;
  const run = () => {
    // An already-open Note has its document mounted now: if its Blocks are gone (after Undo), jump
    // to the Note's top at once instead of spinning through 60 frames.
    revealChange(mindId, pick, alreadyOpen ? 0 : REVEAL_FRAMES, otherwise, true, token);
  };
  if (defer) requestAnimationFrame(run);
  else run();
}

/** One Mind's part of Accept all or Reject all: how many changes it took, and how to take it back and do it again. */
interface Done {
  count: number;
  undo(): Promise<void>;
  redo(): Promise<void>;
  /** It can't be undone any more: what it kept for that goes. */
  forget(): void;
}

/**
 * Reject all in a Mind the Answer made: its changes go, and so does the Mind,
 * closing its tab, once nothing else is in it (the User may have written in
 * it, or accepted some). Undo brings it back beside the focused one.
 */
async function rejectMade(row: ChangedMind): Promise<Done | null> {
  const rejected = await resolveRow(row, "reject");
  const doc = held.get(row.mindId)?.doc;
  const title = useAppStore.getState().minds.find((mind) => mind.id === row.mindId)?.title ?? "";
  if (!rejected || !doc || !holdsOnlyItsTitle(doc.getXmlFragment(MIND_CONTENT_FIELD), title)) {
    return rejected;
  }
  await core.deleteMind(row.mindId);
  return {
    count: rejected.count,
    undo: async () => {
      await core.restore([{ kind: "mind", id: row.mindId }], { reopen: true });
      await rejected.undo();
      await openBeside(row.mindId);
    },
    redo: async () => {
      await rejected.redo();
      await core.deleteMind(row.mindId);
    },
    forget: rejected.forget,
  };
}

/** Accepts or rejects a row's changes in its Mind's copy, which stays held so the step can be undone. */
async function resolveRow(row: ChangedMind, outcome: "accept" | "reject"): Promise<Done | null> {
  const entry = hold(row.mindId);
  const doc = await entry.ready;
  const picked = belongsTo(row.requests);
  const blocks = doc?.getXmlFragment(MIND_CONTENT_FIELD);
  if (!doc || !blocks || !pendingProposals(blocks).some(picked)) {
    release(row.mindId);
    return null;
  }
  // A Checkpoint of the Mind before an AI change goes in (#113).
  if (outcome === "accept") {
    try {
      await core.saveCheckpoint(row.mindId, "accept");
    } catch (error) {
      release(row.mindId);
      throw error;
    }
  }
  const origin = { mindChanges: row.mindId };
  // The requests' map too, which keeps what the User decided (`decideProposals`), the origins a
  // reject gives back (`restoreOrigins`) and the revisions it forgets (#1903).
  const steps = new Y.UndoManager(
    [
      blocks,
      doc.getMap(MIND_PROPOSAL_REQUESTS_FIELD),
      doc.getMap(MIND_REVISIONS_FIELD),
      ...originMaps(doc),
    ],
    { trackedOrigins: new Set([origin]) },
  );
  let resolved: ReturnType<typeof decideProposals> = [];
  nameOlderCitations(blocks);
  doc.transact(() => {
    resolved = decideProposals(blocks, picked, outcome);
  }, origin);
  if (outcome === "accept") {
    const entries = aiUseOfAccepted(doc, row.mindId, resolved, new Date().toISOString());
    if (entries.length > 0) core.recordAiUse(entries).catch(useAppStore.getState().reportError);
  }
  return {
    count: resolved.length,
    undo: async () => {
      steps.undo();
    },
    redo: async () => {
      steps.redo();
    },
    forget: () => {
      steps.destroy();
      release(row.mindId);
    },
  };
}

/** How many Accept all and Reject all steps keep their Minds' copies, to be undone: an older one leaves the Undo stack. */
const KEPT_STEPS = 5;

const kept: { change: Undoable; done: readonly Done[] }[] = [];

/** Keeps what a step needs to be undone, and lets go of the oldest step's beyond `KEPT_STEPS`. */
function keep(change: Undoable, done: readonly Done[]): void {
  kept.push({ change, done });
  for (const oldest of kept.splice(0, Math.max(0, kept.length - KEPT_STEPS))) {
    useUndo.getState().withdraw(oldest.change);
    for (const step of oldest.done) step.forget();
  }
}

/**
 * Accept all or Reject all on an Answer's card: every row's changes, in its
 * Mind; a Mind the Answer made goes, once rejected. One step of Undo takes
 * back all of it, on the Answer's line and with ⌘Z.
 */
export async function resolveAllChanges(
  answerId: string,
  rows: readonly ChangedMind[],
  outcome: "accept" | "reject",
): Promise<void> {
  const minds = useAppStore.getState().minds;
  const done: Done[] = [];
  try {
    for (const row of rows) {
      if (!minds.some((mind) => mind.id === row.mindId)) continue;
      const step =
        outcome === "reject" && row.created
          ? await rejectMade(row)
          : await resolveRow(row, outcome);
      if (step) done.push(step);
    }
  } catch (error) {
    useAppStore.getState().reportError(error);
  }
  if (done.length === 0) return;
  const count = done.reduce((sum, step) => sum + step.count, 0);
  const change: Undoable = {
    said: (t) =>
      outcome === "accept"
        ? count === 1
          ? t("proposal.accepted.one")
          : t("proposal.accepted", { count })
        : count === 1
          ? t("proposal.rejected.one")
          : t("proposal.rejected", { count }),
    shownAt: answerUndoPlace(answerId),
    undo: async () => {
      for (const step of [...done].reverse()) await step.undo();
    },
    redo: async () => {
      for (const step of done) await step.redo();
    },
  };
  useUndo.getState().push(change);
  keep(change, done);
}
