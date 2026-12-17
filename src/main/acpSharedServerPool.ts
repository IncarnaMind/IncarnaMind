/*
 * Adapted from stablyai/orca (commit 4ecbd2556f032f4e586e661282b3524c8814c915),
 * licensed under the MIT License. See NOTICE in the repository root.
 */
/**
 * Shared ACP server pool for OpenCode (`opencode acp`), Qwen Code (`qwen --acp`), and Kimi Code
 * (`kimi acp`) Note conversations (ADR-0026, ADR-0034): keeps one initialized ACP server alive per
 * `(client, path, leaseKey)` for up to `idleMs` (60 s default) so `status(client, warm)` prewarms
 * the exact server Turn 1 uses (zero duplicate `acp` spawn), Turn 2 reuses its loaded session
 * directly (`session/prompt`), and Note 2 skips spawn and `initialize` (`session/new` in its own
 * `cwd`). Each session belongs strictly to one conversation, the server holds zero MCP tool
 * authority between turns via the turn-gated lease, and sealed Checks never use the pool.
 */
import { tmpdir } from "node:os";
import { dirname } from "node:path";
import type { OwnAiEnd } from "../core/adapters";
import { HOSTED_RUN_ENV } from "../shared/agentSocket";
import {
  type AcpConversationRun,
  type AcpLoadedSessionState,
  type AcpPreparedRun,
  type AcpProgram,
  type AcpWarmServerHandle,
  runAcpConversation,
} from "./acpAdapter";
import {
  ACP_POOL_PROGRAMS,
  type AcpPoolClient,
  type AcpPrewarmRequest,
  type AcpPrewarmResult,
  type AcpSharedServerPool,
  agentNameOf,
  launchModeKeyOf,
  poolCwdOf,
  poolRequestWithCwd,
  poolServerKey,
  poolSpawnCwdOf,
  staticSpawnSpec,
} from "./acpPoolPrograms";
import { joinPrewarms } from "./acpPrewarmJoin";
import { acpWriter } from "./acpWriter";
import {
  MAX_LINE_BYTES,
  object,
  openPersistentJsonProcess,
  processes,
  wholeTree,
} from "./agentCommand";
import { keptBytes } from "./keptBytes";
import {
  bindOpenCodeTurnCallbacks,
  OPENCODE_ACP_PROGRAM,
  type OpenCodeConversation,
} from "./opencodeAcp";

export {
  ACP_POOL_PROGRAMS,
  type AcpPoolClient,
  type AcpPrewarmRequest,
  type AcpPrewarmResult,
  type AcpSharedServerPool,
};

export const WARM_ACP_IDLE_MS = 60_000;
export const WARM_ACP_STOP_GRACE_MS = 3_000;
const PREWARM_TIMEOUT_MS = 15_000;

const text = (value: unknown) => (typeof value === "string" ? value : "");

interface PooledAcpServer {
  readonly key: string;
  readonly leaseKey: string;
  readonly client: AcpPoolClient;
  readonly handle: AcpWarmServerHandle;
  readonly cleanup?: () => Promise<void>;
  readonly conversations: Set<string>;
  readonly conversationSessions: Map<string, Set<string>>;
  activeConversation: string | null;
  busy: boolean;
  idleTimer: ReturnType<typeof setTimeout> | null;
  closing: Promise<void> | null;
}

interface PendingAcpStart {
  readonly client: AcpPoolClient;
  readonly key: string;
  readonly conversationKey?: string;
  readonly abort: AbortController;
  cancelled: boolean;
  readonly done: Promise<void>;
  resolveDone: () => void;
}

export function createAcpSharedServerPool(
  options: { idleMs?: number; stopGraceMs?: number } = {},
): AcpSharedServerPool {
  const idleMs = options.idleMs ?? WARM_ACP_IDLE_MS;
  const stopGraceMs = options.stopGraceMs ?? WARM_ACP_STOP_GRACE_MS;
  const servers = new Map<string, PooledAcpServer>();
  const retiring = new Set<PooledAcpServer>();
  const pendingStarts = new Set<PendingAcpStart>();

  const clearIdle = (entry: PooledAcpServer) => {
    if (entry.idleTimer !== null) {
      clearTimeout(entry.idleTimer);
      entry.idleTimer = null;
    }
  };

  const closeEntry = (entry: PooledAcpServer): Promise<void> => {
    if (entry.closing !== null) return entry.closing;
    clearIdle(entry);
    if (servers.get(entry.key) === entry) servers.delete(entry.key);
    retiring.delete(entry);
    entry.closing = (async () => {
      try {
        await entry.handle.proc.close();
      } finally {
        await entry.cleanup?.();
      }
    })();
    return entry.closing;
  };

  const scheduleIdle = (entry: PooledAcpServer) => {
    clearIdle(entry);
    const timer = setTimeout(() => {
      if (!entry.busy && servers.get(entry.key) === entry) {
        void closeEntry(entry);
      }
    }, idleMs);
    timer.unref?.();
    entry.idleTimer = timer;
  };

  const spawnEntry = async (params: {
    key: string;
    leaseKey: string;
    client: AcpPoolClient;
    path: string;
    spawnCwd: string;
    args: readonly string[];
    env: Record<string, string>;
    prepared?: Extract<AcpPreparedRun, { kind: "ready" }>;
    notedProcesses?: string;
    conversationKey?: string;
    shouldAbort?: () => boolean;
  }): Promise<PooledAcpServer | null> => {
    if (params.shouldAbort?.()) {
      await params.prepared?.cleanup?.();
      return null;
    }
    const agent = agentNameOf(params.client);
    const child = await processes.spawn(params.path, [...params.args], {
      cwd: params.spawnCwd,
      env: { ...params.env, [HOSTED_RUN_ENV]: "1" },
      processGroup: true,
    });
    const closed = new Promise((resolve) => child.once("close", resolve));
    const tree = wholeTree(child, closed, params.notedProcesses);
    if (params.shouldAbort?.()) {
      try {
        await tree.end();
      } finally {
        await params.prepared?.cleanup?.();
      }
      return null;
    }

    let entryRef: PooledAcpServer | null = null;
    let rpcRef: ReturnType<typeof acpWriter<OwnAiEnd>> | null = null;
    const proc = openPersistentJsonProcess(child, {
      agent,
      tree,
      onIdleMessage(msg) {
        const method = text(msg.method);
        if (method !== "" && "id" in msg) {
          if (method === "session/request_permission") {
            rpcRef?.respond(msg.id, { outcome: { outcome: "cancelled" } });
          } else {
            rpcRef?.unsupported(msg.id, method);
          }
        }
      },
      onDead() {
        if (entryRef) void closeEntry(entryRef);
      },
    });
    const rpc = acpWriter<OwnAiEnd>(proc.stdin);
    rpcRef = rpc;

    const handle: AcpWarmServerHandle = {
      proc,
      rpc,
      ...(params.prepared !== undefined && { prepared: params.prepared }),
      initialized: false,
      agentCapabilities: {},
      agentVersion: "",
      loadedSessions: new Map<string, AcpLoadedSessionState>(),
      close: () => (entryRef ? closeEntry(entryRef) : proc.close()),
    };
    const conversations = new Set<string>();
    if (params.conversationKey !== undefined) conversations.add(params.conversationKey);
    const entry: PooledAcpServer = {
      key: params.key,
      leaseKey: params.leaseKey,
      client: params.client,
      handle,
      ...(params.prepared?.cleanup && { cleanup: params.prepared.cleanup }),
      conversations,
      conversationSessions: new Map<string, Set<string>>(),
      activeConversation: params.conversationKey ?? null,
      busy: true,
      idleTimer: null,
      closing: null,
    };
    entryRef = entry;
    servers.set(params.key, entry);
    return entry;
  };

  const prepareOpenCodeForPool = async (run: OpenCodeConversation): Promise<AcpPreparedRun> => {
    const environment = await processes.environment();
    return OPENCODE_ACP_PROGRAM.prepareRun(run, environment);
  };

  return joinPrewarms<AcpSharedServerPool>({
    async prewarm(request): Promise<AcpPrewarmResult> {
      if (request.signal?.aborted) return { kind: "failed" };
      const launchKey = launchModeKeyOf(request.client, request.startMode);
      const key = poolServerKey(request.client, request.path, request.leaseKey, launchKey);
      const existing = servers.get(key);
      if (existing?.handle.proc.alive() && existing.handle.initialized) {
        if (!existing.busy) scheduleIdle(existing);
        return { kind: "ready", version: existing.handle.agentVersion || (request.version ?? "") };
      }
      if (existing && !existing.busy) {
        await closeEntry(existing);
      }

      const pendingDone = Promise.withResolvers<void>();
      const pending: PendingAcpStart = {
        client: request.client,
        key,
        ...(request.conversationKey !== undefined && { conversationKey: request.conversationKey }),
        abort: new AbortController(),
        cancelled: false,
        done: pendingDone.promise,
        resolveDone: pendingDone.resolve,
      };
      pendingStarts.add(pending);
      const timeout = AbortSignal.timeout(PREWARM_TIMEOUT_MS);
      const signal = request.signal
        ? AbortSignal.any([request.signal, pending.abort.signal, timeout])
        : AbortSignal.any([pending.abort.signal, timeout]);
      const aborted = () => pending.cancelled || signal.aborted;

      let entry: PooledAcpServer | null = null;
      let preparedOwned: Extract<AcpPreparedRun, { kind: "ready" }> | undefined;
      try {
        let args: readonly string[];
        let env: Record<string, string>;
        let clientCapabilities: Record<string, unknown>;

        if (request.client === "opencode") {
          const prepared = await prepareOpenCodeForPool({
            path: request.path,
            cwd: request.cwd,
            server: request.server,
            instructions: request.instructions,
            prompt: "",
            session: null,
            kept: async () => undefined,
            own: { ask: async () => "deny" },
            signal,
            maxBytes: MAX_LINE_BYTES,
            stallMs: PREWARM_TIMEOUT_MS,
            ...(request.version !== undefined && { version: request.version }),
            ...(request.scratchRoot !== undefined && { scratchRoot: request.scratchRoot }),
            ...(request.processes !== undefined && { processes: request.processes }),
          });
          if (aborted()) {
            if (prepared.kind === "ready") await prepared.cleanup?.();
            return { kind: "failed" };
          }
          if (prepared.kind === "failed") return { kind: "fallback" };
          preparedOwned = prepared;
          args = prepared.args;
          env = prepared.env;
          clientCapabilities = prepared.clientCapabilities ?? {};
        } else {
          const spec = staticSpawnSpec(request.client, launchKey);
          args = spec.args;
          env = spec.env;
          clientCapabilities = spec.clientCapabilities;
        }

        if (aborted()) {
          await preparedOwned?.cleanup?.();
          return { kind: "failed" };
        }

        try {
          entry = await spawnEntry({
            key,
            leaseKey: request.leaseKey,
            client: request.client,
            path: request.path,
            spawnCwd: (await poolCwdOf(request.client, request.cwd)) || tmpdir(),
            args,
            env,
            ...(preparedOwned !== undefined && { prepared: preparedOwned }),
            ...(request.processes !== undefined && { notedProcesses: request.processes }),
            ...(request.conversationKey !== undefined && {
              conversationKey: request.conversationKey,
            }),
            shouldAbort: aborted,
          });
        } catch {
          await preparedOwned?.cleanup?.();
          return { kind: "failed" };
        }
        if (entry === null) return { kind: "failed" };

        const activeEntry = entry;
        let initInfo: { caps: Record<string, unknown>; version: string } | null = null;
        try {
          await activeEntry.handle.proc.runTurn<OwnAiEnd>({
            signal,
            kept: keptBytes(MAX_LINE_BYTES),
            lineMaxBytes: MAX_LINE_BYTES,
            counted: () => false,
            begin() {
              activeEntry.handle.rpc.request(
                "initialize",
                {
                  protocolVersion: 1,
                  clientCapabilities,
                  clientInfo: { name: "incarnamind", version: "1" },
                },
                (message) => {
                  if (message.error !== undefined || object(message.result).protocolVersion !== 1) {
                    throw new Error(
                      `${agentNameOf(request.client)} didn't take the ACP handshake.`,
                    );
                  }
                  const result = object(message.result);
                  initInfo = {
                    caps: object(result.agentCapabilities),
                    version: text(object(result.agentInfo).version),
                  };
                  return { kind: "finished", reply: "" };
                },
              );
            },
            onMessage(message) {
              const method = text(message.method);
              if (method !== "" && "id" in message) {
                if (method === "session/request_permission") {
                  activeEntry.handle.rpc.respond(message.id, { outcome: { outcome: "cancelled" } });
                } else {
                  activeEntry.handle.rpc.unsupported(message.id, method);
                }
                return undefined;
              }
              if (method === "") {
                return activeEntry.handle.rpc.answered(message)?.value;
              }
              return undefined;
            },
          });
          if (initInfo === null || aborted() || servers.get(key) !== activeEntry) {
            await closeEntry(activeEntry);
            return { kind: "failed" };
          }
          const resolvedInit: { caps: Record<string, unknown>; version: string } = initInfo;
          activeEntry.handle.initialized = true;
          activeEntry.handle.agentCapabilities = resolvedInit.caps;
          activeEntry.handle.agentVersion = resolvedInit.version || (request.version ?? "");
          activeEntry.busy = false;
          activeEntry.activeConversation = null;
          scheduleIdle(activeEntry);
          return { kind: "ready", version: activeEntry.handle.agentVersion };
        } catch {
          await closeEntry(activeEntry);
          return { kind: "failed" };
        }
      } finally {
        pendingStarts.delete(pending);
        pending.resolveDone();
      }
    },

    async run<TRun extends AcpConversationRun>(
      client: AcpPoolClient,
      program: AcpProgram<TRun>,
      request: TRun & { leaseKey: string; conversationKey: string },
    ): Promise<OwnAiEnd> {
      const launchKey = launchModeKeyOf(client, request.modes?.start);
      const key = poolServerKey(client, request.path, request.leaseKey, launchKey);
      const registerPending = (): PendingAcpStart => {
        const pendingDone = Promise.withResolvers<void>();
        const created: PendingAcpStart = {
          client,
          key,
          conversationKey: request.conversationKey,
          abort: new AbortController(),
          cancelled: false,
          done: pendingDone.promise,
          resolveDone: pendingDone.resolve,
        };
        pendingStarts.add(created);
        return created;
      };
      let entry = servers.get(key);
      let replacementPending: PendingAcpStart | null = null;
      if (entry) {
        if (entry.busy) {
          return runAcpConversation(program, await poolRequestWithCwd(client, request));
        }
        const warmMutated =
          request.modes?.start === undefined &&
          (request.session !== null
            ? entry.handle.loadedSessions.get(request.session)?.modeMutated === true
            : [...entry.handle.loadedSessions.values()].some((each) => each.modeMutated));
        const toolsOk = request.toolsAlive?.() ?? true;
        if (!entry.handle.proc.alive() || !toolsOk || warmMutated) {
          replacementPending = registerPending();
          try {
            await closeEntry(entry);
          } catch (error) {
            pendingStarts.delete(replacementPending);
            replacementPending.resolveDone();
            throw error;
          }
          entry = undefined;
        } else {
          clearIdle(entry);
          entry.busy = true;
          entry.activeConversation = request.conversationKey;
        }
      }

      let spawnedFresh = false;
      if (!entry) {
        const pending = replacementPending ?? registerPending();
        const aborted = () => pending.cancelled || request.signal.aborted;
        try {
          for (const other of [...servers.values()]) {
            if (
              other.client === client &&
              (other.leaseKey === request.leaseKey ||
                other.conversations.has(request.conversationKey)) &&
              other.key !== key &&
              !other.busy
            ) {
              await closeEntry(other);
            }
          }
          if (aborted()) {
            if (request.signal.aborted) throw request.signal.reason;
            return { kind: "failed", reason: "other" };
          }
          let preparedOwned: Extract<AcpPreparedRun, { kind: "ready" }> | undefined;
          let args: readonly string[];
          let env: Record<string, string>;
          if (client === "opencode") {
            const environment = await processes.environment();
            const prepared = await program.prepareRun(request, environment);
            if (aborted()) {
              if (prepared.kind === "ready") await prepared.cleanup?.();
              if (request.signal.aborted) throw request.signal.reason;
              return { kind: "failed", reason: "other" };
            }
            if (prepared.kind === "failed") return prepared;
            preparedOwned = prepared;
            args = prepared.args;
            env = prepared.env;
          } else {
            const spec = staticSpawnSpec(client, launchKey);
            args = spec.args;
            env = spec.env;
          }
          try {
            const spawned = await spawnEntry({
              key,
              leaseKey: request.leaseKey,
              client,
              path: request.path,
              spawnCwd: await poolSpawnCwdOf(client, request.cwd, dirname),
              args,
              env,
              ...(preparedOwned !== undefined && { prepared: preparedOwned }),
              ...(request.processes !== undefined && { notedProcesses: request.processes }),
              conversationKey: request.conversationKey,
              shouldAbort: aborted,
            });
            if (spawned === null) {
              if (request.signal.aborted) throw request.signal.reason;
              return { kind: "failed", reason: "other" };
            }
            entry = spawned;
            spawnedFresh = true;
          } catch (error) {
            await preparedOwned?.cleanup?.();
            throw error;
          }
        } finally {
          pendingStarts.delete(pending);
          pending.resolveDone();
        }
      }

      if (client === "opencode" && entry.handle.prepared !== undefined) {
        const environment = await processes.environment();
        entry.handle.turnCallbacks = bindOpenCodeTurnCallbacks(
          request as unknown as OpenCodeConversation,
          entry.handle.prepared.raisedToolOutput === true,
          environment,
        );
      }

      entry.conversations.add(request.conversationKey);
      const sessionsBefore = new Set(entry.handle.loadedSessions.keys());
      const recordConvSessions = () => {
        const convSessions =
          entry.conversationSessions.get(request.conversationKey) ?? new Set<string>();
        if (request.session !== null && entry.handle.loadedSessions.has(request.session)) {
          convSessions.add(request.session);
        }
        for (const id of entry.handle.loadedSessions.keys()) {
          if (!sessionsBefore.has(id)) convSessions.add(id);
        }
        if (convSessions.size > 0) {
          entry.conversationSessions.set(request.conversationKey, convSessions);
        }
      };
      try {
        const waitTools = request.waitForToolsListed;
        const end = await runAcpConversation(
          program,
          {
            ...request,
            ...(client === "antigravity" && { cwd: await poolCwdOf(client, request.cwd) }),
            ...(spawnedFresh && waitTools && { waitForToolsListed: (sig) => waitTools(sig, true) }),
            stopGraceMs: request.stopGraceMs ?? stopGraceMs,
          },
          entry.handle,
        );
        recordConvSessions();
        const keepWarm =
          end.kind === "finished" &&
          !end.backgroundStopped &&
          !end.endedAtAsk &&
          !end.stoppedAnswering &&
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
        recordConvSessions();
        const graceful = entry.handle.lastTurnGracefulStop === true;
        entry.handle.lastTurnGracefulStop = false;
        if (
          graceful &&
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

    async close(
      client?: AcpPoolClient,
      conversationKey?: string,
      closeOptions?: { idleOnly?: boolean },
    ) {
      if (closeOptions?.idleOnly) {
        const toClose: PooledAcpServer[] = [];
        for (const [key, entry] of [...servers.entries()]) {
          if (client !== undefined && entry.client !== client) continue;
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
      const matchingPending = [...pendingStarts].filter((each) => {
        if (client !== undefined && each.client !== client) return false;
        if (conversationKey !== undefined && each.conversationKey !== conversationKey) return false;
        return true;
      });
      for (const each of matchingPending) {
        each.cancelled = true;
        each.abort.abort();
      }
      const toClose: PooledAcpServer[] = [];
      for (const entry of [...servers.values(), ...retiring]) {
        if (client !== undefined && entry.client !== client) continue;
        if (conversationKey !== undefined) {
          if (!entry.conversations.has(conversationKey)) continue;
          entry.conversations.delete(conversationKey);
          const sessions = entry.conversationSessions.get(conversationKey);
          if (sessions) {
            for (const sessionId of sessions) entry.handle.loadedSessions.delete(sessionId);
            entry.conversationSessions.delete(conversationKey);
          }
          if (entry.busy && entry.activeConversation !== conversationKey) continue;
          if (entry.activeConversation === conversationKey || entry.conversations.size === 0) {
            toClose.push(entry);
          }
        } else {
          toClose.push(entry);
        }
      }
      await Promise.all([
        ...toClose.map((entry) => closeEntry(entry)),
        ...matchingPending.map((each) => each.done),
      ]);
      if (conversationKey === undefined) {
        const residual = [...servers.values(), ...retiring].filter(
          (entry) => client === undefined || entry.client === client,
        );
        await Promise.all(residual.map((entry) => closeEntry(entry)));
      }
    },

    hasWarmLease(client: AcpPoolClient, leaseKey: string) {
      for (const entry of servers.values()) {
        if (
          entry.client === client &&
          entry.leaseKey === leaseKey &&
          !entry.busy &&
          entry.handle.proc.alive()
        ) {
          return true;
        }
      }
      return false;
    },

    size(client?: AcpPoolClient) {
      if (client === undefined) return servers.size;
      let count = 0;
      for (const entry of servers.values()) {
        if (entry.client === client) count += 1;
      }
      return count;
    },
  });
}
