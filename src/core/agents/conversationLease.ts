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
  acceptsDiscover?: boolean;
  prepareCheckTask(access: AgentAccess, pairingId: string, mindId: string): Promise<string | null>;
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
  );
  deps.grants.set(key, {
    pairingId,
    access: () => gated,
    token,
    connections,
    markToolsListed,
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
      let partDelivery = false;
      const turnAccess = deps.createAccess(pairingId, {
        kind: "conversation",
        tools: deps.tools(pairingId),
        programVersion: () => version,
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
        setPartDelivery: (verified: boolean) => {
          partDelivery = verified;
        },
        prepareCheckTask: () => deps.prepareCheckTask(turnAccess, pairingId, front.mindId),
        deliverPreloadedCheckTask: (record?: boolean) =>
          turnAccess.deliverPreloadedCheckTask?.(record) ?? null,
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
