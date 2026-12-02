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
  claim(task: string): void;
  /** Gives back every unlanded sentence still held by this holder's tasks; true when any remain to draw. */
  releaseOwn(): boolean;
  /** True when another holder on this Note's share still holds an unlanded, unrefused sentence. */
  otherHeld(): boolean;
  end(): void;
}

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

export interface SettledTurnCheck {
  readonly unkept: number;
  readonly hasRemaining: boolean;
}

export function createTurnChecks(options: TurnCheckTrackerOptions) {
  const leases = new Map<string, NoteCheckShareLease>();
  const maxDoneByMind = new Map<string, number>();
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
    share(mindId: string, create: boolean): CheckShare | undefined {
      let lease = leases.get(mindId);
      if (!lease && create) {
        lease = options.acquireShare?.(mindId) ?? standaloneNoteCheckShare();
        leases.set(mindId, lease);
      }
      return lease?.share;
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
        const done = Math.min(now.total, Math.max(maxDoneByMind.get(mindId) ?? 0, now.done));
        maxDoneByMind.set(mindId, done);
        progress = { mindId, done, total: now.total };
        return !prev || prev.mindId !== mindId || prev.done !== done || prev.total !== now.total;
      }
      if (prev?.mindId === mindId) progress = null;
      return false;
    },
    /**
     * Finalizes unkept evidence (when `finalize` is true), releases every held share lease, and
     * returns each checked Note's unkept count and whether unchecked sentences remain. Idempotent.
     */
    finish(finalize: boolean, runPrefix: string): ReadonlyMap<string, SettledTurnCheck> {
      if (finished) return settled;
      finished = true;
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
      leases.clear();
      maxDoneByMind.clear();
      progress = null;
      return settled;
    },
  };
}
