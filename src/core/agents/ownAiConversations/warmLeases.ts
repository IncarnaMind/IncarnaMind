import type { OwnAiClient } from "../../adapters";
import type { AgentLaunch, AgentPairing } from "../../api";
import { isNoteConversationClient } from "../clients";
import * as convFiles from "../conversationFilesTurn";
import {
  clearLeaseTimer,
  retireStaleWarmLeases,
  scheduleWarmLeaseIdle,
  warmLeaseKey,
} from "../conversationLease";
import { clientOf } from "./constants";
import type { OwnAiConversationsOptions, WarmLeaseEntry } from "./types";

export interface WarmLeasesContext {
  options: OwnAiConversationsOptions;
  WARM_LEASE_IDLE_MS: number;
  warmLeases: Map<string, WarmLeaseEntry>;
  retiringWarms: Map<string, Promise<void>>;
  preflightReady: Set<OwnAiClient>;
}

export function createWarmLeases(ctx: WarmLeasesContext) {
  const { options, WARM_LEASE_IDLE_MS, warmLeases, retiringWarms, preflightReady } = ctx;
  const backgroundRunnerCloses = new Set<Promise<void>>();

  const closeLeaseEntry = async (entry: WarmLeaseEntry) => {
    clearLeaseTimer(entry);
    if (warmLeases.get(entry.key) === entry) warmLeases.delete(entry.key);
    await entry.lease.close().catch((error: unknown) => {
      options.log.warn("agents.ownAiConversation.leaseCloseFailed", {
        error: error instanceof Error ? error.name : "unknown",
      });
    });
  };
  const scheduleLeaseIdle = (entry: WarmLeaseEntry) =>
    scheduleWarmLeaseIdle(warmLeases, entry, WARM_LEASE_IDLE_MS, closeLeaseEntry);
  const closeWarmLeases = async (filter?: {
    pairingId?: string;
    client?: OwnAiClient;
    conversationId?: string;
    idleOnly?: boolean;
    backgroundRunner?: boolean;
  }) => {
    const matching = [...warmLeases.values()].filter((entry) => {
      if (filter?.pairingId !== undefined && entry.pairingId !== filter.pairingId) return false;
      if (filter?.client !== undefined && entry.client !== filter.client) return false;
      if (filter?.conversationId !== undefined && entry.conversationId !== filter.conversationId) {
        return false;
      }
      return true;
    });
    const toClose: WarmLeaseEntry[] = [];
    let anyInUse = false;
    for (const entry of matching) {
      if (filter?.idleOnly && entry.inUse) {
        anyInUse = true;
        if (warmLeases.get(entry.key) === entry) warmLeases.delete(entry.key);
      } else {
        toClose.push(entry);
      }
    }
    const closeRunner = (client?: OwnAiClient, conversationId?: string) =>
      options.runner?.closeWarm?.(client, conversationId)?.catch((error: unknown) => {
        options.log.warn("agents.ownAiConversation.closeWarmFailed", {
          error: error instanceof Error ? error.name : "unknown",
        });
      }) ?? Promise.resolve();
    const runnerTasks: Promise<void>[] = [];
    if (filter?.pairingId !== undefined) {
      const closedKeys = new Set<string>();
      for (const entry of toClose) {
        const key = `${entry.client}\u0000${entry.conversationId}`;
        if (closedKeys.has(key)) continue;
        closedKeys.add(key);
        runnerTasks.push(closeRunner(entry.client, entry.conversationId));
      }
      if (filter.conversationId !== undefined) {
        const raw = filter.client ?? options.agentClient?.(filter.pairingId);
        const pairingClient = raw && isNoteConversationClient(raw) ? raw : undefined;
        if (pairingClient !== undefined) {
          const key = `${pairingClient}\u0000${filter.conversationId}`;
          if (!closedKeys.has(key)) {
            runnerTasks.push(closeRunner(pairingClient, filter.conversationId));
          }
        }
      }
    } else if (filter?.idleOnly) {
      const closedKeys = new Set<string>();
      for (const entry of toClose) {
        const key = `${entry.client}\u0000${entry.conversationId}`;
        if (closedKeys.has(key)) continue;
        closedKeys.add(key);
        runnerTasks.push(closeRunner(entry.client, entry.conversationId));
      }
    } else if (!anyInUse) {
      runnerTasks.push(closeRunner(filter?.client, filter?.conversationId));
    }
    if (filter?.backgroundRunner) {
      for (const task of runnerTasks) {
        const tracked = task.finally(() => {
          backgroundRunnerCloses.delete(tracked);
        });
        backgroundRunnerCloses.add(tracked);
      }
      await Promise.all(toClose.map((entry) => closeLeaseEntry(entry)));
      return;
    }
    const draining =
      filter?.pairingId === undefined &&
      filter?.client === undefined &&
      filter?.conversationId === undefined &&
      !filter?.idleOnly
        ? [...backgroundRunnerCloses]
        : [];
    await Promise.all([
      ...toClose.map((entry) => closeLeaseEntry(entry)),
      ...runnerTasks,
      ...draining,
    ]);
  };
  const isWarmSessionClient = (client: OwnAiClient) =>
    client === "claude-code" ||
    client === "codex" ||
    client === "opencode" ||
    client === "antigravity";
  const isPrewarmableAcpClient = (client: OwnAiClient) => client === "opencode";
  const getOrCreatePrewarmLease = (
    pairingId: string,
    client: OwnAiClient,
    conversationId: string,
    mindId: string,
  ): {
    entry: WarmLeaseEntry;
    warm: { server: AgentLaunch; leaseKey: string; instructions: string };
  } | null => {
    if (
      !options.conversationLease ||
      !options.runner?.closeWarm ||
      !isPrewarmableAcpClient(client) ||
      options.lifetime.aborted
    ) {
      return null;
    }
    const instructions = convFiles.conversationInstructions(
      options.language?.() ?? null,
      options.conversationFiles,
    );
    const key = warmLeaseKey(pairingId, client, conversationId, mindId);
    const existing = warmLeases.get(key);
    if (existing) {
      if (existing.inUse) return null;
      scheduleLeaseIdle(existing);
      return {
        entry: existing,
        warm: {
          server: existing.lease.launch,
          leaseKey: existing.lease.id,
          instructions,
        },
      };
    }
    const lease = options.conversationLease(pairingId, { conversationId, mindId });
    const entry: WarmLeaseEntry = {
      key,
      pairingId,
      client,
      conversationId,
      mindId,
      lease,
      inUse: false,
      idleTimer: null,
    };
    warmLeases.set(key, entry);
    scheduleLeaseIdle(entry);
    return {
      entry,
      warm: { server: lease.launch, leaseKey: lease.id, instructions },
    };
  };
  const acquireWarmLease = (
    pairingId: string,
    client: OwnAiClient,
    conversationId: string,
    mindId: string,
  ): { entry: WarmLeaseEntry | null; retiring: Promise<void> | null } => {
    if (
      !options.conversationLease ||
      !options.runner?.closeWarm ||
      !isWarmSessionClient(client) ||
      options.lifetime.aborted
    ) {
      return { entry: null, retiring: null };
    }
    const retired = retireStaleWarmLeases(
      [...warmLeases.values()],
      retiringWarms,
      { pairingId, client, conversationId, mindId },
      closeLeaseEntry,
      () => options.runner?.closeWarm?.(client, conversationId) ?? Promise.resolve(),
    );
    if (retired.busy) return { entry: null, retiring: null };
    const { retiring } = retired;
    const key = warmLeaseKey(pairingId, client, conversationId, mindId);
    const existing = warmLeases.get(key);
    if (existing) {
      if (existing.inUse) return { entry: null, retiring };
      clearLeaseTimer(existing);
      existing.inUse = true;
      return { entry: existing, retiring };
    }
    const lease = options.conversationLease(pairingId, { conversationId, mindId });
    const entry: WarmLeaseEntry = {
      key,
      pairingId,
      client,
      conversationId,
      mindId,
      lease,
      inUse: true,
      idleTimer: null,
    };
    warmLeases.set(key, entry);
    return { entry, retiring };
  };

  // The first character typed checks the program a Send would use, so the Send finds it checked or
  // joins the check under way (#4392): the Send's preflight, without anything it asks the User. A
  // failed check says nothing; the Send reports it.
  const checkTyped = async (pairing: AgentPairing, conversationId: string, mindId: string) => {
    const client = clientOf(pairing);
    const runner = options.runner;
    // Background work never asks: only a consent and reach that still hold let it go on.
    const held = () => options.heldBack(pairing, mindId) !== null || options.lifetime.aborted;
    if (!runner || !client || preflightReady.has(client) || held()) return;
    if (!(await runner.installed(client)) || held()) return;
    // The Send reports a socket it can't reach when it asks for it.
    const unreachable = await options.ensureReachable?.().catch(() => true);
    if (held()) return;
    const prewarm = unreachable
      ? null
      : getOrCreatePrewarmLease(pairing.id, client, conversationId, mindId);
    const lost = new AbortController();
    const offReach = options.onReachChange(() => held() && lost.abort());
    const signal = AbortSignal.any([lost.signal, options.lifetime]);
    try {
      const warm = prewarm && { ...prewarm.warm, conversationKey: conversationId, signal };
      const status = await runner.status(client, warm ?? undefined);
      if ((status.kind !== "ready" || held()) && prewarm && !prewarm.entry.inUse) {
        await closeLeaseEntry(prewarm.entry);
      }
    } finally {
      offReach();
    }
  };

  return {
    closeLeaseEntry,
    scheduleLeaseIdle,
    closeWarmLeases,
    isWarmSessionClient,
    isPrewarmableAcpClient,
    getOrCreatePrewarmLease,
    acquireWarmLease,
    checkTyped,
    /** Closes warm turn-gated leases and underlying warm processes (e.g. Local mode or shutdown). */
    closeWarm(client?: OwnAiClient, conversationId?: string): Promise<void> {
      return closeWarmLeases({
        ...(client !== undefined && { client }),
        ...(conversationId !== undefined && { conversationId }),
      });
    },
  };
}
