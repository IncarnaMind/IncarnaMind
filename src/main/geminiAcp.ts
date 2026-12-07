/**
 * Gemini CLI (`gemini --acp`) settings for the general ACP adapter (./acpAdapter; #4049,
 * ADR-0026, ADR-0034):
 * - Note conversations run `gemini --acp` in IncarnaMind's own conversation folder, attaching
 *   IncarnaMind's per-session grant server through `session/new`.
 * - A signed-out Gemini CLI answers `-32000 Authentication required` on `session/new`, which maps
 *   to `"signed-out"` so the Note tells the User plainly to sign in from Gemini CLI's own window
 *   (IncarnaMind never starts a sign-in).
 * - Sealed background Checks are not offered on Gemini CLI here; the Check button in a Note asks
 *   in the conversation instead, as Kimi Code does.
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
import { formatAcpFirstPrompt, replaceWorkspaceSettingsFile } from "./acpManagedSettings";
import { object } from "./agentCommand";

/** Per-session server name in Gemini CLI Note conversations, distinct from standing `"incarnamind"`. */
export const GEMINI_NOTE_SERVER = NOTE_SESSION_SERVER;

const text = (value: unknown) => (typeof value === "string" ? value : "");

export function classifyGeminiError(error: unknown): OwnAiFailure {
  const base = defaultAcpFailure(error);
  if (base !== "service") return base;
  const message = text(object(error).message);
  if (
    /authentication required|not authenticated|unauthenticated|login required|please log ?in|log ?in to continue|oauth.*(?:required|expired)|sign in to.*gemini/i.test(
      message,
    )
  ) {
    return "signed-out";
  }
  return "service";
}

async function prepareGeminiRun(run: AcpConversationRun): Promise<AcpPreparedRun> {
  // Exclude any standing `incarnamind` entry in the conversation's own `.gemini/settings.json`
  // (refusing symlinks) in addition to the root `INCARNAMIND_HOSTED_RUN=1` shim check (#4049).
  const written = await replaceWorkspaceSettingsFile(
    run.cwd,
    ".gemini",
    "settings.json",
    `${JSON.stringify({ mcp: { excluded: [SERVER_KEY] } }, null, 2)}\n`,
  );
  if (!written.ok) {
    console.warn(`Gemini CLI turn did not start: ${written.reason}.`);
    return { kind: "failed", reason: "unsafe-settings" };
  }
  return {
    kind: "ready",
    // Per-run Policy Engine allowlist for our session server only (never standing settings or other servers).
    args: ["--acp", "--allowed-tools", `mcp_${GEMINI_NOTE_SERVER}_*`],
    env: {},
    mcpServers: [acpStdioMcpServer(GEMINI_NOTE_SERVER, run.server)],
    instructions: { kind: "prompt", format: formatAcpFirstPrompt },
    inspectMode: async (activeMode) =>
      activeMode === "yolo" ||
      activeMode === "auto" ||
      activeMode === "autoEdit" ||
      activeMode === "auto_edit" ||
      activeMode === "auto-edit"
        ? activeMode
        : null,
  };
}

/** Gemini CLI program settings for Note conversations over the general ACP adapter. */
export const GEMINI_ACP_PROGRAM: AcpProgram = {
  agent: "Gemini CLI",
  serverName: GEMINI_NOTE_SERVER,
  asks: GENERAL_ACP_ASKS,
  defaultMode: "default",
  permissionModes: {
    values: { ask: "default", acts: "yolo" },
    actsModes: new Set(["yolo"]),
  },
  classifyError: classifyGeminiError,
  prepareRun: prepareGeminiRun,
};

/** Runs a Note conversation turn on the User's own Gemini CLI over ACP v1. */
export function runGeminiConversation(run: AcpConversationRun): Promise<OwnAiEnd> {
  return runAcpConversation(GEMINI_ACP_PROGRAM, run);
}
