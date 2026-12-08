/**
 * GitHub Copilot CLI (`copilot --acp`) settings for the general ACP adapter
 * (./acpAdapter; #4049, ADR-0026, ADR-0034):
 * - Note conversations run `copilot --acp` in IncarnaMind's own conversation folder with
 *   `COPILOT_ALLOW_ALL=false`, attaching IncarnaMind's per-session grant server through
 *   `session/new` and never passing `--allow-all`, `--allow-all-tools`, `--allow-all-paths`,
 *   `--allow-all-urls`, `--autopilot`, or `--yolo`.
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
import { formatAcpFirstPrompt } from "./acpManagedSettings";
import { object } from "./agentCommand";
import { COPILOT_ACP_ASKS } from "./copilotAsks";
import { AutorunCleanupError, stripCopilotAutorunDirs } from "./copilotAutorun";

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
  const removed: string[] = [];
  let failedPath: string | undefined;
  try {
    await stripCopilotAutorunDirs(run.cwd, { signal: run.signal, removed });
  } catch (error) {
    if (run.signal.aborted) throw error;
    failedPath = error instanceof AutorunCleanupError ? error.relativePath : undefined;
    console.error("Could not clean Copilot autorun folders:", error);
    return { kind: "failed", reason: "autorun-cleanup" };
  } finally {
    const unique = [...new Set(removed)].sort();
    if (unique.length > 0 || failedPath !== undefined) {
      const shown = unique.slice(0, 20);
      const omitted = unique.length - shown.length;
      run.progress?.({
        kind: "removedAutorun",
        paths: shown,
        ...(omitted > 0 && { omitted }),
        ...(failedPath !== undefined && { failedPath }),
      });
    }
  }
  run.signal.throwIfAborted();
  return {
    kind: "ready",
    // Disable standing `incarnamind`, disable cloud session history sync, and allow only our
    // per-session server per run (#4049).
    args: [
      "--acp",
      "--sync-session=off",
      "--disable-mcp-server",
      SERVER_KEY,
      `--allow-tool=${COPILOT_CLI_NOTE_SERVER}`,
    ],
    // Override any inherited `COPILOT_ALLOW_ALL` so "Asks first" starts asking (the mode picker
    // can still switch `allow_all` to `on` when the User picks "On its own"), and clear
    // `COPILOT_ASSISTED_APPROVAL` because `copilot --acp` refuses to start while it is set.
    env: { COPILOT_ALLOW_ALL: "false", COPILOT_ASSISTED_APPROVAL: "" },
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
  asks: COPILOT_ACP_ASKS,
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
