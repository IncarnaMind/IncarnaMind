import type { Logger, OwnAiClient } from "../adapters";
import type { AgentClientId } from "../api";
import { redactSecrets } from "../redact";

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
type FinishStep = (ok: boolean, result?: unknown) => void;

function nameOf(value: string, secrets: readonly string[]) {
  return /^[A-Za-z][A-Za-z0-9_.:-]{0,95}$/.test(value) ? redactSecrets(value, secrets) : "unknown";
}

function sizeOf(value: unknown) {
  try {
    return value === undefined ? 0 : new TextEncoder().encode(JSON.stringify(value)).byteLength;
  } catch {
    return 0;
  }
}

export function traceError(error: unknown) {
  return error instanceof Error ? { name: error.name, message: error.message } : { error };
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
  const record = (event: string, data?: unknown, run?: number) => {
    if (!ended && write)
      write({ at: new Date().toISOString(), elapsedMs: elapsed(), event, run, data });
  };
  let cursor = 0;
  const active = { tool: 0, program: 0, ask: 0 };
  const time = { tool: 0, program: 0, ask: 0, waiting: 0 };
  const advance = (now: number) => {
    const activity: Activity = active.ask
      ? "ask"
      : active.tool
        ? "tool"
        : active.program
          ? "program"
          : "waiting";
    time[activity] += now - cursor;
    cursor = now;
  };
  let firstTextMs: number | undefined;
  let firstToolMs: number | undefined;
  let toolCalls = 0;
  let programSteps = 0;
  let asks = 0;
  let modelRequests = 0;
  const pending = new Set<FinishStep>();
  const failedToolNames = new Map<string, Set<() => void>>();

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
    let markedFailed = false;
    const markFailed = () => {
      markedFailed = true;
    };
    if (kind === "tool") {
      const set = failedToolNames.get(name) ?? new Set<() => void>();
      set.add(markFailed);
      failedToolNames.set(name, set);
    }
    const finish: FinishStep = (ok, result) => {
      if (!pending.delete(finish)) return;
      if (kind === "tool") {
        const set = failedToolNames.get(name);
        set?.delete(markFailed);
        if (set?.size === 0) failedToolNames.delete(name);
      }
      const end = elapsed();
      advance(end);
      active[kind] -= 1;
      const durationMs = end - atMs;
      const resultBytes = sizeOf(result);
      const stepOk = ok && !markedFailed;
      record(`${kind}.end`, { id, name, ok: stepOk, durationMs, resultBytes, result }, run);
      log.info(`request.${kind}`, {
        ...fields,
        name: nameOf(name, secrets),
        run,
        step: id,
        atMs,
        durationMs,
        resultBytes,
        outcome: stepOk ? "ok" : "failed",
      });
    };
    pending.add(finish);
    return finish;
  };

  const noteMode = (reported: string) => {
    if (reported === mode || ended) return;
    mode = reported;
    log.info("request.mode", { ...fields, mode: nameOf(mode, secrets), atMs: elapsed() });
  };
  log.info("request.start", { ...fields, mode: nameOf(mode, secrets) });
  record("start", { ...fields, mode });

  return {
    record,
    mode: noteMode,
    step,
    failTool(name: string) {
      const first = failedToolNames.get(name)?.values().next().value;
      first?.();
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
    finish(outcome: string, data?: unknown) {
      if (ended) return;
      for (const unfinished of pending) unfinished(false);
      const totalMs = elapsed();
      advance(totalMs);
      record("end", { outcome, data });
      ended = true;
      log.info("request.end", {
        ...fields,
        outcome: nameOf(outcome, secrets),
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
        modelRequests,
      });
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

export function traceForRun(
  channel: RequestTraceChannel,
  trace: RequestTrace,
  run: number,
): RequestTraceChannel {
  const scoped: RequestTrace = {
    ...trace,
    record: (event, data) => trace.record(event, data, run),
    step: (kind, name, input) => trace.step(kind, name, input, run),
  };
  return {
    current: () => scoped,
    forRequest: () => scoped,
    protect: channel.protect,
    ...(channel.recording !== undefined && { recording: channel.recording }),
  };
}

export function traceQuestion<T, R>(
  trace: RequestTraceChannel,
  ask: (question: T, signal: AbortSignal) => Promise<R>,
) {
  return async (question: T, signal: AbortSignal): Promise<R> => {
    const done = trace.current()?.step("ask", "permission", question);
    try {
      const answer = await ask(question, signal);
      done?.(true, answer);
      return answer;
    } catch (error) {
      done?.(false, traceError(error));
      throw error;
    }
  };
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
      records.get(id)?.finish(outcome, data);
    },
    close(outcome: string, data?: unknown) {
      signal.removeEventListener("abort", stop);
      for (const [id, trace] of records) trace.finish(id === currentId ? outcome : "unsent", data);
    },
  };
}
