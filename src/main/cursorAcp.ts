/**
 * Cursor CLI (`cursor-agent acp` / `agent acp`) settings for the general ACP adapter
 * (./acpAdapter; #4049, ADR-0026, ADR-0034):
 * - Note conversations run `acp` in IncarnaMind's own conversation folder, attaching
 *   IncarnaMind's per-session grant server through `session/new` and never passing `--force`,
 *   `--yolo`, `--approve-mcps`, `--trust`, or `--auto-review`.
 * - A signed-out Cursor CLI answers `-32000` (`authRequired`, `"Run 'agent login' first"`) on
 *   `session/new`, which maps to `"signed-out"` so the Note tells the User plainly to sign in
 *   from Cursor CLI's own window (IncarnaMind never starts a sign-in).
 * - Sealed background Checks are not offered on Cursor CLI here; the Check button in a Note asks
 *   in the conversation instead, as Kimi Code does.
 */
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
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

/** Per-session server name in Cursor CLI Note conversations, distinct from standing `"incarnamind"`. */
export const CURSOR_CLI_NOTE_SERVER = NOTE_SESSION_SERVER;

const text = (value: unknown) => (typeof value === "string" ? value : "");

export function classifyCursorCliError(error: unknown): OwnAiFailure {
  const base = defaultAcpFailure(error);
  if (base !== "service") return base;
  const message = text(object(error).message);
  if (
    /authentication required|not authenticated|unauthenticated|authrequired|cursor_login|agent login|cursor-agent login|login required|please log ?in|log ?in to continue|cursor_api_key/i.test(
      message,
    )
  ) {
    return "signed-out";
  }
  return "service";
}

/**
 * Cursor CLI (`cursor-agent` 2026.12.04) strips `INCARNAMIND_HOSTED_RUN` from MCP server child
 * environments and ignores project `.cursor/mcp.json` overrides for standing user entries. Read
 * ONLY `~/.cursor/mcp.json` (never Cursor's sign-in) and fail closed if an enabled `incarnamind`
 * entry is present or the file cannot be read/parsed safely (#4049).
 */
export async function hasStandingCursorServer(home: string): Promise<boolean> {
  const path = join(home, ".cursor", "mcp.json");
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch (error: unknown) {
    const code = error instanceof Error && "code" in error ? String(error.code) : "";
    if (code === "ENOENT") return false;
    return true;
  }
  try {
    const parsed = JSON.parse(raw) as unknown;
    const servers = object(object(parsed).mcpServers);
    if (!(SERVER_KEY in servers)) return false;
    const entry = object(servers[SERVER_KEY]);
    if (entry.disabled === true || entry.enabled === false) return false;
    return true;
  } catch {
    return true;
  }
}

async function prepareCursorCliRun(
  run: AcpConversationRun,
  environment: Readonly<Record<string, string | undefined>>,
): Promise<AcpPreparedRun> {
  const home = environment.HOME || environment.USERPROFILE || homedir();
  if (await hasStandingCursorServer(home)) {
    return { kind: "failed", reason: "standing-server" };
  }
  return {
    kind: "ready",
    args: ["acp"],
    env: {},
    mcpServers: [acpStdioMcpServer(CURSOR_CLI_NOTE_SERVER, run.server)],
    instructions: { kind: "prompt", format: formatAcpFirstPrompt },
    inspectMode: async (activeMode) =>
      activeMode === "yolo" ||
      activeMode === "auto" ||
      activeMode === "auto_review" ||
      activeMode === "bypassPermissions" ||
      activeMode === "autoEdit" ||
      activeMode === "auto_edit" ||
      activeMode === "auto-edit"
        ? activeMode
        : null,
  };
}

/** Cursor CLI program settings for Note conversations over the general ACP adapter. */
export const CURSOR_CLI_ACP_PROGRAM: AcpProgram = {
  agent: "Cursor CLI",
  serverName: CURSOR_CLI_NOTE_SERVER,
  asks: GENERAL_ACP_ASKS,
  defaultMode: "agent",
  permissionModes: {
    // Cursor CLI exposes no full-access ACP mode that can be confirmed live (`agent`/`plan`/`ask`).
    values: { ask: "agent" },
    actsModes: new Set(),
    planModes: new Set(["plan", "ask"]),
  },
  classifyError: classifyCursorCliError,
  prepareRun: prepareCursorCliRun,
};

/** Runs a Note conversation turn on the User's own Cursor CLI over ACP v1. */
export function runCursorCliConversation(run: AcpConversationRun): Promise<OwnAiEnd> {
  return runAcpConversation(CURSOR_CLI_ACP_PROGRAM, run);
}
