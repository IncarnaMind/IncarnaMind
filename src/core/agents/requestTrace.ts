import type { Logger, OwnAiClient } from "../adapters";
import type { AgentClientId } from "../api";
import { watchQuiet } from "./requestQuiet";
import { LOG_PROGRAM_KINDS, logMode, logOutcome, logStepName } from "./requestTraceNames";
import { traceError } from "./requestTraceScoped";

export { traceError, traceForRun, traceQuestion } from "./requestTraceScoped";
export { LOG_PROGRAM_KINDS };
export const MAX_TRACE_DATA_BYTES = 1_000_000;

export interface RequestTraceEvent {
  at: string;
  elapsedMs: number;
  event: string;
  data?: unknown;
  run?: number;
}

export interface RequestTraceStore {
  open(
    conversationId: string,
    requestId: string,
    secrets?: readonly string[],
    checkPairingId?: string,
  ): (event: RequestTraceEvent) => void;
  remove(conversationId: string): Promise<boolean>;
  removePairing(pairingId: string): Promise<void>;
}

export interface RequestTraceChannel {
  current(): RequestTrace | undefined;
  forRequest(id: string): RequestTrace;
  protect(secret: string): void;
  /** True when a per-request JSONL trace store is active; false when logging timing lines only. */
  readonly recording?: boolean;
}

type Activity = "tool" | "program" | "ask" | "waiting";
/** Written out, as a problem report keeps only names the code holds (#5142). */
const STEP_EVENT = {
  tool: "request.tool",
  program: "request.program",
  ask: "request.ask",
} as const;
type FinishStep = (ok: boolean, result?: unknown) => void;

function sizeOf(value: unknown) {
  try {
    return value === undefined ? 0 : new TextEncoder().encode(JSON.stringify(value)).byteLength;
  } catch {
    return 0;
  }
}

function createRequestTrace({
  log,
  store,
  conversationId,
  requestId,
  program,
  mode,
  secrets,
  checkPairingId,
}: {
  log: Logger;
  store?: RequestTraceStore;
  conversationId: string;
  requestId: string;
  program: OwnAiClient;
  mode: string;
  secrets: readonly string[];
  checkPairingId?: string;
}) {
  const write = store?.open(conversationId, requestId, secrets, checkPairingId);
  const fields = { conversationId, requestId, program };
  const started = performance.now();
  const elapsed = () => Math.round(performance.now() - started);
  let ended = false;
  const quiet = watchQuiet((quietMs) =>
    log.info("request.quiet", { ...fields, doing: doing(), quietMs, atMs: elapsed() }),
  );
  const record = (event: string, data?: unknown, run?: number) => {
    if (ended) return;
    quiet.heard();
    if (write) write({ at: new Date().toISOString(), elapsedMs: elapsed(), event, run, data });
  };
  let cursor = 0;
  const active = { tool: 0, program: 0, ask: 0 };
  const time = { tool: 0, program: 0, ask: 0, waiting: 0 };
  const doing = (): Activity =>
    active.ask ? "ask" : active.tool ? "tool" : active.program ? "program" : "waiting";
  const advance = (now: number) => {
    time[doing()] += now - cursor;
    cursor = now;
  };
  let firstTextMs: number | undefined;
  let firstToolMs: number | undefined;
  let toolCalls = 0;
  let programSteps = 0;
  let asks = 0;
  let modelRequests = 0;
  let modelRequestsUnsaid = false;
  const pending = new Set<FinishStep>();
  const toolOfRun = (name: string, run?: number) => `${run ?? ""}:${name}`;
  const openTools = new Map<string, Set<{ fail(): void; finish: FinishStep }>>();
  let waitingToFinish: { outcome: string; data: unknown } | null = null;

  function firstTool(atMs: number) {
    if (firstToolMs !== undefined) return;
    firstToolMs = atMs;
    log.info("request.firstTool", { ...fields, atMs });
  }

  const step = (
    kind: keyof typeof active,
    name: string,
    input: unknown,
    run?: number,
  ): FinishStep => {
    if (ended) return () => undefined;
    const atMs = elapsed();
    advance(atMs);
    active[kind] += 1;
    const id = kind === "tool" ? ++toolCalls : kind === "ask" ? ++asks : ++programSteps;
    if (kind === "tool") firstTool(atMs);
    record(`${kind}.start`, { id, name, input }, run);
    const toolKey = toolOfRun(name, run);
    let markedFailed = false;
    const finish: FinishStep = (ok, result) => {
      if (!pending.delete(finish)) return;
      if (kind === "tool") {
        const open = openTools.get(toolKey);
        for (const each of open ?? []) if (each.finish === finish) open?.delete(each);
        if (open?.size === 0) openTools.delete(toolKey);
      }
      const end = elapsed();
      advance(end);
      active[kind] -= 1;
      const durationMs = end - atMs;
      const resultBytes = sizeOf(result);
      const stepOk = ok && !markedFailed;
      record(`${kind}.end`, { id, name, ok: stepOk, durationMs, resultBytes, result }, run);
      log.info(STEP_EVENT[kind], {
        ...fields,
        name: logStepName(kind, name),
        run,
        step: id,
        atMs,
        durationMs,
        resultBytes,
        outcome: stepOk ? "ok" : "failed",
      });
      if (pending.size === 0 && waitingToFinish) {
        const { outcome, data } = waitingToFinish;
        finishTrace(outcome, data);
      }
    };
    pending.add(finish);
    if (kind === "tool") {
      const open = openTools.get(toolKey) ?? new Set();
      open.add({
        fail() {
          markedFailed = true;
        },
        finish,
      });
      openTools.set(toolKey, open);
    }
    return finish;
  };

  const noteMode = (reported: string) => {
    if (reported === mode || ended) return;
    mode = reported;
    log.info("request.mode", { ...fields, mode: logMode(mode), atMs: elapsed() });
  };
  function finishTrace(outcome: string, data?: unknown) {
    if (ended) return;
    waitingToFinish = null;
    for (const unfinished of pending) unfinished(false);
    const totalMs = elapsed();
    advance(totalMs);
    record("end", { outcome, data });
    ended = true;
    quiet.stop();
    log.info("request.end", {
      ...fields,
      outcome: logOutcome(outcome),
      totalMs,
      firstTextMs: firstTextMs ?? null,
      firstToolMs: firstToolMs ?? null,
      toolMs: time.tool,
      programMs: time.program,
      askMs: time.ask,
      waitingMs: time.waiting,
      toolCalls,
      programSteps,
      asks,
      modelRequests: modelRequestsUnsaid ? null : modelRequests,
    });
  }
  log.info("request.start", { ...fields, mode: logMode(mode) });
  record("start", { ...fields, mode });

  return {
    record,
    mode: noteMode,
    step,
    failTool(name: string, run?: number) {
      openTools.get(toolOfRun(name, run))?.values().next().value?.fail();
    },
    /** Ends a Tool's call whose answer may never be sent, as its program is being ended (#4036). */
    endTool(name: string, result: unknown, run?: number) {
      openTools.get(toolOfRun(name, run))?.values().next().value?.finish(true, result);
    },
    firstTool() {
      if (!ended) firstTool(elapsed());
    },
    firstText() {
      if (firstTextMs !== undefined || ended) return;
      firstTextMs = elapsed();
      log.info("request.firstText", { ...fields, atMs: firstTextMs });
    },
    modelRequest() {
      if (ended) return;
      modelRequests += 1;
      log.info("request.model", { ...fields, number: modelRequests, atMs: elapsed() });
    },
    /** A program that says its requests only at its end was ended before it. */
    modelRequestsUnsaid() {
      modelRequestsUnsaid = true;
    },
    finish(outcome: string, data?: unknown, waitForSteps = false) {
      if (ended) return;
      if (waitForSteps && pending.size > 0) {
        waitingToFinish = { outcome, data };
        return;
      }
      const saved = waitingToFinish ?? { outcome, data };
      finishTrace(saved.outcome, saved.data);
    },
  };
}

export type RequestTrace = ReturnType<typeof createRequestTrace>;

export function traceBackgroundCheck(
  options: { log: Logger; requestTraces?: RequestTraceStore },
  conversationId: string,
  checkPairingId: string,
  program: OwnAiClient,
  signal: AbortSignal,
) {
  const { log, requestTraces: store } = options;
  return createRequestTraceChannel(
    { log, ...(store && { store }), conversationId, checkPairingId, program, mode: "check" },
    crypto.randomUUID(),
    signal,
  );
}

export const selectConversationTraceStore = (
  client: AgentClientId,
  store: RequestTraceStore | undefined,
  traceAllPrograms?: boolean,
): RequestTraceStore | undefined =>
  traceAllPrograms || client === "claude-code" || client === "codex" || client === "opencode"
    ? store
    : undefined;

export function createRequestTraceChannel(
  options: Omit<Parameters<typeof createRequestTrace>[0], "requestId" | "secrets">,
  initialId: string,
  signal: AbortSignal,
) {
  const records = new Map<string, RequestTrace>();
  const secrets: string[] = [];
  let currentId = initialId;
  let mode = options.mode;
  const forRequest = (id: string) => {
    const existing = records.get(id);
    if (existing) return existing;
    const trace = createRequestTrace({ ...options, requestId: id, mode, secrets });
    records.set(id, trace);
    return trace;
  };
  const stop = () => forRequest(currentId).record("stop", traceError(signal.reason));
  forRequest(initialId);
  if (signal.aborted) stop();
  else signal.addEventListener("abort", stop, { once: true });
  return {
    recording: options.store !== undefined,
    current: () => records.get(currentId),
    forRequest,
    protect(secret: string) {
      if (!secrets.includes(secret)) secrets.push(secret);
    },
    mode(reported: string) {
      mode = reported;
      records.get(currentId)?.mode(reported);
    },
    take(id: string) {
      currentId = id;
      forRequest(id);
    },
    finish(id: string, outcome: string, data?: unknown) {
      records.get(id)?.finish(outcome, data, true);
    },
    close(outcome: string, data?: unknown) {
      signal.removeEventListener("abort", stop);
      for (const [id, trace] of records) trace.finish(id === currentId ? outcome : "unsent", data);
    },
  };
}
