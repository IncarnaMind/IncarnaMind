/**
 * Qwen Code settings for the general ACP adapter (./acpAdapter; #4049, ADR-0026, ADR-0032,
 * ADR-0034):
 * - Note conversations run `qwen --acp --disable-mcp-server incarnamind --append-system-prompt …`
 *   in IncarnaMind's own conversation folder, leaving every other setting of the User's untouched
 *   (model, sign-in, approval mode, other MCP servers, memory files, telemetry, update checks).
 * - Sealed background Checks run ONLY on versions in `QWEN_SEALED_CHECK_VERSIONS` (`0.29.1`),
 *   where the complete built-in tool registry has been verified (`--safe-mode` ignores
 *   `--core-tools`), using `--safe-mode`, `--approval-mode default`, `--no-chat-recording`,
 *   `--no-telemetry`, `--allowed-mcp-server-names incarnamind-note`, `--system-prompt …`, and
 *   `--exclude-tools` for every built-in tool, while respecting any machine-level system settings.
 */
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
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
  runAcpConversation,
  runAcpSealedCheck,
  sweepAcpRuns,
} from "./acpAdapter";
import { GENERAL_ACP_ASKS } from "./acpAsks";
import { object } from "./agentCommand";
import { inspectManagedSystemSettings } from "./gemini";
import {
  QWEN_BUILTIN_TOOLS,
  QWEN_SEALED_CHECK_VERSIONS,
  qwenSystemSettingsPath,
  qwenVersion,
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

async function prepareQwenRun(run: AcpConversationRun): Promise<AcpPreparedRun> {
  return {
    kind: "ready",
    args: ["--acp", "--disable-mcp-server", SERVER_KEY, "--append-system-prompt", run.instructions],
    env: {},
    mcpServers: [acpStdioMcpServer(QWEN_SERVER, run.server)],
    instructions: { kind: "delivered" },
    inspectMode: async (activeMode) =>
      activeMode === "yolo" || activeMode === "auto" || activeMode === "auto-edit"
        ? activeMode
        : null,
  };
}

export interface QwenSealedCheckRun extends AcpSealedCheckRun {
  /** Override for managed system settings path (tests use a pretend system file in temp home). */
  systemSettingsPath?: string;
}

async function prepareQwenSealedCheck(
  run: QwenSealedCheckRun,
  environment: Readonly<Record<string, string | undefined>>,
): Promise<AcpPreparedSealedCheck> {
  const checked = await qwenVersion(run.path, run.signal);
  if (checked.kind !== "ok") return { kind: "failed", reason: "unsupported" };
  if (!QWEN_SEALED_CHECK_VERSIONS.has(checked.version)) {
    console.info(
      `Qwen Code ${checked.version} runs no sealed check here; falling back to conversation.`,
    );
    return { kind: "failed", reason: "check-unsupported" };
  }

  const systemPath = run.systemSettingsPath ?? qwenSystemSettingsPath(environment);
  const managed = await inspectManagedSystemSettings(systemPath, QWEN_SERVER);
  if (managed.kind === "blocked") {
    console.info(`Qwen Code sealed check unavailable: ${managed.reason}.`);
    return { kind: "failed", reason: "unsupported" };
  }

  const scratch = await mkdtemp(
    join(run.scratchRoot ?? tmpdir(), `${CHECK_FOLDER_PREFIX}${process.pid}-`),
  );
  const cleanup = () =>
    rm(scratch, { recursive: true, force: true, maxRetries: 3 }).catch(() => {
      console.warn("Could not remove the temporary folder of a Qwen Code check run.");
    });

  try {
    await chmod(scratch, 0o700);
    await writeFile(join(scratch, CHECK_MARK), "", { mode: 0o600 });
    const mcpFile = join(scratch, "mcp.json");
    // `--safe-mode` forces `toolSearchThreshold = 0`, deferring MCP tools behind `tool_search`
    // unless `alwaysLoadTools: true` is set. Qwen's stdio MCP transport inherits sanitized child
    // `process.env`, so the grant token stays strictly in the child env and is never written to
    // `mcp.json`.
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
      "--system-prompt",
      run.instructions,
      ...QWEN_BUILTIN_TOOLS.flatMap((tool) => ["--exclude-tools", tool]),
    ];

    return {
      kind: "ready",
      args,
      env: { ...run.server.env },
      cwd: scratch,
      mcpServers: [],
      cleanup,
    };
  } catch (error) {
    await cleanup();
    throw error;
  }
}

/** Qwen Code program settings for Note conversations over the general ACP adapter. */
export const QWEN_ACP_PROGRAM: AcpProgram = {
  agent: "Qwen Code",
  serverName: QWEN_SERVER,
  asks: GENERAL_ACP_ASKS,
  resumeMethod: "session/load",
  modelSetMethod: "session/set_config_option",
  defaultMode: "default",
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
