/**
 * GitHub Copilot CLI (`copilot --acp --stdio`) settings for the general ACP adapter
 * (./acpAdapter; #4049, ADR-0026, ADR-0034):
 * - Note conversations run `copilot --acp --stdio` in IncarnaMind's own conversation folder,
 *   attaching IncarnaMind's per-session grant server through `session/new` and never passing
 *   `--allow-all`, `--allow-all-tools`, `--allow-all-paths`, `--allow-all-urls`, `--autopilot`,
 *   or `--yolo`.
 * - A signed-out Copilot CLI maps to `"signed-out"` so the Note tells the User plainly to sign in
 *   from GitHub Copilot CLI's own window (IncarnaMind never starts a sign-in).
 * - Sealed background Checks are not offered on GitHub Copilot CLI here; the Check button in a
 *   Note asks in the conversation instead, as Kimi Code does.
 */
import type { OwnAiEnd, OwnAiFailure } from "../core/adapters";
import { SERVER_KEY } from "../core/agents/clients";
import { NOTE_SESSION_SERVER } from "../shared/agentSocket";
import {
  type AcpConversationRun,
  type AcpPreparedRun,
  type AcpProgram,
  acpStdioMcpServer,
  defaultAcpFailure,
  runAcpConversation,
} from "./acpAdapter";
import { GENERAL_ACP_ASKS } from "./acpAsks";
import { formatAcpFirstPrompt } from "./acpManagedSettings";
import { object } from "./agentCommand";

/** Per-session server name in GitHub Copilot CLI Note conversations, distinct from standing `"incarnamind"`. */
export const COPILOT_CLI_NOTE_SERVER = NOTE_SESSION_SERVER;

const text = (value: unknown) => (typeof value === "string" ? value : "");

export function classifyCopilotCliError(error: unknown): OwnAiFailure {
  const base = defaultAcpFailure(error);
  if (base !== "service") return base;
  const message = text(object(error).message);
  if (
    /authentication required|not authenticated|unauthenticated|copilot[- ]login|login required|please log ?in|log ?in to continue|gh_token|github_token/i.test(
      message,
    )
  ) {
    return "signed-out";
  }
  return "service";
}

async function prepareCopilotCliRun(run: AcpConversationRun): Promise<AcpPreparedRun> {
  return {
    kind: "ready",
    // Disable standing `incarnamind` and allow only our per-session server per run (#4049).
    args: [
      "--acp",
      "--stdio",
      "--disable-mcp-server",
      SERVER_KEY,
      "--allow-tool",
      COPILOT_CLI_NOTE_SERVER,
    ],
    env: {},
    mcpServers: [acpStdioMcpServer(COPILOT_CLI_NOTE_SERVER, run.server)],
    instructions: { kind: "prompt", format: formatAcpFirstPrompt },
    inspectMode: async (activeMode) =>
      activeMode === "on" ||
      activeMode === "yolo" ||
      activeMode === "auto" ||
      activeMode === "bypassPermissions" ||
      activeMode === "autoEdit" ||
      activeMode === "auto_edit" ||
      activeMode === "auto-edit"
        ? activeMode
        : null,
  };
}

/** GitHub Copilot CLI program settings for Note conversations over the general ACP adapter. */
export const COPILOT_CLI_ACP_PROGRAM: AcpProgram = {
  agent: "GitHub Copilot CLI",
  serverName: COPILOT_CLI_NOTE_SERVER,
  asks: GENERAL_ACP_ASKS,
  defaultMode: "off",
  permissionModes: {
    selector: { category: "permissions", id: "allow_all" },
    values: { ask: "off", acts: "on" },
    actsModes: new Set(["on"]),
    planModes: new Set(["plan", "https://agentclientprotocol.com/protocol/session-modes#plan"]),
  },
  classifyError: classifyCopilotCliError,
  prepareRun: prepareCopilotCliRun,
};

/** Runs a Note conversation turn on the User's own GitHub Copilot CLI over ACP v1. */
export function runCopilotCliConversation(run: AcpConversationRun): Promise<OwnAiEnd> {
  return runAcpConversation(COPILOT_CLI_ACP_PROGRAM, run);
}
