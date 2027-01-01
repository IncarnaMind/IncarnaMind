import type { AgentPairing, OwnAiCheckStart, OwnAiCheckStarted } from "../../core/api";
import type { AgentAsked } from "./askedAgent";
import * as inConversation from "./askedInConversation";

export interface BackgroundCheckProgress {
  done: number;
  total: number;
}

export interface ExistingBackgroundCheck {
  agent: AgentPairing;
  state: string;
  background?: boolean;
  at?: string;
  progress?: BackgroundCheckProgress;
}

function preservedProgress(
  pairingId: string,
  next: BackgroundCheckProgress | undefined,
  prev: ExistingBackgroundCheck | undefined,
): BackgroundCheckProgress | undefined {
  const existing =
    prev?.background && prev.agent.id === pairingId && prev.state === "working"
      ? prev.progress
      : undefined;
  if (!next) return existing;
  if (!existing) return next;
  return {
    done: Math.max(existing.done, next.done),
    total: Math.max(existing.total, next.total),
  };
}

/** Builds the `AgentAsked` entry for `agents.ownCheckStarted`, preserving monotonic progress (#4036). */
export function backgroundStartedEntry(
  started: OwnAiCheckStarted,
  prev: ExistingBackgroundCheck | undefined,
) {
  const progress = preservedProgress(started.pairing.id, started.progress, prev);
  return {
    agent: started.pairing,
    for: { kind: "check" as const, mindId: started.mindId },
    copied: false,
    state: "working" as const,
    at: started.at,
    seen: true,
    background: true as const,
    ...inConversation.inConversationOf(started),
    ...(progress && { progress }),
  };
}

/** Builds the `AgentAsked` entry for `core.checkItem`'s `OwnAiCheckStart`, preserving monotonic progress (#4036). */
export function backgroundStartResultEntry(
  mindId: string,
  started: Extract<OwnAiCheckStart, { kind: "started" | "problem" }>,
  prev: ExistingBackgroundCheck | undefined,
) {
  const progress =
    started.kind === "started"
      ? preservedProgress(started.pairing.id, started.progress, prev)
      : undefined;
  const problem: AgentAsked["problem"] =
    started.kind === "problem"
      ? {
          problem: started.problem,
          ...(started.versions && { versions: started.versions }),
          ...(started.chosen && { chosen: started.chosen }),
          ...(started.sharedText && { sharedText: started.sharedText }),
          ...(started.limit && { limit: started.limit }),
          ...(started.said !== undefined && { said: started.said }),
        }
      : undefined;
  const keepAt =
    started.kind === "started" &&
    prev?.background &&
    prev.agent.id === started.pairing.id &&
    prev.state === "working"
      ? prev.at
      : undefined;
  return {
    agent: started.pairing,
    for: { kind: "check" as const, mindId },
    copied: false,
    state: started.kind === "started" ? ("working" as const) : ("failed" as const),
    at: keepAt ?? new Date().toISOString(),
    seen: true,
    background: true as const,
    ...(progress && { progress }),
    ...(problem && { problem }),
  };
}

/** Next asked entry once a background check ends (null clears the working badge). */
export function settledBackgroundEntry(
  run: AgentAsked,
  problem: AgentAsked["problem"] | null,
  toldThere: Partial<Pick<AgentAsked, "toldThere">>,
): AgentAsked | null {
  if (!problem) return null;
  const { silent: _, ...current } = run;
  return { ...current, ...toldThere, state: "failed", problem };
}

/** Whether `cur` still represents the same check run as `now`. */
export const isSameAgentRun = (cur: AgentAsked | undefined, now: AgentAsked): AgentAsked | null =>
  cur && cur.background === now.background && cur.agent.id === now.agent.id && cur.at === now.at
    ? cur
    : null;

/** Tracks `agents.ownCheckStarted` and `agents.ownCheck` order so late start replies don't revive ended checks. */
export function createOwnCheckWatermark() {
  let seq = 0;
  const startedSeq = new Map<string, number>();
  const endedSeq = new Map<string, number>();
  return {
    current: () => seq,
    noteStarted(mindId: string): void {
      startedSeq.set(mindId, ++seq);
    },
    noteEnded(mindId: string): void {
      endedSeq.set(mindId, ++seq);
    },
    endedAfter: (mindId: string, since: number | undefined): boolean =>
      since !== undefined && (endedSeq.get(mindId) ?? 0) > since,
    endedSinceStart: (mindId: string, since: number | undefined): boolean => {
      if (since === undefined) return false;
      const end = endedSeq.get(mindId) ?? 0;
      return end > since && end >= (startedSeq.get(mindId) ?? 0);
    },
  };
}
