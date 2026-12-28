/*
 * Adapted from stablyai/orca (commit 4ecbd2556f032f4e586e661282b3524c8814c915),
 * licensed under the MIT License. See NOTICE in the repository root.
 */
/**
 * Per-conversation warm Claude Code session pool for Note conversations (ADR-0034): keeps one
 * stream-json process alive for up to `idleMs` (60 s default) after a clean turn so follow-up
 * turns in the same Note skip process startup, `initialize`, `get_settings`, and MCP reconnection.
 * A warm process belongs strictly to one conversation, holds zero MCP tool authority between turns
 * via the turn-gated lease, and is never used for sealed background Checks.
 */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Writable } from "node:stream";
import type { AgentLaunch } from "../core/api";
import { deliverTurnPrompt, type OwnAiPrompt, resolveOwnAiPrompt } from "../core/ownAiPrompt";
import {
  MAX_LINE_BYTES,
  object,
  openPersistentJsonProcess,
  type PersistentJsonProcess,
  processes,
  wholeTree,
} from "./agentCommand";
import { backgroundWork, joinedResult } from "./claudeBackgroundWork";
import {
  buildClaudeCodeArgs,
  ClaudeCodeHookError,
  ClaudeCodeReadOnError,
  type ClaudeCodeTurn,
  claudeCodeEnvOf,
  claudeUserMessage,
  keptOfClaudeCode,
  MODE_REFUSALS,
  SYSTEM_PROMPT_FILE,
  tookHook,
} from "./claudeCode";
import { STEERING_HOOK, STEERING_HOOKS, steeringAnswer } from "./claudeCodeAsks";
import { armClaudeGitBash, warmClaudeFingerprint, withClaudeGitBash } from "./claudeCodeGitBash";
import { writeClaudeMcpConfig } from "./claudeMcpConfig";
import { claudeWriter, traceProgram } from "./requestProgramTrace";
import { onHardStop } from "./stopGrace";

export const WARM_CLAUDE_IDLE_MS = 60_000;
export const WARM_CLAUDE_STOP_GRACE_MS = 3_000;
const INTERRUPT_CANCEL_QUEUED_CAPABILITY = "interrupt_cancel_queued_v1";

const writeLine = claudeWriter(undefined);

export interface WarmClaudeTurnRequest extends Omit<ClaudeCodeTurn, "scratch" | "server" | "own"> {
  conversationKey: string;
  leaseKey: string;
  serverLaunch: AgentLaunch;
  serverName: string;
  serverTools: readonly string[] | "all";
  own: NonNullable<ClaudeCodeTurn["own"]>;
  /** User-initiated Stop signal, distinct from the run's working-time timeout signal. */
  stopSignal?: AbortSignal;
  /** Any other stop, even during the User's Stop's grace: it ends the turn at once (#4144). */
  hardStop?: AbortSignal;
}

interface WarmClaudeEntry {
  conversationKey: string;
  leaseKey: string;
  fingerprint: string;
  scratch: string;
  proc: PersistentJsonProcess;
  initMessage: Record<string, unknown> | null;
  startedWithExplicitMode: boolean;
  initialMode: string | undefined;
  confirmedMode: string | undefined;
  supportsCancelQueued: boolean;
  nextRequestId: number;
  busy: boolean;
  idleTimer: ReturnType<typeof setTimeout> | null;
  closing: Promise<void> | null;
}

interface PendingClaudeStart {
  readonly conversationKey: string;
  cancelled: boolean;
  readonly done: Promise<void>;
  resolveDone: () => void;
}

export interface WarmClaudePool {
  run(request: WarmClaudeTurnRequest): Promise<Record<string, unknown>>;
  hasWarm(conversationKey: string, leaseKey: string): boolean;
  close(conversationKey?: string, options?: { idleOnly?: boolean }): Promise<void>;
  size(): number;
}

export function createWarmClaudePool(
  options: { idleMs?: number; stopGraceMs?: number } = {},
): WarmClaudePool {
  const idleMs = options.idleMs ?? WARM_CLAUDE_IDLE_MS;
  const stopGraceMs = options.stopGraceMs ?? WARM_CLAUDE_STOP_GRACE_MS;
  const sessions = new Map<string, WarmClaudeEntry>();
  const retiring = new Set<WarmClaudeEntry>();
  const pendingStarts = new Set<PendingClaudeStart>();

  const clearIdle = (entry: WarmClaudeEntry) => {
    if (entry.idleTimer !== null) {
      clearTimeout(entry.idleTimer);
      entry.idleTimer = null;
    }
  };

  const closeEntry = (entry: WarmClaudeEntry): Promise<void> => {
    if (entry.closing !== null) return entry.closing;
    clearIdle(entry);
    if (sessions.get(entry.conversationKey) === entry) {
      sessions.delete(entry.conversationKey);
    }
    retiring.delete(entry);
    entry.closing = (async () => {
      try {
        await entry.proc.close();
      } finally {
        await rm(entry.scratch, { recursive: true, force: true, maxRetries: 3 }).catch(() => {
          console.warn("Could not remove the temporary folder of a warm Claude Code session.");
        });
      }
    })();
    return entry.closing;
  };

  const scheduleIdle = (entry: WarmClaudeEntry) => {
    clearIdle(entry);
    const timer = setTimeout(() => {
      if (!entry.busy && sessions.get(entry.conversationKey) === entry) {
        void closeEntry(entry);
      }
    }, idleMs);
    timer.unref?.();
    entry.idleTimer = timer;
  };

  const startColdEntry = async (
    request: WarmClaudeTurnRequest,
    fingerprint: string,
  ): Promise<WarmClaudeEntry | null> => {
    const done = Promise.withResolvers<void>();
    const pending: PendingClaudeStart = {
      conversationKey: request.conversationKey,
      cancelled: false,
      done: done.promise,
      resolveDone: done.resolve,
    };
    pendingStarts.add(pending);
    let scratch: string | null = null;
    const removeScratch = async () => {
      if (scratch === null) return;
      const folder = scratch;
      scratch = null;
      await rm(folder, { recursive: true, force: true, maxRetries: 3 }).catch(() => {
        console.warn("Could not remove the temporary folder of a warm Claude Code session.");
      });
    };
    try {
      if (pending.cancelled || request.signal.aborted) return null;
      scratch = await mkdtemp(join(tmpdir(), "incarnamind-claude-warm-"));
      if (pending.cancelled || request.signal.aborted) {
        await removeScratch();
        return null;
      }
      const configFile = join(scratch, "mcp.json");
      await Promise.all([
        writeClaudeMcpConfig(configFile, request.serverName, request.serverLaunch, true),
        writeFile(join(scratch, SYSTEM_PROMPT_FILE), request.systemPrompt, { mode: 0o600 }),
      ]);
      if (pending.cancelled || request.signal.aborted) {
        await removeScratch();
        return null;
      }

      const turnArgs = buildClaudeCodeArgs({
        ...request,
        scratch,
        server: { configFile, name: request.serverName, tools: request.serverTools },
      });
      const child = await processes.spawn(request.command ?? "claude", turnArgs, {
        cwd: request.cwd,
        env: claudeCodeEnvOf(request),
        processGroup: true,
      });
      armClaudeGitBash(child);
      const closed = new Promise((resolve) => child.once("close", resolve));
      const tree = wholeTree(child, closed, request.own.processes);
      if (pending.cancelled || request.signal.aborted) {
        try {
          await tree.end();
        } finally {
          await removeScratch();
        }
        return null;
      }

      let entryRef: WarmClaudeEntry | null = null;
      const proc = openPersistentJsonProcess(child, {
        agent: "Claude Code",
        tree,
        onIdleMessage(msg, stdin) {
          if (msg.type === "control_request" && typeof msg.request_id === "string") {
            writeLine(stdin, {
              type: "control_response",
              response: {
                subtype: "error",
                request_id: msg.request_id,
                error: "This session has no active request right now.",
              },
            });
          }
        },
        onDead() {
          if (entryRef) void closeEntry(entryRef);
        },
      });
      const startedWithExplicitMode = request.own.modes?.start !== undefined;
      const entry: WarmClaudeEntry = {
        conversationKey: request.conversationKey,
        leaseKey: request.leaseKey,
        fingerprint,
        scratch,
        proc,
        initMessage: null,
        startedWithExplicitMode,
        initialMode: undefined,
        confirmedMode: undefined,
        supportsCancelQueued: false,
        nextRequestId: 0,
        busy: true,
        idleTimer: null,
        closing: null,
      };
      entryRef = entry;
      if (!sessions.has(request.conversationKey)) {
        sessions.set(request.conversationKey, entry);
      }
      return entry;
    } catch (error) {
      await removeScratch();
      throw error;
    } finally {
      pendingStarts.delete(pending);
      pending.resolveDone();
    }
  };

  const runOnEntry = async (
    entry: WarmClaudeEntry,
    request: WarmClaudeTurnRequest,
    isWarmReuse: boolean,
  ): Promise<Record<string, unknown>> => {
    const { own } = request;
    const program = traceProgram("claude", request.trace);
    const writeLine = claudeWriter(program);
    const stopStderr = program?.stderr(entry.proc.child);
    program?.instructions(request.systemPrompt);
    let prompted = isWarmReuse;
    let initDone = isWarmReuse;
    let settingsDone = isWarmReuse;
    let showThinkingSummaries = true;
    let input: Writable | null = null;
    const held: { id: string; prompt: OwnAiPrompt }[] = [];
    const untaken: string[] = [];
    let promptTaken = false;
    let promptsWritten = 0;
    let promptResultsReceived = 0;
    let gracefullyStopping = false;
    const send = (id: string, prompt: OwnAiPrompt) => {
      if (gracefullyStopping || request.signal.aborted) return;
      if (!prompted || !input) {
        held.push({ id, prompt });
        return;
      }
      promptsWritten += 1;
      writeLine(input, claudeUserMessage(resolveOwnAiPrompt(prompt)), id);
      untaken.push(id);
    };

    const unanswered = new AbortController();
    const waiting = isWarmReuse
      ? undefined
      : setTimeout(() => unanswered.abort(), own.initializeMs);
    const modesAsked = new Map<string, string>();
    let stopHearing = () => {};
    const background = backgroundWork(request.kept);
    let replied: string[] = [];
    let last: Record<string, unknown> | null = null;
    let kept: Record<string, unknown> | null = null;
    let waitedBackground = false;
    let repliedAfterBackground = false;
    const settled = new AbortController();
    let settling: ReturnType<typeof setTimeout> | undefined;
    const settleLater = () => {
      if (last === null || settling !== undefined || background.running()) return;
      settling = setTimeout(() => {
        settling = undefined;
        if (!background.running()) settled.abort();
      }, own.settleMs);
    };
    const bytesReset = new Set<string>();
    const answeredAhead = new Set<string>();
    const claimBytesReset = (id: string | undefined): boolean => {
      if (id === undefined || bytesReset.has(id)) return false;
      bytesReset.add(id);
      return true;
    };

    const attachModeListener = (stdin: Writable) => {
      if (!own.modes) return;
      stopHearing = own.modes.hear((mode) => {
        const id = `mode-${++entry.nextRequestId}`;
        modesAsked.set(id, mode);
        writeLine(stdin, {
          type: "control_request",
          request_id: id,
          request: { subtype: "set_permission_mode", mode },
        });
      });
    };

    const recordConfirmedMode = (mode: string) => {
      entry.confirmedMode = mode;
      if (!entry.startedWithExplicitMode && entry.initialMode === undefined) {
        entry.initialMode = mode;
      }
    };

    let pendingReuseModeId: string | null = null;
    const finishWarmReuseStart = (stdin: Writable) => {
      if (entry.initMessage !== null) {
        const currentInit =
          entry.confirmedMode !== undefined
            ? { ...entry.initMessage, permissionMode: entry.confirmedMode }
            : entry.initMessage;
        request.onMessage?.(currentInit);
      }
      prompted = true;
      attachModeListener(stdin);
      promptsWritten += 1;
      writeLine(stdin, claudeUserMessage(deliverTurnPrompt(request, "Claude Code")));
      for (const each of held.splice(0)) send(each.id, each.prompt);
    };

    const launchPromptIfReady = (stdin: Writable) => {
      if (prompted || !initDone || !settingsDone) return;
      if (waiting !== undefined) clearTimeout(waiting);
      request.signal.throwIfAborted();
      if (showThinkingSummaries) {
        writeLine(stdin, {
          type: "control_request",
          request_id: `thinking-${++entry.nextRequestId}`,
          request: { subtype: "set_max_thinking_tokens", thinking_display: "summarized" },
        });
      }
      prompted = true;
      attachModeListener(stdin);
      promptsWritten += 1;
      writeLine(stdin, claudeUserMessage(deliverTurnPrompt(request, "Claude Code")));
      for (const each of held.splice(0)) send(each.id, each.prompt);
    };

    let reusable = true;
    const hardStop = new AbortController();
    let gracefullyStopped = false;
    let untakenCountOnStop = 0;
    let interruptConfirmed = false;
    let expectedPromptResults: number | null = null;
    let lastStopResult: Record<string, unknown> | null = null;
    let interruptRequestId: string | null = null;
    let stopGraceTimer: ReturnType<typeof setTimeout> | undefined;
    const clearStopGrace = () => {
      if (stopGraceTimer !== undefined) {
        clearTimeout(stopGraceTimer);
        stopGraceTimer = undefined;
      }
    };
    const finishGracefulStop = (): Record<string, unknown> | undefined => {
      if (
        !gracefullyStopping ||
        !interruptConfirmed ||
        expectedPromptResults === null ||
        promptResultsReceived !== expectedPromptResults ||
        untaken.length > 0
      ) {
        return undefined;
      }
      clearStopGrace();
      gracefullyStopped = true;
      return (
        lastStopResult ?? {
          type: "result",
          subtype: "error_during_execution",
          is_error: true,
          result: "",
        }
      );
    };
    const abortReason = () =>
      request.signal.reason ?? new DOMException("The request was stopped.", "AbortError");
    const onRequestAbort = () => {
      const isUserStop = request.stopSignal ? request.stopSignal.aborted : true;
      untakenCountOnStop = untaken.length;
      if (
        !isUserStop ||
        !prompted ||
        !promptTaken ||
        !input ||
        background.goesOn() ||
        kept !== null ||
        !entry.proc.alive() ||
        gracefullyStopping ||
        (untakenCountOnStop > 0 && !entry.supportsCancelQueued)
      ) {
        hardStop.abort(abortReason());
        return;
      }
      gracefullyStopping = true;
      held.length = 0;
      clearTimeout(settling);
      settling = undefined;
      const reqId = `interrupt-${++entry.nextRequestId}`;
      interruptRequestId = reqId;
      writeLine(input, {
        type: "control_request",
        request_id: reqId,
        request: {
          subtype: "interrupt",
          ...(entry.supportsCancelQueued && { cancel_queued: true }),
        },
      });
      stopGraceTimer = setTimeout(() => {
        stopGraceTimer = undefined;
        hardStop.abort(abortReason());
      }, stopGraceMs);
      onHardStop(request.hardStop, clearStopGrace, () => hardStop.abort(abortReason()));
    };
    if (request.signal.aborted) {
      hardStop.abort(abortReason());
    } else {
      request.signal.addEventListener("abort", onRequestAbort, { once: true });
    }

    try {
      const result = await withClaudeGitBash(
        entry.proc.child,
        request.signal,
        program?.unreadable,
        (unreadable) =>
          entry.proc.runTurn<Record<string, unknown>>({
            signal: AbortSignal.any([hardStop.signal, unanswered.signal, settled.signal]),
            kept: request.kept,
            lineMaxBytes: request.partial ? MAX_LINE_BYTES : request.kept.max,
            unreadable,
            counted: keptOfClaudeCode,
            startsRequest: (msg) =>
              msg.type === "user" &&
              msg.isReplay === true &&
              object(msg.origin).kind !== "task-notification" &&
              promptTaken &&
              claimBytesReset(untaken[0]),
            ...(request.stallMs !== undefined && { stallMs: request.stallMs }),
            ...(request.progressed && { progressed: request.progressed }),
            busy: () => background.running() || (request.busy?.() ?? false),
            begin(stdin) {
              input = stdin;
              if (isWarmReuse) {
                request.alive?.();
                if (own.modes?.start !== undefined && own.modes.start !== entry.confirmedMode) {
                  prompted = false;
                  const id = `mode-${++entry.nextRequestId}`;
                  pendingReuseModeId = id;
                  modesAsked.set(id, own.modes.start);
                  writeLine(stdin, {
                    type: "control_request",
                    request_id: id,
                    request: { subtype: "set_permission_mode", mode: own.modes.start },
                  });
                  own.meanwhile?.(send);
                  return;
                }
                finishWarmReuseStart(stdin);
                own.meanwhile?.(send);
                return;
              }
              // Pipeline initialize + get_settings together on cold start; prompt still waits until
              // both succeed and `hooks_applied` / `hook_on_failure_supported` are verified.
              writeLine(stdin, {
                type: "control_request",
                request_id: "models",
                request: { subtype: "initialize", hooks: STEERING_HOOKS },
              });
              writeLine(stdin, {
                type: "control_request",
                request_id: "own-settings",
                request: { subtype: "get_settings" },
              });
              own.meanwhile?.(send);
            },
            onMessage(msg, stdin) {
              request.alive?.();
              program?.receive(
                msg,
                msg.type === "user" &&
                  msg.isReplay === true &&
                  promptTaken &&
                  object(msg.origin).kind !== "task-notification"
                  ? untaken[0]
                  : undefined,
              );
              if (msg.type === "control_response") {
                const control = object(msg.response);
                if (
                  gracefullyStopping &&
                  interruptRequestId !== null &&
                  control.request_id === interruptRequestId
                ) {
                  const resp = object(control.response);
                  const stillQueued = Array.isArray(resp.still_queued) ? resp.still_queued : null;
                  const cancelledQueued = Array.isArray(resp.cancelled) ? resp.cancelled : null;
                  const hasStillQueued = stillQueued !== null && stillQueued.length > 0;
                  const queueUnconfirmed =
                    untakenCountOnStop > 0 && (stillQueued === null || cancelledQueued === null);
                  const cancelledCount = cancelledQueued?.length ?? 0;
                  const expected = promptsWritten - cancelledCount;
                  if (
                    control.subtype !== "success" ||
                    hasStillQueued ||
                    queueUnconfirmed ||
                    cancelledCount > untaken.length ||
                    expected < 0 ||
                    promptResultsReceived > expected
                  ) {
                    reusable = false;
                    clearStopGrace();
                    hardStop.abort(abortReason());
                    return undefined;
                  }
                  if (cancelledCount > 0) untaken.splice(untaken.length - cancelledCount);
                  interruptConfirmed = true;
                  expectedPromptResults = expected;
                  return finishGracefulStop();
                }
                if (control.request_id === "models" && !initDone) {
                  const answer = tookHook(control);
                  entry.supportsCancelQueued =
                    Array.isArray(answer.capabilities) &&
                    answer.capabilities.includes(INTERRUPT_CANCEL_QUEUED_CAPABILITY);
                  if (
                    typeof answer.current_permission_mode === "string" &&
                    answer.current_permission_mode !== ""
                  ) {
                    recordConfirmedMode(answer.current_permission_mode);
                  }
                  request.onModels?.(answer);
                  request.signal.throwIfAborted();
                  initDone = true;
                  launchPromptIfReady(stdin);
                  return undefined;
                }
                if (control.request_id === "own-settings" && !settingsDone) {
                  const effective = object(object(control.response).effective);
                  showThinkingSummaries =
                    control.subtype === "success" && effective.showThinkingSummaries !== false;
                  settingsDone = true;
                  launchPromptIfReady(stdin);
                  return undefined;
                }
                const reqId = typeof control.request_id === "string" ? control.request_id : "";
                const asked = reqId !== "" ? modesAsked.get(reqId) : undefined;
                if (asked !== undefined) {
                  modesAsked.delete(reqId);
                  if (control.subtype === "success") {
                    recordConfirmedMode(asked);
                  } else if (control.subtype === "error") {
                    const said = typeof control.error === "string" ? control.error : "";
                    own.modes?.refused(
                      asked,
                      MODE_REFUSALS.find((code) => said.includes(code)) ?? "other",
                    );
                  }
                  if (pendingReuseModeId === reqId) {
                    pendingReuseModeId = null;
                    finishWarmReuseStart(stdin);
                  }
                }
                return undefined;
              }
              if (msg.type === "user" && msg.isReplay === true) {
                if (object(msg.origin).kind === "task-notification") {
                  background.taken(object(msg.origin));
                  return undefined;
                }
                if (!promptTaken) promptTaken = true;
                else {
                  const id = untaken.shift();
                  if (id === undefined) return undefined;
                  if (kept !== null) {
                    own.answered?.(kept, id);
                    kept = null;
                    replied = [];
                    last = null;
                    waitedBackground = false;
                    repliedAfterBackground = false;
                    clearTimeout(settling);
                    settling = undefined;
                  }
                  own.taken?.(id);
                  return finishGracefulStop();
                }
                return undefined;
              }
              if (msg.type === "control_request") {
                const id = typeof msg.request_id === "string" ? msg.request_id : "";
                const ctrlReq = object(msg.request);
                if (ctrlReq.subtype === "hook_callback" && ctrlReq.callback_id === STEERING_HOOK) {
                  writeLine(stdin, {
                    type: "control_response",
                    response: {
                      subtype: "success",
                      request_id: id,
                      response: steeringAnswer(object(ctrlReq.input), own.places()),
                    },
                  });
                } else if (ctrlReq.subtype === "can_use_tool" && id !== "") {
                  if (gracefullyStopping) {
                    writeLine(stdin, {
                      type: "control_response",
                      response: {
                        subtype: "success",
                        request_id: id,
                        response: { behavior: "deny", message: "The request was stopped." },
                      },
                    });
                    return undefined;
                  }
                  own.asked(id, ctrlReq, (answer) =>
                    writeLine(stdin, {
                      type: "control_response",
                      response: { subtype: "success", request_id: id, response: answer },
                    }),
                  );
                } else {
                  writeLine(stdin, {
                    type: "control_response",
                    response: {
                      subtype: "error",
                      request_id: id,
                      error: "IncarnaMind doesn't answer this.",
                    },
                  });
                }
                return undefined;
              }
              if (msg.type === "control_cancel_request") {
                if (typeof msg.request_id === "string") own.withdrawn(msg.request_id);
                return undefined;
              }
              background.hear(msg);
              if (msg.type === "system" && msg.subtype === "init") {
                entry.initMessage = msg;
                if (typeof msg.permissionMode === "string" && msg.permissionMode !== "") {
                  recordConfirmedMode(msg.permissionMode);
                }
                last = null;
                clearTimeout(settling);
                settling = undefined;
              } else if (msg.type === "system") {
                if (
                  (msg.subtype === "status" || msg.subtype === "compact_boundary") &&
                  typeof msg.permissionMode === "string" &&
                  msg.permissionMode !== ""
                ) {
                  recordConfirmedMode(msg.permissionMode);
                }
                settleLater();
              } else if (msg.type !== "result") {
                clearTimeout(settling);
                settling = undefined;
              }
              if (msg.type === "result") {
                const origin = object(msg.origin);
                const isTaskNotification = origin.kind === "task-notification";
                if (!isTaskNotification) promptResultsReceived += 1;
                if (gracefullyStopping) {
                  if (isTaskNotification) return undefined;
                  lastStopResult = msg;
                  if (!interruptConfirmed || expectedPromptResults === null) return undefined;
                  if (promptResultsReceived > expectedPromptResults) {
                    reusable = false;
                    clearStopGrace();
                    hardStop.abort(abortReason());
                    return undefined;
                  }
                  return finishGracefulStop();
                }
                if (!promptTaken && isTaskNotification) return undefined;
                if (!promptTaken) {
                  reusable = false;
                  return msg;
                }
                background.answered(origin);
                const failed = msg.subtype !== "success" || msg.is_error === true;
                const words = !failed && typeof msg.result === "string" ? msg.result.trim() : "";
                if (waitedBackground && !background.running() && words !== "") {
                  repliedAfterBackground = true;
                }
                const replies = [...replied, words].filter(Boolean);
                const whole =
                  failed && kept !== null
                    ? { ...kept, failedAfter: true }
                    : joinedResult(msg, replies);
                if (untaken.length > 0) {
                  const nextId = untaken[0];
                  if (origin.kind !== "task-notification") {
                    if (nextId !== undefined && !answeredAhead.has(nextId)) {
                      answeredAhead.add(nextId);
                      replied = [];
                      kept = null;
                      waitedBackground = false;
                      repliedAfterBackground = false;
                      own.answered?.(whole, nextId);
                      if (claimBytesReset(nextId)) request.kept.reset();
                    }
                    return undefined;
                  }
                  if (kept !== null) {
                    if (words !== "") replied.push(words);
                    last = whole;
                    kept = whole;
                  }
                  return undefined;
                }
                if (!background.goesOn()) {
                  if (failed || waitedBackground) reusable = false;
                  return waitedBackground && !repliedAfterBackground
                    ? { ...whole, backgroundNoReply: true }
                    : whole;
                }
                waitedBackground = true;
                if (words !== "") replied.push(words);
                last = whole;
                kept = whole;
                clearTimeout(settling);
                settling = undefined;
                settleLater();
                if (background.running()) own.readOn?.(whole);
                return undefined;
              }
              if (gracefullyStopping) return undefined;
              request.onMessage?.(msg);
              return undefined;
            },
          }),
      );
      if (gracefullyStopped) {
        if (
          reusable &&
          !background.goesOn() &&
          kept === null &&
          entry.initMessage !== null &&
          entry.proc.alive() &&
          sessions.get(entry.conversationKey) === entry
        ) {
          entry.busy = false;
          scheduleIdle(entry);
        } else {
          await closeEntry(entry);
        }
        throw abortReason();
      }
      if (
        reusable &&
        entry.initMessage !== null &&
        entry.proc.alive() &&
        !request.signal.aborted &&
        sessions.get(entry.conversationKey) === entry
      ) {
        entry.busy = false;
        scheduleIdle(entry);
      } else {
        await closeEntry(entry);
      }
      return result;
    } catch (error: unknown) {
      if (!gracefullyStopped) await closeEntry(entry);
      const getLast = (): Record<string, unknown> | null => last;
      const getKept = (): Record<string, unknown> | null => kept;
      const lastResult = getLast();
      if (
        settled.signal.aborted &&
        error === settled.signal.reason &&
        lastResult !== null &&
        !request.signal.aborted
      ) {
        return waitedBackground && !repliedAfterBackground
          ? { ...lastResult, backgroundNoReply: true }
          : lastResult;
      }
      if (unanswered.signal.aborted && !request.signal.aborted) throw new ClaudeCodeHookError();
      const keptResult = getKept();
      if (keptResult !== null && !gracefullyStopped) {
        throw new ClaudeCodeReadOnError(
          !background.running() && waitedBackground && !repliedAfterBackground
            ? { ...keptResult, backgroundNoReply: true }
            : keptResult,
          background.running(),
          { cause: error },
        );
      }
      throw error;
    } finally {
      stopStderr?.();
      clearStopGrace();
      request.signal.removeEventListener("abort", onRequestAbort);
      if (waiting !== undefined) clearTimeout(waiting);
      if (settling !== undefined) clearTimeout(settling);
      stopHearing();
    }
  };

  return {
    async run(request) {
      const fingerprint = warmClaudeFingerprint(request);
      const existing = sessions.get(request.conversationKey);
      if (existing) {
        const wantsDefault = request.own.modes?.start === undefined;
        const defaultModeSafe =
          !wantsDefault ||
          (!existing.startedWithExplicitMode &&
            existing.initialMode !== undefined &&
            existing.confirmedMode === existing.initialMode);
        if (
          existing.proc.alive() &&
          !existing.busy &&
          existing.fingerprint === fingerprint &&
          defaultModeSafe
        ) {
          clearIdle(existing);
          existing.busy = true;
          return runOnEntry(existing, request, true);
        }
        if (!existing.busy) {
          await closeEntry(existing);
        }
      }
      const fresh = await startColdEntry(request, fingerprint);
      if (fresh === null) {
        request.signal.throwIfAborted();
        throw new Error("Claude Code launch was closed before starting.");
      }
      return runOnEntry(fresh, request, false);
    },

    hasWarm(conversationKey: string, leaseKey: string) {
      const entry = sessions.get(conversationKey);
      return (
        entry !== undefined && !entry.busy && entry.proc.alive() && entry.leaseKey === leaseKey
      );
    },

    async close(conversationKey?: string, closeOptions?: { idleOnly?: boolean }) {
      const idleOnly = closeOptions?.idleOnly === true;
      if (idleOnly) {
        const toClose: WarmClaudeEntry[] = [];
        for (const [key, entry] of [...sessions.entries()]) {
          if (conversationKey !== undefined && key !== conversationKey) continue;
          if (entry.busy) {
            sessions.delete(key);
            retiring.add(entry);
          } else {
            toClose.push(entry);
          }
        }
        await Promise.all(toClose.map((entry) => closeEntry(entry)));
        return;
      }
      const matchingPending = [...pendingStarts].filter(
        (each) => conversationKey === undefined || each.conversationKey === conversationKey,
      );
      for (const each of matchingPending) each.cancelled = true;
      const toClose: WarmClaudeEntry[] = [];
      if (conversationKey !== undefined) {
        const entry = sessions.get(conversationKey);
        if (entry) toClose.push(entry);
        for (const retired of retiring) {
          if (retired.conversationKey === conversationKey) toClose.push(retired);
        }
      } else {
        toClose.push(...sessions.values(), ...retiring);
      }
      await Promise.all([
        ...toClose.map((entry) => closeEntry(entry)),
        ...matchingPending.map((each) => each.done),
      ]);
      if (conversationKey !== undefined) {
        const residual = sessions.get(conversationKey);
        if (residual) await closeEntry(residual);
        await Promise.all(
          [...retiring]
            .filter((entry) => entry.conversationKey === conversationKey)
            .map((entry) => closeEntry(entry)),
        );
      } else {
        await Promise.all([...sessions.values(), ...retiring].map((entry) => closeEntry(entry)));
      }
    },

    size: () => sessions.size,
  };
}
