import { vi } from "vitest";
import type { OwnAiClient } from "../../src/core/adapters";
import { createRequestTraceChannel } from "../../src/core/agents/requestTrace";

/** A run's own record, as the events it was given. */
export function runRecord(program: OwnAiClient) {
  const events: { event: string; data?: unknown }[] = [];
  const trace = createRequestTraceChannel(
    {
      log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      store: {
        open: () => (event) => events.push(event),
        remove: async () => true,
        removePairing: async () => undefined,
      },
      conversationId: "m1",
      mode: "check",
      program,
    },
    "request",
    new AbortController().signal,
  );
  return { trace, events };
}
