/**
 * Per-client program definitions and static spawn specs for the shared ACP warm server pool
 * (./acpSharedServerPool).
 */
import type { OwnAiClient, OwnAiEnd } from "../core/adapters";
import { SERVER_KEY } from "../core/agents/clients";
import type { AgentLaunch } from "../core/api";
import type { AcpConversationRun, AcpProgram } from "./acpAdapter";
import { normalizeAcpConversationMode } from "./acpPermissionMode";
import {
  ANTIGRAVITY_ACP_PROGRAM,
  canonicalAntigravityCwd,
  runAntigravityConversation,
} from "./antigravityAcp";
import { KIMI_ACP_PROGRAM } from "./kimiAcp";
import { OPENCODE_ACP_PROGRAM } from "./opencodeAcp";
import { QWEN_ACP_PROGRAM } from "./qwenAcp";

export type AcpPoolClient = "opencode" | "qwen-code" | "kimi-code" | "antigravity";

export interface AcpPrewarmRequest {
  client: AcpPoolClient;
  path: string;
  cwd: string;
  server: AgentLaunch;
  leaseKey: string;
  startMode?: string;
  conversationKey?: string;
  instructions: string;
  version?: string;
  /** Rejects a kept-preflight prewarm if `initialize` reports a below-floor or changed version (#4213). */
  verifyVersion?: (version: string) => boolean;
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
  close(
    client?: AcpPoolClient,
    conversationKey?: string,
    options?: { idleOnly?: boolean },
  ): Promise<void>;
  hasWarmLease(client: AcpPoolClient, leaseKey: string): boolean;
  size(client?: AcpPoolClient): number;
}

export const ACP_POOL_PROGRAMS = {
  opencode: OPENCODE_ACP_PROGRAM,
  "qwen-code": QWEN_ACP_PROGRAM,
  "kimi-code": KIMI_ACP_PROGRAM,
  antigravity: ANTIGRAVITY_ACP_PROGRAM,
} as const;

export const isPooledOwnAiClient = (client: OwnAiClient): client is "opencode" | "antigravity" =>
  client === "opencode" || client === "antigravity";

export const agentNameOf = (client: AcpPoolClient): string => ACP_POOL_PROGRAMS[client].agent;

/** Cancels permission asks and rejects other RPC requests arriving on an idle or prewarming ACP server. */
export function replyIdleAcpRequest(
  rpc: {
    respond(id: unknown, result: unknown): void;
    unsupported(id: unknown, method: string): void;
  } | null,
  method: string,
  id: unknown,
): void {
  if (method === "session/request_permission") {
    rpc?.respond(id, { outcome: { outcome: "cancelled" } });
  } else {
    rpc?.unsupported(id, method);
  }
}

/** Resolves Antigravity's conversation folder through symlinks so it registers one workspace root (#4253). */
export const poolCwdOf = (client: AcpPoolClient, cwd: string): Promise<string> =>
  client === "antigravity" ? canonicalAntigravityCwd(cwd) : Promise.resolve(cwd);

export const poolSpawnCwdOf = (
  client: AcpPoolClient,
  cwd: string,
  fallbackParent: (path: string) => string,
): Promise<string> =>
  client === "antigravity" ? canonicalAntigravityCwd(cwd) : Promise.resolve(fallbackParent(cwd));

export const poolRequestWithCwd = async <TRun extends AcpConversationRun>(
  client: AcpPoolClient,
  request: TRun,
): Promise<TRun> =>
  client === "antigravity"
    ? { ...request, cwd: await canonicalAntigravityCwd(request.cwd) }
    : request;

/**
 * Distinguishes pooled servers whose launch flags depend on permission mode (`actsUsesLaunchFlag`),
 * so a server started with `--dangerously-skip-permissions` is never reused for "Asks first".
 */
export const launchModeKeyOf = (client: AcpPoolClient, startMode?: string): string => {
  if (client !== "antigravity") return "";
  return normalizeAcpConversationMode(startMode) === "acts" ? "acts" : "ask";
};

export const poolServerKey = (
  client: AcpPoolClient,
  path: string,
  leaseKey: string,
  launchKey: string,
): string =>
  launchKey === ""
    ? `${client}\u0000${path}\u0000${leaseKey}`
    : `${client}\u0000${path}\u0000${leaseKey}\u0000${launchKey}`;

export const staticSpawnSpec = (
  client: Exclude<AcpPoolClient, "opencode">,
  launchKey = "",
): {
  args: readonly string[];
  env: Record<string, string>;
  clientCapabilities: Record<string, unknown>;
} => {
  switch (client) {
    case "qwen-code":
      return {
        args: ["--acp", "--disable-mcp-server", SERVER_KEY],
        env: {
          QWEN_USAGE_STATISTICS_ENABLED: "false",
          QWEN_TELEMETRY_ENABLED: "false",
          QWEN_CODE_SKIP_UPDATE_CHECK_ONCE: "true",
        },
        clientCapabilities: {},
      };
    case "kimi-code":
      return {
        args: ["acp"],
        env: { KIMI_CODE_TRUST_WORKSPACE: "1" },
        clientCapabilities: {},
      };
    case "antigravity":
      return {
        args: launchKey === "acts" ? ["acp", "--dangerously-skip-permissions"] : ["acp"],
        env: {},
        clientCapabilities: {},
      };
  }
};

export function antigravityConversationRunner(
  pool: {
    run<TRun extends AcpConversationRun>(
      client: AcpPoolClient,
      program: AcpProgram<TRun>,
      request: TRun & { leaseKey: string; conversationKey: string },
    ): Promise<OwnAiEnd>;
  },
  leaseKey: string | undefined,
  conversationKey: string | undefined,
): (run: AcpConversationRun) => Promise<OwnAiEnd> {
  if (leaseKey === undefined || conversationKey === undefined) return runAntigravityConversation;
  return (run) =>
    pool.run("antigravity", ANTIGRAVITY_ACP_PROGRAM, {
      ...run,
      leaseKey,
      conversationKey,
    });
}
