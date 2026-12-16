/*
 * Adapted from stablyai/orca (commit 4ecbd2556f032f4e586e661282b3524c8814c915),
 * licensed under the MIT License. See NOTICE in the repository root.
 */
/**
 * Shared `codex app-server` pool for Note conversations (ADR-0026, ADR-0034): keeps one
 * initialized `codex app-server` alive per `(path, leaseKey)` for up to `idleMs` (60 s default)
 * so follow-up turns reuse their open thread directly (`turn/start`) and new Notes on the same
 * pairing skip process startup and `initialize` (`thread/start` with the new Note's own `cwd`).
 * Each thread belongs strictly to one conversation, the shared process holds zero MCP tool
 * authority between turns via the turn-gated lease, and sealed Checks (`./codex`) never use it.
 */
import { dirname } from "node:path";
import type { OwnAiEnd, OwnAiModel } from "../core/adapters";
import { HOSTED_RUN_ENV } from "../shared/agentSocket";
import { openPersistentJsonProcess, processes, wholeTree } from "./agentCommand";
import { APP_SERVER_ARGS, appServerWriter } from "./codexAppServer";
import {
  type CodexConversation,
  type CodexOpenThreadState,
  type CodexWarmServerHandle,
  runCodexConversation,
} from "./codexConversation";

export const WARM_CODEX_IDLE_MS = 60_000;
export const WARM_CODEX_STOP_GRACE_MS = 3_000;

interface PooledCodexServer {
  readonly key: string;
  readonly handle: CodexWarmServerHandle;
  readonly conversations: Set<string>;
  readonly conversationThreads: Map<string, Set<string>>;
  activeConversation: string | null;
  busy: boolean;
  idleTimer: ReturnType<typeof setTimeout> | null;
  closing: Promise<void> | null;
}

interface PendingCodexStart {
  readonly key: string;
  readonly conversationKey: string;
  cancelled: boolean;
  readonly done: Promise<void>;
  resolveDone: () => void;
}

export interface CodexSharedServerPool {
  run(
    request: CodexConversation & { leaseKey: string; conversationKey: string },
  ): Promise<OwnAiEnd>;
  hasWarm(path: string, leaseKey: string): boolean;
  hasWarmLease(leaseKey: string): boolean;
  close(conversationKey?: string, options?: { idleOnly?: boolean }): Promise<void>;
  size(): number;
}

export function createCodexSharedServerPool(
  options: { idleMs?: number; stopGraceMs?: number } = {},
): CodexSharedServerPool {
  const idleMs = options.idleMs ?? WARM_CODEX_IDLE_MS;
  const stopGraceMs = options.stopGraceMs ?? WARM_CODEX_STOP_GRACE_MS;
  const servers = new Map<string, PooledCodexServer>();
  const retiring = new Set<PooledCodexServer>();
  const startingKeys = new Set<string>();
  const pendingStarts = new Set<PendingCodexStart>();

  const clearIdle = (entry: PooledCodexServer) => {
    if (entry.idleTimer !== null) {
      clearTimeout(entry.idleTimer);
      entry.idleTimer = null;
    }
  };

  const closeEntry = (entry: PooledCodexServer): Promise<void> => {
    if (entry.closing !== null) return entry.closing;
    clearIdle(entry);
    if (servers.get(entry.key) === entry) servers.delete(entry.key);
    retiring.delete(entry);
    entry.closing = entry.handle.proc.close();
    return entry.closing;
  };

  const scheduleIdle = (entry: PooledCodexServer) => {
    clearIdle(entry);
    const timer = setTimeout(() => {
      if (!entry.busy && servers.get(entry.key) === entry) {
        void closeEntry(entry);
      }
    }, idleMs);
    timer.unref?.();
    entry.idleTimer = timer;
  };

  const spawnServer = async (
    key: string,
    conversationKey: string,
    request: CodexConversation,
  ): Promise<PooledCodexServer | null> => {
    const done = Promise.withResolvers<void>();
    const pending: PendingCodexStart = {
      key,
      conversationKey,
      cancelled: false,
      done: done.promise,
      resolveDone: done.resolve,
    };
    pendingStarts.add(pending);
    try {
      // Spawn in the parent conversations folder so deleting one conversation never orphans cwd;
      // every `thread/start` and `thread/resume` explicitly sets `cwd: run.cwd`.
      const child = await processes.spawn(
        request.path,
        [...APP_SERVER_ARGS, "-c", "check_for_update_on_startup=false"],
        {
          cwd: dirname(request.cwd),
          env: { ...request.server.env, [HOSTED_RUN_ENV]: "1" },
          processGroup: true,
        },
      );
      const closed = new Promise((resolve) => child.once("close", resolve));
      const tree = wholeTree(child, closed, request.processes);
      if (pending.cancelled || request.signal.aborted) {
        await tree.end();
        return null;
      }

      let entryRef: PooledCodexServer | null = null;
      let rpcRef: ReturnType<typeof appServerWriter<OwnAiEnd>> | null = null;
      const proc = openPersistentJsonProcess(child, {
        agent: "Codex",
        tree,
        onIdleMessage(msg) {
          if (typeof msg.method === "string" && msg.method !== "" && "id" in msg) {
            rpcRef?.unsupported(msg.id, msg.method);
          }
        },
        onDead() {
          if (entryRef) void closeEntry(entryRef);
        },
      });
      const rpc = appServerWriter<OwnAiEnd>(proc.stdin);
      rpcRef = rpc;

      const handle: CodexWarmServerHandle = {
        proc,
        rpc,
        initialized: false,
        cachedModels: null as readonly OwnAiModel[] | null,
        openThreads: new Map<string, CodexOpenThreadState>(),
        close: () => (entryRef ? closeEntry(entryRef) : proc.close()),
      };
      const entry: PooledCodexServer = {
        key,
        handle,
        conversations: new Set<string>(),
        conversationThreads: new Map<string, Set<string>>(),
        activeConversation: conversationKey,
        busy: true,
        idleTimer: null,
        closing: null,
      };
      entryRef = entry;
      servers.set(key, entry);
      return entry;
    } finally {
      pendingStarts.delete(pending);
      pending.resolveDone();
    }
  };

  return {
    async run(request) {
      const key = `${request.path}\u0000${request.leaseKey}`;
      if (startingKeys.has(key)) {
        return runCodexConversation(request);
      }
      let entry = servers.get(key);
      if (entry?.busy) {
        // One turn at a time per pooled server; a concurrent turn runs isolated one-shot.
        return runCodexConversation(request);
      }
      if (entry?.handle.proc.alive()) {
        clearIdle(entry);
        entry.busy = true;
        entry.activeConversation = request.conversationKey;
      } else {
        startingKeys.add(key);
        try {
          if (entry) {
            await closeEntry(entry);
            entry = undefined;
          }
          const spawned = await spawnServer(key, request.conversationKey, request);
          if (spawned === null) {
            if (request.signal.aborted) throw request.signal.reason;
            return { kind: "failed", reason: "other" };
          }
          entry = spawned;
        } finally {
          startingKeys.delete(key);
        }
      }
      entry.conversations.add(request.conversationKey);
      const threadsBefore = new Set(entry.handle.openThreads.keys());
      const recordConvThreads = () => {
        const convThreads =
          entry.conversationThreads.get(request.conversationKey) ?? new Set<string>();
        if (request.thread !== null && entry.handle.openThreads.has(request.thread)) {
          convThreads.add(request.thread);
        }
        for (const id of entry.handle.openThreads.keys()) {
          if (!threadsBefore.has(id)) convThreads.add(id);
        }
        if (convThreads.size > 0) {
          entry.conversationThreads.set(request.conversationKey, convThreads);
        }
      };
      try {
        const end = await runCodexConversation(
          { ...request, stopGraceMs: request.stopGraceMs ?? stopGraceMs },
          entry.handle,
        );
        recordConvThreads();
        const keepWarm =
          end.kind === "finished" &&
          !end.backgroundStopped &&
          !end.endedAtAsk &&
          !entry.handle.doNotPool &&
          !request.signal.aborted &&
          entry.handle.proc.alive() &&
          servers.get(key) === entry;
        if (keepWarm) {
          entry.busy = false;
          entry.activeConversation = null;
          if (entry.conversations.size === 0) {
            await closeEntry(entry);
          } else {
            scheduleIdle(entry);
          }
        } else {
          await closeEntry(entry);
        }
        return end;
      } catch (error) {
        recordConvThreads();
        const graceful = entry.handle.lastTurnGracefulStop === true;
        entry.handle.lastTurnGracefulStop = false;
        if (
          graceful &&
          !entry.handle.doNotPool &&
          entry.handle.proc.alive() &&
          servers.get(key) === entry &&
          entry.conversations.size > 0
        ) {
          entry.busy = false;
          entry.activeConversation = null;
          scheduleIdle(entry);
        } else {
          await closeEntry(entry);
        }
        throw error;
      } finally {
        if (entry.activeConversation === request.conversationKey) {
          entry.activeConversation = null;
        }
      }
    },

    hasWarm(path: string, leaseKey: string) {
      const entry = servers.get(`${path}\u0000${leaseKey}`);
      return entry?.handle.proc.alive() ?? false;
    },

    hasWarmLease(leaseKey: string) {
      const suffix = `\u0000${leaseKey}`;
      for (const entry of servers.values()) {
        if (entry.key.endsWith(suffix) && !entry.busy && entry.handle.proc.alive()) return true;
      }
      return false;
    },

    async close(conversationKey?: string, closeOptions?: { idleOnly?: boolean }) {
      if (closeOptions?.idleOnly) {
        const toClose: PooledCodexServer[] = [];
        for (const [key, entry] of [...servers.entries()]) {
          if (conversationKey !== undefined && !entry.conversations.has(conversationKey)) continue;
          if (entry.busy) {
            servers.delete(key);
            retiring.add(entry);
          } else {
            toClose.push(entry);
          }
        }
        await Promise.all(toClose.map((entry) => closeEntry(entry)));
        return;
      }
      const matchingPending = [...pendingStarts].filter(
        (each) => conversationKey === undefined || each.conversationKey === conversationKey,
      );
      for (const each of matchingPending) each.cancelled = true;
      if (conversationKey !== undefined) {
        const toClose: PooledCodexServer[] = [];
        for (const entry of [...servers.values(), ...retiring]) {
          if (!entry.conversations.has(conversationKey)) continue;
          entry.conversations.delete(conversationKey);
          const threads = entry.conversationThreads.get(conversationKey);
          if (threads) {
            for (const threadId of threads) entry.handle.openThreads.delete(threadId);
            entry.conversationThreads.delete(conversationKey);
          }
          if (entry.busy && entry.activeConversation !== conversationKey) continue;
          if (entry.activeConversation === conversationKey || entry.conversations.size === 0) {
            toClose.push(entry);
          }
        }
        await Promise.all([
          ...toClose.map((entry) => closeEntry(entry)),
          ...matchingPending.map((each) => each.done),
        ]);
        return;
      }
      await Promise.all([
        ...[...servers.values(), ...retiring].map((entry) => closeEntry(entry)),
        ...matchingPending.map((each) => each.done),
      ]);
      // Close any server that raced into the map before cancellation settled.
      await Promise.all([...servers.values(), ...retiring].map((entry) => closeEntry(entry)));
    },

    size: () => servers.size,
  };
}
