import type { AgentLaunch, AgentToolName } from "../api";
import { type AgentAccess, AgentRefusedError } from "./access";
import { type AgentToolsListOutcome, createGrantReadiness } from "./agentTransport";
import type { ConversationHears, ConversationRun } from "./askedChecks";
import type { ServedConnection } from "./mcp";
import type { ResultBound } from "./resultBound";
import { createTurnGatedAccess } from "./turnGatedAccess";

export interface LeaseGrantEntry {
  pairingId: string;
  access: () => AgentAccess;
  token: string;
  connections: Set<ServedConnection>;
  markToolsListed?: (outcome: AgentToolsListOutcome) => void;
  conversationMindId?: string;
  activeAccess?: () => AgentAccess | null;
}

/** Waits for `task` to settle or `signal` to abort, cleaning up the abort listener either way. */
export function waitOrAbort(task: Promise<void>, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const done = () => {
      signal.removeEventListener("abort", done);
      resolve();
    };
    signal.addEventListener("abort", done, { once: true });
    void task.finally(done);
  });
}

/**
 * Combines any already-retiring warm-process close for `key` with a new close `task`, keeping
 * `pending` updated until the combined promise settles.
 */
export function trackRetiring(
  pending: Map<string, Promise<void>>,
  key: string,
  task: Promise<void> | null,
): Promise<void> | null {
  const prior = pending.get(key) ?? null;
  if (!prior && !task) return null;
  const combined =
    prior && task ? Promise.all([prior, task]).then(() => undefined) : (task ?? prior);
  if (!combined) return null;
  pending.set(key, combined);
  void combined.finally(() => {
    if (pending.get(key) === combined) pending.delete(key);
  });
  return combined;
}

export interface ScopedWarmLease {
  key: string;
  pairingId: string;
  client: string;
  conversationId: string;
  mindId: string;
  inUse: boolean;
  idleTimer: ReturnType<typeof setTimeout> | null;
}

export const warmLeaseKey = (
  pairingId: string,
  client: string,
  conversationId: string,
  mindId: string,
): string => `${client}:${pairingId}:${conversationId}:${mindId}`;

export function clearLeaseTimer(entry: { idleTimer: ReturnType<typeof setTimeout> | null }): void {
  if (entry.idleTimer !== null) {
    clearTimeout(entry.idleTimer);
    entry.idleTimer = null;
  }
}

export function scheduleWarmLeaseIdle<T extends ScopedWarmLease>(
  leases: Map<string, T>,
  entry: T,
  idleMs: number,
  closeEntry: (entry: T) => Promise<void>,
): void {
  clearLeaseTimer(entry);
  const timer = setTimeout(() => {
    if (!entry.inUse && leases.get(entry.key) === entry) void closeEntry(entry);
  }, idleMs);
  timer.unref?.();
  entry.idleTimer = timer;
}

/**
 * Retires idle leases left by other Notes on the same conversation and tracks the combined close
 * promise in `pending` until it settles. Returns `busy: true` if another Note's lease is active.
 */
export function retireStaleWarmLeases<T extends ScopedWarmLease>(
  leases: Iterable<T>,
  pending: Map<string, Promise<void>>,
  target: { pairingId: string; client: string; conversationId: string; mindId: string },
  closeEntry: (entry: T) => Promise<void>,
  closeWarm: () => Promise<void>,
): { busy: true } | { busy: false; retiring: Promise<void> | null } {
  const stale: T[] = [];
  for (const each of leases) {
    if (
      each.pairingId === target.pairingId &&
      each.client === target.client &&
      each.conversationId === target.conversationId &&
      each.mindId !== target.mindId
    ) {
      if (each.inUse) return { busy: true };
      stale.push(each);
    }
  }
  const task =
    stale.length > 0
      ? Promise.all([...stale.map(closeEntry), closeWarm().catch(() => {})]).then(() => undefined)
      : null;
  return {
    busy: false,
    retiring: trackRetiring(pending, `${target.client}\0${target.conversationId}`, task),
  };
}

export interface ConversationLeaseDeps {
  newId(): string;
  newToken(): string;
  digest(token: string): Buffer;
  grants: Map<string, LeaseGrantEntry>;
  launchFor(token: string, hosted: boolean): AgentLaunch;
  createAccess(pairingId: string, grant: ConversationRun): AgentAccess;
  resultBound(pairingId: string): ResultBound;
  partBound(pairingId: string): ResultBound;
  tools(pairingId: string): readonly AgentToolName[];
  withheldToolRefusal?: (name: string) => string | null;
  /** False while Organize is frozen (#4649). */
  organizes?: boolean;
  acceptsDiscover?: boolean;
  prepareCheckTask(
    access: AgentAccess,
    pairingId: string,
    mindId: string,
    again?: boolean,
  ): Promise<string | null>;
  prepareMeetingTranscript?(access: AgentAccess, documentId: string): Promise<string | null>;
}

/**
 * A turn-gated MCP lease for a warm Note conversation process or pooled server: its connection
 * stays authenticated across turns while every tool call is refused whenever no turn is bound via
 * `beginTurn`. Exposes the same MCP readiness signals as `conversationGrant` (`onToolsUnavailable`,
 * `discoverOnlyUnlisted`, `toolsAlive`). Never used for sealed background Checks.
 */
export function createConversationLease(
  deps: ConversationLeaseDeps,
  pairingId: string,
  scope: { conversationId: string; mindId: string },
) {
  const id = deps.newId();
  const token = deps.newToken();
  const key = deps.digest(token).toString("hex");
  const connections = new Set<ServedConnection>();
  const readiness = createGrantReadiness(deps.acceptsDiscover === true);
  const leaseAbort = new AbortController();
  let hadToolConnection = false;
  let activeAccess: AgentAccess | null = null;
  let closedLease = false;
  const markToolsListed = (outcome: AgentToolsListOutcome) => {
    if (outcome === "listed" || outcome === "discovered") hadToolConnection = true;
    readiness.observe(outcome);
  };
  const waitForToolsListed = (signal: AbortSignal, fresh?: boolean): Promise<void> => {
    if (closedLease) {
      return Promise.reject(new AgentRefusedError("off", "This session has already closed."));
    }
    return readiness.waitForToolsListed(AbortSignal.any([signal, leaseAbort.signal]), fresh);
  };
  const toolsAlive = (): boolean => !closedLease && (!hadToolConnection || connections.size > 0);
  const leaseTools = deps.tools(pairingId);
  const gated = createTurnGatedAccess(
    () => (closedLease ? null : activeAccess),
    deps.resultBound(pairingId),
    deps.partBound(pairingId),
    leaseTools,
    {
      conversationFiles: true,
      ...(deps.withheldToolRefusal && { withheldToolRefusal: deps.withheldToolRefusal }),
      ...(deps.organizes === false && { organizes: false }),
    },
  );
  deps.grants.set(key, {
    pairingId,
    access: () => gated,
    token,
    connections,
    markToolsListed,
    conversationMindId: scope.mindId,
    activeAccess: () => (closedLease ? null : activeAccess),
  });
  return {
    id,
    launch: deps.launchFor(token, true),
    waitForToolsListed,
    toolsAlive,
    beginTurn(front: ConversationRun["front"], hears: ConversationHears = {}) {
      if (closedLease) {
        throw new AgentRefusedError("off", "This session has already closed.");
      }
      if (front.mindId !== scope.mindId) {
        throw new AgentRefusedError("off", "This session belongs to another Note.");
      }
      if (activeAccess !== null) {
        throw new AgentRefusedError("off", "This session already has an active request.");
      }
      let version: string | null = null;
      let model: string | null = null;
      let partDelivery = false;
      const turnAccess = deps.createAccess(pairingId, {
        kind: "conversation",
        tools: deps.tools(pairingId),
        programVersion: () => version,
        reportedModel: () => model,
        partDeliveryVerified: () => partDelivery,
        front,
        ...hears,
      });
      activeAccess = turnAccess;
      return {
        waitForToolsListed,
        onToolsUnavailable: readiness.onToolsUnavailable,
        discoverOnlyUnlisted: readiness.discoverOnlyUnlisted,
        toolsAlive,
        setProgramVersion: (reported: string | null) => {
          version = reported;
        },
        programVersion: () => version,
        setModel: (reported: string | null) => {
          model = reported;
        },
        setPartDelivery: (verified: boolean) => {
          partDelivery = verified;
        },
        prepareCheckTask: (again?: boolean) =>
          deps.prepareCheckTask(turnAccess, pairingId, front.mindId, again),
        deliverPreloadedCheckTask: (drawn: string, record?: boolean) =>
          turnAccess.deliverPreloadedCheckTask?.(drawn, record) ?? null,
        prepareMeetingTranscript: (documentId: string) =>
          deps.prepareMeetingTranscript?.(turnAccess, documentId) ?? Promise.resolve(null),
        deliverPreloadedMeetingTranscript: (record?: boolean) =>
          turnAccess.deliverPreloadedMeetingTranscript?.(record) ?? null,
        prepareNoteText: (focus?: import("./preloadNoteState").PreloadNoteFocus) =>
          turnAccess.preloadNoteText?.(front.mindId, focus) ?? null,
        deliverPreloadedNote: (record?: boolean, turnId?: string) =>
          turnAccess.deliverPreloadedNote?.(record, turnId) ?? null,
        settlePreloadedNote: (succeeded: boolean, turnId?: string) => {
          turnAccess.settlePreloadedNote?.(succeeded, turnId);
        },
        landReplyWriting: (
          targetMindId: string,
          paragraph: "¶0+" | "¶end+",
          text: string,
          callId: string,
          control?: import("./replyWritingTypes").ReplyWritingLandControl,
        ) => {
          if (!turnAccess.landReplyWriting) {
            return Promise.reject(
              new AgentRefusedError("invalid", "Reply writing is unavailable."),
            );
          }
          return turnAccess.landReplyWriting(targetMindId, paragraph, text, callId, control);
        },
        end: async () => {
          if (activeAccess === turnAccess) activeAccess = null;
        },
      };
    },
    close: async () => {
      if (closedLease) return;
      closedLease = true;
      activeAccess = null;
      deps.grants.delete(key);
      leaseAbort.abort(new AgentRefusedError("off", "This session has already closed."));
      readiness.clear();
      await Promise.all([...connections].map((connection) => connection.close()));
    },
  };
}
