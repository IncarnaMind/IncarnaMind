/**
 * Gemini CLI settings for the general ACP adapter (./acpAdapter; #4049, ADR-0026, ADR-0032,
 * ADR-0034):
 * - Note conversations run `gemini --acp` in IncarnaMind's own conversation folder, leaving all of
 *   the User's own set-up untouched (model, sign-in, approval mode, other servers, memory files,
 *   telemetry and update checks). Our per-session grant server is attached via ACP `session/new`
 *   under `"incarnamind"` (no underscore, matching Gemini's `parseMcpToolName`, and overriding any
 *   standing `incarnamind` server for the session only). Instructions travel on the first prompt so
 *   no workspace config file or `--skip-trust` flag is needed.
 * - Sealed background Checks run in a fresh IncarnaMind-owned scratch folder with workspace
 *   `tools.core = []` (allowlist), `skills.enabled = false`, `hooksConfig.enabled = false`,
 *   `experimental.autoMemory = false`, `general.enableAutoUpdate = false`, `telemetry.enabled = false`,
 *   `-e none`, `GEMINI_SYSTEM_MD`, and a User-tier `--policy` TOML allowing only the run's exact
 *   `mcp_incarnamind-note_<tool>` names (`priority = 500`, `4.500`) and denying `*`
 *   (`priority = 450`, `4.450`) so any machine-level System Settings or Admin Policy (Tier 5,
 *   `5.xxx`) stays untouched and always outranks our policy.
 */
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
  missingAcpSession,
  runAcpConversation,
  runAcpSealedCheck,
  sweepAcpRuns,
} from "./acpAdapter";
import { GENERAL_ACP_ASKS } from "./acpAsks";
import { object } from "./agentCommand";
import { geminiSystemSettingsPath, geminiVersion, inspectManagedSystemSettings } from "./gemini";

/** Per-session server name in Note conversations (no underscore; overrides standing `incarnamind`). */
export const GEMINI_NOTE_SERVER = SERVER_KEY;
/** Per-session server name in sealed background Checks (no underscore). */
export const GEMINI_CHECK_SERVER = "incarnamind-note";

const CHECK_FOLDER_PREFIX = "incarnamind-gemini-check-";
const CHECK_MARK = ".incarnamind-gemini-check";

const text = (value: unknown) => (typeof value === "string" ? value : "");

/** Removes Gemini CLI sealed-check scratch folders whose owning app is gone. */
export const sweepGeminiRuns = (folder = tmpdir()): Promise<void> =>
  sweepAcpRuns(CHECK_FOLDER_PREFIX, CHECK_MARK, "Gemini CLI", folder);

function classifyGeminiError(error: unknown): OwnAiFailure {
  const message = text(object(error).message);
  if (/api key is missing|authentication required|not authenticated|login/i.test(message)) {
    return "signed-out";
  }
  return defaultAcpFailure(error);
}

/**
 * Gemini CLI 0.71.1 reports a missing session on `session/load` as `-32603 Internal error` with
 * `data.details` naming `Invalid session identifier ... Searched for sessions`; other `-32603`
 * internal errors must stay service failures.
 */
export function isMissingGeminiSession(error: unknown): boolean {
  if (missingAcpSession(error)) return true;
  const { code, data } = object(error);
  const details = text(object(data).details);
  return code === -32603 && /Invalid session identifier[\s\S]*Searched for sessions/i.test(details);
}

/**
 * Policy TOML for a sealed Gemini CLI Check, passed through `--policy` (User tier 4) so any
 * system Admin policy (Tier 5) automatically outranks our allow rule while user policies in
 * `~/.gemini/policies` are replaced and `tools.core = []` (`4.24` deny-all) is cleanly outranked
 * only for this run's exact Check tools.
 *
 * Lists exact `mcp_<server>_<tool>` names rather than a `mcp_<server>_*` wildcard: tighter on our
 * own server, and avoids Gemini CLI 0.71.1's wildcard `_serverName` prefix mismatch where
 * `DiscoveredMCPToolInvocation` passes `mcp_<server>` while `matchesWildcard` expects `<server>`.
 */
export function geminiSealedPolicyToml(
  tools: readonly string[],
  serverName = GEMINI_CHECK_SERVER,
): string {
  const qualified = tools.map((tool) => `mcp_${serverName}_${tool}`);
  const lines: string[] = [];
  if (qualified.length > 0) {
    lines.push(
      "[[rule]]",
      `toolName = [${qualified.map((name) => JSON.stringify(name)).join(", ")}]`,
      'decision = "allow"',
      "priority = 500",
      "",
    );
  }
  lines.push("[[rule]]", 'toolName = "*"', 'decision = "deny"', "priority = 450", "");
  return lines.join("\n");
}

function formatGeminiFirstPrompt(instructions: string, prompt: string): string {
  const trimmed = instructions.trim();
  if (trimmed === "") return prompt;
  return `<instructions>\n${trimmed}\n</instructions>\n\n${prompt}`;
}

async function suppressStandingIncarnaMind(cwd: string): Promise<void> {
  const dir = join(cwd, ".gemini");
  const file = join(dir, "settings.json");
  let existing: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(await readFile(file, "utf8"));
    if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
      existing = parsed as Record<string, unknown>;
    }
  } catch {
    // Absent or unreadable: start fresh inside IncarnaMind's own conversation folder.
  }
  const existingServers = object(existing.mcpServers);
  const next = {
    ...existing,
    mcpServers: {
      ...existingServers,
      [SERVER_KEY]: { command: "", url: "", httpUrl: "" },
    },
  };
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await writeFile(file, JSON.stringify(next, null, 2), { mode: 0o600 });
}

async function prepareGeminiRun(run: AcpConversationRun): Promise<AcpPreparedRun> {
  await suppressStandingIncarnaMind(run.cwd);
  return {
    kind: "ready",
    args: ["--acp"],
    // Only trust IncarnaMind's own conversation folder (`run.cwd`) so the standing `incarnamind`
    // override above takes effect and MCP discovery connects our grant server even if the User
    // enabled folderTrust globally; never touches user settings, telemetry, auto-update, approval
    // mode, model, or other servers.
    env: {
      GEMINI_CLI_TRUST_WORKSPACE: "true",
    },
    mcpServers: [acpStdioMcpServer(GEMINI_NOTE_SERVER, run.server)],
    instructions: { kind: "prompt", format: formatGeminiFirstPrompt },
    inspectMode: async (activeMode) =>
      activeMode === "yolo" || activeMode === "autoEdit" || activeMode === "auto_edit"
        ? activeMode
        : null,
  };
}

export interface GeminiSealedCheckRun extends AcpSealedCheckRun {
  /** Override for managed system settings path (tests use a pretend system file in temp home). */
  systemSettingsPath?: string;
  /** Extra admin policy directory paths (tests verify admin policy DENY beats our User-tier ALLOW). */
  extraAdminPolicyPaths?: readonly string[];
}

async function prepareGeminiSealedCheck(
  run: GeminiSealedCheckRun,
  environment: Readonly<Record<string, string | undefined>>,
): Promise<AcpPreparedSealedCheck> {
  const checked = await geminiVersion(run.path, run.signal);
  if (checked.kind !== "ok") return { kind: "failed", reason: "unsupported" };

  const systemPath = run.systemSettingsPath ?? geminiSystemSettingsPath(environment);
  const managed = await inspectManagedSystemSettings(systemPath, GEMINI_CHECK_SERVER);
  if (managed.kind === "blocked") {
    console.info(`Gemini CLI sealed check unavailable: ${managed.reason}.`);
    return { kind: "failed", reason: "unsupported" };
  }

  const scratch = await mkdtemp(
    join(run.scratchRoot ?? tmpdir(), `${CHECK_FOLDER_PREFIX}${process.pid}-`),
  );
  const cleanup = () =>
    rm(scratch, { recursive: true, force: true, maxRetries: 3 }).catch(() => {
      console.warn("Could not remove the temporary folder of a Gemini CLI check run.");
    });

  try {
    await writeFile(join(scratch, CHECK_MARK), "", { mode: 0o600 });
    const geminiDir = join(scratch, ".gemini");
    await mkdir(geminiDir, { recursive: true, mode: 0o700 });
    const workspaceSettings: Record<string, unknown> = {
      tools: { core: [] },
      skills: { enabled: false },
      hooksConfig: { enabled: false },
      experimental: { autoMemory: false },
      general: { enableAutoUpdate: false },
      telemetry: { enabled: false },
      mcp: { allowed: [GEMINI_CHECK_SERVER] },
    };
    await writeFile(join(geminiDir, "settings.json"), JSON.stringify(workspaceSettings, null, 2), {
      mode: 0o600,
    });
    const policyFile = join(scratch, "sealed.toml");
    await writeFile(policyFile, geminiSealedPolicyToml(run.tools, GEMINI_CHECK_SERVER), {
      mode: 0o600,
    });
    const systemPromptFile = join(scratch, "system.md");
    await writeFile(systemPromptFile, run.instructions, { mode: 0o600 });

    const args = [
      "--acp",
      "-e",
      "none",
      "--policy",
      policyFile,
      "--allowed-mcp-server-names",
      GEMINI_CHECK_SERVER,
      ...(run.extraAdminPolicyPaths ?? []).flatMap((dir) => ["--admin-policy", dir]),
    ];

    return {
      kind: "ready",
      args,
      env: {
        // Trust only this fresh IncarnaMind-created scratch folder so `.gemini/settings.json`
        // (`tools.core = []`, hooks/skills/auto-memory/telemetry/auto-update off) applies while any
        // real system settings file still merges on top at highest priority.
        GEMINI_CLI_TRUST_WORKSPACE: "true",
        GEMINI_SYSTEM_MD: systemPromptFile,
      },
      cwd: scratch,
      mcpServers: [acpStdioMcpServer(GEMINI_CHECK_SERVER, run.server)],
      cleanup,
    };
  } catch (error) {
    await cleanup();
    throw error;
  }
}

/** Gemini CLI program settings for Note conversations over the general ACP adapter. */
export const GEMINI_ACP_PROGRAM: AcpProgram = {
  agent: "Gemini CLI",
  serverName: GEMINI_NOTE_SERVER,
  asks: GENERAL_ACP_ASKS,
  modelSetMethod: "session/set_model",
  defaultMode: "default",
  classifyError: classifyGeminiError,
  isMissingSession: isMissingGeminiSession,
  prepareRun: prepareGeminiRun,
};

/** Gemini CLI program settings for sealed background Checks over the general ACP adapter. */
export const GEMINI_SEALED_CHECK_PROGRAM: AcpSealedCheckProgram = {
  agent: "Gemini CLI",
  serverName: GEMINI_CHECK_SERVER,
  asks: GENERAL_ACP_ASKS,
  classifyError: classifyGeminiError,
  prepareCheck: (run, env) => prepareGeminiSealedCheck(run, env),
};

/** Runs a Note conversation turn on the User's own Gemini CLI over ACP v1. */
export function runGeminiConversation(run: AcpConversationRun): Promise<OwnAiEnd> {
  return runAcpConversation(GEMINI_ACP_PROGRAM, run);
}

/** Runs a sealed background Check on the User's own Gemini CLI over ACP v1. */
export function runGeminiSealedCheck(run: GeminiSealedCheckRun): Promise<OwnAiEnd> {
  return runAcpSealedCheck(
    {
      ...GEMINI_SEALED_CHECK_PROGRAM,
      prepareCheck: (r, env) => prepareGeminiSealedCheck({ ...run, ...r }, env),
    },
    run,
  );
}
