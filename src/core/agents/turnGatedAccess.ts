import type { AgentPeerProcess, HostedDescendantResult } from "../adapters";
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

/**
 * Guards a standing pairing connection whose process-tree check was indeterminate at handshake
 * while a hosted run was live (#4049): re-checks before each Tool call, refusing while indeterminate
 * or once confirmed `"hosted"`, and unlocking `base` once confirmed `"outside"`.
 */
export const createRecheckingHostedStandingAccess = (
  base: AgentAccess,
  recheck: () => Promise<HostedDescendantResult>,
  reason: () => string,
): AgentAccess => {
  let settled: "hosted" | "outside" | null = null;
  return new Proxy({} as AgentAccess, {
    get(_target, prop) {
      if (prop === "resultBound") return base.resultBound;
      if (prop === "partBound") return base.partBound;
      if (prop === "allowedTools") return base.allowedTools;
      if (prop === "requestTrace")
        return () => (settled === "outside" ? base.requestTrace?.() : undefined);
      if (prop === "then" || typeof prop === "symbol") return undefined;
      const key = prop as keyof AgentAccess;
      return async (...args: unknown[]) => {
        if (settled === "hosted") throw new AgentRefusedError("off", reason());
        if (settled !== "outside") {
          const verdict = await recheck();
          if (verdict === "hosted") {
            settled = "hosted";
            throw new AgentRefusedError("off", reason());
          }
          if (verdict === "indeterminate") {
            throw new AgentRefusedError("off", reason());
          }
          settled = "outside";
        }
        const fn = base[key] as (...params: unknown[]) => unknown;
        return fn.apply(base, args);
      };
    },
  });
};

/** Classifies a standing connection against live hosted runs and wraps `base` when needed (#4049). */
export async function guardHostedStandingAccess(
  base: AgentAccess,
  peer: AgentPeerProcess | undefined,
  isHostedDescendant:
    | ((peer: AgentPeerProcess) => Promise<boolean | HostedDescendantResult>)
    | undefined,
  reason: () => string,
): Promise<{ access: AgentAccess; hostedStandingRefused: boolean }> {
  if (!peer || !isHostedDescendant) return { access: base, hostedStandingRefused: false };
  const check = async (): Promise<HostedDescendantResult> => {
    const raw = await isHostedDescendant(peer);
    if (raw === true) return "hosted";
    if (raw === false) return "outside";
    return raw;
  };
  const verdict = await check();
  if (verdict === "hosted") {
    return { access: createHostedStandingRefusalAccess(base, reason), hostedStandingRefused: true };
  }
  if (verdict === "indeterminate") {
    return {
      access: createRecheckingHostedStandingAccess(base, check, reason),
      hostedStandingRefused: true,
    };
  }
  return { access: base, hostedStandingRefused: false };
}
