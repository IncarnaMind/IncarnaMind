/**
 * Gemini CLI (`gemini --acp`) settings for the general ACP adapter (./acpAdapter; #4049,
 * ADR-0026, ADR-0034):
 * - Note conversations run `gemini --acp` in IncarnaMind's own conversation folder with
 *   `--allowed-mcp-server-names incarnamind_note` (so only IncarnaMind's per-session server starts
 *   without writing a workspace `.gemini/settings.json` that would override User exclusions),
 *   `--allowed-tools mcp_incarnamind_note_*`, `GEMINI_CLI_TRUST_WORKSPACE=true`, and
 *   `NO_BROWSER=true` (so Gemini CLI never launches a browser sign-in flow).
 * - Unauthenticated Gemini CLI either answers `-32000` (`Gemini API key is missing or not
 *   configured.` / `Authentication required`) on `session/new`, or (for uncredentialed
 *   `oauth-personal` with `NO_BROWSER=true`) emits a terminal authorization prompt on stdout; both
 *   map to `"signed-out"` so the Note tells the User plainly to sign in in Gemini CLI.
 * - If `GEMINI_RESTRICTED_MODE=true` is set in the login-shell environment, Gemini checks it before
 *   the trust variable and never starts our server, so `prepareGeminiRun` and `geminiStatus` refuse
 *   up front with `"restricted-mode"`.
 * - Sealed background Checks are not offered on Gemini CLI here; the Check button in a Note asks
 *   in the conversation instead, as Kimi Code does.
 */
import type { OwnAiEnd, OwnAiFailure } from "../core/adapters";
import { AGENT_TOOLS } from "../core/api";
import { NOTE_SESSION_SERVER } from "../shared/agentSocket";
import {
  type AcpConversationRun,
  type AcpPreparedRun,
  type AcpPreparedSealedCheck,
  type AcpProgram,
  type AcpSealedCheckProgram,
  type AcpSealedCheckRun,
  type AcpToolAsks,
  acpStdioMcpServer,
  defaultAcpFailure,
  missingAcpSession,
  runAcpConversation,
  runAcpSealedCheck,
} from "./acpAdapter";
import { actionOfAcpTool, directOurAcpTool, GENERAL_ACP_ASKS, questionOfAcp } from "./acpAsks";
import { createAcpCheckScratch } from "./acpCheckScratch";
import { writeGeminiCheckPolicy } from "./acpCheckSeal";
import { formatAcpFirstPrompt } from "./acpManagedSettings";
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
  actionOfTool: (toolCall, places, steering, server, options) =>
    actionOfAcpTool(toolCall, places, steering, server, {
      ...options,
      executeTitleIsCommand: true,
    }),
  // Real Gemini CLI 0.71.1 shell asks carry `kind: "execute"`, the command in `title`, and no
  // `rawInput` or `_meta`, so take the command from `title` for Gemini cards (#4049).
  question: (params, mergedToolCall, places, steering, server) =>
    questionOfAcp(params, mergedToolCall, places, steering, server, {
      executeTitleIsCommand: true,
      scopeProgram: "gemini",
    }),
};

const GEMINI_OAUTH_STDOUT_LINE =
  /please visit the following url to authorize|enter the authorization code/i;

/** Classifies Gemini CLI's terminal OAuth prompt emitted on stdout when uncredentialed with NO_BROWSER=true. */
export function classifyGeminiUnreadable(line: string): OwnAiFailure | null {
  return GEMINI_OAUTH_STDOUT_LINE.test(line) ? "signed-out" : null;
}

export function classifyGeminiError(error: unknown): OwnAiFailure {
  const base = defaultAcpFailure(error);
  if (base !== "service") return base;
  const message = text(object(error).message);
  if (
    /authentication required|not authenticated|unauthenticated|login required|please log ?in|log ?in to continue|oauth.*(?:required|expired)|sign in to.*gemini|gemini api key.*(?:missing|not configured)|please visit the following url to authorize|enter the authorization code|manual authorization is required|failed to authenticate with user code/i.test(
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

async function prepareGeminiRun(
  run: AcpConversationRun,
  environment: Readonly<Record<string, string | undefined>>,
): Promise<AcpPreparedRun> {
  if (environment.GEMINI_RESTRICTED_MODE === "true") {
    console.warn(
      "Gemini CLI turn did not start: GEMINI_RESTRICTED_MODE=true is set in the environment.",
    );
    return { kind: "failed", reason: "restricted-mode" };
  }
  return {
    kind: "ready",
    // Allow only IncarnaMind's per-session server (keeps standing `incarnamind` and any User
    // servers — including User-excluded ones — out without writing a workspace settings file).
    args: [
      "--acp",
      "--allowed-tools",
      `mcp_${GEMINI_NOTE_SERVER}_*`,
      "--allowed-mcp-server-names",
      GEMINI_NOTE_SERVER,
    ],
    // `GEMINI_CLI_TRUST_WORKSPACE=true` trusts the process so Gemini CLI starts our MCP server;
    // `NO_BROWSER=true` prevents Gemini CLI from opening a browser sign-in page if OAuth lacks credentials.
    env: {
      GEMINI_CLI_TRUST_WORKSPACE: "true",
      NO_BROWSER: "true",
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
  classifyUnreadable: classifyGeminiUnreadable,
  isMissingSession: isMissingGeminiSession,
  ignoreMessageChunk: (chunk) => GEMINI_MODE_UPDATE_CHUNK.test(chunk),
  prepareRun: prepareGeminiRun,
};

/** Runs a Note conversation turn on the User's own Gemini CLI over ACP v1. */
export function runGeminiConversation(run: AcpConversationRun): Promise<OwnAiEnd> {
  return runAcpConversation(GEMINI_ACP_PROGRAM, run);
}

async function prepareGeminiCheck(
  run: AcpSealedCheckRun,
  environment: Readonly<Record<string, string | undefined>>,
): Promise<AcpPreparedSealedCheck> {
  if (environment.GEMINI_RESTRICTED_MODE === "true") {
    return { kind: "failed", reason: "restricted-mode" };
  }
  const { cwd: scratchDir, cleanup } = await createAcpCheckScratch(
    "incarnamind-gemini-check-",
    run.scratchRoot,
  );
  let cwd: string;
  let policyPath: string;
  try {
    ({ cwd, policyPath } = await writeGeminiCheckPolicy(scratchDir, GEMINI_NOTE_SERVER));
  } catch (error) {
    await cleanup();
    throw error;
  }
  return {
    kind: "ready",
    args: [
      "--acp",
      "--approval-mode",
      "default",
      "--policy",
      policyPath,
      "--allowed-tools",
      `mcp_${GEMINI_NOTE_SERVER}_*`,
      "--allowed-mcp-server-names",
      GEMINI_NOTE_SERVER,
    ],
    env: {
      GEMINI_CLI_TRUST_WORKSPACE: "true",
      NO_BROWSER: "true",
    },
    cwd,
    mcpServers: [acpStdioMcpServer(GEMINI_NOTE_SERVER, run.server)],
    replaceEnv: false,
    instructionsInPrompt: true,
    allowOurToolsInPermission: true,
    cleanup,
  };
}

export const GEMINI_CHECK_PROGRAM: AcpSealedCheckProgram = {
  agent: "Gemini CLI",
  serverName: GEMINI_NOTE_SERVER,
  asks: GEMINI_ACP_ASKS,
  classifyError: classifyGeminiError,
  isMissingSession: isMissingGeminiSession,
  ignoreMessageChunk: (chunk) => GEMINI_MODE_UPDATE_CHUNK.test(chunk),
  prepareCheck: prepareGeminiCheck,
};

/** Runs one parallel whole-Note Check worker on Gemini CLI over ACP v1 (#4213). */
export function runGeminiCheck(run: AcpSealedCheckRun): Promise<OwnAiEnd> {
  return runAcpSealedCheck(GEMINI_CHECK_PROGRAM, run);
}
