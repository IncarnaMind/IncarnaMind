import type { StdioServerTransport, serveStdio } from "@modelcontextprotocol/server/stdio";
import { type RequestTrace, traceError } from "./requestTrace";

export function observeAgentTransport(
  inner: StdioServerTransport,
  onListed: () => void,
  trace: (() => RequestTrace | undefined) | undefined,
): NonNullable<NonNullable<Parameters<typeof serveStdio>[1]>["transport"]> {
  const pending = new Set<string | number>();
  const calls = new Map<string | number, ReturnType<RequestTrace["step"]>>();
  return {
    start: () => inner.start(),
    close: () => inner.close(),
    async send(message) {
      const id = "id" in message ? message.id : undefined;
      const call = id === undefined || id === null ? undefined : calls.get(id);
      if (call && id !== undefined && id !== null) calls.delete(id);
      try {
        await inner.send(message);
      } catch (error) {
        call?.(false, traceError(error));
        throw error;
      }
      if (id !== undefined && id !== null && pending.delete(id) && "result" in message) onListed();
      if (call) {
        const result = "result" in message ? message.result : undefined;
        call(
          result !== undefined && result.isError !== true,
          result ?? ("error" in message ? message.error : undefined),
        );
      }
    },
    get onclose() {
      return inner.onclose;
    },
    set onclose(fn) {
      inner.onclose = fn;
    },
    get onerror() {
      return inner.onerror;
    },
    set onerror(fn) {
      inner.onerror = fn;
    },
    get onmessage() {
      return inner.onmessage;
    },
    set onmessage(fn) {
      inner.onmessage = fn
        ? (message) => {
            if (
              "method" in message &&
              "id" in message &&
              (typeof message.id === "string" || typeof message.id === "number")
            ) {
              if (message.method === "tools/list") pending.add(message.id);
              if (message.method === "tools/call") {
                const recording = trace?.();
                if (recording) {
                  const params = message.params;
                  const name = typeof params?.name === "string" ? params.name : "unknown";
                  calls.set(message.id, recording.step("tool", name, params?.arguments));
                }
              }
            }
            fn(message);
          }
        : undefined;
    },
  };
}
