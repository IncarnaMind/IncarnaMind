/**
 * General Agent Client Protocol (ACP v1) adapter for running a Note's conversation on a User's
 * command-line AI (#4049, ADR-0026, ADR-0034). Each program supplies its own settings (spawn args
 * and environment, server attachment, version floor, error classification, permission/tool mapping,
 * and optional child-session updates) beside this module.
 */
import { realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import type { Writable } from "node:stream";
import { StringDecoder } from "node:string_decoder";
import {
  type OwnAiAsk,
  type OwnAiEnd,
  type OwnAiFailure,
  type OwnAiModel,
  type OwnAiProgress,
  type OwnAiPrompt,
  resolveOwnAiPrompt,
} from "../core/adapters";
import type { AgentLaunch, NoteAction, NoteAnswer } from "../core/api";
import { HOSTED_RUN_ENV } from "../shared/agentSocket";
import {
  acpCheckPromptText,
  allowCheckToolPermission,
  isCheckPassiveUpdate,
} from "./acpCheckScratch";
import { type AcpSealedSessionHook, sealCheckSession } from "./acpCheckSeal";
import {
  type AcpBackgroundSupport,
  acpConfigOf,
  defaultAcpFailure,
  explicitModeOf,
  missingAcpSession,
  NOOP_ACP_BACKGROUND,
} from "./acpConfig";
import { acpAnswerOutcome, isSteeringAcpAction } from "./acpOfferedOptions";
import {
  type AcpModeSelector,
  type AcpPermissionModeConfig,
  acpAnswersRequests,
  createAcpModeController,
  createAcpPermissionState,
  decideAcpPermission,
  parseAcpModeSelector,
  reportableAcpOwnMode,
} from "./acpPermissionMode";
import { acpToolOutput, createAcpTitlePreviews } from "./acpStepPreviews";
import { waitBounded, waitSettle } from "./acpTiming";
import { acpWriter } from "./acpWriter";
import {
  MAX_LINE_BYTES,
  object,
  type PersistentJsonProcess,
  processes,
  readJsonLines,
  StalledError,
  UnreadableLineError,
  wholeTree,
} from "./agentCommand";
import { keptBytes, told } from "./keptBytes";
import { extractOwnAiLimit } from "./ownAiLimit";
import {
  agentSteering,
  codexHomeOf,
  kimiHomeOf,
  opencodeConfigFileOf,
  opencodeConfigOf,
  opencodeDataOf,
  opencodeDbOf,
  type Places,
} from "./ownPlaces";
import { traceProgram } from "./requestProgramTrace";
import { createStreamedThinking } from "./streamedThinking";
import { shortenPlaces, withShortenedToolPaths } from "./toolOutput";

export {
  type AcpBackgroundOptions,
  type AcpBackgroundSupport,
  type AcpBackgroundTracker,
  type AcpEndTurnAction,
  acpConfigOf,
  acpStdioMcpServer,
  defaultAcpFailure,
  missingAcpSession,
  type ParsedAcpConfig,
} from "./acpConfig";
export { sweepAcpRuns } from "./acpSweep";
export { acpWriter } from "./acpWriter";

const PROBE_MS = 15_000;
const TOOLS_READY_MS = 10_000;
const TOOLS_SETTLE_MS = 50;
const DEFAULT_ACP_STOP_GRACE_MS = 3_000;
const DELETE_ON_FAIL_MS = 1_000;
/** How long deleting a session opened for a run that never prompted may take after the run ends. */
const DELETE_AFTER_MS = 15_000;
const STEP_MS = 10 * 60_000;
const HEARD_EVERY_MS = 1_000;

const text = (value: unknown) => (typeof value === "string" ? value : "");

export interface AcpQuestion extends OwnAiAsk {
  answer(answer: NoteAnswer): Record<string, unknown>;
}

export interface AcpToolAsks {
  mergeToolCall(
    previous: Record<string, unknown> | undefined,
    incoming: Record<string, unknown>,
  ): Record<string, unknown>;
  toolNameOf?(toolCall: Record<string, unknown>): string;
  directOurTool(toolCall: Record<string, unknown>, server: string): string | null;
  isOnlyOurServer(toolCall: Record<string, unknown>, server: string): boolean;
  actionOfTool(
    toolCall: Record<string, unknown>,
    places: Places,
    steering: ReturnType<typeof agentSteering>,
    server: string,
    options?: { forCard?: boolean },
  ): NoteAction | null;
  allowOnce(params: Record<string, unknown>): Record<string, unknown> | null;
  refusal(params: Record<string, unknown>): Record<string, unknown>;
  question(
    params: Record<string, unknown>,
    mergedToolCall: Record<string, unknown>,
    places: Places,
    steering: ReturnType<typeof agentSteering>,
    server: string,
  ): AcpQuestion | null;
}

export interface AcpConversationRun {
  /** Resolved executable path. */
  path: string;
  /** Version string reported by an earlier check, if any. */
  version?: string;
  /** The conversation's own folder, created already. */
  cwd: string;
  server: AgentLaunch;
  /** Resolves once our grant server finishes answering `tools/list` for this spawn. */
  waitForToolsListed?(signal: AbortSignal, fresh?: boolean): Promise<void>;
  /** False when a warm lease's MCP child connection died between turns, forcing a cold restart. */
  toolsAlive?(): boolean;
  /** Bounded wait for `waitForToolsListed` before failing closed (`TOOLS_READY_MS` by default). */
  toolsReadyMs?: number;
  /** Short post-`tools/list` settle tick (`TOOLS_SETTLE_MS` by default). */
  toolsSettleMs?: number;
  /** Parent folder for any per-run scratch directory (`tmpdir()` by default). */
  scratchRoot?: string;
  instructions: string;
  prompt: string;
  trace?: import("../core/agents/requestTrace").RequestTraceChannel;
  deliverPrompt?: () => string;
  /** Optional deferred prompt builder invoked after `initialize` reports the program's version (#4043). */
  buildPrompt?(): string;
  /** Called once `initialize` reports the program's version when the run configured its output limit (#4043). */
  onProgramVersion?(version: string | null): void;
  /** Called if the program truncates one of IncarnaMind's own Tool results despite raised limits (#4043). */
  onOutputTruncated?(): void;
  /** Existing ACP session id to resume, or null to start a new session. */
  session: string | null;
  /** Persists the session id once opened, before `session/prompt` is sent. */
  kept(sessionId: string): Promise<void>;
  own: {
    ask(asked: OwnAiAsk, signal: AbortSignal): Promise<NoteAnswer>;
    meanwhile?(send: (id: string, prompt: OwnAiPrompt) => void): void;
  };
  model?: string;
  modes?: { start?: string; hear(listener: (mode: string, restore?: boolean) => void): () => void };
  listModels?: boolean;
  progress?(step: OwnAiProgress): void;
  started?(): void;
  signal: AbortSignal;
  /** User-initiated Stop signal, distinct from the run's working-time timeout signal. */
  stopSignal?: AbortSignal;
  /** Bounded grace window for protocol-native `session/cancel` before forcing tree termination. */
  stopGraceMs?: number;
  maxBytes: number;
  stallMs: number;
  /** How long an open tool call holds off `stallMs` (`STEP_MS` by default). */
  stepMs?: number;
  /** How long after background helpers finish to wait for a parent follow-up before ending. */
  settleMs?: number;
  /** Where started processes are noted while running, for crash cleanup. */
  processes?: string;
}

export type AcpInstructionsDelivery =
  | { kind: "delivered" }
  | { kind: "prompt"; format(instructions: string, prompt: string): string };

export type AcpInspectedMode =
  | string
  | null
  | undefined
  | { readonly mode: string | null; readonly acts: boolean };

export type AcpPreparedRun =
  | { kind: "failed"; reason: OwnAiFailure }
  | {
      kind: "ready";
      args: readonly string[];
      env: Record<string, string>;
      mcpServers: readonly Record<string, unknown>[];
      /** How `run.instructions` reaches the program, required so no adapter silently drops it. */
      instructions: AcpInstructionsDelivery;
      clientCapabilities?: Record<string, unknown>;
      /** True when the prepared process config raised output limits (#4043). */
      raisedToolOutput?: boolean;
      /** Called once ACP `initialize` returns, with `agentInfo.version` (or `""` if omitted; #4043). */
      onInitialized?(reportedVersion: string): void;
      /** Called when a completed tool update belongs directly to IncarnaMind's per-run server (#4043). */
      onOurToolCompleted?(toolCall: Record<string, unknown>, reportedVersion: string): void;
      /**
       * Optional permission-mode inspector called on open and on mode updates.
       * Returns an unasked mode name to warn, `null` when confirmed asking, or `undefined` when
       * inspection could not be completed (leaving any shown warning unchanged).
       */
      inspectMode?(
        activeMode: string,
        reportedVersion: string,
        signal: AbortSignal,
      ): Promise<AcpInspectedMode>;
      cleanup?(): Promise<void>;
    };

/** Program-specific settings supplied to the general ACP adapter. */
export interface AcpProgram<TRun extends AcpConversationRun = AcpConversationRun> {
  /** Human-readable program name for logs and JSON-line framing errors. */
  agent: string;
  /** Name of IncarnaMind's per-run MCP server for this program. */
  serverName: string;
  /** Tool-call and permission-card translation. */
  asks: AcpToolAsks;
  /** Compatibility override when a program does not advertise its reconnect capability cleanly. */
  resumeMethod?: "session/resume" | "session/load";
  /** Fallback ACP method for model selection when `configOptions` carries no model option. */
  modelSetMethod?: "session/set_config_option" | "session/set_model";
  /** Fallback mode id when the session reports none. */
  defaultMode?: string;
  /** Conversation-mode confirmation and live-switching mapping for this program (#4049). */
  permissionModes?: AcpPermissionModeConfig;
  /** True when a warm server lists MCP tools anew per session rather than once per server (#4213). */
  listsToolsPerSession?: boolean;
  /** Exact names of this program's own tools that read nothing outside the conversation (#4050). */
  conversationOnlyTools?: ReadonlySet<string>;
  /** Program-specific error classification (`defaultAcpFailure` by default). */
  classifyError?(error: unknown): OwnAiFailure;
  /** Optional classifier for a non-JSON stdout line; when absent or returning null, stays unreadable. */
  classifyUnreadable?(line: string): OwnAiFailure | null;
  /** Program-specific missing-session check (`missingAcpSession` by default). */
  isMissingSession?(error: unknown): boolean;
  /** Optional filter for non-reply `agent_message_chunk` control text (e.g. Gemini `[MODE_UPDATE]`). */
  ignoreMessageChunk?(text: string): boolean;
  /** Optional background helper / child-session update support. */
  background?: AcpBackgroundSupport;
  /** Builds spawn arguments, environment, MCP server list and optional scratch files. */
  prepareRun(
    run: TRun,
    environment: Readonly<Record<string, string | undefined>>,
  ): Promise<AcpPreparedRun>;
  /** Deletes sessions opened by runs that ended before keeping them, if the program supports it. */
  deleteSessions?(
    path: string,
    sessions: readonly string[],
    cwd: string,
    signal: AbortSignal,
    notedProcesses?: string,
  ): Promise<boolean>;
}

export interface AcpSealedCheckRun {
  /** Resolved executable path. */
  path: string;
  server: AgentLaunch;
  tools: readonly string[];
  instructions: string;
  prompt: string;
  trace?: import("../core/agents/requestTrace").RequestTraceChannel;
  /** Parent folder for any per-run scratch directory (`tmpdir()` by default). */
  scratchRoot?: string;
  /** Optional wait for our grant server's initial `tools/list`. */
  waitForToolsListed?(signal: AbortSignal): Promise<void>;
  toolsReadyMs?: number;
  toolsSettleMs?: number;
  progress?(step: OwnAiProgress): void;
  started?(): void;
  signal: AbortSignal;
  maxBytes: number;
  stallMs: number;
  stepMs?: number;
  processes?: string;
  /** Called if an ephemeral check session could not be deleted so the host can retry later. */
  onUndeletedSession?(sessionId: string): Promise<void>;
}

export type AcpPreparedSealedCheck =
  | { kind: "failed"; reason: OwnAiFailure }
  | {
      kind: "ready";
      args: readonly string[];
      env: Record<string, string>;
      cwd: string;
      mcpServers: readonly Record<string, unknown>[];
      /** True (default) to spawn with ONLY `env`; false to merge `env` onto the login-shell environment. */
      replaceEnv?: boolean;
      /** When true, prepends `run.instructions` to the first `session/prompt` via `formatAcpFirstPrompt`. */
      instructionsInPrompt?: true;
      /**
       * When true, `session/request_permission` approves `allow_once` ONLY for IncarnaMind's own
       * Tools listed in `run.tools`; any other ask is still cancelled and fails closed as `"isolation"`.
       */
      allowOurToolsInPermission?: true;
      /** When set, `session/new` and every mode update must stay on this exact mode id, else fail closed as `"isolation"`. */
      expectedMode?: string;
      /** When set, switches an active mode away from a looser preset before `session/prompt` (fails closed as `"isolation"` if refused). */
      desiredMode?: string;
      /** Optional post-`session/new`, pre-`session/prompt` RPC hardening hook (fails closed on error). */
      sealSession?: AcpSealedSessionHook;
      /** When true, deletes the ephemeral check session via `session/delete` once `session/prompt` finishes. */
      deleteSessionAfterPrompt?: boolean;
      clientCapabilities?: Record<string, unknown>;
      cleanup?(): Promise<void>;
    };

export interface AcpSealedCheckProgram {
  agent: string;
  serverName: string;
  asks: Pick<AcpToolAsks, "mergeToolCall" | "directOurTool" | "allowOnce" | "refusal">;
  classifyError?(error: unknown): OwnAiFailure;
  isMissingSession?(error: unknown): boolean;
  ignoreMessageChunk?(text: string): boolean;
  prepareCheck(
    run: AcpSealedCheckRun,
    environment: Readonly<Record<string, string | undefined>>,
  ): Promise<AcpPreparedSealedCheck>;
  deleteSessions?(
    path: string,
    sessions: readonly string[],
    cwd: string,
    signal: AbortSignal,
    notedProcesses?: string,
  ): Promise<boolean>;
}

export interface AcpLoadedSessionState {
  cwd: string;
  activeMode: string;
  explicitMode: string;
  ownMode: string;
  modeMutated: boolean;
  modeSelector: AcpModeSelector;
  modeNames: Readonly<Record<string, string>>;
  currentModel: string;
  modelConfigId: string | null;
  models: readonly OwnAiModel[];
  toolsReady: boolean;
}

export interface AcpWarmServerHandle {
  readonly proc: PersistentJsonProcess;
  readonly rpc: ReturnType<typeof acpWriter<OwnAiEnd>>;
  /** When set, the warm pool owns the prepared environment/scratch and skips per-turn prepareRun. */
  readonly prepared?: Extract<AcpPreparedRun, { kind: "ready" }>;
  /** Per-turn callbacks rebound to the live request when reusing `prepared`. */
  turnCallbacks?: Pick<
    Extract<AcpPreparedRun, { kind: "ready" }>,
    "onInitialized" | "onOurToolCompleted" | "inspectMode"
  >;
  initialized: boolean;
  agentCapabilities: Record<string, unknown>;
  agentVersion: string;
  readonly loadedSessions: Map<string, AcpLoadedSessionState>;
  /** Set when the most recent turn settled cleanly via `session/cancel` within grace. */
  lastTurnGracefulStop?: boolean;
  close(): Promise<void>;
}

/**
 * Runs a Note conversation turn (and any requests sent meanwhile) over ACP v1 using `program`'s
 * settings. When `warm` is provided, reuses the pooled ACP process and any already-loaded session.
 */
export async function runAcpConversation<TRun extends AcpConversationRun>(
  program: AcpProgram<TRun>,
  run: TRun,
  warm?: AcpWarmServerHandle,
): Promise<OwnAiEnd> {
  const { agent, asks, serverName } = program;
  const recording = traceProgram("acp", run.trace);
  recording?.instructions(run.instructions);
  let stopStderr: (() => void) | undefined;
  let clearRpcTrace: (() => void) | undefined;
  if (warm) warm.lastTurnGracefulStop = false;
  const failureOf = program.classifyError ?? defaultAcpFailure;
  const isMissing = program.isMissingSession ?? missingAcpSession;
  const parseConfig = (result: Record<string, unknown>) => acpConfigOf(result, program.defaultMode);
  const { own } = run;
  const kept = keptBytes(run.maxBytes);
  let shorten = (text: string) => text;
  const publish =
    run.progress && withShortenedToolPaths(run.progress, (text) => shorten(text), kept.max);
  const progress = publish && told(kept, publish);
  const environment = await processes.environment();

  const prepared: AcpPreparedRun =
    warm?.prepared !== undefined
      ? {
          ...warm.prepared,
          ...(warm.turnCallbacks ?? {}),
        }
      : await program.prepareRun(run, environment);
  if (prepared.kind === "failed") return prepared;

  const lifecycle = new AbortController();
  const childGone = new AbortController();
  const settled = new AbortController();
  const questions = new Map<unknown, AbortController>();
  const thinking = createStreamedThinking(progress);
  let disposeHelpers: (() => void) | null = null;
  let stopHearingModes: (() => void) | null = null;
  const teardownRpc: { current: ReturnType<typeof acpWriter<OwnAiEnd>> | null } = { current: null };
  // A session `session/new` opened that the conversation hasn't kept yet: deleted if the run ends
  // before keeping it (or kept for later purge when the program has no `session/delete`), so no
  // session is left untracked in the program's history.
  let pendingNewSession: string | null = null;
  const keepingSession: { pending: Promise<void> | null } = { pending: null };
  let sessionNewRequestId: number | null = null;
  let stopListeningNewSession: (() => void) | null = null;
  let relaunchWithoutActsFlag = false;
  let result: OwnAiEnd;

  try {
    const places: Places = {
      folders: [run.cwd, await realpath(run.cwd).catch(() => run.cwd)],
      home: environment.HOME || "",
      codexHome: codexHomeOf(environment),
      opencodeConfig: opencodeConfigOf(environment),
      opencodeData: opencodeDataOf(environment),
      opencodeConfigFile: opencodeConfigFileOf(environment),
      opencodeDb: opencodeDbOf(environment),
      kimiHome: kimiHomeOf(environment),
    };
    const steering = agentSteering(places);
    shorten = shortenPlaces(places);

    let sessionId: string | null = null;
    let toolsListedAt: number | null = null;
    const reusingReadySession =
      run.session !== null &&
      warm?.loadedSessions.get(run.session)?.cwd === run.cwd &&
      warm?.loadedSessions.get(run.session)?.toolsReady === true;
    const toolsReady = reusingReadySession
      ? null
      : run.waitForToolsListed
        ? run
            .waitForToolsListed(
              lifecycle.signal,
              warm !== undefined && program.listsToolsPerSession === true,
            )
            .then(
              () => {
                toolsListedAt = performance.now();
                if (sessionId !== null) {
                  const loaded = warm?.loadedSessions.get(sessionId);
                  if (loaded) loaded.toolsReady = true;
                }
                return true;
              },
              (error: unknown) => {
                if (!lifecycle.signal.aborted) {
                  console.warn(`IncarnaMind's tools didn't report ready to ${agent}:`, error);
                }
                return false;
              },
            )
        : null;

    let child: Awaited<ReturnType<typeof processes.spawn>> | null = null;
    let tree: ReturnType<typeof wholeTree> | null = null;
    const attachNewSessionObserver = (
      stdout: NonNullable<Awaited<ReturnType<typeof processes.spawn>>["stdout"]>,
    ) => {
      let leftover = "";
      const decoder = new StringDecoder("utf8");
      const onData = (chunk: Buffer | string) => {
        if (pendingNewSession !== null || sessionNewRequestId === null) return;
        leftover += typeof chunk === "string" ? chunk : decoder.write(chunk);
        const lines = leftover.split("\n");
        leftover = lines.pop() ?? "";
        for (const line of lines) {
          if (line.trim() === "") continue;
          try {
            const parsed = object(JSON.parse(line));
            if (parsed.id === sessionNewRequestId && parsed.error === undefined) {
              const id = text(object(parsed.result).sessionId);
              if (id !== "") {
                pendingNewSession = id;
                stopListeningNewSession?.();
              }
            }
          } catch {
            // Ignore partial or non-JSON lines; `readJsonLines` handles framing errors.
          }
        }
      };
      stdout.on("data", onData);
      const stop = () => {
        stdout.off("data", onData);
        if (stopListeningNewSession === stop) stopListeningNewSession = null;
      };
      return stop;
    };
    if (warm) {
      void warm.proc.closed.then(() => childGone.abort());
      if (run.session === null && warm.proc.child.stdout) {
        stopListeningNewSession = attachNewSessionObserver(warm.proc.child.stdout);
      }
    } else {
      child = await processes.spawn(run.path, [...prepared.args], {
        cwd: run.cwd,
        env: { ...prepared.env, [HOSTED_RUN_ENV]: "1" },
        processGroup: true,
      });
      const closed = new Promise((resolve) =>
        child?.once("close", (code, sig) => {
          childGone.abort();
          resolve([code, sig]);
        }),
      );
      if (run.session === null && child.stdout) {
        stopListeningNewSession = attachNewSessionObserver(child.stdout);
      }
      tree = wholeTree(child, closed, run.processes);
    }

    const process = warm?.proc.child ?? child;
    if (process) stopStderr = recording?.stderr(process);
    let rpc: ReturnType<typeof acpWriter<OwnAiEnd>> | null = warm?.rpc ?? null;
    let loadingSession = false;
    let version = warm?.agentVersion || run.version || "";
    let turning = false;
    let waitingForTools = false;
    let first = true;
    let denied = false;
    let replies: string[] = [];
    let reply = "";
    let partText = "";
    let resetPart = false;
    const queued: { id: string; prompt: OwnAiPrompt }[] = [];
    // Each call of the request as its updates merge it, until it ends: counted as it is kept (#3955),
    // for an update brings its input again, its output so far, and keys of the program's own.
    const toolCalls = new Map<string, Record<string, unknown>>();
    const keepCall = (callId: string, record: Record<string, unknown>) => {
      toolCalls.set(callId, record);
      kept.hold(`call ${callId}`, Buffer.byteLength(JSON.stringify(record)));
    };
    const dropCall = (callId: string) => {
      toolCalls.delete(callId);
      kept.hold(`call ${callId}`, 0);
    };
    // A call's record goes once it ends, as nothing reads it after; a late update to it is ignored.
    // Its id stays to the request's end, and counts (#3955).
    const finished = new Set<string>();
    const ownSteps = new Map<string, NoteAction>();
    const conversationOnlySteps = new Set<string>();
    const isConversationOnly = (toolCall: Record<string, unknown>, isChild: boolean): boolean => {
      if (isChild || !program.conversationOnlyTools) return false;
      const name = asks.toolNameOf ? asks.toolNameOf(toolCall) : text(toolCall.name);
      return program.conversationOnlyTools.has(name);
    };
    const going = new Map<string, number>();
    const childCalls = new Map<string, Set<string>>();
    const toldDirectStart = new Set<string>();
    const toldDirectInput = new Set<string>();
    const announcedDirect = new Map<string, string>();
    const previews = createAcpTitlePreviews(progress);
    const helpers = program.background
      ? program.background.create({
          ...(run.settleMs !== undefined && { settleMs: run.settleMs }),
          canSettle: () => going.size === 0 && questions.size === 0,
          onSettle: () => modeController.restoreOnEnd(null, () => settled.abort()),
        })
      : NOOP_ACP_BACKGROUND;
    disposeHelpers = () => helpers.dispose();
    const joinedParts = () => [...replies, reply.trim()].filter(Boolean);
    const joinReply = (parts: readonly string[]) => parts.join("\n\n");
    const newestPart = (parts: readonly string[]) => {
      const last = parts.at(-1);
      return parts.length > 1 && last !== undefined ? { newest: last } : {};
    };
    const holdReplies = () =>
      kept.hold(
        "replies",
        replies.reduce((sum, each) => sum + Buffer.byteLength(each), 0),
      );
    let toldHeard = Number.NEGATIVE_INFINITY;
    let thoughtId: string | null = null;
    let thoughtNumber = 0;
    const finishThought = () => {
      if (thoughtId !== null) thinking.finish(thoughtId);
      thoughtId = null;
    };
    let failedAsync: OwnAiEnd | null = null;
    const failAsync = (end: OwnAiEnd) => {
      if (failedAsync !== null) return;
      failedAsync = end;
      modeController.restoreOnEnd(null, cancelAndEnd);
    };

    // A question kept while it waits on the User: it counts until it is let go (#3955).
    const asking = (id: unknown, params?: Record<string, unknown>) =>
      kept.hold(`ask ${String(id)}`, params ? Buffer.byteLength(JSON.stringify(params)) : 0);
    let cancelledSent = false;
    const cancelSession = () => {
      if (cancelledSent) return;
      cancelledSent = true;
      for (const [id, waiting] of questions) {
        waiting.abort();
        asking(id);
        rpc?.respond(id, { outcome: { outcome: "cancelled" } });
      }
      questions.clear();
      if (sessionId !== null && (turning || helpers.isLive())) {
        rpc?.notify("session/cancel", { sessionId });
      }
    };
    const cancelAndEnd = () => {
      cancelSession();
      if (warm) void warm.close();
      else tree?.end();
    };

    const sendPrompt = (prompt: OwnAiPrompt, takenId: string | null) => {
      if (!rpc || sessionId === null || run.signal.aborted) return;
      const promptText = resolveOwnAiPrompt(prompt);
      for (const [qId, waiting] of questions) {
        waiting.abort();
        asking(qId);
        rpc.respond(qId, { outcome: { outcome: "cancelled" } });
      }
      questions.clear();
      helpers.startRequest();
      if (first) run.started?.();
      first = false;
      turning = true;
      denied = false;
      replies = [];
      reply = "";
      partText = "";
      kept.hold("reply", 0);
      kept.hold("partText", 0);
      kept.hold("replies", 0);
      resetPart = false;
      for (const callId of [...toolCalls.keys()]) dropCall(callId);
      finished.clear();
      kept.reset();
      ownSteps.clear();
      conversationOnlySteps.clear();
      going.clear();
      childCalls.clear();
      toldDirectStart.clear();
      toldDirectInput.clear();
      announcedDirect.clear();
      previews.clear();
      finishThought();
      if (takenId !== null) progress?.({ kind: "taken", id: takenId });
      rpc.request(
        "session/prompt",
        {
          sessionId,
          prompt: [{ type: "text", text: promptText }],
        },
        (message) => {
          turning = false;
          if (gracefullyStopping) {
            clearStopGrace();
            gracefullyStopped = true;
            const stopReason = text(object(message.result).stopReason);
            if (
              warm &&
              message.error === undefined &&
              (stopReason === "cancelled" || stopReason === "end_turn") &&
              !helpers.isLive() &&
              going.size === 0
            ) {
              warm.lastTurnGracefulStop = true;
            }
            return endTurn({ kind: "failed", reason: "other" });
          }
          finishThought();
          const stopReason = text(object(message.result).stopReason);
          const canContinueFlag = permissionState.canSendPromptWithLaunchFlag();
          const handOnQueued =
            !canContinueFlag &&
            queued.length > 0 &&
            !run.signal.aborted &&
            !run.stopSignal?.aborted;
          const next = canContinueFlag ? queued.shift() : undefined;
          if (message.error !== undefined || stopReason === "cancelled") {
            const failedReason = message.error !== undefined ? failureOf(message.error) : "other";
            const failedLimit =
              message.error !== undefined && failedReason === "plan-limit"
                ? extractOwnAiLimit([message.error])
                : undefined;
            const end: OwnAiEnd =
              message.error !== undefined
                ? {
                    kind: "failed",
                    reason: failedReason,
                    ...(failedLimit && { limit: failedLimit }),
                    ...(handOnQueued && { handOnQueued: true }),
                  }
                : denied
                  ? { kind: "finished", reply, endedAtAsk: true }
                  : {
                      kind: "failed",
                      reason: "other",
                      ...(handOnQueued && { handOnQueued: true }),
                    };
            denied = false;
            if (!next) return endTurn(end);
            progress?.({ kind: "answered", end });
            sendPrompt(next.prompt, next.id);
            return undefined;
          }
          if (next) {
            const end: OwnAiEnd = { kind: "finished", reply };
            denied = false;
            progress?.({ kind: "answered", end });
            sendPrompt(next.prompt, next.id);
            return undefined;
          }
          const after = helpers.onEndTurn();
          denied = false;
          if (after === "done") return endTurn({ kind: "finished", reply });
          const interim = reply.trim();
          if (interim !== "") {
            replies.push(interim);
            holdReplies();
          }
          reply = "";
          partText = "";
          kept.hold("reply", 0);
          kept.hold("partText", 0);
          resetPart = false;
          if (after === "background") {
            progress?.({ kind: "background", reply: joinReply(replies) });
          }
          return undefined;
        },
      );
    };

    const send = (id: string, prompt: OwnAiPrompt) => {
      if (gracefullyStopping || run.signal.aborted) return;
      if (
        permissionState.canSendPromptWithLaunchFlag() &&
        !turning &&
        helpers.isLive() &&
        rpc &&
        sessionId !== null &&
        !run.signal.aborted
      ) {
        const parts = joinedParts();
        progress?.({
          kind: "answered",
          end: {
            kind: "finished",
            reply: joinReply(parts),
            ...newestPart(parts),
          },
        });
        sendPrompt(prompt, id);
        return;
      }
      queued.push({ id, prompt });
    };

    const deleteSessionBestEffort = (id: string, signal: AbortSignal): Promise<boolean> => {
      if (!rpc || signal.aborted || !program.deleteSessions) return Promise.resolve(false);
      const writer = rpc;
      return new Promise<boolean>((resolve) => {
        let done = false;
        const finish = (ok: boolean) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          signal.removeEventListener("abort", onAbort);
          resolve(ok);
        };
        const onAbort = () => finish(false);
        const timer = setTimeout(() => finish(false), DELETE_ON_FAIL_MS);
        timer.unref?.();
        signal.addEventListener("abort", onAbort, { once: true });
        writer.request("session/delete", { sessionId: id }, (deleted) => {
          finish(deleted.error === undefined || isMissing(deleted.error));
          return undefined;
        });
      });
    };

    let lastObservedMode = "";
    let lastReportedMode: string | null = null;
    let lastInspectedDisplay: string | null = null;
    let sessionOwnMode = "";
    let sessionModeNames: Readonly<Record<string, string>> = {};
    let initialModeReady = run.modes?.start === undefined;
    let modeSeq = 0;
    let pendingModeCheck: Promise<void> = Promise.resolve();
    const permissionState = createAcpPermissionState(program.permissionModes, run.modes?.start);
    let modeSelector: AcpModeSelector = { modeConfigId: null, hasModesState: false };
    const readLiveMode = (payload: Record<string, unknown>) => {
      if (program.permissionModes?.selector) {
        permissionState.observeInteractionMode(explicitModeOf(payload));
      }
      return explicitModeOf(
        payload,
        program.permissionModes?.selector,
        program.permissionModes?.planModes,
      );
    };
    const reportableOwnMode = (live: string) =>
      reportableAcpOwnMode(live, program.permissionModes, program.defaultMode, sessionModeNames);
    const modeController = createAcpModeController({
      getRpc: () => rpc,
      getSessionId: () => sessionId,
      getSelector: () => modeSelector,
      getOwnMode: () => sessionOwnMode,
      childGone: childGone.signal,
      config: program.permissionModes,
      state: permissionState,
      extractMode: readLiveMode,
      reportOwnMode: reportableOwnMode,
      waitInspection: (signal) => waitPendingModeChecks(signal),
      onModeWriteStart: (activeSession) => {
        const cached = warm?.loadedSessions.get(activeSession);
        if (cached) cached.modeMutated = true;
      },
      onModeChanged: (activeSession, nextMode, signal, teardown) => {
        const cached = warm?.loadedSessions.get(activeSession);
        if (cached) {
          cached.activeMode = nextMode;
          cached.explicitMode = nextMode;
          if (!teardown)
            cached.modeMutated = cached.ownMode !== "" ? nextMode !== cached.ownMode : true;
        }
        if (!teardown) void queueModeCheck(nextMode, signal);
      },
      onModeConfirmed: (confirmedMode) => {
        if (
          confirmedMode === "default" &&
          program.permissionModes?.inspectsActsMode &&
          lastInspectedDisplay !== null
        ) {
          lastReportedMode = lastInspectedDisplay;
          progress?.({ kind: "mode", mode: lastInspectedDisplay });
          return;
        }
        lastReportedMode = confirmedMode === "auto" ? confirmedMode : null;
        progress?.({ kind: "mode", mode: confirmedMode });
      },
      onModeRefused: (refusedMode, reason) =>
        progress?.({ kind: "modeRefused", mode: refusedMode, reason }),
    });
    stopHearingModes = () => modeController.stop();
    const endTurn = (end: OwnAiEnd) => modeController.restoreOnEnd(end, () => settled.abort());

    const queueModeCheck = (nextMode: string, signal: AbortSignal): Promise<void> => {
      if (!prepared.inspectMode || nextMode === "" || nextMode === lastObservedMode) {
        return pendingModeCheck;
      }
      lastObservedMode = nextMode;
      const seq = ++modeSeq;
      const check = prepared
        .inspectMode(nextMode, version, signal)
        .catch((error: unknown) => {
          console.warn(`Could not inspect ${agent} permissions:`, error);
          return undefined;
        })
        .then((result) => {
          if (seq !== modeSeq || signal.aborted) return;
          const rawDisplay = typeof result === "object" && result !== null ? result.mode : result;
          const displayMode =
            typeof rawDisplay === "string"
              ? (reportableOwnMode(rawDisplay) ?? rawDisplay)
              : rawDisplay;
          const allowsActs =
            typeof result === "object" && result !== null
              ? result.acts
              : typeof result === "string" &&
                Boolean(program.permissionModes?.actsModes.has(result));
          permissionState.observeInspectedMode(nextMode, allowsActs);
          if (displayMode === undefined) {
            if (lastObservedMode === nextMode) lastObservedMode = "";
            return;
          }
          lastInspectedDisplay = displayMode;
          if (run.modes && (!initialModeReady || permissionState.isFullAccessConfirmed())) return;
          if (displayMode !== null) {
            if (displayMode !== lastReportedMode) {
              lastReportedMode = displayMode;
              progress?.({ kind: "mode", mode: displayMode });
            }
          } else if (lastReportedMode !== null) {
            lastReportedMode = null;
            const fallback = run.modes ? (reportableOwnMode(nextMode) ?? "default") : nextMode;
            progress?.({ kind: "mode", mode: fallback });
          }
        });
      pendingModeCheck = check;
      return check;
    };

    const waitPendingModeChecks = async (signal: AbortSignal): Promise<void> => {
      while (!signal.aborted) {
        const current = pendingModeCheck;
        await current;
        if (pendingModeCheck === current) return;
      }
    };

    const abortForRelaunch = (): false => {
      modeController.stop();
      lifecycle.abort();
      relaunchWithoutActsFlag = true;
      failAsync({ kind: "failed", reason: "other" });
      return false;
    };

    const readyModes = async (signal: AbortSignal): Promise<boolean> => {
      await waitPendingModeChecks(signal);
      if (signal.aborted) return false;
      if (run.modes?.start !== undefined) {
        await modeController.apply(run.modes.start, 1, signal);
        initialModeReady = true;
        if (!permissionState.canSendPromptWithLaunchFlag()) return abortForRelaunch();
      } else {
        const cached = sessionId !== null ? warm?.loadedSessions.get(sessionId) : undefined;
        if (cached?.modeMutated) {
          const restoreTarget = cached.ownMode || program.permissionModes?.values?.ask || "";
          if (restoreTarget !== "") {
            const restored = await modeController.restoreOwnMode(restoreTarget, signal);
            if (restored) {
              cached.modeMutated = false;
              await waitPendingModeChecks(signal);
              if (signal.aborted) return false;
            }
          }
        }
        if (
          run.modes &&
          lastReportedMode === null &&
          (modeSelector.modeConfigId !== null ||
            modeSelector.hasModesState ||
            program.permissionModes?.inspectsActsMode ||
            acpAnswersRequests(program.permissionModes))
        ) {
          const reported = reportableOwnMode(permissionState.liveMode());
          if (reported !== null) progress?.({ kind: "mode", mode: reported });
        }
      }
      if (!signal.aborted) modeController.startHearing(run.modes, signal);
      if (!permissionState.canSendPromptWithLaunchFlag()) return abortForRelaunch();
      return !signal.aborted;
    };

    const rawPromptText = () =>
      run.deliverPrompt ? run.deliverPrompt() : run.buildPrompt ? run.buildPrompt() : run.prompt;

    const finishSetupAndPrompt = (
      openedId: string,
      activeMode: string,
      currentModel: string,
      modelConfigId: string | null,
      hasModelSwitch: boolean,
    ) => {
      const setupSignal = AbortSignal.any([run.signal, lifecycle.signal, childGone.signal]);
      void queueModeCheck(activeMode, setupSignal);

      const finishPrompt = (modelName: string) => {
        if (setupSignal.aborted) return;
        if (modelName !== "") progress?.({ kind: "model", model: modelName });
        let promptText: string;
        try {
          const rawPrompt = rawPromptText();
          promptText =
            run.session === null && prepared.instructions.kind === "prompt"
              ? prepared.instructions.format(run.instructions, rawPrompt)
              : rawPrompt;
        } catch (error) {
          console.warn(`Could not build ${agent}'s prompt:`, error);
          failAsync({ kind: "failed", reason: "other" });
          return;
        }
        sendPrompt(promptText, null);
      };

      void (async () => {
        if (toolsReady !== null) {
          waitingForTools = true;
          const ok = await waitBounded(toolsReady, run.toolsReadyMs ?? TOOLS_READY_MS, setupSignal);
          waitingForTools = false;
          if (setupSignal.aborted) return;
          if (!ok) {
            console.warn(
              `${agent} didn't load IncarnaMind's tools in time; stopping without sending the request.`,
            );
            if (run.session === null) {
              if (await deleteSessionBestEffort(openedId, setupSignal)) {
                pendingNewSession = null;
              } else if (!setupSignal.aborted) {
                await run.kept(openedId).then(
                  () => {
                    pendingNewSession = null;
                  },
                  (error: unknown) =>
                    console.warn(`Could not keep the id of ${agent}'s session:`, error),
                );
              }
            }
            if (run.signal.aborted) return;
            failAsync({ kind: "failed", reason: "tools-unavailable" });
            return;
          }
          const settleMs = run.toolsSettleMs ?? TOOLS_SETTLE_MS;
          if (toolsListedAt !== null && settleMs > 0) {
            const left = settleMs - (performance.now() - toolsListedAt);
            if (left > 0) await waitSettle(left, setupSignal);
          }
          if (setupSignal.aborted) return;
        }

        // Persist the opened session ID before model switching so even a refused model selection
        // leaves the session tracked for cleanup on conversation delete.
        const keep = run.kept(openedId);
        keepingSession.pending = keep;
        try {
          await keep;
          pendingNewSession = null;
        } catch (error) {
          console.warn(`Could not keep the id of ${agent}'s session:`, error);
          failAsync({ kind: "failed", reason: "other" });
          return;
        } finally {
          if (keepingSession.pending === keep) keepingSession.pending = null;
        }
        if (setupSignal.aborted) return;
        if (!hasModelSwitch || !run.model || !rpc) {
          if (await readyModes(setupSignal)) finishPrompt(currentModel);
          return;
        }
        const wanted = run.model;
        const useSetModel =
          modelConfigId === null && program.modelSetMethod === "session/set_model";
        const setMethod = useSetModel ? "session/set_model" : "session/set_config_option";
        const setParams = useSetModel
          ? { sessionId: openedId, modelId: wanted }
          : { sessionId: openedId, configId: modelConfigId ?? "model", value: wanted };
        rpc.request(setMethod, setParams, (changed) => {
          if (changed.error !== undefined) {
            console.warn(`${agent} refused model selection.`);
            return { kind: "failed", reason: failureOf(changed.error) };
          }
          const changedResult = object(changed.result);
          const updated = parseConfig(changedResult);
          const nextModel = updated.currentModel || wanted;
          const tracked = warm?.loadedSessions.get(openedId);
          if (tracked) {
            tracked.currentModel = nextModel;
            if (updated.models.length > 0) tracked.models = updated.models;
          }
          const switchedMode = readLiveMode(changedResult);
          if (switchedMode !== "") {
            permissionState.observeLiveMode(switchedMode);
            if (tracked) {
              tracked.activeMode = switchedMode;
              tracked.explicitMode = switchedMode;
            }
            void queueModeCheck(switchedMode, setupSignal);
          }
          void readyModes(setupSignal).then((ok) => {
            if (ok) finishPrompt(nextModel);
          });
          return undefined;
        });
      })();
    };

    const onSessionOpened = (message: Record<string, unknown>): OwnAiEnd | undefined => {
      loadingSession = false;
      sessionNewRequestId = null;
      if (message.error !== undefined) {
        if (run.session !== null && isMissing(message.error)) {
          return { kind: "failed", reason: "lost-conversation" };
        }
        console.warn(`${agent} couldn't open a session.`);
        return { kind: "failed", reason: failureOf(message.error) };
      }
      const result = object(message.result);
      const id = text(result.sessionId) || run.session || "";
      if (id === "") return { kind: "failed", reason: "other" };
      sessionId = id;
      stopListeningNewSession?.();
      if (run.session === null) pendingNewSession = id;
      const parsed = parseConfig(result);
      const explicitMode = readLiveMode(result);
      sessionOwnMode = explicitMode;
      sessionModeNames = parsed.modeNames;
      modeSelector = parseAcpModeSelector(result, program.permissionModes?.selector);
      if (explicitMode !== "") permissionState.observeLiveMode(explicitMode);
      warm?.loadedSessions.set(id, {
        cwd: run.cwd,
        activeMode: parsed.activeMode,
        explicitMode,
        ownMode: explicitMode,
        modeMutated: false,
        modeSelector,
        modeNames: parsed.modeNames,
        currentModel: parsed.currentModel,
        modelConfigId: parsed.modelConfigId,
        models: parsed.models,
        toolsReady: toolsListedAt !== null,
      });
      if (run.listModels && parsed.models.length > 0) {
        progress?.({ kind: "models", models: parsed.models });
      }
      const needsSwitch = Boolean(run.model && run.model !== parsed.currentModel);
      finishSetupAndPrompt(
        id,
        parsed.activeMode,
        parsed.currentModel,
        parsed.modelConfigId,
        needsSwitch,
      );
      return undefined;
    };

    const handlePermission = (id: unknown, params: Record<string, unknown>) => {
      if (!rpc) return;
      const writer = rpc;
      const from = text(params.sessionId);
      const canAnswer =
        sessionId !== null &&
        !gracefullyStopping &&
        !modeController.isRestoringOnEnd() &&
        !loadingSession &&
        !waitingForTools &&
        !run.signal.aborted &&
        !lifecycle.signal.aborted &&
        (turning || helpers.isLive()) &&
        (from === "" || from === sessionId);
      const rawTool = object(params.toolCall);
      const callId = text(rawTool.toolCallId);
      const merged =
        canAnswer && callId !== "" ? asks.mergeToolCall(toolCalls.get(callId), rawTool) : rawTool;
      const steers =
        canAnswer &&
        isSteeringAcpAction(
          asks.actionOfTool(merged, places, steering, serverName, { forCard: true }),
        );
      const decision = decideAcpPermission({
        canAnswer,
        state: permissionState,
        params,
        toolCall: merged,
        steers,
      });
      if (decision.kind === "respond") {
        writer.respond(id, decision.response);
        return;
      }
      finishThought();
      if (callId !== "") keepCall(callId, merged);

      const finishRefusedDirect = (): boolean => {
        if (callId === "") return false;
        const directTool = announcedDirect.get(callId);
        if (directTool === undefined) return false;
        announcedDirect.delete(callId);
        progress?.({ kind: "tool", name: directTool, id: callId, done: true, failed: true });
        return true;
      };

      const onDenied = (): boolean => {
        denied = true;
        if (callId !== "") going.delete(callId);
        if (helpers.isLive()) helpers.onAskDenied();
        return finishRefusedDirect();
      };

      const question = asks.question(params, merged, places, steering, serverName);
      if (!question) {
        writer.respond(id, asks.refusal(params));
        const closedDirect = onDenied();
        const step = callId || String(id);
        if (!closedDirect || ownSteps.has(step)) {
          progress?.({
            kind: "own",
            id: step,
            action: ownSteps.get(step) ?? {
              kind: "other",
              value: text(merged.name) || text(merged.title) || "tool",
            },
            state: "refused",
          });
        }
        return;
      }

      if (callId !== "") {
        const seen = ownSteps.has(callId);
        ownSteps.set(callId, question.action);
        if (!seen) progress?.({ kind: "own", id: callId, action: question.action, state: "going" });
      }
      const waiting = new AbortController();
      questions.set(id, waiting);
      asking(id, params);
      helpers.cancelSettle();
      const { answer, ...asked } = question;
      own
        .ask(asked, waiting.signal)
        .then(
          (given) => {
            if (questions.get(id) !== waiting || waiting.signal.aborted) return;
            const outcome = acpAnswerOutcome(given, question.options);
            if (outcome === "deny") onDenied();
            else if (outcome === "allow" && callId !== "") {
              going.set(callId, performance.now());
              helpers.cancelSettle();
            }
            writer.respond(id, answer(given));
          },
          (error: unknown) => {
            if (questions.get(id) !== waiting || waiting.signal.aborted) return;
            console.warn(
              `A question of ${agent}'s couldn't wait on the User, so it was refused:`,
              error instanceof Error ? error.message : String(error),
            );
            onDenied();
            writer.respond(id, answer("deny"));
          },
        )
        .finally(() => {
          if (questions.get(id) === waiting) {
            questions.delete(id);
            asking(id);
          }
          if (helpers.isLive()) helpers.armSettle();
        });
    };

    const handleToolUpdate = (update: Record<string, unknown>, isChild: boolean) => {
      if (!isChild && partText !== "") resetPart = true;
      const callId = text(update.toolCallId);
      if (callId === "" || finished.has(callId)) return;
      const merged = asks.mergeToolCall(toolCalls.get(callId), update);
      keepCall(callId, merged);
      const status = text(merged.status);

      if (status === "completed" || status === "failed" || status === "cancelled") {
        if (!isChild) finishThought();
        const startedDirect = announcedDirect.get(callId) ?? null;
        const directTool = asks.directOurTool(merged, serverName) ?? startedDirect;
        const preview = previews.ended(callId);
        const onlyOurServer = directTool !== null || asks.isOnlyOurServer(merged, serverName);
        const output = onlyOurServer ? "" : acpToolOutput(merged);
        const reportDone = (name: string) => {
          progress?.({
            kind: "tool",
            name,
            id: callId,
            done: true,
            ...(status !== "completed" && { failed: true as const }),
          });
        };
        dropCall(callId);
        finished.add(callId);
        kept.add(callId);
        going.delete(callId);
        const inputTold = toldDirectInput.has(callId);
        toldDirectStart.delete(callId);
        toldDirectInput.delete(callId);
        announcedDirect.delete(callId);
        const bg = !isChild && status === "completed" ? helpers.onToolCompleted(merged) : null;
        const withBg = (action: NoteAction): NoteAction =>
          bg === "shell" && action.kind === "command" ? { ...action, background: true } : action;
        const existing = ownSteps.get(callId);
        if (existing) {
          ownSteps.delete(callId);
          const conversationOnly = conversationOnlySteps.delete(callId);
          progress?.({
            kind: "own",
            id: callId,
            action: withBg(existing),
            state: status === "completed" ? "done" : "failed",
            ...(output && { output }),
            ...(conversationOnly && { conversationOnly: true as const }),
          });
          if (!isChild && startedDirect !== null) reportDone(startedDirect);
        } else if (onlyOurServer) {
          preview.drop();
          // Its step is the one the server keeps once it hears it; one whose input wasn't told
          // counts here, as a told one did (#3955).
          if (!inputTold) kept.called(object(merged.rawInput));
          if (!isChild && directTool !== null) reportDone(directTool);
          if (status === "completed") prepared.onOurToolCompleted?.(merged, version);
        } else {
          const action = asks.actionOfTool(merged, places, steering, serverName);
          if (action) {
            const conversationOnly = isConversationOnly(merged, isChild);
            progress?.({
              kind: "own",
              id: callId,
              action: withBg(action),
              state: status === "completed" ? "done" : "failed",
              ...(output && { output }),
              ...(conversationOnly && { conversationOnly: true as const }),
            });
          } else {
            preview.finish(status === "completed" ? "done" : "failed", output);
            progress?.({ kind: "outside" });
          }
        }
        if (!isChild && bg === null) {
          helpers.onParentToolCompleted();
          if (helpers.isLive()) progress?.({ kind: "background", reply: joinReply(joinedParts()) });
        } else if (helpers.isLive()) {
          helpers.armSettle();
        }
        return;
      }

      going.set(callId, performance.now());
      helpers.cancelSettle();
      const directTool = asks.directOurTool(merged, serverName);
      if (directTool !== null) {
        previews.drop(callId);
        if (!isChild) finishThought();
        const rawInput = object(merged.rawInput);
        const hasInput = Object.keys(rawInput).length > 0;
        if (
          (status === "pending" || (status === "in_progress" && !hasInput)) &&
          !toldDirectStart.has(callId)
        ) {
          toldDirectStart.add(callId);
          announcedDirect.set(callId, directTool);
          progress?.({ kind: "tool", name: directTool, id: callId });
        }
        if (status === "in_progress" && hasInput && !toldDirectInput.has(callId)) {
          toldDirectInput.add(callId);
          announcedDirect.set(callId, directTool);
          progress?.({ kind: "tool", name: directTool, id: callId, input: rawInput });
        }
        return;
      }
      const hasDetails =
        Object.keys(object(merged.rawInput)).length > 0 ||
        (Array.isArray(merged.locations) && merged.locations.length > 0) ||
        (Array.isArray(merged.content) && merged.content.length > 0);
      if (asks.isOnlyOurServer(merged, serverName)) return previews.drop(callId);
      if (ownSteps.has(callId)) return;
      if (!hasDetails) {
        previews.started(callId, text(merged.title));
        return;
      }
      const action = asks.actionOfTool(merged, places, steering, serverName);
      if (!action) {
        progress?.({ kind: "outside" });
        return;
      }
      if (!isChild) finishThought();
      const conversationOnly = isConversationOnly(merged, isChild);
      ownSteps.set(callId, action);
      if (conversationOnly) conversationOnlySteps.add(callId);
      progress?.({
        kind: "own",
        id: callId,
        action,
        state: "going",
        ...(conversationOnly && { conversationOnly: true as const }),
      });
    };

    const handleSessionUpdate = (params: Record<string, unknown>) => {
      // Ignore historical updates replayed while `session/load` is pending, or before any session opens.
      if (loadingSession || sessionId === null) return;
      const from = text(params.sessionId);
      if (from !== "" && from !== sessionId) return;
      const update = object(params.update);
      const kind = text(update.sessionUpdate);
      const childSession = program.background?.isChildSession(params, update) ?? false;
      const noteParentWake = () => {
        if (childSession || !helpers.isLive()) return;
        const msgId = text(update.messageId) || text(params.messageId);
        const newWake = helpers.onParentEvent(msgId);
        if (newWake && reply.trim() !== "") {
          replies.push(reply.trim());
          holdReplies();
          reply = "";
          partText = "";
          kept.hold("reply", 0);
          kept.hold("partText", 0);
          resetPart = false;
        }
      };
      if (kind === "agent_message_chunk") {
        if (childSession) return;
        const content = object(update.content);
        if (content.type !== "text" || typeof content.text !== "string") return;
        if (program.ignoreMessageChunk?.(content.text)) return;
        const substantive = content.text.trim() !== "";
        if (substantive) {
          finishThought();
          noteParentWake();
        }
        if (resetPart) {
          partText = "";
          kept.hold("partText", 0);
          resetPart = false;
        }
        partText = `${partText}${content.text}`;
        if (partText.trim() !== "") {
          reply = partText;
          kept.hold("reply", Buffer.byteLength(reply));
          kept.hold("partText", 0);
          if (substantive) helpers.onParentReply();
          progress?.({ kind: "said", text: partText });
        } else {
          kept.hold("partText", Buffer.byteLength(partText));
        }
        return;
      }
      if (kind === "agent_thought_chunk") {
        if (childSession) return;
        const content = object(update.content);
        if (content.type !== "text" || typeof content.text !== "string" || content.text === "")
          return;
        noteParentWake();
        const messageId = text(update.messageId) || text(params.messageId);
        if (messageId !== "" && messageId !== thoughtId) finishThought();
        thoughtId ??= messageId || `thought-${++thoughtNumber}`;
        thinking.append(thoughtId, content.text);
        return;
      }
      if (kind === "current_mode_update" || kind === "config_option_update") {
        if (childSession) return;
        const nextMode = readLiveMode(update);
        if (nextMode !== "") {
          permissionState.observeLiveMode(nextMode);
          const cached = warm?.loadedSessions.get(sessionId);
          if (cached) {
            cached.activeMode = nextMode;
            cached.explicitMode = nextMode;
            if (cached.ownMode !== "" && nextMode !== cached.ownMode) cached.modeMutated = true;
          }
          void queueModeCheck(
            nextMode,
            AbortSignal.any([run.signal, lifecycle.signal, childGone.signal]),
          );
        }
        return;
      }
      if (kind !== "tool_call" && kind !== "tool_call_update") return;
      noteParentWake();
      handleToolUpdate(update, childSession);
    };

    const handleChildUpdate = (params: Record<string, unknown>) => {
      if (loadingSession || sessionId === null || text(params.rootSessionId) !== sessionId) return;
      const childId = text(params.childSessionId);
      const type = text(params.type);
      if (type === "status") {
        const status = text(params.status);
        const change = helpers.onChildStatus(childId, status);
        // The helper's id is kept while the run lasts; its status messages are read and let go (#3955).
        if (change === "opened") kept.add(childId);
        if (change === "closed" && childId !== "") {
          const prefix = `${childId}:`;
          const tracked = childCalls.get(childId);
          const belongs = (key: string) => key.startsWith(prefix) || Boolean(tracked?.has(key));
          for (const key of [...going.keys()]) {
            if (belongs(key)) going.delete(key);
          }
          for (const key of [...toolCalls.keys()]) {
            if (belongs(key)) dropCall(key);
          }
          for (const [key, action] of [...ownSteps.entries()]) {
            if (!belongs(key)) continue;
            ownSteps.delete(key);
            progress?.({
              kind: "own",
              id: key,
              action,
              state: status === "completed" ? "done" : "failed",
            });
          }
          childCalls.delete(childId);
          if (helpers.isLive()) {
            helpers.armSettle();
            if (helpers.open() === 0) {
              progress?.({ kind: "background", reply: joinReply(joinedParts()) });
            }
          }
        }
        return;
      }
      if (type !== "update") return;
      const update = object(params.update);
      const kind = text(update.sessionUpdate);
      if (kind === "tool_call" || kind === "tool_call_update") {
        const callId = text(update.toolCallId);
        if (childId !== "" && callId !== "") {
          let calls = childCalls.get(childId);
          if (!calls) {
            calls = new Set();
            childCalls.set(childId, calls);
          }
          calls.add(callId);
        }
        handleToolUpdate(update, true);
      }
    };

    const childUpdateMethod = program.background?.childUpdateMethod;

    const startSessionOnServer = (writer: ReturnType<typeof acpWriter<OwnAiEnd>>) => {
      const caps = warm?.agentCapabilities ?? {};
      if (program.background?.supportsChildUpdates(caps)) {
        helpers.markChildUpdatesSupported();
      }
      if (warm?.agentVersion) {
        version = warm.agentVersion;
      }
      prepared.onInitialized?.(warm?.agentVersion ?? version);
      if (run.session === null) {
        sessionNewRequestId = writer.request(
          "session/new",
          { cwd: run.cwd, mcpServers: prepared.mcpServers },
          onSessionOpened,
        );
        return;
      }
      const alreadyLoaded = warm?.loadedSessions.get(run.session);
      if (alreadyLoaded && alreadyLoaded.cwd === run.cwd) {
        sessionId = run.session;
        sessionOwnMode = alreadyLoaded.ownMode;
        sessionModeNames = alreadyLoaded.modeNames;
        modeSelector = alreadyLoaded.modeSelector;
        if (alreadyLoaded.explicitMode !== "") {
          permissionState.observeLiveMode(alreadyLoaded.explicitMode);
        }
        if (run.listModels && alreadyLoaded.models.length > 0) {
          progress?.({ kind: "models", models: [...alreadyLoaded.models] });
        }
        const setupSignal = AbortSignal.any([run.signal, lifecycle.signal, childGone.signal]);
        const waitCachedToolsReady = async (): Promise<boolean> => {
          if (toolsReady === null) return true;
          waitingForTools = true;
          const ok = await waitBounded(toolsReady, run.toolsReadyMs ?? TOOLS_READY_MS, setupSignal);
          waitingForTools = false;
          if (setupSignal.aborted) return false;
          if (!ok) {
            console.warn(
              `${agent} didn't load IncarnaMind's tools in time; stopping without sending the request.`,
            );
            if (!run.signal.aborted) failAsync({ kind: "failed", reason: "tools-unavailable" });
            return false;
          }
          const settleMs = run.toolsSettleMs ?? TOOLS_SETTLE_MS;
          if (toolsListedAt !== null && settleMs > 0) {
            const left = settleMs - (performance.now() - toolsListedAt);
            if (left > 0) await waitSettle(left, setupSignal);
          }
          return !setupSignal.aborted;
        };
        void queueModeCheck(alreadyLoaded.activeMode, setupSignal);
        const needsSwitch = Boolean(run.model && run.model !== alreadyLoaded.currentModel);
        if (!needsSwitch) {
          void (async () => {
            if (!(await waitCachedToolsReady())) return;
            if (!(await readyModes(setupSignal))) return;
            if (alreadyLoaded.currentModel !== "") {
              progress?.({ kind: "model", model: alreadyLoaded.currentModel });
            }
            sendPrompt(rawPromptText(), null);
          })();
          return;
        }
        const wanted = run.model;
        if (!wanted) return;
        const useSetModel =
          alreadyLoaded.modelConfigId === null && program.modelSetMethod === "session/set_model";
        const setMethod = useSetModel ? "session/set_model" : "session/set_config_option";
        const setParams = useSetModel
          ? { sessionId: run.session, modelId: wanted }
          : {
              sessionId: run.session,
              configId: alreadyLoaded.modelConfigId ?? "model",
              value: wanted,
            };
        writer.request(setMethod, setParams, (changed) => {
          if (changed.error !== undefined) {
            console.warn(`${agent} refused model selection.`);
            return { kind: "failed", reason: failureOf(changed.error) };
          }
          const changedResult = object(changed.result);
          const updated = parseConfig(changedResult);
          const nextModel = updated.currentModel || wanted;
          alreadyLoaded.currentModel = nextModel;
          if (updated.models.length > 0) alreadyLoaded.models = updated.models;
          const switchedMode = readLiveMode(changedResult);
          if (switchedMode !== "") {
            permissionState.observeLiveMode(switchedMode);
            alreadyLoaded.activeMode = switchedMode;
            alreadyLoaded.explicitMode = switchedMode;
            void queueModeCheck(switchedMode, setupSignal);
          }
          void (async () => {
            if (!(await waitCachedToolsReady())) return;
            if (!(await readyModes(setupSignal))) return;
            if (nextModel !== "") progress?.({ kind: "model", model: nextModel });
            sendPrompt(rawPromptText(), null);
          })();
          return undefined;
        });
        return;
      }
      const sessionCaps = object(caps.sessionCapabilities);
      const supportsResume =
        sessionCaps.resume !== undefined &&
        sessionCaps.resume !== null &&
        sessionCaps.resume !== false;
      const supportsLoad = caps.loadSession === true;
      const reconnectMethod =
        program.resumeMethod ??
        (supportsResume ? "session/resume" : supportsLoad ? "session/load" : null);
      if (reconnectMethod === null) {
        console.warn(
          `${agent} advertises neither session/resume nor session/load; cannot continue the conversation.`,
        );
        failAsync({ kind: "failed", reason: "lost-conversation" });
        return;
      }
      if (reconnectMethod === "session/load") loadingSession = true;
      writer.request(
        reconnectMethod,
        { sessionId: run.session, cwd: run.cwd, mcpServers: prepared.mcpServers },
        onSessionOpened,
      );
    };

    const hardStop = new AbortController();
    let gracefullyStopping = false;
    let gracefullyStopped = false;
    let stopGraceTimer: ReturnType<typeof setTimeout> | undefined;
    const clearStopGrace = () => {
      if (stopGraceTimer !== undefined) {
        clearTimeout(stopGraceTimer);
        stopGraceTimer = undefined;
      }
    };
    const abortReason = () =>
      run.signal.reason ?? new DOMException("The request was stopped.", "AbortError");
    const abortHard = () => modeController.restoreOnEnd(null, () => hardStop.abort(abortReason()));
    const onRunAbort = () => {
      const isUserStop = run.stopSignal ? run.stopSignal.aborted : true;
      if (
        !warm ||
        !isUserStop ||
        sessionId === null ||
        !turning ||
        helpers.isLive() ||
        !warm.proc.alive() ||
        gracefullyStopping
      ) {
        cancelSession();
        abortHard();
        return;
      }
      gracefullyStopping = true;
      queued.length = 0;
      cancelSession();
      stopGraceTimer = setTimeout(() => {
        stopGraceTimer = undefined;
        abortHard();
      }, run.stopGraceMs ?? DEFAULT_ACP_STOP_GRACE_MS);
    };
    if (run.signal.aborted) hardStop.abort(abortReason());
    else run.signal.addEventListener("abort", onRunAbort, { once: true });
    const turnSignal = AbortSignal.any([hardStop.signal, settled.signal]);

    let lastUnreadable = "";
    const turnHandlers = {
      signal: turnSignal,
      kept,
      lineMaxBytes: MAX_LINE_BYTES,
      unreadable: (line: string) => {
        lastUnreadable = line;
        recording?.unreadable(line);
      },
      // IncarnaMind keeps none of the agent's messages whole (#3955). A question counts while it
      // waits on the User (`asking`), each call's record while it is kept (`keepCall`), a helper's
      // call too, each call of IncarnaMind's server as its step, each helper's id, and the steps and
      // words of the conversation as they are told; the rest is read and let go: a question once
      // answered, a call's end and what it returned, the thinking as it comes past a few thousand
      // characters, a helper's status, what answers IncarnaMind's own requests, every other
      // update, and another session's.
      counted: () => false,
      stallMs: run.stallMs,
      busy: () => {
        if (
          waitingForTools ||
          questions.size > 0 ||
          helpers.hasOpenShell() ||
          modeController.isRestoringOnEnd()
        )
          return true;
        const since = performance.now() - (run.stepMs ?? STEP_MS);
        return [...going.values()].some((at) => at > since);
      },
      begin(stdin: Writable) {
        rpc = warm ? warm.rpc : acpWriter<OwnAiEnd>(stdin);
        teardownRpc.current = rpc;
        rpc.observe(recording?.send);
        clearRpcTrace = rpc.observe;
        const writer = rpc;
        if (warm?.initialized) {
          startSessionOnServer(writer);
        } else {
          writer.request(
            "initialize",
            {
              protocolVersion: 1,
              clientCapabilities: prepared.clientCapabilities ?? {},
              clientInfo: { name: "incarnamind", version: "1" },
            },
            (message) => {
              if (message.error !== undefined || object(message.result).protocolVersion !== 1) {
                throw new Error(`${agent} didn't take the ACP handshake.`);
              }
              const result = object(message.result);
              const caps = object(result.agentCapabilities);
              const reported = text(object(result.agentInfo).version);
              if (reported !== "") version = reported;
              if (warm) {
                warm.initialized = true;
                warm.agentCapabilities = caps;
                warm.agentVersion = version;
                startSessionOnServer(writer);
                return undefined;
              }
              if (program.background?.supportsChildUpdates(caps)) {
                helpers.markChildUpdatesSupported();
              }
              prepared.onInitialized?.(reported);
              if (run.session === null) {
                sessionNewRequestId = writer.request(
                  "session/new",
                  { cwd: run.cwd, mcpServers: prepared.mcpServers },
                  onSessionOpened,
                );
              } else {
                const sessionCaps = object(caps.sessionCapabilities);
                const supportsResume =
                  sessionCaps.resume !== undefined &&
                  sessionCaps.resume !== null &&
                  sessionCaps.resume !== false;
                const supportsLoad = caps.loadSession === true;
                const reconnectMethod =
                  program.resumeMethod ??
                  (supportsResume ? "session/resume" : supportsLoad ? "session/load" : null);
                if (reconnectMethod === null) {
                  console.warn(
                    `${agent} advertises neither session/resume nor session/load; cannot continue the conversation.`,
                  );
                  return { kind: "failed", reason: "lost-conversation" };
                }
                if (reconnectMethod === "session/load") loadingSession = true;
                writer.request(
                  reconnectMethod,
                  { sessionId: run.session, cwd: run.cwd, mcpServers: prepared.mcpServers },
                  onSessionOpened,
                );
              }
              return undefined;
            },
          );
        }
        own.meanwhile?.(send);
      },
      onMessage(message: Record<string, unknown>): OwnAiEnd | undefined {
        recording?.receive(message);
        if (performance.now() - toldHeard >= HEARD_EVERY_MS) {
          toldHeard = performance.now();
          progress?.({ kind: "heard" });
        }
        const method = text(message.method);
        if (method !== "" && "id" in message) {
          if (method === "session/request_permission") {
            handlePermission(message.id, object(message.params));
          } else {
            rpc?.unsupported(message.id, method);
          }
          return undefined;
        }
        if (method === "") return rpc?.answered(message)?.value;
        if (method === "session/update") handleSessionUpdate(object(message.params));
        else if (childUpdateMethod !== undefined && method === childUpdateMethod) {
          handleChildUpdate(object(message.params));
        }
        return undefined;
      },
    };

    const runPromise = (
      warm
        ? warm.proc.runTurn<OwnAiEnd>(turnHandlers).then((result) => {
            if (gracefullyStopped) throw abortReason();
            return result;
          })
        : child
          ? readJsonLines<OwnAiEnd>(child, { agent, end: cancelAndEnd, ...turnHandlers })
          : Promise.reject(new Error(`${agent} process was not started.`))
    ).finally(() => {
      clearStopGrace();
      run.signal.removeEventListener("abort", onRunAbort);
    });

    result = await runPromise.catch((error: unknown) => {
      const restoredEnd = modeController.pendingEnd();
      if (restoredEnd !== null && settled.signal.aborted && error === settled.signal.reason) {
        if (gracefullyStopped) throw abortReason();
        return restoredEnd;
      }
      if (
        error instanceof StalledError &&
        !run.signal.aborted &&
        helpers.isQuietWaiting() &&
        going.size === 0 &&
        questions.size === 0
      ) {
        const parts = joinedParts();
        return {
          kind: "finished",
          reply: joinReply(parts),
          ...newestPart(parts),
          stoppedAnswering: true,
        };
      }
      if (settled.signal.aborted && error === settled.signal.reason && !run.signal.aborted) {
        const parts = joinedParts();
        const endedAtAsk = denied && !helpers.repliedAfterBackground();
        return {
          kind: "finished",
          reply: joinReply(parts),
          ...newestPart(parts),
          ...(endedAtAsk && { endedAtAsk: true }),
          ...(!endedAtAsk &&
            helpers.waitedOnBackground() &&
            !helpers.repliedAfterBackground() && { backgroundNoReply: true }),
        };
      }
      const userStopped = (run.stopSignal ?? run.signal).aborted;
      if (userStopped && helpers.isLive() && helpers.open() > 0) {
        const parts = joinedParts();
        return {
          kind: "finished",
          reply: joinReply(parts),
          ...newestPart(parts),
          backgroundStopped: true,
        };
      }
      if (
        !userStopped &&
        run.signal.aborted &&
        helpers.isLive() &&
        helpers.hasOpenShell() &&
        !helpers.hasOpenHelper()
      ) {
        const parts = joinedParts();
        return {
          kind: "finished",
          reply: joinReply(parts),
          ...newestPart(parts),
          backgroundStopped: true,
        };
      }
      if (!run.signal.aborted && failedAsync !== null) return failedAsync;
      if (
        !run.signal.aborted &&
        error instanceof UnreadableLineError &&
        lastUnreadable !== "" &&
        program.classifyUnreadable
      ) {
        const reason = program.classifyUnreadable(lastUnreadable);
        if (reason !== null) return { kind: "failed", reason };
      }
      throw error;
    });
  } finally {
    clearRpcTrace?.();
    stopStderr?.();
    stopHearingModes?.();
    disposeHelpers?.();
    lifecycle.abort();
    for (const [qId, waiting] of questions) {
      waiting.abort();
      teardownRpc.current?.respond(qId, { outcome: { outcome: "cancelled" } });
    }
    questions.clear();
    thinking.finishOpen();
    if (
      run.session === null &&
      pendingNewSession === null &&
      sessionNewRequestId !== null &&
      !childGone.signal.aborted
    ) {
      await waitSettle(150, childGone.signal);
    }
    stopListeningNewSession?.();
    if (keepingSession.pending !== null) {
      await waitBounded(
        keepingSession.pending.then(
          () => true,
          () => false,
        ),
        DELETE_ON_FAIL_MS,
        AbortSignal.timeout(DELETE_ON_FAIL_MS),
      );
    }
    if (pendingNewSession !== null) {
      await forgetUnkeptSession(program, run, pendingNewSession);
    }
    if (!warm || warm.prepared === undefined) {
      await prepared.cleanup?.();
    }
  }
  if (relaunchWithoutActsFlag && !run.signal.aborted) {
    if (warm) await warm.close();
    const modes = run.modes ? { hear: run.modes.hear } : undefined;
    const waitTools = run.waitForToolsListed;
    const waitForToolsListed = waitTools ? (sig: AbortSignal) => waitTools(sig, true) : undefined;
    return runAcpConversation(
      program,
      { ...run, ...(modes && { modes }), ...(waitForToolsListed && { waitForToolsListed }) },
      undefined,
    );
  }
  return result;
}

/**
 * A session opened for a run that ended before its id was kept: deleted through a fresh ACP
 * process (the run's own has ended by now), or else kept so the conversation's purge and sweep
 * delete it later.
 */
async function forgetUnkeptSession<TRun extends AcpConversationRun>(
  program: AcpProgram<TRun>,
  run: TRun,
  id: string,
): Promise<void> {
  const { agent, deleteSessions } = program;
  if (deleteSessions) {
    const deleted = await deleteSessions(
      run.path,
      [id],
      run.cwd,
      AbortSignal.timeout(DELETE_AFTER_MS),
      run.processes,
    ).catch((error: unknown) => {
      console.warn(`Could not delete the ${agent} session the run never used:`, error);
      return false;
    });
    if (deleted) return;
    console.warn(`${agent} didn't delete a session the run never used; it is kept for later.`);
  }
  await run
    .kept(id)
    .catch((error: unknown) => console.warn(`Could not keep the id of ${agent}'s session:`, error));
}

/**
 * Runs a sealed background Check over ACP v1: only IncarnaMind's per-run grant server is attached
 * and allowed. Any permission ask or tool call outside our server fails closed immediately as
 * `"isolation"` (second net behind the program's own allowlist/policy seal).
 */
export async function runAcpSealedCheck(
  program: AcpSealedCheckProgram,
  run: AcpSealedCheckRun,
): Promise<OwnAiEnd> {
  const { agent, asks, serverName } = program;
  const recording = traceProgram("acp", run.trace);
  recording?.instructions(run.instructions);
  let stopStderr: (() => void) | undefined;
  const failureOf = program.classifyError ?? defaultAcpFailure;
  const isMissing = program.isMissingSession ?? missingAcpSession;
  const kept = keptBytes(run.maxBytes);
  const progress = run.progress && told(kept, run.progress);
  const environment = await processes.environment();

  const prepared = await program.prepareCheck(run, environment);
  if (prepared.kind === "failed") return prepared;

  const lifecycle = new AbortController();
  const childGone = new AbortController();
  let sessionId: string | null = null;
  let sessionDeleted = false;
  let deleteTimer: ReturnType<typeof setTimeout> | null = null;
  try {
    let toolsListedAt: number | null = null;
    const toolsReady = run.waitForToolsListed
      ? run.waitForToolsListed(lifecycle.signal).then(
          () => {
            toolsListedAt = performance.now();
            return true;
          },
          () => false,
        )
      : null;

    const child = await processes.spawn(run.path, [...prepared.args], {
      cwd: prepared.cwd,
      env: { ...prepared.env, [HOSTED_RUN_ENV]: "1" },
      replaceEnv: prepared.replaceEnv ?? true,
      processGroup: true,
    });
    stopStderr = recording?.stderr(child);
    const closed = new Promise((resolve) =>
      child.once("close", (code, sig) => {
        childGone.abort();
        resolve([code, sig]);
      }),
    );
    const tree = wholeTree(child, closed, run.processes);

    let rpc: ReturnType<typeof acpWriter<OwnAiEnd>> | null = null;
    let turning = false;
    let waitingForTools = false;
    let deletingSession = false;
    let reply = "";
    let partText = "";
    let resetPart = false;
    let toldHeard = Number.NEGATIVE_INFINITY;
    let failedAsync: OwnAiEnd | null = null;
    const toolCalls = new Map<string, Record<string, unknown>>();
    const finished = new Set<string>();
    const going = new Map<string, number>();
    const toldStart = new Set<string>();
    const toldInput = new Set<string>();

    let cancelledSent = false;
    const cancelAndEnd = () => {
      if (!cancelledSent) {
        cancelledSent = true;
        if (sessionId !== null && turning) rpc?.notify("session/cancel", { sessionId });
      }
      tree.end();
    };
    const failAsync = (end: OwnAiEnd) => {
      if (failedAsync !== null) return;
      failedAsync = end;
      cancelAndEnd();
    };
    const stray = (what: string): OwnAiEnd => {
      console.warn(`A sealed check run on ${agent} showed ${what}, so it was stopped.`);
      cancelAndEnd();
      return { kind: "failed", reason: "isolation" };
    };

    const handlePermission = (
      id: unknown,
      params: Record<string, unknown>,
    ): OwnAiEnd | undefined => {
      if (!rpc) return undefined;
      const from = text(params.sessionId);
      if (sessionId === null || from !== sessionId) {
        rpc.respond(id, { outcome: { outcome: "cancelled" } });
        return stray("a permission ask outside this check session");
      }
      if (prepared.allowOurToolsInPermission) {
        const allow = allowCheckToolPermission(asks, toolCalls, serverName, run.tools, params);
        if (allow !== null) return void rpc.respond(id, allow);
      }
      // Nobody can answer in a background Check; any ask outside our check Tools is cancelled and stops the Check.
      rpc.respond(id, { outcome: { outcome: "cancelled" } });
      return stray("a permission ask during a sealed check");
    };

    const handleSessionUpdate = (params: Record<string, unknown>): OwnAiEnd | undefined => {
      if (sessionId === null) return undefined;
      const from = text(params.sessionId);
      if (from !== sessionId) {
        return stray(
          from === ""
            ? "a session update with no session id"
            : "a session update for another session",
        );
      }
      const update = object(params.update);
      const kind = text(update.sessionUpdate);
      if (kind === "agent_message_chunk") {
        const content = object(update.content);
        if (content.type !== "text" || typeof content.text !== "string") return undefined;
        if (program.ignoreMessageChunk?.(content.text)) return undefined;
        if (resetPart) {
          partText = "";
          kept.hold("partText", 0);
          resetPart = false;
        }
        partText = `${partText}${content.text}`;
        if (partText.trim() !== "") {
          reply = partText;
          kept.hold("reply", Buffer.byteLength(reply));
          kept.hold("partText", 0);
          progress?.({ kind: "said", text: partText });
        } else {
          kept.hold("partText", Buffer.byteLength(partText));
        }
        return undefined;
      }
      if (kind === "agent_thought_chunk") {
        progress?.({ kind: "thinking" });
        return undefined;
      }
      if (isCheckPassiveUpdate(kind, prepared)) return undefined;
      if (
        prepared.expectedMode !== undefined &&
        (kind === "current_mode_update" || kind === "config_option_update")
      ) {
        const nextMode = explicitModeOf(update);
        if (nextMode !== "" && nextMode !== prepared.expectedMode) {
          return stray(`a mode change to ${nextMode}`);
        }
        return undefined;
      }
      if (kind !== "tool_call" && kind !== "tool_call_update") {
        return stray(`an unexpected session update (${kind || "unknown"})`);
      }
      if (partText !== "") resetPart = true;
      const callId = text(update.toolCallId);
      if (callId === "" || finished.has(callId)) return undefined;
      const merged = asks.mergeToolCall(toolCalls.get(callId), update);
      toolCalls.set(callId, merged);
      const directTool = asks.directOurTool(merged, serverName);
      if (directTool === null || !run.tools.includes(directTool)) {
        return stray(
          `a tool call outside IncarnaMind's server (${text(merged.name) || text(merged.title) || callId})`,
        );
      }
      const status = text(merged.status);
      if (status === "completed" || status === "failed") {
        toolCalls.delete(callId);
        finished.add(callId);
        going.delete(callId);
        toldStart.delete(callId);
        toldInput.delete(callId);
        return undefined;
      }
      going.set(callId, performance.now());
      const rawInput = object(merged.rawInput);
      const hasInput = Object.keys(rawInput).length > 0;
      if (!toldStart.has(callId)) {
        toldStart.add(callId);
        progress?.({ kind: "tool", name: directTool });
      }
      if (hasInput && !toldInput.has(callId)) {
        toldInput.add(callId);
        progress?.({ kind: "tool", name: directTool, input: rawInput });
      }
      return undefined;
    };

    const startPrompt = (openedId: string, opened: Record<string, unknown>) => {
      const setupSignal = AbortSignal.any([run.signal, lifecycle.signal, childGone.signal]);
      void (async () => {
        const seal = await sealCheckSession(prepared, openedId, opened, rpc, setupSignal);
        if (setupSignal.aborted) return;
        if (seal !== null) return failAsync({ kind: "failed", reason: seal });
        if (toolsReady !== null) {
          waitingForTools = true;
          const ok = await waitBounded(toolsReady, run.toolsReadyMs ?? TOOLS_READY_MS, setupSignal);
          waitingForTools = false;
          if (setupSignal.aborted) return;
          if (!ok) {
            failAsync({ kind: "failed", reason: "tools-unavailable" });
            return;
          }
          const settleMs = run.toolsSettleMs ?? TOOLS_SETTLE_MS;
          if (toolsListedAt !== null && settleMs > 0) {
            const left = settleMs - (performance.now() - toolsListedAt);
            if (left > 0) await waitSettle(left, setupSignal);
          }
          if (setupSignal.aborted) return;
        }
        if (!rpc || setupSignal.aborted) return;
        run.started?.();
        turning = true;
        rpc.request(
          "session/prompt",
          {
            sessionId: openedId,
            prompt: [{ type: "text", text: acpCheckPromptText(prepared, run) }],
          },
          (message) => {
            turning = false;
            const result: OwnAiEnd =
              message.error !== undefined
                ? { kind: "failed", reason: failureOf(message.error) }
                : text(object(message.result).stopReason) === "cancelled"
                  ? { kind: "failed", reason: "other" }
                  : { kind: "finished", reply };
            if (!prepared.deleteSessionAfterPrompt || !rpc) return result;
            deletingSession = true;
            deleteTimer = setTimeout(() => {
              deleteTimer = null;
              if (deletingSession) failAsync(result);
            }, DELETE_ON_FAIL_MS);
            deleteTimer.unref?.();
            rpc.request("session/delete", { sessionId: openedId }, (del) => {
              deletingSession = false;
              if (del.error === undefined || isMissing(del.error)) sessionDeleted = true;
              if (deleteTimer !== null) {
                clearTimeout(deleteTimer);
                deleteTimer = null;
              }
              return result;
            });
            return undefined;
          },
        );
      })();
    };

    return await readJsonLines<OwnAiEnd>(child, {
      agent,
      signal: run.signal,
      end: cancelAndEnd,
      kept,
      lineMaxBytes: MAX_LINE_BYTES,
      ...(recording && { unreadable: recording.unreadable }),
      counted: () => false,
      stallMs: run.stallMs,
      busy: () => {
        if (waitingForTools || deletingSession) return true;
        const since = performance.now() - (run.stepMs ?? STEP_MS);
        return [...going.values()].some((at) => at > since);
      },
      begin(stdin: Writable) {
        rpc = acpWriter<OwnAiEnd>(stdin);
        rpc.observe(recording?.send);
        const writer = rpc;
        writer.request(
          "initialize",
          {
            protocolVersion: 1,
            clientCapabilities: prepared.clientCapabilities ?? {},
            clientInfo: { name: "incarnamind", version: "1" },
          },
          (message) => {
            if (message.error !== undefined || object(message.result).protocolVersion !== 1) {
              throw new Error(`${agent} didn't take the ACP handshake.`);
            }
            writer.request(
              "session/new",
              { cwd: prepared.cwd, mcpServers: prepared.mcpServers },
              (opened) => {
                if (opened.error !== undefined) {
                  console.warn(
                    `${agent} couldn't open a check session:`,
                    text(object(opened.error).message),
                  );
                  return { kind: "failed", reason: failureOf(opened.error) };
                }
                const openedResult = object(opened.result);
                const id = text(openedResult.sessionId);
                if (id === "") return { kind: "failed", reason: "other" };
                sessionId = id;
                if (prepared.expectedMode !== undefined) {
                  const activeMode = acpConfigOf(openedResult, "").activeMode;
                  if (activeMode !== prepared.expectedMode) {
                    return stray(`an unexpected check mode (${activeMode || "unknown"})`);
                  }
                }
                startPrompt(id, openedResult);
                return undefined;
              },
            );
            return undefined;
          },
        );
      },
      onMessage(message) {
        recording?.receive(message);
        if (performance.now() - toldHeard >= HEARD_EVERY_MS) {
          toldHeard = performance.now();
          progress?.({ kind: "heard" });
        }
        const method = text(message.method);
        if (method !== "" && "id" in message) {
          if (method === "session/request_permission") {
            return handlePermission(message.id, object(message.params));
          }
          rpc?.unsupported(message.id, method);
          return undefined;
        }
        if (method === "") return rpc?.answered(message)?.value;
        if (method === "session/update") return handleSessionUpdate(object(message.params));
        return undefined;
      },
    }).catch((error: unknown) => {
      if (!run.signal.aborted && failedAsync !== null) return failedAsync;
      throw error;
    });
  } finally {
    stopStderr?.();
    if (deleteTimer !== null) clearTimeout(deleteTimer);
    lifecycle.abort();
    if (
      prepared.deleteSessionAfterPrompt &&
      sessionId !== null &&
      !sessionDeleted &&
      program.deleteSessions
    ) {
      const deleted = await program
        .deleteSessions(
          run.path,
          [sessionId],
          prepared.cwd,
          AbortSignal.timeout(DELETE_ON_FAIL_MS),
          run.processes,
        )
        .catch(() => false);
      if (!deleted) {
        await run.onUndeletedSession?.(sessionId).catch((error: unknown) => {
          console.warn(`Could not keep undeleted ${agent} check session for later sweep:`, error);
        });
      }
    }
    await prepared.cleanup?.();
  }
}

export interface AcpProbeOptions {
  agent: string;
  path: string;
  args: readonly string[];
  cwd?: string;
  env?: Record<string, string>;
  signal?: AbortSignal;
  notedProcesses?: string;
  timeoutMs?: number;
}

/**
 * Verifies that an ACP command is present and answers ACP v1 `initialize` with no model call and
 * no session created.
 */
export async function probeAcp(options: AcpProbeOptions): Promise<boolean> {
  const timeout = AbortSignal.timeout(options.timeoutMs ?? PROBE_MS);
  const combined = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  if (combined.aborted) return false;
  let child: Awaited<ReturnType<typeof processes.spawn>>;
  try {
    child = await processes.spawn(options.path, [...options.args], {
      cwd: options.cwd ?? tmpdir(),
      ...(options.env && { env: options.env }),
      processGroup: true,
    });
  } catch {
    return false;
  }
  const closed = new Promise((resolve) => child.once("close", resolve));
  const tree = wholeTree(child, closed, options.notedProcesses);
  try {
    return await readJsonLines<boolean>(child, {
      agent: options.agent,
      signal: combined,
      end: () => tree.end(),
      kept: keptBytes(256 * 1024),
      lineMaxBytes: 1024 * 1024,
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
        if (message.error !== undefined) return false;
        return object(message.result).protocolVersion === 1;
      },
    });
  } catch {
    return false;
  }
}

export interface AcpDeleteOptions {
  agent: string;
  path: string;
  args: readonly string[];
  env?: Record<string, string>;
  sessions: readonly string[];
  cwd: string;
  signal: AbortSignal;
  notedProcesses?: string;
  /** Optional preflight (e.g. version floor) that must pass before spawning. */
  beforeDelete?(path: string, signal: AbortSignal): Promise<boolean>;
  /** Program-specific missing-session check (`missingAcpSession` by default). */
  isMissingSession?(error: unknown): boolean;
}

/**
 * Deletes ACP sessions by their ids through `session/delete`. Returns `true` only when every
 * session was deleted or reported missing (never `-32601` Method not found).
 */
export async function deleteAcpSessions(options: AcpDeleteOptions): Promise<boolean> {
  if (options.sessions.length === 0) return true;
  if (options.beforeDelete && !(await options.beforeDelete(options.path, options.signal))) {
    return false;
  }
  const isMissing = options.isMissingSession ?? missingAcpSession;
  const child = await processes.spawn(options.path, [...options.args], {
    cwd: options.cwd,
    ...(options.env && { env: options.env }),
    processGroup: true,
  });
  const closed = new Promise((resolve) => child.once("close", resolve));
  const tree = wholeTree(child, closed, options.notedProcesses);
  let rpc: ReturnType<typeof acpWriter<boolean>> | null = null;
  let left = options.sessions.length;
  let all = true;
  const settled = (deleted: boolean) => {
    if (!deleted) all = false;
    left--;
    return left === 0 ? all : undefined;
  };
  return readJsonLines<boolean>(child, {
    agent: options.agent,
    signal: options.signal,
    end: () => tree.end(),
    kept: keptBytes(1024 * 1024),
    lineMaxBytes: 8 * 1024 * 1024,
    begin(stdin) {
      rpc = acpWriter<boolean>(stdin);
      const writer = rpc;
      writer.request(
        "initialize",
        {
          protocolVersion: 1,
          clientCapabilities: {},
          clientInfo: { name: "incarnamind", version: "1" },
        },
        (message) => {
          if (message.error !== undefined || object(message.result).protocolVersion !== 1) {
            throw new Error(`${options.agent} didn't take the ACP handshake.`);
          }
          for (const sessionId of options.sessions) {
            writer.request("session/delete", { sessionId }, (deleted) =>
              settled(deleted.error === undefined || isMissing(deleted.error)),
            );
          }
          return undefined;
        },
      );
    },
    onMessage(message) {
      if ("method" in message && "id" in message) {
        rpc?.unsupported(message.id, text(message.method));
        return undefined;
      }
      return rpc?.answered(message)?.value;
    },
  });
}
