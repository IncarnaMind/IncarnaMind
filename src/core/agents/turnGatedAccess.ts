import { type AgentAccess, AgentRefusedError } from "./access";
import { CONVERSATION_TOOLS } from "./askedChecks";

/**
 * Wraps a mutable per-turn `AgentAccess` slot for a warm MCP connection: advertises result/part
 * bounds immediately so `tools/list` completes once, and refuses every tool call whenever no turn
 * is active (`getActive() === null`) so idle warm processes hold zero ambient authority.
 */
export const createTurnGatedAccess = (
  getActive: () => AgentAccess | null,
  resultBound: AgentAccess["resultBound"],
  partBound: AgentAccess["partBound"],
): AgentAccess => {
  const requireActive = (): AgentAccess => {
    const active = getActive();
    if (!active) {
      throw new AgentRefusedError("off", "This session has no active request right now.");
    }
    return active;
  };
  return new Proxy({} as AgentAccess, {
    get(_target, prop) {
      if (prop === "resultBound") return getActive()?.resultBound ?? resultBound;
      if (prop === "partBound") return getActive()?.partBound ?? partBound;
      if (prop === "allowedTools") return getActive()?.allowedTools ?? CONVERSATION_TOOLS;
      if (prop === "requestTrace") return () => getActive()?.requestTrace?.();
      if (prop === "then" || typeof prop === "symbol") return undefined;
      const key = prop as keyof AgentAccess;
      return (...args: unknown[]) => {
        const active = requireActive();
        const fn = active[key] as (...params: unknown[]) => unknown;
        return fn.apply(active, args);
      };
    },
  });
};

/**
 * Refuses every Tool call on a standing pairing connection that arrived from inside an
 * IncarnaMind-hosted AI run's process tree (#4049), pointing the agent at that session's own server.
 */
export const createHostedStandingRefusalAccess = (
  base: AgentAccess,
  reason: () => string,
): AgentAccess =>
  new Proxy({} as AgentAccess, {
    get(_target, prop) {
      if (prop === "resultBound") return base.resultBound;
      if (prop === "partBound") return base.partBound;
      if (prop === "allowedTools") return base.allowedTools;
      if (prop === "requestTrace") return undefined;
      if (prop === "then" || typeof prop === "symbol") return undefined;
      return () => {
        throw new AgentRefusedError("off", reason());
      };
    },
  });
