/**
 * Qwen Code settings for the general ACP adapter (./acpAdapter; #4049, ADR-0026, ADR-0032,
 * ADR-0034, ADR-0037).
 */
import { constants as fsConstants } from "node:fs";
import { chmod, lstat, mkdir, mkdtemp, open, realpath, rm, writeFile } from "node:fs/promises";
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
  type AcpToolAsks,
  acpStdioMcpServer,
  defaultAcpFailure,
  runAcpConversation,
  runAcpSealedCheck,
  sweepAcpRuns,
} from "./acpAdapter";
import { GENERAL_ACP_ASKS, questionOfAcp } from "./acpAsks";
import { formatAcpFirstPrompt, replaceWorkspaceSettingsFile } from "./acpManagedSettings";
import { object } from "./agentCommand";
import {
  buildQwenSealedEnv,
  inspectQwenManagedSettings,
  QWEN_BUILTIN_TOOLS,
  QWEN_SEALED_CHECK_VERSIONS,
  qwenVersion,
  writeQwenScratchHome,
} from "./qwen";

export const QWEN_SERVER = "incarnamind-note";

const CHECK_FOLDER_PREFIX = "incarnamind-qwen-check-";
const CHECK_MARK = ".incarnamind-qwen-check";

const text = (value: unknown) => (typeof value === "string" ? value : "");

/** Removes Qwen Code sealed-check scratch folders whose owning app is gone. */
export const sweepQwenRuns = (folder = tmpdir()): Promise<void> =>
  sweepAcpRuns(CHECK_FOLDER_PREFIX, CHECK_MARK, "Qwen Code", folder);

function classifyQwenError(error: unknown): OwnAiFailure {
  const message = text(object(error).message);
  if (/authentication|not authenticated|api key|login|credentials/i.test(message)) {
    return "signed-out";
  }
  return defaultAcpFailure(error);
}

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const errorCode = (error: unknown): string =>
  error instanceof Error && "code" in error ? String(error.code) : "";

async function readExistingQwenPermissions(
  cwd: string,
): Promise<{ ok: true; permissions?: Record<string, unknown> } | { ok: false; reason: string }> {
  let realCwd: string;
  try {
    realCwd = await realpath(cwd);
  } catch (error: unknown) {
    return { ok: false, reason: `unreadable workspace (${errorCode(error) || "error"})` };
  }
  const dir = join(realCwd, ".qwen");
  try {
    const dirStat = await lstat(dir);
    if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
      return { ok: false, reason: ".qwen is a symlink or not a directory" };
    }
    if ((await realpath(dir)) !== dir) {
      return { ok: false, reason: ".qwen resolved outside workspace" };
    }
  } catch (error: unknown) {
    if (errorCode(error) === "ENOENT") return { ok: true };
    return { ok: false, reason: `could not inspect .qwen (${errorCode(error) || "error"})` };
  }
  const target = join(dir, "settings.json");
  try {
    const targetStat = await lstat(target);
    if (targetStat.isSymbolicLink() || !targetStat.isFile()) {
      return { ok: false, reason: ".qwen/settings.json is a symlink or not a regular file" };
    }
  } catch (error: unknown) {
    if (errorCode(error) === "ENOENT") return { ok: true };
    return {
      ok: false,
      reason: `could not inspect .qwen/settings.json (${errorCode(error) || "error"})`,
    };
  }
  const flags =
    fsConstants.O_RDONLY |
    (typeof fsConstants.O_NOFOLLOW === "number" ? fsConstants.O_NOFOLLOW : 0);
  let handle: Awaited<ReturnType<typeof open>> | null = null;
  try {
    handle = await open(target, flags);
    const raw = await handle.readFile("utf8");
    const parsed: unknown = JSON.parse(raw);
    if (isPlainObject(parsed) && isPlainObject(parsed.permissions)) {
      return { ok: true, permissions: parsed.permissions };
    }
    return { ok: true };
  } catch {
    return { ok: true };
  } finally {
    if (handle !== null) await handle.close().catch(() => {});
  }
}

async function writeNoteWorkspaceSettings(cwd: string) {
  // Preserve only `permissions` that Qwen Code wrote when the User chose "Always allow in project"
  // while rewriting every other key so a prior turn cannot plant hooks, tools, or servers (#4049).
  const existing = await readExistingQwenPermissions(cwd);
  if (!existing.ok) return existing;
  const settings: Record<string, unknown> = {
    privacy: { usageStatisticsEnabled: false },
    telemetry: { enabled: false },
    model: { catalogRefresh: false },
    ...(existing.permissions !== undefined && { permissions: existing.permissions }),
  };
  return replaceWorkspaceSettingsFile(
    cwd,
    ".qwen",
    "settings.json",
    `${JSON.stringify(settings, null, 2)}\n`,
  );
}

async function prepareQwenRun(run: AcpConversationRun): Promise<AcpPreparedRun> {
  const written = await writeNoteWorkspaceSettings(run.cwd);
  if (!written.ok) {
    console.warn(`Qwen Code turn did not start: ${written.reason}.`);
    return { kind: "failed", reason: "unsafe-settings" };
  }
  return {
    kind: "ready",
    args: [
      "--acp",
      "--disable-mcp-server",
      SERVER_KEY,
      // Pre-allow IncarnaMind's per-session server per run without writing `~/.qwen/settings.json`.
      "--allowed-tools",
      `mcp__${QWEN_SERVER}__*`,
    ],
    env: {
      QWEN_USAGE_STATISTICS_ENABLED: "false",
      QWEN_TELEMETRY_ENABLED: "false",
      QWEN_CODE_SKIP_UPDATE_CHECK_ONCE: "true",
    },
    mcpServers: [acpStdioMcpServer(QWEN_SERVER, run.server)],
    instructions: { kind: "prompt", format: formatAcpFirstPrompt },
    inspectMode: async (activeMode) =>
      activeMode === "yolo" || activeMode === "auto" || activeMode === "auto-edit"
        ? activeMode
        : null,
  };
}

export interface QwenSealedCheckRun extends AcpSealedCheckRun {
  /** Override for managed system settings path (tests use a pretend system file in temp home). */
  systemSettingsPath?: string;
  /** Override for managed system defaults path (tests use a pretend defaults file in temp home). */
  systemDefaultsPath?: string;
}

async function prepareQwenSealedCheck(
  run: QwenSealedCheckRun,
  environment: Readonly<Record<string, string | undefined>>,
): Promise<AcpPreparedSealedCheck> {
  const managed = await inspectQwenManagedSettings(environment, QWEN_SERVER, {
    ...(run.systemSettingsPath !== undefined && { systemSettingsPath: run.systemSettingsPath }),
    ...(run.systemDefaultsPath !== undefined && { systemDefaultsPath: run.systemDefaultsPath }),
  });
  if (managed.kind === "blocked") {
    console.info(`Qwen Code sealed check unavailable: ${managed.reason}.`);
    return { kind: "failed", reason: "managed-settings" };
  }

  const scratchParent = run.scratchRoot ?? tmpdir();
  if (run.scratchRoot !== undefined) await mkdir(scratchParent, { recursive: true, mode: 0o700 });
  const scratch = await realpath(
    await mkdtemp(join(scratchParent, `${CHECK_FOLDER_PREFIX}${process.pid}-`)),
  );
  const cleanup = () =>
    rm(scratch, { recursive: true, force: true, maxRetries: 3 }).catch(() => {
      console.warn("Could not remove the temporary folder of a Qwen Code check run.");
    });

  try {
    await chmod(scratch, 0o700);
    await writeFile(join(scratch, CHECK_MARK), "", { mode: 0o600 });

    // Isolate Qwen's home, temp folder, and `.env` lookup inside `scratch`: setting `cwd` equal to
    // `HOME` (`scratchHome`) short-circuits Qwen's upward `findEnvFiles` climb before checking any
    // parent directory, even when folder trust is enabled (ADR-0037).
    const { scratchHome, scratchTmp, scratchQwenDir } = await writeQwenScratchHome(scratch);
    const sealedBaseEnv = buildQwenSealedEnv(environment, scratchHome, scratchTmp, scratchQwenDir);

    // Run `--version` on the exact same program, scratch home, and allowlisted environment as the
    // sealed Check so neither `CLI_VERSION` nor `~/.qwen/updates/npm` can skew the version gate.
    const checked = await qwenVersion(run.path, run.signal, {
      cwd: scratchHome,
      env: sealedBaseEnv,
    });
    if (checked.kind !== "ok") {
      await cleanup();
      return { kind: "failed", reason: "unsupported" };
    }
    if (!QWEN_SEALED_CHECK_VERSIONS.has(checked.version)) {
      console.info(
        `Qwen Code ${checked.version} runs no sealed check here; falling back to conversation.`,
      );
      await cleanup();
      return { kind: "failed", reason: "check-unsupported" };
    }

    const systemPromptFile = join(scratch, "system.md");
    await writeFile(systemPromptFile, run.instructions, { mode: 0o600 });

    const mcpFile = join(scratch, "mcp.json");
    // `--safe-mode` forces `toolSearchThreshold = 0`, deferring MCP tools unless `alwaysLoadTools`
    // is true. The grant token stays in child env only and is never written to `mcp.json`.
    await writeFile(
      mcpFile,
      `${JSON.stringify({
        mcpServers: {
          [QWEN_SERVER]: {
            command: run.server.command,
            args: [...run.server.args],
            alwaysLoadTools: true,
          },
        },
      })}\n`,
      { mode: 0o600 },
    );
    const args = [
      "--acp",
      "--safe-mode",
      "--approval-mode",
      "default",
      "--no-chat-recording",
      "--no-telemetry",
      "--mcp-config",
      mcpFile,
      "--allowed-mcp-server-names",
      QWEN_SERVER,
      // Pre-allow only the sealed Check's exact Tools on our server so Qwen never sends asks.
      ...run.tools.flatMap((tool) => ["--allowed-tools", `mcp__${QWEN_SERVER}__${tool}`]),
      ...QWEN_BUILTIN_TOOLS.flatMap((tool) => ["--exclude-tools", tool]),
    ];

    return {
      kind: "ready",
      args,
      env: buildQwenSealedEnv(environment, scratchHome, scratchTmp, scratchQwenDir, {
        ...run.server.env,
        QWEN_SYSTEM_MD: systemPromptFile,
      }),
      cwd: scratchHome,
      mcpServers: [],
      cleanup,
    };
  } catch (error) {
    await cleanup();
    throw error;
  }
}

const QWEN_ACP_ASKS: AcpToolAsks = {
  ...GENERAL_ACP_ASKS,
  question: (params, mergedToolCall, places, steering, server) =>
    questionOfAcp(params, mergedToolCall, places, steering, server, { scopeProgram: "qwen" }),
};

/** Qwen Code program settings for Note conversations over the general ACP adapter. */
export const QWEN_ACP_PROGRAM: AcpProgram = {
  agent: "Qwen Code",
  serverName: QWEN_SERVER,
  asks: QWEN_ACP_ASKS,
  defaultMode: "default",
  // Qwen's `auto` is a classifier mode, not full access; only `yolo` confirms Acts.
  permissionModes: {
    values: { ask: "default", acts: "yolo" },
    actsModes: new Set(["yolo"]),
  },
  classifyError: classifyQwenError,
  prepareRun: prepareQwenRun,
};

/** Qwen Code program settings for sealed background Checks over the general ACP adapter. */
export const QWEN_SEALED_CHECK_PROGRAM: AcpSealedCheckProgram = {
  agent: "Qwen Code",
  serverName: QWEN_SERVER,
  asks: GENERAL_ACP_ASKS,
  classifyError: classifyQwenError,
  prepareCheck: (run, env) => prepareQwenSealedCheck(run, env),
};

/** Runs a Note conversation turn on the User's own Qwen Code over ACP v1. */
export function runQwenConversation(run: AcpConversationRun): Promise<OwnAiEnd> {
  return runAcpConversation(QWEN_ACP_PROGRAM, run);
}

/** Runs a sealed background Check on the User's own Qwen Code over ACP v1 (version-gated). */
export function runQwenSealedCheck(run: QwenSealedCheckRun): Promise<OwnAiEnd> {
  return runAcpSealedCheck(
    {
      ...QWEN_SEALED_CHECK_PROGRAM,
      prepareCheck: (r, env) => prepareQwenSealedCheck({ ...run, ...r }, env),
    },
    run,
  );
}
