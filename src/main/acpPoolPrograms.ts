/**
 * Per-client program definitions and static spawn specs for the shared ACP warm server pool
 * (./acpSharedServerPool).
 */
import { SERVER_KEY } from "../core/agents/clients";
import { KIMI_ACP_PROGRAM } from "./kimiAcp";
import { OPENCODE_ACP_PROGRAM } from "./opencodeAcp";
import { QWEN_ACP_PROGRAM } from "./qwenAcp";

export type AcpPoolClient = "opencode" | "qwen-code" | "kimi-code";

export const ACP_POOL_PROGRAMS = {
  opencode: OPENCODE_ACP_PROGRAM,
  "qwen-code": QWEN_ACP_PROGRAM,
  "kimi-code": KIMI_ACP_PROGRAM,
} as const;

export const agentNameOf = (client: AcpPoolClient): string => ACP_POOL_PROGRAMS[client].agent;

export const staticSpawnSpec = (
  client: Exclude<AcpPoolClient, "opencode">,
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
  }
};
