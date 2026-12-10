/**
 * Shared runner helpers for simple ACP v1 Note conversations and sealed checks in `./ownAi` (#4049).
 */
import { randomUUID } from "node:crypto";
import type { OwnAiClient, OwnAiRunner } from "../core/adapters";
import { traceError } from "../core/agents/requestTrace";
import type { AcpConversationRun, AcpSealedCheckRun } from "./acpAdapter";
import { OutputTooLargeError, StalledError } from "./agentCommand";
import { CUSTOM_ACP_SESSIONS } from "./conversationsFolder";
import {
  customAcpStatus,
  probeCustomAcp,
  resolveCustomAcpLaunch,
  runCustomAcpCheck,
  runCustomAcpConversation,
} from "./customAcp";
import { workingTime } from "./ownAiWorkingTime";

type RunRequest = Parameters<OwnAiRunner["run"]>[0];
type RunResult = ReturnType<OwnAiRunner["run"]>;
type FolderReady =
  | { kind: "ready"; folder: string }
  | { kind: "failed"; reason: "folder" | "unmoved" };

export interface SimpleAcpRuntime {
  runMs: number;
  maxRunBytes: number;
  stallMs: number;
  settleMs: number;
  acpToolsReadyMs?: number;
  acpToolsSettleMs?: number;
  acpStepMs?: number;
  acpScratchRoot?: string;
  noted?: string;
  keptIn?: string;
  folderReady(key: string): Promise<FolderReady>;
  readSessions(records: string, what: string, key: string): Promise<string[]>;
  keepSession(records: string, what: string, key: string, id: string): Promise<void>;
  keepOpenCodeSession(key: string, id: string): Promise<void>;
}

export async function executeSimpleAcpOwn(
  runtime: SimpleAcpRuntime,
  agent: string,
  records: string,
  what: string,
  runnerFn: (run: AcpConversationRun) => RunResult,
  request: RunRequest,
  path: string,
  version: string,
  conversation: NonNullable<RunRequest["conversation"]>,
  own: NonNullable<RunRequest["own"]>,
  sessionScope?: string,
): RunResult {
  const ready = await runtime.folderReady(conversation.key);
  if (ready.kind === "failed") return ready;
  const cwd = ready.folder;
  const scopePrefix = sessionScope ? `${sessionScope}\u0000` : null;
  let session: string | null = null;
  try {
    if (conversation.resume) {
      const stored = await runtime.readSessions(records, what, conversation.key);
      if (scopePrefix) {
        const matched = stored.filter((entry) => entry.startsWith(scopePrefix)).at(-1);
        session = matched ? matched.slice(scopePrefix.length) : null;
      } else {
        session = stored.at(-1) ?? null;
      }
    }
  } catch (error) {
    console.warn(`A request of a Note's conversation on ${agent} couldn't continue:`, error);
    return { kind: "failed", reason: "other" };
  }
  if (conversation.resume && session === null) {
    return { kind: "failed", reason: "lost-conversation" };
  }
  let waiting = 0;
  const worked = workingTime(runtime.runMs, () => waiting > 0);
  const signal = AbortSignal.any([request.signal, worked.signal]);
  const asking: typeof own = {
    ...own,
    ask: (question, until) => {
      waiting++;
      return own.ask(question, until).finally(() => {
        waiting--;
      });
    },
  };
  try {
    return await runnerFn({
      path,
      version,
      cwd,
      server: request.server,
      ...(request.waitForToolsListed && { waitForToolsListed: request.waitForToolsListed }),
      ...(request.toolsAlive && { toolsAlive: request.toolsAlive }),
      ...(runtime.acpToolsReadyMs !== undefined && { toolsReadyMs: runtime.acpToolsReadyMs }),
      ...(runtime.acpToolsSettleMs !== undefined && { toolsSettleMs: runtime.acpToolsSettleMs }),
      ...(runtime.acpScratchRoot !== undefined && { scratchRoot: runtime.acpScratchRoot }),
      instructions: request.instructions,
      prompt: request.prompt,
      ...(request.trace && { trace: request.trace }),
      ...(request.buildPrompt && { buildPrompt: request.buildPrompt }),
      ...(request.deliverPrompt && { deliverPrompt: request.deliverPrompt }),
      session,
      kept: (id: string) =>
        runtime.keepSession(
          records,
          what,
          conversation.key,
          scopePrefix ? `${scopePrefix}${id}` : id,
        ),
      own: asking,
      ...(request.model && { model: request.model }),
      ...(request.modes && { modes: request.modes }),
      ...(request.listModels && { listModels: true }),
      ...(request.progress && { progress: request.progress }),
      ...(request.started && { started: request.started }),
      signal,
      stopSignal: request.signal,
      maxBytes: runtime.maxRunBytes,
      stallMs: runtime.stallMs,
      ...(runtime.acpStepMs !== undefined && { stepMs: runtime.acpStepMs }),
      settleMs: runtime.settleMs,
      ...(runtime.noted && { processes: runtime.noted }),
    });
  } catch (error) {
    if (request.signal.aborted) throw error;
    if (error instanceof StalledError) return { kind: "failed", reason: "stalled" };
    if (signal.aborted) return { kind: "failed", reason: "timeout" };
    if (error instanceof OutputTooLargeError) return { kind: "failed", reason: "too-much" };
    request.trace?.current()?.record("error", traceError(error));
    console.warn(
      `A request of a Note's conversation on ${agent} failed:`,
      error instanceof Error ? error.name : "unknown",
    );
    return { kind: "failed", reason: "other" };
  } finally {
    worked.end();
  }
}

export async function executeSimpleAcpCheck(
  runtime: SimpleAcpRuntime,
  agent: string,
  runnerFn: (run: AcpSealedCheckRun) => RunResult,
  request: RunRequest,
  path: string,
): RunResult {
  if (request.tools === "all") return { kind: "failed", reason: "unsupported" };
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(runtime.runMs)]);
  try {
    return await runnerFn({
      path,
      server: request.server,
      tools: request.tools,
      instructions: request.instructions,
      prompt: request.prompt,
      ...(request.trace && { trace: request.trace }),
      ...(runtime.acpScratchRoot !== undefined && { scratchRoot: runtime.acpScratchRoot }),
      ...(request.waitForToolsListed && { waitForToolsListed: request.waitForToolsListed }),
      ...(runtime.acpToolsReadyMs !== undefined && { toolsReadyMs: runtime.acpToolsReadyMs }),
      ...(runtime.acpToolsSettleMs !== undefined && { toolsSettleMs: runtime.acpToolsSettleMs }),
      ...(request.progress && { progress: request.progress }),
      ...(request.started && { started: request.started }),
      signal,
      maxBytes: runtime.maxRunBytes,
      stallMs: runtime.stallMs,
      ...(runtime.acpStepMs !== undefined && { stepMs: runtime.acpStepMs }),
      ...(runtime.noted && { processes: runtime.noted }),
      ...(agent === "OpenCode" &&
        runtime.keptIn !== undefined && {
          onUndeletedSession: (id: string) => runtime.keepOpenCodeSession(randomUUID(), id),
        }),
    });
  } catch (error) {
    if (request.signal.aborted) throw error;
    if (error instanceof StalledError) return { kind: "failed", reason: "stalled" };
    if (signal.aborted) return { kind: "failed", reason: "timeout" };
    if (error instanceof OutputTooLargeError) return { kind: "failed", reason: "too-much" };
    request.trace?.current()?.record("error", traceError(error));
    console.warn(
      `A check run on ${agent} failed:`,
      error instanceof Error ? error.name : "unknown",
    );
    return { kind: "failed", reason: "other" };
  }
}

export async function executeCustomAcpOwn(
  runtime: SimpleAcpRuntime,
  command: string | null,
  version: string,
  extraFolders: (() => Promise<readonly string[]>) | undefined,
  request: RunRequest,
): RunResult {
  const resolved = await resolveCustomAcpLaunch(command, extraFolders);
  if (resolved.kind === "failed") return resolved;
  if (!request.conversation && !request.own) {
    return executeSimpleAcpCheck(
      runtime,
      resolved.program,
      (run) => runCustomAcpCheck(resolved.program, resolved.args, run),
      request,
      resolved.path,
    );
  }
  if (!request.conversation || !request.own) return { kind: "failed", reason: "unsupported" };
  return executeSimpleAcpOwn(
    runtime,
    resolved.program,
    CUSTOM_ACP_SESSIONS,
    `sessions in ${resolved.program}`,
    (run) => runCustomAcpConversation(resolved.program, resolved.args, run),
    request,
    resolved.path,
    version,
    request.conversation,
    request.own,
    resolved.sessionScope,
  );
}

/** Runs an ACP client (Kimi, Antigravity, Gemini, Goose) for Note conversations and parallel Checks. */
export async function executeNoteOnlyAcp(
  runtime: SimpleAcpRuntime,
  options: {
    client: OwnAiClient;
    agent: string;
    records: string;
    findPath: () => Promise<string | null>;
    checkVersion: (
      path: string,
      signal: AbortSignal,
    ) => Promise<{ kind: string; version?: string }>;
    versionOf: (client: OwnAiClient) => string | null;
    rememberVersion: (client: OwnAiClient, version: string) => void;
    runConversation: Parameters<typeof executeSimpleAcpOwn>[4];
    runCheck?: (run: AcpSealedCheckRun) => RunResult;
  },
  request: RunRequest,
): RunResult {
  if (!request.conversation && !request.own) {
    if (!options.runCheck) return { kind: "failed", reason: "unsupported" };
    const path = await options.findPath();
    if (path === null) return { kind: "failed", reason: "missing" };
    return executeSimpleAcpCheck(runtime, options.agent, options.runCheck, request, path);
  }
  if (!request.conversation || !request.own) return { kind: "failed", reason: "unsupported" };
  const path = await options.findPath();
  if (path === null) return { kind: "failed", reason: "missing" };
  let version = options.versionOf(options.client) ?? "";
  if (version === "") {
    const checked = await options.checkVersion(path, request.signal);
    if (checked.kind !== "ok" || !checked.version) return { kind: "failed", reason: "unsupported" };
    version = checked.version;
    options.rememberVersion(options.client, version);
  }
  return executeSimpleAcpOwn(
    runtime,
    options.agent,
    options.records,
    `sessions in ${options.agent}`,
    options.runConversation,
    request,
    path,
    version,
    request.conversation,
    request.own,
  );
}

/** Tracks the active user-configured ACP command and generation counter for `./ownAi` (#4049). */
export function createCustomAcpController(
  initial: string | null,
  options: {
    extraSearchFolders?: () => Promise<readonly string[]>;
    noted?: string;
    acpScratchRoot?: string;
    onInvalidate(): void;
  },
) {
  let command = initial;
  let generation = 0;
  const probeOptions = () => ({
    ...(options.extraSearchFolders && { extraFolders: options.extraSearchFolders }),
    ...(options.noted && { notedProcesses: options.noted }),
    ...(options.acpScratchRoot && { scratchRoot: options.acpScratchRoot }),
  });
  return {
    gen: () => generation,
    setCommand(next: string | null) {
      command = next;
      generation++;
      options.onInvalidate();
    },
    async findPath(): Promise<string | null> {
      const resolved = await resolveCustomAcpLaunch(command, options.extraSearchFolders);
      return resolved.kind === "ready" ? resolved.path : null;
    },
    status: () => customAcpStatus(command, probeOptions()),
    probe: (next: string, signal?: AbortSignal) =>
      probeCustomAcp(next, { ...probeOptions(), ...(signal && { signal }) }),
    run: (runtime: SimpleAcpRuntime, version: string, request: RunRequest): RunResult =>
      executeCustomAcpOwn(runtime, command, version, options.extraSearchFolders, request),
  };
}
