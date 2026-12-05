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
import { SERVER_KEY } from "../core/agents/clients";
import type { AgentLaunch } from "../core/api";
import {
  type AcpConversationRun,
  type AcpLoadedSessionState,
  type AcpPreparedRun,
  type AcpProgram,
  type AcpWarmServerHandle,
  acpWriter,
  runAcpConversation,
} from "./acpAdapter";
import {
  MAX_LINE_BYTES,
  object,
  openPersistentJsonProcess,
  processes,
  wholeTree,
} from "./agentCommand";
import { keptBytes } from "./keptBytes";
import { KIMI_ACP_PROGRAM } from "./kimiAcp";
import { mergeOpenCodeConfig, readOpenCodePermissions } from "./opencode";
import { OPENCODE_ACP_PROGRAM, type OpenCodeConversation } from "./opencodeAcp";
import { QWEN_ACP_PROGRAM } from "./qwenAcp";

export type AcpPoolClient = "opencode" | "qwen-code" | "kimi-code";

export const WARM_ACP_IDLE_MS = 60_000;
const PREWARM_TIMEOUT_MS = 15_000;
const OPENCODE_SERVER = "incarnamind_note";

const text = (value: unknown) => (typeof value === "string" ? value : "");

interface PooledAcpServer {
  readonly key: string;
  readonly client: AcpPoolClient;
  readonly handle: AcpWarmServerHandle;
  readonly cleanup?: () => Promise<void>;
  readonly conversations: Set<string>;
  busy: boolean;
  idleTimer: ReturnType<typeof setTimeout> | null;
  closing: Promise<void> | null;
}

export interface AcpPrewarmRequest {
  client: AcpPoolClient;
  path: string;
  cwd: string;
  server: AgentLaunch;
  leaseKey: string;
  instructions: string;
  version?: string;
  scratchRoot?: string;
  processes?: string;
  signal?: AbortSignal;
}

export type AcpPrewarmResult =
  | { kind: "ready"; version: string }
  | { kind: "fallback" }
  | { kind: "failed" };

export interface AcpSharedServerPool {
  prewarm(request: AcpPrewarmRequest): Promise<AcpPrewarmResult>;
  run<TRun extends AcpConversationRun>(
    client: AcpPoolClient,
    program: AcpProgram<TRun>,
    request: TRun & { leaseKey: string; conversationKey: string },
  ): Promise<OwnAiEnd>;
  close(client?: AcpPoolClient, conversationKey?: string): Promise<void>;
  size(client?: AcpPoolClient): number;
}

const agentNameOf = (client: AcpPoolClient) =>
  client === "opencode" ? "OpenCode" : client === "qwen-code" ? "Qwen Code" : "Kimi Code";

const staticSpawnSpec = (
  client: Exclude<AcpPoolClient, "opencode">,
): {
  args: readonly string[];
  env: Record<string, string>;
  clientCapabilities: Record<string, unknown>;
} =>
  client === "qwen-code"
    ? {
        args: ["--acp", "--disable-mcp-server", SERVER_KEY],
        env: {
          QWEN_USAGE_STATISTICS_ENABLED: "false",
          QWEN_TELEMETRY_ENABLED: "false",
          QWEN_CODE_SKIP_UPDATE_CHECK_ONCE: "true",
        },
        clientCapabilities: {},
      }
    : {
        args: ["acp"],
        env: {
          KIMI_CODE_TRUST_WORKSPACE: "1",
        },
        clientCapabilities: {},
      };

export function createAcpSharedServerPool(options: { idleMs?: number } = {}): AcpSharedServerPool {
  const idleMs = options.idleMs ?? WARM_ACP_IDLE_MS;
  const servers = new Map<string, PooledAcpServer>();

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

  const keyOf = (client: AcpPoolClient, path: string, leaseKey: string) =>
    `${client}\u0000${path}\u0000${leaseKey}`;

  const spawnEntry = async (params: {
    key: string;
    client: AcpPoolClient;
    path: string;
    spawnCwd: string;
    args: readonly string[];
    env: Record<string, string>;
    prepared?: Extract<AcpPreparedRun, { kind: "ready" }>;
    notedProcesses?: string;
  }): Promise<PooledAcpServer> => {
    const agent = agentNameOf(params.client);
    const child = await processes.spawn(params.path, [...params.args], {
      cwd: params.spawnCwd,
      env: params.env,
      processGroup: true,
    });
    const closed = new Promise((resolve) => child.once("close", resolve));
    const tree = wholeTree(child, closed, params.notedProcesses);

    let entryRef: PooledAcpServer | null = null;
    let rpcRef: ReturnType<typeof acpWriter<OwnAiEnd>> | null = null;
    const proc = openPersistentJsonProcess(child, {
      agent,
      end: tree.end,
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
      toolsReadyLatched: false,
      loadedSessions: new Map<string, AcpLoadedSessionState>(),
      close: () => (entryRef ? closeEntry(entryRef) : proc.close()),
    };
    const entry: PooledAcpServer = {
      key: params.key,
      client: params.client,
      handle,
      ...(params.prepared?.cleanup && { cleanup: params.prepared.cleanup }),
      conversations: new Set<string>(),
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

  const inspectModeForOpenCode = (
    run: OpenCodeConversation,
    environment: Readonly<Record<string, string | undefined>>,
  ): Extract<AcpPreparedRun, { kind: "ready" }>["inspectMode"] => {
    const inheritedConfigContent = environment.OPENCODE_CONFIG_CONTENT ?? "";
    const precheck = mergeOpenCodeConfig(environment.OPENCODE_CONFIG_CONTENT, OPENCODE_SERVER);
    const inspectConfigContent = precheck.kind === "ok" ? precheck.content : "";
    return (activeAgent, reportedVersion, signal) =>
      run.inspectPermissions
        ? run.inspectPermissions(
            activeAgent,
            inspectConfigContent,
            inheritedConfigContent,
            reportedVersion,
            signal,
          )
        : readOpenCodePermissions(
            run.path,
            run.cwd,
            activeAgent,
            reportedVersion,
            signal,
            undefined,
            inspectConfigContent,
          );
  };

  return {
    async prewarm(request): Promise<AcpPrewarmResult> {
      const key = keyOf(request.client, request.path, request.leaseKey);
      const existing = servers.get(key);
      if (existing?.handle.proc.alive() && existing.handle.initialized) {
        if (!existing.busy) scheduleIdle(existing);
        return { kind: "ready", version: existing.handle.agentVersion || (request.version ?? "") };
      }
      if (existing && !existing.busy) {
        await closeEntry(existing);
      }

      let args: readonly string[];
      let env: Record<string, string>;
      let clientCapabilities: Record<string, unknown>;
      let preparedOwned: Extract<AcpPreparedRun, { kind: "ready" }> | undefined;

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
          signal: request.signal ?? AbortSignal.timeout(PREWARM_TIMEOUT_MS),
          maxBytes: MAX_LINE_BYTES,
          maxReplyChars: 4000,
          stallMs: PREWARM_TIMEOUT_MS,
          ...(request.version !== undefined && { version: request.version }),
          ...(request.scratchRoot !== undefined && { scratchRoot: request.scratchRoot }),
          ...(request.processes !== undefined && { processes: request.processes }),
        });
        if (prepared.kind === "failed") return { kind: "fallback" };
        preparedOwned = prepared;
        args = prepared.args;
        env = prepared.env;
        clientCapabilities = prepared.clientCapabilities ?? {};
      } else {
        const spec = staticSpawnSpec(request.client);
        args = spec.args;
        env = spec.env;
        clientCapabilities = spec.clientCapabilities;
      }

      let entry: PooledAcpServer;
      try {
        entry = await spawnEntry({
          key,
          client: request.client,
          path: request.path,
          spawnCwd: request.cwd || tmpdir(),
          args,
          env,
          ...(preparedOwned !== undefined && { prepared: preparedOwned }),
          ...(request.processes !== undefined && { notedProcesses: request.processes }),
        });
      } catch {
        await preparedOwned?.cleanup?.();
        return { kind: "failed" };
      }

      const timeout = AbortSignal.timeout(PREWARM_TIMEOUT_MS);
      const signal = request.signal ? AbortSignal.any([request.signal, timeout]) : timeout;
      let initInfo: { caps: Record<string, unknown>; version: string } | null = null;
      try {
        await entry.handle.proc.runTurn<OwnAiEnd>({
          signal,
          kept: keptBytes(MAX_LINE_BYTES),
          lineMaxBytes: MAX_LINE_BYTES,
          counted: () => false,
          begin() {
            entry.handle.rpc.request(
              "initialize",
              {
                protocolVersion: 1,
                clientCapabilities,
                clientInfo: { name: "incarnamind", version: "1" },
              },
              (message) => {
                if (message.error !== undefined || object(message.result).protocolVersion !== 1) {
                  throw new Error(`${agentNameOf(request.client)} didn't take the ACP handshake.`);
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
                entry.handle.rpc.respond(message.id, { outcome: { outcome: "cancelled" } });
              } else {
                entry.handle.rpc.unsupported(message.id, method);
              }
              return undefined;
            }
            if (method === "") {
              return entry.handle.rpc.answered(message)?.value;
            }
            return undefined;
          },
        });
        if (initInfo === null) {
          await closeEntry(entry);
          return { kind: "failed" };
        }
        const resolvedInit: { caps: Record<string, unknown>; version: string } = initInfo;
        entry.handle.initialized = true;
        entry.handle.agentCapabilities = resolvedInit.caps;
        entry.handle.agentVersion = resolvedInit.version || (request.version ?? "");
        entry.busy = false;
        scheduleIdle(entry);
        return { kind: "ready", version: entry.handle.agentVersion };
      } catch {
        await closeEntry(entry);
        return { kind: "failed" };
      }
    },

    async run<TRun extends AcpConversationRun>(
      client: AcpPoolClient,
      program: AcpProgram<TRun>,
      request: TRun & { leaseKey: string; conversationKey: string },
    ): Promise<OwnAiEnd> {
      const key = keyOf(client, request.path, request.leaseKey);
      let entry = servers.get(key);
      if (entry) {
        if (entry.busy) {
          return runAcpConversation(program, request);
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
        let preparedOwned: Extract<AcpPreparedRun, { kind: "ready" }> | undefined;
        let args: readonly string[];
        let env: Record<string, string>;
        if (client === "opencode") {
          const environment = await processes.environment();
          const prepared = await program.prepareRun(request, environment);
          if (prepared.kind === "failed") return prepared;
          preparedOwned = prepared;
          args = prepared.args;
          env = prepared.env;
        } else {
          const spec = staticSpawnSpec(client);
          args = spec.args;
          env = spec.env;
        }
        try {
          entry = await spawnEntry({
            key,
            client,
            path: request.path,
            spawnCwd: dirname(request.cwd),
            args,
            env,
            ...(preparedOwned !== undefined && { prepared: preparedOwned }),
            ...(request.processes !== undefined && { notedProcesses: request.processes }),
          });
        } catch (error) {
          await preparedOwned?.cleanup?.();
          throw error;
        }
      }

      if (client === "opencode" && entry.handle.prepared !== undefined) {
        const environment = await processes.environment();
        entry.handle.inspectMode = inspectModeForOpenCode(
          request as unknown as OpenCodeConversation,
          environment,
        );
      }

      entry.conversations.add(request.conversationKey);
      try {
        const end = await runAcpConversation(program, request, entry.handle);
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

    async close(client?: AcpPoolClient, conversationKey?: string) {
      const matching = [...servers.values()].filter((entry) => {
        if (client !== undefined && entry.client !== client) return false;
        if (conversationKey !== undefined && !entry.conversations.has(conversationKey))
          return false;
        return true;
      });
      await Promise.all(matching.map((entry) => closeEntry(entry)));
    },

    size(client?: AcpPoolClient) {
      if (client === undefined) return servers.size;
      let count = 0;
      for (const entry of servers.values()) {
        if (entry.client === client) count += 1;
      }
      return count;
    },
  };
}

export const ACP_POOL_PROGRAMS = {
  opencode: OPENCODE_ACP_PROGRAM,
  "qwen-code": QWEN_ACP_PROGRAM,
  "kimi-code": KIMI_ACP_PROGRAM,
} as const;
