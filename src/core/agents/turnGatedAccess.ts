import type { AgentPeerProcess, HostedDescendantResult } from "../adapters";
import type { AgentToolName } from "../api";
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
  allowedTools: readonly AgentToolName[] = CONVERSATION_TOOLS,
  options?: {
    readonly conversationFiles?: boolean;
    readonly libraryDir?: string;
    readonly withheldToolRefusal?: (name: string) => string | null;
    readonly organizes?: boolean;
  },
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
      if (prop === "allowedTools") return getActive()?.allowedTools ?? allowedTools;
      if (prop === "conversationFiles")
        return getActive()?.conversationFiles ?? options?.conversationFiles;
      if (prop === "libraryDir") return getActive()?.libraryDir ?? options?.libraryDir;
      if (prop === "organizes") return getActive()?.organizes ?? options?.organizes;
      if (prop === "withheldToolRefusal")
        return getActive()?.withheldToolRefusal ?? options?.withheldToolRefusal;
      if (prop === "beforeMcpToolCall")
        return options?.conversationFiles
          ? (tool?: string) => getActive()?.beforeMcpToolCall?.(tool) ?? Promise.resolve()
          : getActive()?.beforeMcpToolCall;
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
      if (prop === "conversationFiles") return base.conversationFiles;
      if (prop === "libraryDir") return base.libraryDir;
      if (prop === "organizes") return base.organizes;
      if (prop === "withheldToolRefusal") return base.withheldToolRefusal;
      if (prop === "beforeMcpToolCall") return base.beforeMcpToolCall;
      if (prop === "requestTrace") return undefined;
      if (prop === "then" || typeof prop === "symbol") return undefined;
      return () => {
        throw new AgentRefusedError("off", reason());
      };
    },
  });

export type HostedStandingRefusalVerdict = "hosted" | "indeterminate";

/**
 * Guards a standing pairing connection whose process-tree check was indeterminate at handshake
 * while a hosted run was live (#4049): serializes re-checks before Tool calls, refuses while
 * indeterminate or once confirmed `"hosted"` (final), and unlocks `base` once confirmed
 * `"outside"`, invoking `onUnlocked` at most once.
 */
export const createRecheckingHostedStandingAccess = (
  base: AgentAccess,
  recheck: () => Promise<HostedDescendantResult>,
  reason: (verdict: HostedStandingRefusalVerdict) => string,
  onUnlocked?: () => void,
): AgentAccess => {
  let settled: "hosted" | "outside" | null = null;
  let inFlight: Promise<HostedDescendantResult> | null = null;
  const resolveVerdict = (): Promise<HostedDescendantResult> => {
    if (settled !== null) return Promise.resolve(settled);
    inFlight ??= recheck()
      .then((verdict) => {
        if (settled === "hosted" || verdict === "hosted") {
          settled = "hosted";
          return "hosted" as const;
        }
        if (verdict === "outside") {
          const first = settled === null;
          settled = "outside";
          if (first) onUnlocked?.();
        }
        return verdict;
      })
      .finally(() => {
        inFlight = null;
      });
    return inFlight;
  };
  return new Proxy({} as AgentAccess, {
    get(_target, prop) {
      if (prop === "resultBound") return base.resultBound;
      if (prop === "partBound") return base.partBound;
      if (prop === "allowedTools") return base.allowedTools;
      if (prop === "conversationFiles") return base.conversationFiles;
      if (prop === "libraryDir") return base.libraryDir;
      if (prop === "organizes") return base.organizes;
      if (prop === "withheldToolRefusal") return base.withheldToolRefusal;
      if (prop === "beforeMcpToolCall") return base.beforeMcpToolCall;
      if (prop === "requestTrace")
        return () => (settled === "outside" ? base.requestTrace?.() : undefined);
      if (prop === "then" || typeof prop === "symbol") return undefined;
      const key = prop as keyof AgentAccess;
      return async (...args: unknown[]) => {
        const verdict = await resolveVerdict();
        if (verdict !== "outside") {
          throw new AgentRefusedError("off", reason(verdict));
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
  isHostedDescendant: ((peer: AgentPeerProcess) => Promise<HostedDescendantResult>) | undefined,
  reason: (verdict: HostedStandingRefusalVerdict) => string,
  onUnlocked?: () => void,
): Promise<{ access: AgentAccess; hostedStandingRefused: boolean }> {
  if (!peer || !isHostedDescendant) return { access: base, hostedStandingRefused: false };
  const check = (): Promise<HostedDescendantResult> => isHostedDescendant(peer);
  const verdict = await check();
  if (verdict === "hosted") {
    return {
      access: createHostedStandingRefusalAccess(base, () => reason("hosted")),
      hostedStandingRefused: true,
    };
  }
  if (verdict === "indeterminate") {
    return {
      access: createRecheckingHostedStandingAccess(base, check, reason, onUnlocked),
      hostedStandingRefused: true,
    };
  }
  return { access: base, hostedStandingRefused: false };
}

/**
 * Opens a standing pairing connection guarded by process-tree classification (#4049):
 * returns null if the pairing or token is no longer current, and notifies `onConnected`
 * once if an indeterminate handshake later unlocks while the connection is still live.
 */
export async function openGuardedStanding(params: {
  pairingId: string;
  peer: AgentPeerProcess | undefined;
  isHostedDescendant: ((peer: AgentPeerProcess) => Promise<HostedDescendantResult>) | undefined;
  createBase: () => AgentAccess;
  reason: (verdict: HostedStandingRefusalVerdict) => string;
  isCurrent: () => boolean;
  isLive: () => boolean;
  onConnected: () => void;
}) {
  if (!params.isCurrent()) return null;
  const { access, hostedStandingRefused } = await guardHostedStandingAccess(
    params.createBase(),
    params.peer,
    params.isHostedDescendant,
    params.reason,
    () => {
      if (params.isCurrent() && params.isLive()) params.onConnected();
    },
  );
  return {
    pairingId: params.pairingId,
    access,
    ...(hostedStandingRefused && { hostedStandingRefused: true }),
    isCurrent: params.isCurrent,
  };
}
