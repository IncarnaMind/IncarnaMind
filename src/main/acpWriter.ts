import type { Writable } from "node:stream";

/** Strict JSON-RPC 2.0 writer for ACP over newline-delimited stdio. */
export function acpWriter<T>(stdin: Writable) {
  let observe: ((message: Record<string, unknown>) => void) | undefined;
  let last = 0;
  const waiting = new Map<number, (message: Record<string, unknown>) => T | undefined>();
  const write = (message: Record<string, unknown>) => {
    if (!stdin.writable) return;
    observe?.(message);
    stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  };
  return {
    observe(listener?: typeof observe) {
      observe = listener;
    },
    request(
      method: string,
      params: Record<string, unknown>,
      then: (message: Record<string, unknown>) => T | undefined,
    ): number {
      const id = ++last;
      waiting.set(id, then);
      write({ id, method, params });
      return id;
    },
    notify(method: string, params?: Record<string, unknown>): void {
      write({ method, ...(params && { params }) });
    },
    respond(id: unknown, result: Record<string, unknown>): void {
      write({ id, result });
    },
    unsupported(id: unknown, method: string): void {
      write({ id, error: { code: -32601, message: `IncarnaMind doesn't take ${method}.` } });
    },
    answered(message: Record<string, unknown>): { value: T | undefined } | null {
      if ("method" in message || typeof message.id !== "number") return null;
      const then = waiting.get(message.id);
      if (!then) return null;
      waiting.delete(message.id);
      return { value: then(message) };
    },
  };
}
