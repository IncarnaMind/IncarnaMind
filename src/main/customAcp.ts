/**
 * User-configured command-line AI over ACP v1 ("Another program…" in Settings › AI; #4049,
 * ADR-0022, ADR-0026, ADR-0034):
 * - Splits the stored command into program + args (spawned directly without a shell on macOS/Linux
 *   and for `.exe` binaries on Windows; `.cmd`/`.bat` wrappers on Windows start via `cmd.exe`).
 * - Probes `initialize` in an isolated scratch home (no model call, no sign-in) to verify ACP v1
 *   and per-session MCP server support.
 * - Runs Note conversations over the general ACP adapter with per-session `incarnamind_note` server
 *   + `INCARNAMIND_HOSTED_RUN=1` standing-shim suppression, conversation-mode permission handling
 *   (every `session/request_permission` becomes a card in "Asks first", including our own Tools,
 *   because arbitrary commands have no standard per-run server trust flag), and Stop via
 *   `session/cancel`; never gets a sealed background Check.
 */
import { chmod, mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, isAbsolute, join } from "node:path";
import type { OwnAiEnd, OwnAiFailure, OwnAiStatus } from "../core/adapters";
import { sanitizeCustomProgramName } from "../core/agents/customAcpCore";
import type { CustomAcpProbeResult } from "../core/api";
import { NOTE_SESSION_SERVER } from "../shared/agentSocket";
import { splitCommand } from "../shared/splitCommand";
import {
  type AcpConversationRun,
  type AcpPreparedRun,
  type AcpPreparedSealedCheck,
  type AcpProgram,
  type AcpSealedCheckRun,
  acpStdioMcpServer,
  defaultAcpFailure,
  runAcpConversation,
  runAcpSealedCheck,
} from "./acpAdapter";
import { GENERAL_ACP_ASKS } from "./acpAsks";
import { createAcpCheckScratch } from "./acpCheckScratch";
import { formatAcpFirstPrompt, isolatedHomeEnv } from "./acpManagedSettings";
import {
  findOnPath,
  MAX_LINE_BYTES,
  object,
  processes,
  readJsonLines,
  wholeTree,
} from "./agentCommand";
import { isRunnableFile, resolveCommandInFolders } from "./claudeBinary";
import { keptBytes } from "./keptBytes";

const PROBE_MS = 10_000;

/** Per-session MCP server name attached to custom ACP runs, distinct from standing `incarnamind`. */
export const CUSTOM_ACP_NOTE_SERVER = NOTE_SESSION_SERVER;

const text = (value: unknown) => (typeof value === "string" ? value : "");

/** Resolves `program` without a shell: absolute path on disk, PATH, or extra search folders. */
export async function resolveCustomAcpProgram(
  program: string,
  extraFolders?: () => Promise<readonly string[]>,
): Promise<string | null> {
  if (isAbsolute(program)) {
    return (await isRunnableFile(program, process.platform)) ? program : null;
  }
  const onPath = await findOnPath(program);
  if (onPath !== null) return onPath;
  if (!extraFolders) return null;
  return resolveCommandInFolders(program, await extraFolders());
}

/**
 * Checks whether an ACP v1 `initialize` result allows per-session stdio MCP servers in
 * `session/new`. ACP v1 requires stdio `mcpServers` by default unless the agent explicitly
 * disables MCP/stdio capabilities.
 */
export function supportsSessionServer(result: Record<string, unknown>): boolean {
  const caps = object(result.agentCapabilities);
  if (caps.mcpCapabilities === false || caps.mcp === false || caps.mcpServers === false) {
    return false;
  }
  const mcpCaps = object(caps.mcpCapabilities);
  if (mcpCaps.stdio === false) return false;
  return true;
}

/** Sanitized display name derived from `initialize`'s `agentInfo` or the command's base filename. */
export function customProgramLabel(program: string, result: Record<string, unknown>): string {
  const info = object(result.agentInfo);
  const title = text(info.title).trim() || text(info.name).trim();
  const base = basename(program).replace(/\.(?:exe|cmd|bat|mjs|cjs|js|sh)$/i, "");
  return sanitizeCustomProgramName(title, base || program);
}

/**
 * Splits `rawCommand`, resolves the binary, and runs ACP `initialize` in an isolated temporary
 * home with no model call and no sign-in.
 */
export async function probeCustomAcp(
  rawCommand: string,
  options: {
    extraFolders?: () => Promise<readonly string[]>;
    signal?: AbortSignal;
    notedProcesses?: string;
    scratchRoot?: string;
    timeoutMs?: number;
  } = {},
): Promise<CustomAcpProbeResult> {
  const parsed = splitCommand(rawCommand);
  if (!parsed.ok) return { kind: "invalid-command", reason: parsed.reason };

  const resolved = await resolveCustomAcpProgram(parsed.program, options.extraFolders);
  if (resolved === null) return { kind: "missing", program: parsed.program };

  let rawScratch: string | null = null;
  try {
    rawScratch = await mkdtemp(join(options.scratchRoot ?? tmpdir(), "incarnamind-custom-acp-"));
    const scratch = await realpath(rawScratch);
    await chmod(scratch, 0o700);
    const probeHome = join(scratch, "home");
    const probeTmp = join(scratch, "tmp");
    await mkdir(probeHome, { recursive: true, mode: 0o700 });
    await mkdir(probeTmp, { recursive: true, mode: 0o700 });

    const timeout = AbortSignal.timeout(options.timeoutMs ?? PROBE_MS);
    const combined = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
    if (combined.aborted) return { kind: "failed" };

    let child: Awaited<ReturnType<typeof processes.spawn>>;
    try {
      child = await processes.spawn(resolved, [...parsed.args], {
        cwd: probeHome,
        env: isolatedHomeEnv(probeHome, probeTmp),
        processGroup: true,
      });
    } catch {
      return { kind: "failed" };
    }

    const closed = new Promise((resolve) => child.once("close", resolve));
    const tree = wholeTree(child, closed, options.notedProcesses);

    const outcome = await readJsonLines<CustomAcpProbeResult>(child, {
      agent: parsed.program,
      signal: combined,
      end: () => tree.end(),
      kept: keptBytes(256 * 1024),
      lineMaxBytes: MAX_LINE_BYTES,
      begin(stdin) {
        stdin.write(
          `${JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "initialize",
            params: {
              protocolVersion: 1,
              clientCapabilities: {},
              clientInfo: { name: "incarnamind", version: "1" },
            },
          })}\n`,
        );
      },
      onMessage(message) {
        if ("method" in message || message.id !== 1) return undefined;
        if (message.error !== undefined) return { kind: "no-acp" };
        const result = object(message.result);
        const proto = result.protocolVersion;
        if (proto !== 1) {
          if (proto === undefined || proto === null) return { kind: "no-acp" };
          return { kind: "wrong-protocol", found: String(proto) };
        }
        if (!supportsSessionServer(result)) return { kind: "no-session-server" };
        const version = text(object(result.agentInfo).version).trim();
        return {
          kind: "ready",
          command: rawCommand.trim(),
          program: parsed.program,
          args: parsed.args,
          name: customProgramLabel(parsed.program, result),
          ...(version !== "" && { version }),
        };
      },
    }).catch(() => ({ kind: "no-acp" }) as const);

    return outcome ?? { kind: "no-acp" };
  } catch (error) {
    console.warn("Could not prepare scratch folder for custom ACP probe:", error);
    return { kind: "failed" };
  } finally {
    if (rawScratch !== null) {
      await rm(rawScratch, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
    }
  }
}

/** Converts a custom ACP probe into `OwnAiStatus` for `ownAi.status("custom-acp")`. */
export async function customAcpStatus(
  rawCommand: string | null,
  options: {
    extraFolders?: () => Promise<readonly string[]>;
    signal?: AbortSignal;
    notedProcesses?: string;
    scratchRoot?: string;
  } = {},
): Promise<{ status: OwnAiStatus; version?: string }> {
  if (!rawCommand) return { status: { kind: "missing" } };
  const result = await probeCustomAcp(rawCommand, options);
  if (result.kind === "ready") {
    return {
      status: { kind: "ready" },
      ...(result.version !== undefined && { version: result.version }),
    };
  }
  if (result.kind === "missing") return { status: { kind: "missing" } };
  return { status: { kind: "unsupported" } };
}

export function classifyCustomAcpError(error: unknown): OwnAiFailure {
  const base = defaultAcpFailure(error);
  if (base !== "service") return base;
  const message = text(object(error).message);
  if (
    /authentication required|not authenticated|unauthenticated|login required|please log ?in|log ?in to continue|sign in to/i.test(
      message,
    )
  ) {
    return "signed-out";
  }
  return "service";
}

/** Builds an `AcpProgram` for the User's custom ACP command. */
export function createCustomAcpProgram(agent: string, args: readonly string[]): AcpProgram {
  return {
    agent,
    serverName: CUSTOM_ACP_NOTE_SERVER,
    asks: GENERAL_ACP_ASKS,
    permissionModes: {
      actsModes: new Set(),
      answersRequestsInActs: true,
    },
    classifyError: classifyCustomAcpError,
    prepareRun: async (run: AcpConversationRun): Promise<AcpPreparedRun> => ({
      kind: "ready",
      args: [...args],
      env: {},
      mcpServers: [acpStdioMcpServer(CUSTOM_ACP_NOTE_SERVER, run.server)],
      instructions: { kind: "prompt", format: formatAcpFirstPrompt },
    }),
  };
}

/** Resolves a stored custom ACP command string into program, args, executable path, and session scope. */
export async function resolveCustomAcpLaunch(
  command: string | null,
  extraFolders?: () => Promise<readonly string[]>,
): Promise<
  | { kind: "ready"; program: string; args: readonly string[]; path: string; sessionScope: string }
  | { kind: "failed"; reason: "missing" | "unsupported" }
> {
  if (!command) return { kind: "failed", reason: "missing" };
  const parsed = splitCommand(command);
  if (!parsed.ok) return { kind: "failed", reason: "unsupported" };
  const path = await resolveCustomAcpProgram(parsed.program, extraFolders);
  if (path === null) return { kind: "failed", reason: "missing" };
  return {
    kind: "ready",
    program: parsed.program,
    args: parsed.args,
    path,
    sessionScope: JSON.stringify([path, ...parsed.args]),
  };
}

/** Runs a Note conversation turn on the User's custom ACP v1 program. */
export function runCustomAcpConversation(
  agent: string,
  args: readonly string[],
  run: AcpConversationRun,
): Promise<OwnAiEnd> {
  return runAcpConversation(createCustomAcpProgram(agent, args), run);
}

/** Runs one parallel whole-Note Check worker on the User's custom ACP v1 program (#4213). */
export function runCustomAcpCheck(
  agent: string,
  args: readonly string[],
  run: AcpSealedCheckRun,
): Promise<OwnAiEnd> {
  return runAcpSealedCheck(
    {
      agent,
      serverName: CUSTOM_ACP_NOTE_SERVER,
      asks: GENERAL_ACP_ASKS,
      classifyError: classifyCustomAcpError,
      prepareCheck: async (checkRun): Promise<AcpPreparedSealedCheck> => {
        const { cwd, cleanup } = await createAcpCheckScratch(
          "incarnamind-custom-acp-check-",
          checkRun.scratchRoot,
        );
        return {
          kind: "ready",
          args: [...args],
          env: {},
          cwd,
          mcpServers: [acpStdioMcpServer(CUSTOM_ACP_NOTE_SERVER, checkRun.server)],
          replaceEnv: false,
          instructionsInPrompt: true,
          allowOurToolsInPermission: true,
          cleanup,
        };
      },
    },
    run,
  );
}
