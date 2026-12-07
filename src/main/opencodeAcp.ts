/**
 * OpenCode's settings for the general ACP adapter (./acpAdapter; #3653, #3966, #4049, ADR-0026,
 * ADR-0034): `opencode acp` in the conversation's own folder, version floor (`>= 2.4.2`),
 * project config disabled (`OPENCODE_DISABLE_PROJECT_CONFIG=1`), standing `incarnamind` server
 * disabled, IncarnaMind's grant server configured in `OPENCODE_CONFIG_CONTENT` with
 * `codemode: false` (its token in a `0o600` file via `{file:...}`), empty ACP `mcpServers`,
 * OpenCode's error classification, compiled permission inspection, and child-session updates.
 */
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { OwnAiEnd, OwnAiFailure } from "../core/adapters";
import { OPENCODE_TOOL_OUTPUT } from "../core/agents/resultBound";
import { AGENT_TOKEN_ENV } from "../shared/agentSocket";
import {
  type AcpConversationRun,
  type AcpPreparedRun,
  type AcpPreparedSealedCheck,
  type AcpProgram,
  type AcpSealedCheckProgram,
  type AcpSealedCheckRun,
  defaultAcpFailure,
  deleteAcpSessions,
  missingAcpSession,
  runAcpConversation,
  runAcpSealedCheck,
  sweepAcpRuns,
} from "./acpAdapter";
import { object, realPathOf } from "./agentCommand";
import {
  hasOpenCodeSubstitution,
  mergeOpenCodeConfig,
  mergeOpenCodeSealedCheckConfig,
  OPENCODE_CHECK_AGENT,
  OPENCODE_STANDALONE_ENV,
  type OPENCODE_UNASKED_MODE,
  type OpenCodePermissionState,
  openCodeIsolatedCheckEnv,
  openCodeMcpServerFor,
  opencodeVersion,
  readOpenCodePermissionState,
  verifyOpenCodeConfigIsolation,
  verifyOpenCodeSealedPermissions,
} from "./opencode";
import {
  actionOfOpenCodeTool,
  allowOnceOfOpenCode,
  directOurOpenCodeTool,
  isOnlyOurOpenCodeServer,
  mergeOpenCodeToolCall,
  openCodeToolName,
  questionOfOpenCode,
  refusalOfOpenCode,
} from "./opencodeAsks";
import { createOpenCodeHelpers } from "./opencodeHelpers";
import { OPENCODE_INSTRUCTIONS } from "./opencodeInstructions";

const SERVER = "incarnamind_note";
const RUN_FOLDER_PREFIX = "incarnamind-opencode-";
const RUN_MARK = ".incarnamind-opencode-run";

const text = (value: unknown) => (typeof value === "string" ? value : "");

/** OpenCode's `ToolOutput.truncate` trailing notice on a cut tool result (#4043). */
const OPENCODE_TRUNCATION_MARKER =
  /(?:^|\n)\[showing [^\n\]]+; (?:full output saved to [^\]]+|output couldn't be saved: [^\]]+)\]\s*$/;

/**
 * Whether an ACP `tool_call_update` for one of IncarnaMind's own Tools shows OpenCode truncated
 * the result (`rawOutput.metadata.truncated === true` or its trailing `[showing N lines of M; ...]`
 * notice; #4043).
 */
export function isOpenCodeResultTruncated(toolCall: Record<string, unknown>): boolean {
  if (object(object(toolCall.rawOutput).metadata).truncated === true) return true;
  if (!Array.isArray(toolCall.content)) return false;
  for (const part of toolCall.content) {
    const entry = object(part);
    const body = entry.type === "content" ? text(object(entry.content).text) : text(entry.text);
    if (body !== "" && OPENCODE_TRUNCATION_MARKER.test(body)) return true;
  }
  return false;
}

/** Removes OpenCode run scratch folders (holding per-run `0o600` grant tokens) whose app is gone (#3966). */
export const sweepOpenCodeRuns = (folder = tmpdir()): Promise<void> =>
  sweepAcpRuns(RUN_FOLDER_PREFIX, RUN_MARK, "OpenCode", folder);

/** Classifies an OpenCode ACP JSON-RPC error into IncarnaMind's failure categories. */
function classifyOpenCodeError(error: unknown): OwnAiFailure {
  const message = text(object(error).message);
  if (/catalognotready|no models are available/i.test(message)) return "signed-out";
  return defaultAcpFailure(error);
}

/**
 * OpenCode-specific missing-session fallback (#4049): matches `-32002` or OpenCode's wording
 * identifying the requested session as missing (such as `-32602 "Invalid params: session not found:
 * ses_..."`), while never swallowing service errors like `"No session database connection is available"`.
 */
export function isMissingOpenCodeSession(error: unknown): boolean {
  if (missingAcpSession(error)) return true;
  const { code, message } = object(error);
  if (code === -32601 || typeof message !== "string") return false;
  return /(?:session(?:\s+\S+)?\s+not found|not found:\s*session|unknown session|\bno such session\b|\bno session\s+(?:found|for|with)\b|^no session$)/i.test(
    message.trim(),
  );
}

export interface OpenCodeConversation extends AcpConversationRun {
  /** Override per-run `tool_output` limits (`OPENCODE_TOOL_OUTPUT` by default; `null` omits it). */
  toolOutput?: Readonly<{ max_bytes: number; max_lines: number }> | null;
  /**
   * Optional cached permission inspector (so `debug agents --standalone` runs once when a
   * conversation opens or resumes rather than before every turn). Receives the merged
   * `inspectConfigContent` (without `incarnamind_note`) and the raw inherited env string for cache keying.
   */
  inspectPermissions?(
    activeAgent: string,
    inspectConfigContent: string,
    inheritedConfigContent: string,
    version: string,
    signal: AbortSignal,
  ): Promise<OpenCodePermissionState | typeof OPENCODE_UNASKED_MODE | null | undefined>;
}

export function bindOpenCodeTurnCallbacks(
  run: OpenCodeConversation,
  raisedToolOutput: boolean,
  environment: Readonly<Record<string, string | undefined>>,
): Pick<
  Extract<AcpPreparedRun, { kind: "ready" }>,
  "onInitialized" | "onOurToolCompleted" | "inspectMode"
> {
  const inheritedConfigContent = environment.OPENCODE_CONFIG_CONTENT ?? "";
  const precheck = mergeOpenCodeConfig(environment.OPENCODE_CONFIG_CONTENT, SERVER);
  const inspectConfigContent = precheck.kind === "ok" ? precheck.content : "";
  let reportedAtInit = "";
  let droppedToDefault = false;
  return {
    onInitialized: (reported) => {
      reportedAtInit = reported;
      run.onProgramVersion?.(raisedToolOutput && reported !== "" ? reported : null);
    },
    onOurToolCompleted: (merged, reportedVersion) => {
      if (!isOpenCodeResultTruncated(merged)) return;
      if (raisedToolOutput && !droppedToDefault) {
        droppedToDefault = true;
        console.warn(
          `OpenCode ${reportedAtInit || reportedVersion || "unknown"} truncated an IncarnaMind tool result despite tool_output settings; dropping this conversation to 48,000-byte parts.`,
        );
      }
      run.onOutputTruncated?.();
    },
    inspectMode: (activeAgent, reportedVersion, signal) =>
      run.inspectPermissions
        ? run.inspectPermissions(
            activeAgent,
            inspectConfigContent,
            inheritedConfigContent,
            reportedVersion,
            signal,
          )
        : readOpenCodePermissionState(
            run.path,
            run.cwd,
            activeAgent,
            reportedVersion,
            signal,
            undefined,
            inspectConfigContent,
          ),
  };
}

async function prepareOpenCodeRun(
  run: OpenCodeConversation,
  environment: Readonly<Record<string, string | undefined>>,
): Promise<AcpPreparedRun> {
  // Validate inherited OPENCODE_CONFIG_CONTENT before touching disk or spawning any OpenCode process.
  const precheck = mergeOpenCodeConfig(environment.OPENCODE_CONFIG_CONTENT, SERVER);
  if (precheck.kind === "invalid") {
    console.warn("OpenCode couldn't start because OPENCODE_CONFIG_CONTENT isn't valid JSON.");
    return { kind: "failed", reason: "bad-config" };
  }
  // OpenCode adds a system update to its prompt on resume when the instructions' path changes.
  const instructionsFile = join(run.cwd, OPENCODE_INSTRUCTIONS);
  if (hasOpenCodeSubstitution(instructionsFile)) {
    console.warn("OpenCode run stopped: its instructions' path holds an OpenCode substitution.");
    return { kind: "failed", reason: "unusable-path" };
  }

  const scratch = await mkdtemp(
    join(run.scratchRoot ?? tmpdir(), `${RUN_FOLDER_PREFIX}${process.pid}-`),
  );
  const cleanup = () =>
    rm(scratch, { recursive: true, force: true, maxRetries: 3 }).catch(() => {
      console.warn("Could not remove the temporary folder of an OpenCode run.");
    });

  try {
    await writeFile(join(scratch, RUN_MARK), "", { mode: 0o600 });
    const draft = join(run.cwd, `${OPENCODE_INSTRUCTIONS}.${randomUUID()}`);
    try {
      await writeFile(draft, run.instructions, { mode: 0o600, flag: "wx" });
      await rename(draft, instructionsFile);
    } finally {
      await rm(draft, { force: true });
    }
    const token = run.server.env[AGENT_TOKEN_ENV];
    const tokenFile = join(scratch, "token");
    if (token !== undefined) {
      await writeFile(tokenFile, token, { mode: 0o600 });
    }
    const mcpServer = openCodeMcpServerFor(run.server, tokenFile);
    if (mcpServer === null) {
      console.warn(
        "OpenCode run stopped: a path of IncarnaMind's tool server can't be passed to it.",
      );
      await cleanup();
      return { kind: "failed", reason: "unusable-path" };
    }
    const toolOutput = run.toolOutput === undefined ? OPENCODE_TOOL_OUTPUT : run.toolOutput;
    const mergedConfig = mergeOpenCodeConfig(
      environment.OPENCODE_CONFIG_CONTENT,
      SERVER,
      instructionsFile,
      mcpServer,
      toolOutput,
    );
    if (mergedConfig.kind === "invalid") {
      await cleanup();
      return { kind: "failed", reason: "bad-config" };
    }
    const runConfigContent = mergedConfig.content;
    if (token !== undefined && token.length >= 8 && runConfigContent.includes(token)) {
      console.warn("OpenCode run stopped: grant token appeared in OPENCODE_CONFIG_CONTENT.");
      await cleanup();
      return { kind: "failed", reason: "tools-unavailable" };
    }
    const parsedRunConfig = object(JSON.parse(runConfigContent));
    const configuredToolOutput = object(parsedRunConfig.tool_output);
    const raisedToolOutput =
      toolOutput !== null &&
      typeof configuredToolOutput.max_bytes === "number" &&
      typeof configuredToolOutput.max_lines === "number" &&
      configuredToolOutput.max_bytes >= OPENCODE_TOOL_OUTPUT.max_bytes &&
      configuredToolOutput.max_lines >= OPENCODE_TOOL_OUTPUT.max_lines;

    const callbacks = bindOpenCodeTurnCallbacks(run, raisedToolOutput, environment);

    return {
      kind: "ready",
      args: ["acp"],
      env: {
        OPENCODE_DISABLE_PROJECT_CONFIG: "1",
        OPENCODE_DISABLE_AUTOUPDATE: "1",
        OPENCODE_CONFIG_CONTENT: runConfigContent,
      },
      // Empty ACP `mcpServers`: OpenCode's `Mcp.add` overwrites `codemode: false` back to true
      // when a server is passed here, so `incarnamind_note` comes solely from
      // `OPENCODE_CONFIG_CONTENT` (#3966).
      mcpServers: [],
      instructions: { kind: "delivered" },
      clientCapabilities: {
        _meta: { "opencode/child-session-updates": true },
      },
      raisedToolOutput,
      ...callbacks,
      cleanup,
    };
  } catch (error) {
    await cleanup();
    throw error;
  }
}

/**
 * Deletes OpenCode sessions by their ids through `opencode acp` (`session/delete`). Verifies
 * `opencode --version >= 2.4.2` before ever invoking `opencode acp`. Returns `true` only when
 * every session was deleted or reported missing (never `-32601` Method not found).
 */
export function deleteOpenCodeSessions(
  path: string,
  sessions: readonly string[],
  cwd: string,
  signal: AbortSignal,
  notedProcesses?: string,
): Promise<boolean> {
  return deleteAcpSessions({
    agent: "OpenCode",
    path,
    args: ["acp"],
    env: { ...OPENCODE_STANDALONE_ENV },
    sessions,
    cwd,
    signal,
    ...(notedProcesses && { notedProcesses }),
    beforeDelete: async (binary, checkSignal) =>
      (await opencodeVersion(binary, checkSignal)).kind === "ok",
    isMissingSession: isMissingOpenCodeSession,
  });
}

/** OpenCode's own tools that read nothing outside the conversation itself (#4050). */
export const OPENCODE_CONVERSATION_ONLY_TOOLS: ReadonlySet<string> = new Set();

/** OpenCode's program settings for the general ACP adapter. */
export const OPENCODE_ACP_PROGRAM: AcpProgram<OpenCodeConversation> = {
  agent: "OpenCode",
  serverName: SERVER,
  defaultMode: "build",
  permissionModes: { actsModes: new Set(["never"]), inspectsActsMode: true },
  conversationOnlyTools: OPENCODE_CONVERSATION_ONLY_TOOLS,
  classifyError: classifyOpenCodeError,
  isMissingSession: isMissingOpenCodeSession,
  asks: {
    mergeToolCall: mergeOpenCodeToolCall,
    toolNameOf: openCodeToolName,
    directOurTool: directOurOpenCodeTool,
    isOnlyOurServer: isOnlyOurOpenCodeServer,
    actionOfTool: actionOfOpenCodeTool,
    allowOnce: allowOnceOfOpenCode,
    refusal: refusalOfOpenCode,
    question: questionOfOpenCode,
  },
  background: {
    childUpdateMethod: "opencode/session/child_update",
    isChildSession: (params, update) =>
      Boolean(
        object(update._meta)["opencode/child-session"] ||
          object(params._meta)["opencode/child-session"],
      ),
    supportsChildUpdates: (capabilities) =>
      object(capabilities._meta)["opencode/child-session-updates"] === true,
    create: createOpenCodeHelpers,
  },
  prepareRun: prepareOpenCodeRun,
  deleteSessions: deleteOpenCodeSessions,
};

/**
 * Runs a Note conversation turn (and any requests sent meanwhile) on the User's own OpenCode via
 * `opencode acp`. Never sets `OPENCODE_DISABLE_FREE_MODELS`; always sets
 * `OPENCODE_DISABLE_PROJECT_CONFIG=1` and `OPENCODE_DISABLE_AUTOUPDATE=1`, and merges our run
 * settings onto any inherited `OPENCODE_CONFIG_CONTENT` (failing cleanly with `"bad-config"`
 * before spawning if the inherited value is not valid JSON).
 */
export function runOpenCodeConversation(run: OpenCodeConversation): Promise<OwnAiEnd> {
  return runAcpConversation(OPENCODE_ACP_PROGRAM, run);
}

async function prepareOpenCodeSealedCheck(
  run: AcpSealedCheckRun,
  environment: Readonly<Record<string, string | undefined>>,
): Promise<AcpPreparedSealedCheck> {
  const precheck = mergeOpenCodeSealedCheckConfig(
    environment.OPENCODE_CONFIG_CONTENT,
    SERVER,
    run.tools,
  );
  if (precheck.kind === "invalid") {
    console.warn("OpenCode check couldn't start because OPENCODE_CONFIG_CONTENT isn't valid JSON.");
    return { kind: "failed", reason: "bad-config" };
  }

  const scratchParent = run.scratchRoot ?? tmpdir();
  if (run.scratchRoot !== undefined) await mkdir(scratchParent, { recursive: true, mode: 0o700 });
  const scratch = await mkdtemp(join(scratchParent, `${RUN_FOLDER_PREFIX}${process.pid}-`));
  const work = join(scratch, "work");
  const isolatedDirs = {
    home: join(scratch, "home"),
    config: join(scratch, "config"),
    data: join(scratch, "data"),
    state: join(scratch, "state"),
    cache: join(scratch, "cache"),
  };
  const cleanup = () =>
    rm(scratch, { recursive: true, force: true, maxRetries: 3 }).catch(() => {
      console.warn("Could not remove the temporary folder of an OpenCode check run.");
    });

  try {
    await writeFile(join(scratch, RUN_MARK), "", { mode: 0o600 });
    for (const dir of [
      work,
      isolatedDirs.home,
      isolatedDirs.config,
      isolatedDirs.data,
      isolatedDirs.state,
      isolatedDirs.cache,
    ]) {
      await mkdir(dir, { mode: 0o700 });
    }
    const isolatedEnv = openCodeIsolatedCheckEnv(isolatedDirs);
    const version = await opencodeVersion(run.path, run.signal, { work, env: isolatedEnv });
    if (version.kind !== "ok") {
      await cleanup();
      return { kind: "failed", reason: "check-unsupported" };
    }
    const scratchReal = await realPathOf(scratch);
    const allowedRoots = scratchReal === scratch ? [scratch] : [scratch, scratchReal];
    const instructionsFile = join(scratch, "instructions.md");
    await writeFile(instructionsFile, run.instructions, { mode: 0o600 });
    if (hasOpenCodeSubstitution(instructionsFile)) {
      console.warn(
        "OpenCode check stopped: its instructions' path holds an OpenCode substitution.",
      );
      await cleanup();
      return { kind: "failed", reason: "unusable-path" };
    }
    const token = run.server.env[AGENT_TOKEN_ENV];
    const tokenFile = join(scratch, "token");
    if (token !== undefined) {
      await writeFile(tokenFile, token, { mode: 0o600 });
    }
    const mcpServer = openCodeMcpServerFor(run.server, tokenFile);
    if (mcpServer === null) {
      console.warn(
        "OpenCode check stopped: a path of IncarnaMind's tool server can't be passed to it.",
      );
      await cleanup();
      return { kind: "failed", reason: "unusable-path" };
    }

    const inspectConfig = mergeOpenCodeSealedCheckConfig(
      environment.OPENCODE_CONFIG_CONTENT,
      SERVER,
      run.tools,
      instructionsFile,
      undefined,
    );
    const runConfig = mergeOpenCodeSealedCheckConfig(
      environment.OPENCODE_CONFIG_CONTENT,
      SERVER,
      run.tools,
      instructionsFile,
      mcpServer,
    );
    if (inspectConfig.kind === "invalid" || runConfig.kind === "invalid") {
      await cleanup();
      return { kind: "failed", reason: "bad-config" };
    }
    if (token !== undefined && token.length >= 8 && runConfig.content.includes(token)) {
      console.warn("OpenCode check stopped: grant token appeared in OPENCODE_CONFIG_CONTENT.");
      await cleanup();
      return { kind: "failed", reason: "tools-unavailable" };
    }

    const isolated = await verifyOpenCodeConfigIsolation(
      run.path,
      work,
      allowedRoots,
      instructionsFile,
      inspectConfig.content,
      isolatedEnv,
      run.signal,
    );
    run.signal.throwIfAborted();
    if (isolated !== "ok") {
      console.warn(
        "OpenCode check stopped: installed OpenCode could not be isolated to a temporary config home.",
      );
      await cleanup();
      return { kind: "failed", reason: "check-unsupported" };
    }

    const verified = await verifyOpenCodeSealedPermissions(
      run.path,
      work,
      SERVER,
      run.tools,
      inspectConfig.content,
      run.signal,
      isolatedEnv,
    );
    run.signal.throwIfAborted();
    if (verified !== "ok") {
      console.warn(`OpenCode check stopped: sealed permission verification returned ${verified}.`);
      await cleanup();
      return {
        kind: "failed",
        reason: verified === "isolation" ? "isolation" : "check-unsupported",
      };
    }

    return {
      kind: "ready",
      args: ["acp"],
      env: {
        ...isolatedEnv,
        OPENCODE_CONFIG_CONTENT: runConfig.content,
      },
      cwd: work,
      mcpServers: [],
      replaceEnv: false,
      expectedMode: OPENCODE_CHECK_AGENT,
      deleteSessionAfterPrompt: true,
      cleanup,
    };
  } catch (error) {
    await cleanup();
    throw error;
  }
}

/** OpenCode program settings for sealed background Checks over the general ACP adapter. */
export const OPENCODE_SEALED_CHECK_PROGRAM: AcpSealedCheckProgram = {
  agent: "OpenCode",
  serverName: SERVER,
  asks: OPENCODE_ACP_PROGRAM.asks,
  classifyError: classifyOpenCodeError,
  isMissingSession: isMissingOpenCodeSession,
  prepareCheck: prepareOpenCodeSealedCheck,
};

/** Runs a sealed background Check on the User's own OpenCode over ACP v1 (`>= 2.4.2`). */
export function runOpenCodeSealedCheck(run: AcpSealedCheckRun): Promise<OwnAiEnd> {
  return runAcpSealedCheck(OPENCODE_SEALED_CHECK_PROGRAM, run);
}
