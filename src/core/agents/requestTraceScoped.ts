import type { RequestTrace, RequestTraceChannel } from "./requestTrace";

export function traceError(error: unknown) {
  return error instanceof Error ? { name: error.name, message: error.message } : { error };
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
    failTool: (name) => trace.failTool(name, run),
    endTool: (name, result) => trace.endTool(name, result, run),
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
