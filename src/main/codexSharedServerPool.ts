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
import { openPersistentJsonProcess, processes, wholeTree } from "./agentCommand";
import { APP_SERVER_ARGS, appServerWriter } from "./codexAppServer";
import {
  type CodexConversation,
  type CodexOpenThreadState,
  type CodexWarmServerHandle,
  runCodexConversation,
} from "./codexConversation";

export const WARM_CODEX_IDLE_MS = 60_000;

interface PooledCodexServer {
  readonly key: string;
  readonly handle: CodexWarmServerHandle;
  readonly conversations: Set<string>;
  busy: boolean;
  idleTimer: ReturnType<typeof setTimeout> | null;
  closing: Promise<void> | null;
}

export interface CodexSharedServerPool {
  run(
    request: CodexConversation & { leaseKey: string; conversationKey: string },
  ): Promise<OwnAiEnd>;
  close(conversationKey?: string): Promise<void>;
  size(): number;
}

export function createCodexSharedServerPool(
  options: { idleMs?: number } = {},
): CodexSharedServerPool {
  const idleMs = options.idleMs ?? WARM_CODEX_IDLE_MS;
  const servers = new Map<string, PooledCodexServer>();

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
    request: CodexConversation,
  ): Promise<PooledCodexServer> => {
    // Spawn in the parent conversations folder so deleting one conversation never orphans cwd;
    // every `thread/start` and `thread/resume` explicitly sets `cwd: run.cwd`.
    const child = await processes.spawn(
      request.path,
      [...APP_SERVER_ARGS, "-c", "check_for_update_on_startup=false"],
      { cwd: dirname(request.cwd), env: { ...request.server.env }, processGroup: true },
    );
    const closed = new Promise((resolve) => child.once("close", resolve));
    const tree = wholeTree(child, closed, request.processes);

    let entryRef: PooledCodexServer | null = null;
    let rpcRef: ReturnType<typeof appServerWriter<OwnAiEnd>> | null = null;
    const proc = openPersistentJsonProcess(child, {
      agent: "Codex",
      end: tree.end,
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
      busy: true,
      idleTimer: null,
      closing: null,
    };
    entryRef = entry;
    servers.set(key, entry);
    return entry;
  };

  return {
    async run(request) {
      const key = `${request.path}\u0000${request.leaseKey}`;
      let entry = servers.get(key);
      if (entry) {
        if (entry.busy) {
          // One turn at a time per pooled server; a concurrent turn runs isolated one-shot.
          return runCodexConversation(request);
        }
        if (!entry.handle.proc.alive()) {
          await closeEntry(entry);
          entry = undefined;
        } else {
          clearIdle(entry);
          entry.busy = true;
        }
      }
      if (!entry) {
        entry = await spawnServer(key, request);
      }
      entry.conversations.add(request.conversationKey);
      try {
        const end = await runCodexConversation(request, entry.handle);
        const keepWarm =
          end.kind === "finished" &&
          !end.backgroundStopped &&
          !end.endedAtAsk &&
          !request.signal.aborted &&
          entry.handle.proc.alive() &&
          servers.get(key) === entry;
        if (keepWarm) {
          entry.busy = false;
          scheduleIdle(entry);
        } else {
          await closeEntry(entry);
        }
        return end;
      } catch (error) {
        await closeEntry(entry);
        throw error;
      }
    },

    async close(conversationKey?: string) {
      if (conversationKey !== undefined) {
        const matching = [...servers.values()].filter((entry) =>
          entry.conversations.has(conversationKey),
        );
        await Promise.all(matching.map((entry) => closeEntry(entry)));
        return;
      }
      await Promise.all([...servers.values()].map((entry) => closeEntry(entry)));
    },

    size: () => servers.size,
  };
}
