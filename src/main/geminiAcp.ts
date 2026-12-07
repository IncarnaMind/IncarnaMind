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
import { AGENT_TOOLS } from "../core/api";
import { NOTE_SESSION_SERVER } from "../shared/agentSocket";
import {
  type AcpConversationRun,
  type AcpPreparedRun,
  type AcpProgram,
  type AcpToolAsks,
  acpStdioMcpServer,
  defaultAcpFailure,
  missingAcpSession,
  runAcpConversation,
} from "./acpAdapter";
import { directOurAcpTool, GENERAL_ACP_ASKS, questionOfAcp } from "./acpAsks";
import { formatAcpFirstPrompt, replaceWorkspaceSettingsFile } from "./acpManagedSettings";
import { geminiCliMcpMetaOf } from "./acpToolNames";
import { object } from "./agentCommand";

/** Per-session server name in Gemini CLI Note conversations, distinct from standing `"incarnamind"`. */
export const GEMINI_NOTE_SERVER = NOTE_SESSION_SERVER;

const KNOWN_AGENT_TOOLS = new Set<string>(AGENT_TOOLS);
const GEMINI_MODE_UPDATE_CHUNK = /^\[MODE_UPDATE\]\s+\S+\s*$/;
const GEMINI_MCP_CALL_ID_SUFFIX = /^([a-z][a-z0-9_]*)__mcp_(.+)_\d+_\d+$/;

const text = (value: unknown) => (typeof value === "string" ? value : "");

/**
 * Recognizes IncarnaMind's own Tools in Gemini CLI `tool_call` updates, where real call ids have
 * the form `mcp_<server>_<tool>__mcp_<server>_<tool>_<ts>_<n>` with no `name` or `_meta`.
 */
export function geminiDirectOurTool(
  toolCall: Record<string, unknown>,
  server: string,
): string | null {
  const meta = geminiCliMcpMetaOf(toolCall);
  if (meta) return meta.server === server && KNOWN_AGENT_TOOLS.has(meta.tool) ? meta.tool : null;
  const base = directOurAcpTool(toolCall, server);
  if (base !== null) return base;
  const callId = text(toolCall.toolCallId);
  const prefix = `mcp_${server}_`;
  if (!callId.startsWith(prefix)) return null;
  const match = GEMINI_MCP_CALL_ID_SUFFIX.exec(callId.slice(prefix.length));
  const tool = match?.[1];
  if (!tool || match[2] !== `${server}_${tool}`) return null;
  return KNOWN_AGENT_TOOLS.has(tool) ? tool : null;
}

const GEMINI_ACP_ASKS: AcpToolAsks = {
  ...GENERAL_ACP_ASKS,
  directOurTool: geminiDirectOurTool,
  isOnlyOurServer: (toolCall, server) => geminiDirectOurTool(toolCall, server) !== null,
  // Real Gemini CLI 0.71.1 shell asks carry `kind: "execute"`, the command in `title`, and no
  // `rawInput` or `_meta`, so take the command from `title` for Gemini cards (#4049).
  question: (params, mergedToolCall, places, steering, server) =>
    questionOfAcp(params, mergedToolCall, places, steering, server, {
      executeTitleIsCommand: true,
    }),
};

export function classifyGeminiError(error: unknown): OwnAiFailure {
  const base = defaultAcpFailure(error);
  if (base !== "service") return base;
  const message = text(object(error).message);
  if (
    /authentication required|not authenticated|unauthenticated|login required|please log ?in|log ?in to continue|oauth.*(?:required|expired)|sign in to.*gemini|gemini api key.*(?:missing|not configured)/i.test(
      message,
    )
  ) {
    return "signed-out";
  }
  return "service";
}

export function isMissingGeminiSession(error: unknown): boolean {
  if (missingAcpSession(error)) return true;
  const rec = object(error);
  if (rec.code !== -32603) return false;
  const details = text(object(rec.data).details) || text(rec.message);
  return /invalid session identifier/i.test(details);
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
    // Trust only IncarnaMind's own conversation folder (`run.cwd`) so Gemini CLI starts our MCP
    // server and reads the workspace `.gemini/settings.json` standing-server exclusion.
    env: {
      GEMINI_CLI_TRUST_WORKSPACE: "true",
    },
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
  asks: GEMINI_ACP_ASKS,
  modelSetMethod: "session/set_model",
  defaultMode: "default",
  permissionModes: {
    values: { ask: "default", acts: "yolo" },
    actsModes: new Set(["yolo"]),
  },
  classifyError: classifyGeminiError,
  isMissingSession: isMissingGeminiSession,
  ignoreMessageChunk: (chunk) => GEMINI_MODE_UPDATE_CHUNK.test(chunk),
  prepareRun: prepareGeminiRun,
};

/** Runs a Note conversation turn on the User's own Gemini CLI over ACP v1. */
export function runGeminiConversation(run: AcpConversationRun): Promise<OwnAiEnd> {
  return runAcpConversation(GEMINI_ACP_PROGRAM, run);
}
