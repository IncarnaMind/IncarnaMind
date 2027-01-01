import type { RequestTraceStore } from "../../src/core/agents/requestTrace";

/** Keeps in memory what a check's record says of its runs. */
export function createOwnRunTraces() {
  const events: { event: string; run?: number | undefined; data: Record<string, unknown> }[] = [];
  const store: RequestTraceStore = {
    open: () => (each) => {
      events.push({ ...each, data: (each.data ?? {}) as Record<string, unknown> });
    },
    remove: async () => true,
    removePairing: async () => undefined,
  };
  return { store, events };
}
