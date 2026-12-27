/**
 * The changes that wait in a Note, as a reply's card counts them, and opening
 * the Note at one. A count is read through a copy of the Note's document in
 * this window (./mindCopies), the editor's or not, so it follows every change
 * made anywhere.
 */
import { type EditorState, Selection, TextSelection } from "@tiptap/pm/state";
import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import type * as Y from "yjs";
import { MIND_CONTENT_FIELD, type ProposalRef } from "../../core/api";
import { decisionsOn, pendingProposals } from "../../shared/proposals";
import { readMindHandle } from "./commands/handles";
import { appliedIn, type PendingProposal, pendingIn } from "./editor/proposalReview";
import { blockAt } from "./editor/writingPlace";
import { openMindCopy } from "./mindCopies";
import { useAppStore } from "./store";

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
  requests.length === 0 || requests.includes(proposal.request);

/** Changes in a Note: those of `requests`. */
interface WaitingIn {
  mindId: string;
  requests: readonly string[];
}

/**
 * How many of a row's changes wait in its Note, counted as the Note's bar and its change card
 * count them (what Accept and Reject act on); null until its copy has arrived.
 */
function waiting(row: WaitingIn): { count: number; accepted: number } | null {
  const doc = held.get(row.mindId)?.doc;
  if (!doc) return null;
  return {
    count: pendingProposals(doc.getXmlFragment(MIND_CONTENT_FIELD)).filter(belongsTo(row.requests))
      .length,
    accepted: row.requests.reduce((sum, request) => sum + decisionsOn(doc, request).accepted, 0),
  };
}

/** How many of a row's changes wait in its Mind: a count, "gone" for a Mind deleted, null until its copy arrives. */
export type Waiting = number | "gone" | null;

export interface WaitingRow {
  count: Waiting;
  /** How many of the row's proposals the User accepted in that Mind. */
  accepted: number;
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
        if (!live.includes(row)) return "gone|";
        const counted = waiting(row);
        return counted ? `${counted.count}|${counted.accepted}` : "|";
      })
      .join(";"),
  );
  return snapshot.split(";").map((each) => {
    const [count = "", accepted = ""] = each.split("|");
    return {
      count: count === "gone" ? "gone" : count === "" ? null : Number(count),
      accepted: Number(accepted) || 0,
    };
  });
}

/** Frames to wait for a Mind just opened to show its changes. */
const REVEAL_FRAMES = 60;

const insideBlock = (state: EditorState, pos: number): number =>
  TextSelection.near(state.doc.resolve(Math.min(pos + 1, state.doc.content.size)), 1).from;

const topOfDoc = (state: EditorState): number => Selection.atStart(state.doc).from;

/** Generation counter so opening a new card cancels any in-flight retry chain from an earlier one. */
let revealToken = 0;
let stopRevealCancel: (() => void) | null = null;

function clearRevealCancel(): void {
  stopRevealCancel?.();
  stopRevealCancel = null;
}

function cancelRevealOnInput(token: number): void {
  clearRevealCancel();
  if (typeof window === "undefined") return;
  const cancel = () => {
    if (revealToken === token) revealToken += 1;
    clearRevealCancel();
  };
  window.addEventListener("keydown", cancel, true);
  window.addEventListener("pointerdown", cancel, true);
  stopRevealCancel = () => {
    window.removeEventListener("keydown", cancel, true);
    window.removeEventListener("pointerdown", cancel, true);
  };
}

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
      clearRevealCancel();
      read.revealEditor?.();
      read.editor
        .chain()
        .focus()
        .setTextSelection(Math.min(at, read.editor.state.doc.content.size))
        .scrollIntoView()
        .run();
      return;
    }
    if (fallbackTop) {
      clearRevealCancel();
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
    if (!stopRevealCancel) cancelRevealOnInput(token);
    requestAnimationFrame(() =>
      revealChange(mindId, pick, frames - 1, otherwise, fallbackTop, token),
    );
  } else {
    clearRevealCancel();
  }
}

/** Review, where changes waiting kept the assistant from changing a Mind: the Mind, at its first change. */
export function showWaitingChanges(mindId: string): void {
  useAppStore.getState().openMind(mindId);
  const token = ++revealToken;
  clearRevealCancel();
  revealChange(mindId, (pending) => pending[0], REVEAL_FRAMES, undefined, false, token);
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
  clearRevealCancel();
  const run = () => {
    // An already-open Note has its document mounted now: if its Blocks are gone (after Undo), jump
    // to the Note's top at once instead of spinning through 60 frames.
    revealChange(mindId, pick, alreadyOpen ? 0 : REVEAL_FRAMES, otherwise, true, token);
  };
  if (defer) {
    cancelRevealOnInput(token);
    requestAnimationFrame(run);
  } else run();
}
