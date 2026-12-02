/**
 * Gemini CLI settings for the general ACP adapter (./acpAdapter; #4049, ADR-0026, ADR-0032,
 * ADR-0034, ADR-0037).
 */
import { chmod, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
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
import {
  formatAcpFirstPrompt,
  inspectManagedSystemSettings,
  isolatedHomeEnv,
  replaceWorkspaceSettingsFile,
} from "./acpManagedSettings";
import { object } from "./agentCommand";
import { GEMINI_SEALED_CHECK_VERSIONS, geminiSystemSettingsPath, geminiVersion } from "./gemini";

/** No underscore, matching Gemini's `parseMcpToolName`, and overrides any standing `incarnamind`. */
export const GEMINI_NOTE_SERVER = SERVER_KEY;
export const GEMINI_CHECK_SERVER = "incarnamind-note";

const CHECK_FOLDER_PREFIX = "incarnamind-gemini-check-";
const CHECK_MARK = ".incarnamind-gemini-check";

const text = (value: unknown) => (typeof value === "string" ? value : "");

/** Removes Gemini CLI sealed-check scratch folders whose owning app is gone. */
export const sweepGeminiRuns = (folder = tmpdir()): Promise<void> =>
  sweepAcpRuns(CHECK_FOLDER_PREFIX, CHECK_MARK, "Gemini CLI", folder);

function classifyGeminiError(error: unknown): OwnAiFailure {
  const message = text(object(error).message);
  if (/api key is missing|authentication required|not authenticated|api key/i.test(message)) {
    return "signed-out";
  }
  return defaultAcpFailure(error);
}

/**
 * Gemini CLI 0.71.1 reports a missing session on `session/load` as `-32603 Internal error` with
 * `data.details` naming `Invalid session identifier ... Searched for sessions`; other `-32603`
 * internal errors stay service failures.
 */
export function isMissingGeminiSession(error: unknown): boolean {
  if (missingAcpSession(error)) return true;
  const { code, data } = object(error);
  const details = text(object(data).details);
  return code === -32603 && /Invalid session identifier[\s\S]*Searched for sessions/i.test(details);
}

/**
 * User-tier `--policy` TOML for a sealed Gemini CLI Check (Tier 4), so Admin policies (Tier 5)
 * always outrank our allow rule. Lists exact `mcp_<server>_<tool>` names rather than a wildcard to
 * avoid Gemini 0.71.1's `mcp_<server>` vs `<server>` wildcard mismatch.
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

async function writeNoteWorkspaceSettings(cwd: string) {
  // Overwrite whole every turn without reading: a prior turn must never plant hooks, allowed tools,
  // or servers in this trusted conversation folder, and usage statistics stay off without touching
  // the User's own `~/.gemini/settings.json`.
  const settings = {
    privacy: { usageStatisticsEnabled: false },
    telemetry: { enabled: false },
    mcpServers: {
      [SERVER_KEY]: { command: "", url: "", httpUrl: "" },
    },
  };
  return replaceWorkspaceSettingsFile(
    cwd,
    ".gemini",
    "settings.json",
    JSON.stringify(settings, null, 2),
  );
}

async function prepareGeminiRun(run: AcpConversationRun): Promise<AcpPreparedRun> {
  const written = await writeNoteWorkspaceSettings(run.cwd);
  if (!written.ok) {
    console.warn(`Gemini CLI turn did not start: ${written.reason}.`);
    return { kind: "failed", reason: "unsafe-settings" };
  }
  return {
    kind: "ready",
    args: ["--acp"],
    // Trust only IncarnaMind's conversation folder so the standing-server override above applies.
    env: {
      GEMINI_CLI_TRUST_WORKSPACE: "true",
    },
    mcpServers: [acpStdioMcpServer(GEMINI_NOTE_SERVER, run.server)],
    instructions: { kind: "prompt", format: formatAcpFirstPrompt },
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
  if (!GEMINI_SEALED_CHECK_VERSIONS.has(checked.version)) {
    console.info(
      `Gemini CLI ${checked.version} runs no sealed check here; falling back to conversation.`,
    );
    return { kind: "failed", reason: "check-unsupported" };
  }

  const systemPath = run.systemSettingsPath ?? geminiSystemSettingsPath(environment);
  const managed = await inspectManagedSystemSettings(systemPath, GEMINI_CHECK_SERVER);
  if (managed.kind === "blocked") {
    console.info(`Gemini CLI sealed check unavailable: ${managed.reason}.`);
    return { kind: "failed", reason: "managed-settings" };
  }

  const scratch = await realpath(
    await mkdtemp(join(run.scratchRoot ?? tmpdir(), `${CHECK_FOLDER_PREFIX}${process.pid}-`)),
  );
  const cleanup = () =>
    rm(scratch, { recursive: true, force: true, maxRetries: 3 }).catch(() => {
      console.warn("Could not remove the temporary folder of a Gemini CLI check run.");
    });

  try {
    await chmod(scratch, 0o700);
    await writeFile(join(scratch, CHECK_MARK), "", { mode: 0o600 });

    // Isolate Gemini's home, temp folder, and upward `.env` search inside `scratch` so a sealed
    // Check never reads or writes `~/.gemini`, parent `.env` files, or the outer temp root
    // (chat logs, projects.json, global GEMINI.md, discoveryCommand, hooks, extensions,
    // gemini-client-error-*.json; ADR-0037).
    const scratchHome = join(scratch, "home");
    const scratchTmp = join(scratch, "tmp");
    const scratchHomeGemini = join(scratchHome, ".gemini");
    await mkdir(scratchHomeGemini, { recursive: true, mode: 0o700 });
    await mkdir(scratchTmp, { recursive: true, mode: 0o700 });
    await writeFile(
      join(scratchHomeGemini, "settings.json"),
      JSON.stringify(
        {
          security: { auth: { selectedType: "gemini-api-key" } },
          privacy: { usageStatisticsEnabled: false },
          telemetry: { enabled: false },
          general: { enableAutoUpdate: false },
        },
        null,
        2,
      ),
      { mode: 0o600 },
    );
    await writeFile(join(scratchHomeGemini, ".env"), "", { mode: 0o600 });
    await writeFile(join(scratchHome, ".env"), "", { mode: 0o600 });

    const geminiDir = join(scratch, ".gemini");
    await mkdir(geminiDir, { recursive: true, mode: 0o700 });
    const workspaceSettings: Record<string, unknown> = {
      tools: { core: [] },
      skills: { enabled: false },
      hooksConfig: { enabled: false },
      experimental: { autoMemory: false },
      general: { enableAutoUpdate: false },
      telemetry: { enabled: false },
      privacy: { usageStatisticsEnabled: false },
      mcp: { allowed: [GEMINI_CHECK_SERVER] },
    };
    await writeFile(join(geminiDir, "settings.json"), JSON.stringify(workspaceSettings, null, 2), {
      mode: 0o600,
    });
    // Empty `.env` files in `scratch` stop Gemini's upward `findEnvFile` climb on iteration 0.
    await writeFile(join(geminiDir, ".env"), "", { mode: 0o600 });
    await writeFile(join(scratch, ".env"), "", { mode: 0o600 });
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
        ...isolatedHomeEnv(scratchHome, scratchTmp),
        GEMINI_CLI_HOME: scratchHome,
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

/** Runs a sealed background Check on the User's own Gemini CLI over ACP v1 (version-gated). */
export function runGeminiSealedCheck(run: GeminiSealedCheckRun): Promise<OwnAiEnd> {
  return runAcpSealedCheck(
    {
      ...GEMINI_SEALED_CHECK_PROGRAM,
      prepareCheck: (r, env) => prepareGeminiSealedCheck({ ...run, ...r }, env),
    },
    run,
  );
}
