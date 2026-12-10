/**
 * Kimi Code CLI settings for the general ACP adapter (./acpAdapter; #4049, ADR-0026, ADR-0034):
 * - Note conversations run `kimi acp` in IncarnaMind's own conversation folder, leaving all of the
 *   User's own set-up untouched (model, sign-in, permission mode, other MCP servers, `AGENTS.md`,
 *   skills, and telemetry).
 * - Because Kimi Code merges user-level `~/.kimi-code/mcp.json` with project-level
 *   `.kimi-code/mcp.json` (project wins by server name) and only loads project-level MCP overrides
 *   when the workspace is trusted, IncarnaMind atomically replaces `.kimi-code/mcp.json` whole on
 *   every turn (`replaceWorkspaceSettingsFile`, refusing symlinks without spawning) with
 *   `{ mcpServers: { incarnamind: { enabled: false } } }` (zero grant token on disk) and sets
 *   `KIMI_CODE_TRUST_WORKSPACE=1` for that conversation folder only, then attaches the per-session
 *   grant server over ACP `session/new` / `session/load`.
 * - Sealed background Checks are not offered on Kimi Code 2.3.1: `kimi acp` exposes no allowlist or
 *   per-run switch to disable built-in tools and arbitrary standing MCP servers in `~/.kimi-code/mcp.json`.
 */
import type { OwnAiEnd, OwnAiFailure } from "../core/adapters";
import { SERVER_KEY } from "../core/agents/clients";
import {
  type AcpConversationRun,
  type AcpPreparedRun,
  type AcpPreparedSealedCheck,
  type AcpProgram,
  type AcpSealedCheckProgram,
  type AcpSealedCheckRun,
  acpStdioMcpServer,
  defaultAcpFailure,
  runAcpConversation,
  runAcpSealedCheck,
} from "./acpAdapter";
import { createAcpCheckScratch } from "./acpCheckScratch";
import { writeKimiCheckLocalRules } from "./acpCheckSeal";
import { formatAcpFirstPrompt, replaceWorkspaceSettingsFile } from "./acpManagedSettings";
import { object } from "./agentCommand";
import { KIMI_ACP_ASKS } from "./kimiAsks";

/** Per-session server name in Kimi Code Note conversations. */
export const KIMI_NOTE_SERVER = SERVER_KEY;

const text = (value: unknown) => (typeof value === "string" ? value : "");

function classifyKimiError(error: unknown): OwnAiFailure {
  const base = defaultAcpFailure(error);
  if (base !== "service") return base;
  const raw = object(error);
  const message = text(raw.message);
  if (
    /authentication required|not authenticated|login required|please log ?in|log ?in to continue|missing.*api key|no api key/i.test(
      message,
    )
  ) {
    return "signed-out";
  }
  return "service";
}

/**
 * Replaces `<cwd>/.kimi-code/mcp.json` whole every turn without reading prior contents so a prior
 * turn can never plant rogue servers or symlinks while suppressing any standing `incarnamind` entry
 * in `~/.kimi-code/mcp.json` with zero secrets written to disk.
 */
async function writeNoteWorkspaceMcp(cwd: string) {
  const content = `${JSON.stringify({ mcpServers: { [SERVER_KEY]: { enabled: false } } }, null, 2)}\n`;
  return replaceWorkspaceSettingsFile(cwd, ".kimi-code", "mcp.json", content);
}

async function prepareKimiRun(run: AcpConversationRun): Promise<AcpPreparedRun> {
  const written = await writeNoteWorkspaceMcp(run.cwd);
  if (!written.ok) {
    console.warn(`Kimi Code turn did not start: ${written.reason}.`);
    return { kind: "failed", reason: "unsafe-settings" };
  }
  return {
    kind: "ready",
    args: ["acp"],
    // Trust only IncarnaMind's own conversation folder (`run.cwd`) so the project-level
    // `.kimi-code/mcp.json` standing-server suppression applies in non-interactive ACP mode.
    env: {
      KIMI_CODE_TRUST_WORKSPACE: "1",
    },
    mcpServers: [acpStdioMcpServer(KIMI_NOTE_SERVER, run.server)],
    instructions: { kind: "prompt", format: formatAcpFirstPrompt },
    inspectMode: async (activeMode) =>
      activeMode === "yolo" || activeMode === "auto" ? activeMode : null,
  };
}

/** Kimi Code CLI program settings for Note conversations over the general ACP adapter. */
export const KIMI_ACP_PROGRAM: AcpProgram = {
  agent: "Kimi Code",
  serverName: KIMI_NOTE_SERVER,
  asks: KIMI_ACP_ASKS,
  defaultMode: "default",
  // Kimi 2.3.1's `auto` never asks; `yolo` still asks before risky commands.
  permissionModes: {
    values: { ask: "default", acts: "auto" },
    actsModes: new Set(["auto"]),
  },
  classifyError: classifyKimiError,
  prepareRun: prepareKimiRun,
};

/** Runs a Note conversation turn on the User's own Kimi Code CLI over ACP v1. */
export function runKimiConversation(run: AcpConversationRun): Promise<OwnAiEnd> {
  return runAcpConversation(KIMI_ACP_PROGRAM, run);
}

async function prepareKimiCheck(run: AcpSealedCheckRun): Promise<AcpPreparedSealedCheck> {
  const { cwd, cleanup } = await createAcpCheckScratch("incarnamind-kimi-check-", run.scratchRoot);
  const writtenMcp = await writeNoteWorkspaceMcp(cwd);
  const writtenRules = writtenMcp.ok ? await writeKimiCheckLocalRules(cwd) : writtenMcp;
  if (!writtenRules.ok) {
    await cleanup();
    return { kind: "failed", reason: "unsafe-settings" };
  }
  return {
    kind: "ready",
    args: ["acp"],
    env: { KIMI_CODE_TRUST_WORKSPACE: "1", KIMI_DISABLE_CRON: "1" },
    cwd,
    mcpServers: [acpStdioMcpServer(KIMI_NOTE_SERVER, run.server)],
    replaceEnv: false,
    instructionsInPrompt: true,
    allowOurToolsInPermission: true,
    desiredMode: "default",
    cleanup,
  };
}

export const KIMI_CHECK_PROGRAM: AcpSealedCheckProgram = {
  agent: "Kimi Code",
  serverName: KIMI_NOTE_SERVER,
  asks: KIMI_ACP_ASKS,
  classifyError: classifyKimiError,
  prepareCheck: prepareKimiCheck,
};

/** Runs one parallel whole-Note Check worker on Kimi Code CLI over ACP v1 (#4213). */
export function runKimiCheck(run: AcpSealedCheckRun): Promise<OwnAiEnd> {
  return runAcpSealedCheck(KIMI_CHECK_PROGRAM, run);
}
