import { randomBytes, randomUUID } from "node:crypto";
import type { Logger } from "../adapters";
import type { AgentLaunch } from "../api";
import { type AgentAccess, AgentRefusedError } from "./access";
import type { AgentToolsListOutcome } from "./agentTransport";
import { CONVERSATION_TOOLS, type ConversationHears, type ConversationRun } from "./askedChecks";
import type { ServedConnection } from "./mcp";
import type { ResultBound } from "./resultBound";
import { createTurnGatedAccess } from "./turnGatedAccess";

export const conversationToolsFor = (sealedCheck?: boolean) =>
  sealedCheck === false
    ? CONVERSATION_TOOLS.filter((each) => each !== "check_this_note")
    : CONVERSATION_TOOLS;

/**
 * Pre-draws `check_mind_yourself` on the turn's own `AgentAccess` so a conversation on a client
 * without sealed Checks can judge sentences on turn 1 while `report_check` recognizes the same
 * drawn task (#4213). Skips workbooks and empty/checked Notes.
 */
export async function prepareCheckTaskOn(
  access: AgentAccess,
  mindId: string,
  hasWorkbookSheets: () => boolean,
  log: Logger,
): Promise<string | null> {
  try {
    if (hasWorkbookSheets()) return null;
    const task = await access.checkMindYourself({ mindId });
    if (
      task.sentences.length === 0 ||
      task.sheetsNext !== undefined ||
      (task.sheets !== undefined && task.sheets.length > 0)
    ) {
      return null;
    }
    return JSON.stringify(task);
  } catch (error) {
    if (!(error instanceof AgentRefusedError)) {
      log.warn("agents.prepareCheckTask.failed", {
        error: error instanceof Error ? error.name : "unknown",
      });
    }
    return null;
  }
}

export interface LeaseGrantEntry {
  pairingId: string;
  access: () => AgentAccess;
  token: string;
  connections: Set<ServedConnection>;
  markToolsListed?: (outcome: AgentToolsListOutcome) => void;
}

export interface ConversationLeaseDeps {
  digest(token: string): Buffer;
  grants: Map<string, LeaseGrantEntry>;
  launchFor(token: string, hosted: boolean): AgentLaunch;
  createAccess(pairingId: string, grant: ConversationRun): AgentAccess;
  resultBound(pairingId: string): ResultBound;
  partBound(pairingId: string): ResultBound;
  prepareCheckTask(access: AgentAccess, pairingId: string, mindId: string): Promise<string | null>;
}

/**
 * A turn-gated MCP lease for a warm Note conversation process or pooled server: its connection
 * stays authenticated and `tools/list` is latched once, while every tool call is refused whenever
 * no turn is bound via `beginTurn`. Never used for sealed background Checks.
 */
export function createConversationLease(
  deps: ConversationLeaseDeps,
  pairingId: string,
  scope: { conversationId: string; mindId: string },
) {
  const id = randomUUID();
  const token = `im_${randomBytes(32).toString("base64url")}`;
  const key = deps.digest(token).toString("hex");
  const connections = new Set<ServedConnection>();
  const listedWaiters = new Set<{ resolve: () => void; reject: (error: unknown) => void }>();
  let listed = false;
  let activeAccess: AgentAccess | null = null;
  let closedLease = false;
  const markToolsListed = (outcome: AgentToolsListOutcome) => {
    if (outcome !== "listed") return;
    listed = true;
    for (const waiter of listedWaiters) waiter.resolve();
    listedWaiters.clear();
  };
  const waitForToolsListed = (signal: AbortSignal): Promise<void> => {
    if (closedLease) {
      return Promise.reject(new AgentRefusedError("off", "This session has already closed."));
    }
    if (listed) return Promise.resolve();
    if (signal.aborted) return Promise.reject(signal.reason);
    return new Promise<void>((resolve, reject) => {
      const onAbort = () => {
        listedWaiters.delete(waiter);
        reject(signal.reason);
      };
      const waiter = {
        resolve: () => {
          signal.removeEventListener("abort", onAbort);
          resolve();
        },
        reject: (error: unknown) => {
          signal.removeEventListener("abort", onAbort);
          reject(error);
        },
      };
      listedWaiters.add(waiter);
      signal.addEventListener("abort", onAbort, { once: true });
    });
  };
  const gated = createTurnGatedAccess(
    () => (closedLease ? null : activeAccess),
    deps.resultBound(pairingId),
    deps.partBound(pairingId),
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
    beginTurn(
      front: ConversationRun["front"],
      hears: ConversationHears = {},
      turnOptions: { sealedCheck?: boolean } = {},
    ) {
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
      const turnAccess = deps.createAccess(pairingId, {
        kind: "conversation",
        tools: conversationToolsFor(turnOptions.sealedCheck),
        programVersion: () => version,
        front,
        ...hears,
      });
      activeAccess = turnAccess;
      return {
        waitForToolsListed,
        setProgramVersion: (reported: string | null) => {
          version = reported;
        },
        programVersion: () => version,
        prepareCheckTask: () => deps.prepareCheckTask(turnAccess, pairingId, front.mindId),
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
      const closedError = new AgentRefusedError("off", "This session has already closed.");
      for (const waiter of listedWaiters) waiter.reject(closedError);
      listedWaiters.clear();
      await Promise.all([...connections].map((connection) => connection.close()));
    },
  };
}
