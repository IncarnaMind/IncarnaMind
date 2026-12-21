/**
 * One active `CheckShare` per Note across concurrent own-AI checks (the Check control's run and a
 * Note's conversation check, #4057), so a sentence held by either is never handed to the other.
 * Each holder records the tasks it drew and releases only its own unlanded tasks when it finishes.
 */

import type { Logger } from "../adapters";
import {
  type CheckNumbering,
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

export interface ProgressFloor {
  readonly total: number;
  readonly done: number;
}

/**
 * Keeps the progress line from counting down while the Note's sentence count is unchanged; when
 * the sentence count changes (sentences added or deleted mid-check), shows the true counts and
 * holds from there (#4057).
 */
export function monotonicProgress(
  floor: ProgressFloor | undefined,
  now: { done: number; total: number },
): ProgressFloor {
  const done =
    floor && floor.total === now.total
      ? Math.min(now.total, Math.max(floor.done, now.done))
      : Math.min(now.total, now.done);
  return { total: now.total, done };
}

export interface NoteCheckShareLease {
  readonly share: CheckShare;
  claim(task: string): void;
  /** Gives back every unlanded sentence still held by this holder's tasks; true when any remain to draw. */
  releaseOwn(): boolean;
  /** True when another holder on this Note's share still holds an unlanded, unrefused sentence. */
  otherHeld(): boolean;
  end(): void;
}

export function standaloneNoteCheckShare(numbering?: CheckNumbering): NoteCheckShareLease {
  const share = newCheckShare();
  if (numbering && share.next < numbering.next) share.next = numbering.next;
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

export function createNoteCheckShares() {
  const active = new Map<string, { share: CheckShare; holders: Map<symbol, Set<string>> }>();
  return {
    peek(mindId: string): CheckShare | undefined {
      return active.get(mindId)?.share;
    },
    acquire(mindId: string, numbering?: CheckNumbering): NoteCheckShareLease {
      let entry = active.get(mindId);
      if (!entry) {
        entry = { share: newCheckShare(), holders: new Map() };
        active.set(mindId, entry);
      }
      if (numbering && entry.share.next < numbering.next) entry.share.next = numbering.next;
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
  acquireShare?(mindId: string, numbering?: CheckNumbering): NoteCheckShareLease;
  peekShare?(mindId: string): CheckShare | undefined;
  numberingFor?(mindId: string): CheckNumbering;
  checkProgress?(
    mindId: string,
    share: CheckShare,
  ): { done: number; total: number; pending?: number };
  finalizeUnkept?(mindId: string, share: CheckShare | undefined, runPrefix: string): number;
  log: Logger;
}

export interface SettledTurnCheck {
  readonly unkept: number;
  readonly hasRemaining: boolean;
}

export function createTurnChecks(options: TurnCheckTrackerOptions) {
  const leases = new Map<string, NoteCheckShareLease>();
  const floorByMind = new Map<string, ProgressFloor>();
  const settled = new Map<string, SettledTurnCheck>();
  let progress: { mindId: string; done: number; total: number } | null = null;
  let finished = false;

  const readProgress = (
    mindId: string,
    share: CheckShare,
  ): { done: number; total: number; pending?: number } | null => {
    if (!options.checkProgress) return null;
    try {
      return options.checkProgress(mindId, share);
    } catch (error) {
      options.log.warn("agents.ownAiConversation.checkProgressFailed", {
        mindId,
        error: error instanceof Error ? error.name : "unknown",
      });
      return null;
    }
  };

  return {
    current(): { done: number; total: number } | null {
      return progress ? { done: progress.done, total: progress.total } : null;
    },
    numbering(mindId: string): CheckNumbering | undefined {
      return options.numberingFor?.(mindId);
    },
    share(mindId: string, create: boolean): CheckShare | undefined {
      if (finished) return undefined;
      let lease = leases.get(mindId);
      if (!lease && create) {
        const numbering = options.numberingFor?.(mindId);
        lease = options.acquireShare?.(mindId, numbering) ?? standaloneNoteCheckShare(numbering);
        leases.set(mindId, lease);
      }
      return lease?.share;
    },
    peekShare(mindId: string): CheckShare | undefined {
      if (finished) return undefined;
      return leases.get(mindId)?.share ?? options.peekShare?.(mindId);
    },
    claim(mindId: string, task: string): void {
      leases.get(mindId)?.claim(task);
    },
    repeated(mindId: string, detail?: RepeatedRefusalDetail): void {
      const lease = leases.get(mindId);
      if (lease && detail) markRefused(lease.share, detail.tasks, detail.numbers);
    },
    advance(mindId: string): boolean {
      const lease = leases.get(mindId);
      if (!lease) return false;
      const now = readProgress(mindId, lease.share);
      const prev = progress;
      if (now && now.total > 0 && (now.done < now.total || (now.pending ?? lease.share.left) > 0)) {
        const next = monotonicProgress(floorByMind.get(mindId), now);
        floorByMind.set(mindId, next);
        progress = { mindId, done: next.done, total: next.total };
        return (
          !prev || prev.mindId !== mindId || prev.done !== next.done || prev.total !== next.total
        );
      }
      if (prev?.mindId === mindId) progress = null;
      return false;
    },
    /** Ends one Note's check share immediately without finalizing unkept evidence (e.g. read-only Note). */
    end(mindId: string): void {
      const lease = leases.get(mindId);
      if (lease) {
        try {
          lease.releaseOwn();
        } finally {
          lease.end();
          leases.delete(mindId);
        }
      }
      floorByMind.delete(mindId);
      if (progress?.mindId === mindId) progress = null;
    },
    /**
     * Finalizes unkept evidence (when `finalize` is true), releases every held share lease, and
     * returns each checked Note's unkept count and whether unchecked sentences remain. Idempotent.
     */
    finish(finalize: boolean, runPrefix: string): ReadonlyMap<string, SettledTurnCheck> {
      if (finished) return settled;
      finished = true;
      try {
        for (const [mindId, lease] of leases) {
          let unkept = 0;
          let hasRemaining = false;
          try {
            if (finalize && options.finalizeUnkept) {
              try {
                unkept = options.finalizeUnkept(mindId, lease.share, runPrefix);
              } catch (error) {
                options.log.warn("agents.ownAiConversation.finalizeUnkeptFailed", {
                  mindId,
                  error: error instanceof Error ? error.name : "unknown",
                });
              }
            }
            const released = lease.releaseOwn();
            const now = readProgress(mindId, lease.share);
            hasRemaining = now ? now.done < now.total : released || lease.share.left > 0;
          } finally {
            lease.end();
          }
          settled.set(mindId, { unkept, hasRemaining });
        }
      } finally {
        for (const lease of leases.values()) lease.end();
        leases.clear();
        floorByMind.clear();
        progress = null;
      }
      return settled;
    },
  };
}
