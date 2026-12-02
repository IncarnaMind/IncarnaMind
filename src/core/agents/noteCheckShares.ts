/**
 * One active `CheckShare` per Note across concurrent own-AI checks (the Check control's run and a
 * Note's conversation check, #4057), so a sentence held by either is never handed to the other.
 * Each holder records the tasks it drew and releases only its own unlanded tasks when it finishes.
 */

import type { Logger } from "../adapters";
import {
  type CheckShare,
  markRefused,
  newCheckShare,
  releaseUnlanded,
} from "../answers/checks/judgedOutside";
import type { AgentToolName } from "../api";
import type { RepeatedRefusalDetail } from "./askedChecks";

/** Tools part of checking a Note: keep the sentence counter steady while they run (#4057). */
export const CHECKING_TOOLS: ReadonlySet<AgentToolName> = new Set([
  "check_mind_yourself",
  "report_check",
  "search",
  "read_passages",
  "cite",
  "run_analysis",
]);

export interface NoteCheckShareLease {
  readonly share: CheckShare;
  /** Records a task drawn by this holder so only this holder's unlanded tasks are given back on release. */
  claim(task: string): void;
  /** Gives back every unlanded sentence still held by this holder's tasks; true when any remain to draw. */
  releaseOwn(): boolean;
  /** True when another holder on this Note's share still holds an unlanded, unrefused sentence. */
  otherHeld(): boolean;
  /** Releases this holder's unlanded tasks and detaches it from the Note's shared check. */
  end(): void;
}

/** A standalone lease backed by a fresh `CheckShare`, used when no cross-check coordinator is wired. */
export function standaloneNoteCheckShare(): NoteCheckShareLease {
  const share = newCheckShare();
  const ownTasks = new Set<string>();
  let ended = false;
  return {
    share,
    claim(task: string) {
      if (!ended) ownTasks.add(task);
    },
    releaseOwn() {
      return releaseUnlanded(share, ownTasks);
    },
    otherHeld() {
      return false;
    },
    end() {
      if (ended) return;
      ended = true;
      releaseUnlanded(share, ownTasks);
    },
  };
}

/** Coordinates one active `CheckShare` per Note across the Check button's run and conversation checks. */
export function createNoteCheckShares() {
  const active = new Map<string, { share: CheckShare; holders: Map<symbol, Set<string>> }>();
  return {
    acquire(mindId: string): NoteCheckShareLease {
      let entry = active.get(mindId);
      if (!entry) {
        entry = { share: newCheckShare(), holders: new Map() };
        active.set(mindId, entry);
      }
      const holder = Symbol();
      const ownTasks = new Set<string>();
      entry.holders.set(holder, ownTasks);
      let ended = false;
      return {
        share: entry.share,
        claim(task: string) {
          if (!ended) ownTasks.add(task);
        },
        releaseOwn() {
          return releaseUnlanded(entry.share, ownTasks);
        },
        otherHeld() {
          for (const [line, task] of entry.share.held) {
            if (
              !ownTasks.has(task) &&
              !entry.share.landed.has(line) &&
              !entry.share.refused.has(line)
            ) {
              return true;
            }
          }
          return false;
        },
        end() {
          if (ended) return;
          ended = true;
          releaseUnlanded(entry.share, ownTasks);
          entry.holders.delete(holder);
          if (entry.holders.size === 0 && active.get(mindId) === entry) active.delete(mindId);
        },
      };
    },
  };
}

export interface TurnCheckTrackerOptions {
  acquireShare?(mindId: string): NoteCheckShareLease;
  checkProgress?(
    mindId: string,
    share: CheckShare,
  ): { done: number; total: number; pending?: number };
  finalizeUnkept?(mindId: string, share: CheckShare | undefined, runPrefix: string): number;
  log: Logger;
}

/**
 * Per-turn shared-check leases and live progress for a Note's conversation (#4057), kept out of
 * `ownAiConversations.ts` so the conversation module holds only a small hook.
 */
export function createTurnChecks(options: TurnCheckTrackerOptions) {
  const leases = new Map<string, NoteCheckShareLease>();
  let progress: { mindId: string; done: number; total: number } | null = null;
  let finalized = false;

  const readProgress = (
    mindId: string,
    share: CheckShare,
  ): { done: number; total: number; pending?: number } | null => {
    if (!options.checkProgress) return null;
    try {
      return options.checkProgress(mindId, share);
    } catch (error) {
      options.log.warn("agents.ownAiConversation.checkProgressFailed", {
        error: error instanceof Error ? error.name : "unknown",
      });
      return null;
    }
  };

  const pendingOf = (
    now: { done: number; total: number; pending?: number } | null,
    share: CheckShare,
    released: boolean,
  ): number => {
    if (now?.pending !== undefined) return now.pending;
    if (now) return Math.max(0, now.total - now.done - share.refused.size);
    return released ? share.left : 0;
  };

  const finalizeOnce = (runPrefix: string): void => {
    if (finalized || !options.finalizeUnkept) return;
    finalized = true;
    for (const [mindId, lease] of leases) {
      try {
        options.finalizeUnkept(mindId, lease.share, runPrefix);
      } catch (error) {
        options.log.warn("agents.ownAiConversation.finalizeUnkeptFailed", {
          error: error instanceof Error ? error.name : "unknown",
        });
      }
    }
  };

  return {
    /** Whether this turn has opened any shared Note check. */
    hasChecks(): boolean {
      return leases.size > 0;
    },
    /** Current live checking progress (`Checking {done} of {total}`), or null when idle. */
    current(): { done: number; total: number } | null {
      return progress ? { done: progress.done, total: progress.total } : null;
    },
    /** Looks up this turn's shared check for `mindId`, acquiring the Note's active share when `create` is true. */
    share(mindId: string, create: boolean): CheckShare | undefined {
      let lease = leases.get(mindId);
      if (!lease && create) {
        lease = options.acquireShare?.(mindId) ?? standaloneNoteCheckShare();
        leases.set(mindId, lease);
      }
      return lease?.share;
    },
    /** Records a task drawn on `mindId`'s share so only this turn's tasks are released on end. */
    claim(mindId: string, task: string): void {
      leases.get(mindId)?.claim(task);
    },
    /** Records a repeated whole-call refusal on `mindId`'s share. */
    repeated(mindId: string, detail?: RepeatedRefusalDetail): void {
      const lease = leases.get(mindId);
      if (lease && detail) markRefused(lease.share, detail.tasks, detail.numbers);
    },
    /** Updates live checking progress after a `check_mind_yourself` or `report_check` call; true when numbers moved. */
    advance(mindId: string): boolean {
      const lease = leases.get(mindId);
      if (!lease) return false;
      const now = readProgress(mindId, lease.share);
      const prev = progress;
      if (now && now.total > 0 && (now.done < now.total || (now.pending ?? lease.share.left) > 0)) {
        progress = { mindId, done: now.done, total: now.total };
        return (
          !prev || prev.mindId !== mindId || prev.done !== now.done || prev.total !== now.total
        );
      }
      if (prev?.mindId === mindId) progress = null;
      return false;
    },
    /**
     * Releases this turn's unlanded sentences and returns the first Note that still has sentences
     * not landed (counted from what landed, never from `left`), or null when none remain (#4057).
     */
    nextPending(): {
      mindId: string;
      done: number;
      total: number;
      pending: number;
      landed: ReadonlySet<string>;
    } | null {
      for (const [mindId, lease] of leases) {
        const released = lease.releaseOwn();
        const now = readProgress(mindId, lease.share);
        const pending = pendingOf(now, lease.share, released);
        if (pending <= 0) continue;
        const done = now?.done ?? 0;
        const total = now?.total ?? done + pending;
        progress = { mindId, done, total };
        return { mindId, done, total, pending, landed: new Set(lease.share.landed) };
      }
      return null;
    },
    /** Current landed and pending counts for `mindId`, or null when this turn holds no check for it. */
    countsFor(mindId: string): { done: number; total: number; pending: number } | null {
      const lease = leases.get(mindId);
      if (!lease) return null;
      const now = readProgress(mindId, lease.share);
      const pending = pendingOf(now, lease.share, false);
      const done = now?.done ?? 0;
      const total = now?.total ?? done + pending;
      return { done, total, pending };
    },
    /** Finalizes unkept evidence for this turn's checks once, keeping leases open until `finish`. */
    finalize(runPrefix: string): void {
      finalizeOnce(runPrefix);
    },
    /** Finalizes unkept evidence for this turn's checks (once) and releases every held share lease. */
    finish(finalize: boolean, runPrefix: string): void {
      if (finalize) finalizeOnce(runPrefix);
      for (const lease of leases.values()) lease.end();
      leases.clear();
      progress = null;
    },
  };
}
