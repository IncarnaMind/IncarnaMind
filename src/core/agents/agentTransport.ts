import type { StdioServerTransport, serveStdio } from "@modelcontextprotocol/server/stdio";
import { clientDefinition } from "./clients";
import { type RequestTrace, traceError } from "./requestTrace";

export type AgentToolsListOutcome = "listed" | "discovered" | "failed" | "empty";

/** Whether `client` opts into MCP 2026-07-28 `server/discover` as initial readiness (#4049). */
export const clientAcceptsDiscoverAsReady = (client: string | null | undefined): boolean =>
  clientDefinition(client)?.acceptsDiscoverAsReady === true;

export interface GrantReadiness {
  observe(outcome: AgentToolsListOutcome): void;
  waitForToolsListed(signal: AbortSignal, fresh?: boolean): Promise<void>;
  onToolsUnavailable(listener: () => void): () => void;
  discoverOnlyUnlisted(): boolean;
  reset(): void;
  clear(): void;
}

/**
 * Tracks MCP tool readiness for one hosted grant. By default, readiness resolves only when
 * `tools/list` succeeds with at least one Tool. Programs that opt into `acceptsDiscover` (Goose
 * 1.61.1, MCP 2026-07-28) may start prompting once `server/discover` succeeds, while still
 * failing with `tools-unavailable` if the first prompt's `tools/list` fails, returns empty, or
 * never completes (#4049).
 */
export function createGrantReadiness(acceptsDiscover: boolean): GrantReadiness {
  let toolsListed = false;
  let discovered = false;
  let failed = false;
  const listedWaiters = new Set<() => void>();
  const failureWaiters = new Set<() => void>();

  const wakeListed = () => {
    for (const resolve of listedWaiters) resolve();
    listedWaiters.clear();
  };

  return {
    observe(outcome) {
      if (outcome === "listed") {
        toolsListed = true;
        wakeListed();
      } else if (outcome === "discovered") {
        discovered = true;
        if (acceptsDiscover) wakeListed();
      } else if (!toolsListed) {
        failed = true;
        for (const listener of failureWaiters) listener();
        failureWaiters.clear();
      }
    },
    waitForToolsListed(signal, fresh) {
      if (signal.aborted) return Promise.reject(signal.reason);
      if (fresh) {
        toolsListed = false;
        discovered = false;
        failed = false;
      }
      if (toolsListed || (acceptsDiscover && discovered)) return Promise.resolve();
      return new Promise<void>((resolve, reject) => {
        const onAbort = () => {
          listedWaiters.delete(onListed);
          reject(signal.reason);
        };
        const onListed = () => {
          signal.removeEventListener("abort", onAbort);
          resolve();
        };
        listedWaiters.add(onListed);
        signal.addEventListener("abort", onAbort, { once: true });
      });
    },
    onToolsUnavailable(listener) {
      if (failed) {
        listener();
        return () => {};
      }
      failureWaiters.add(listener);
      return () => {
        failureWaiters.delete(listener);
      };
    },
    discoverOnlyUnlisted: () => acceptsDiscover && discovered && !toolsListed,
    reset() {
      toolsListed = false;
      discovered = false;
      failed = false;
    },
    clear() {
      listedWaiters.clear();
      failureWaiters.clear();
    },
  };
}

/** Wraps `createGrantReadiness` with connection fencing so retries drop late events from prior connections. */
export function createFencedGrantReadiness<T extends { close(): Promise<void> }>(
  acceptsDiscover: boolean,
  connections: ReadonlySet<T>,
  onActiveOutcome?: (outcome: AgentToolsListOutcome) => void,
) {
  const readiness = createGrantReadiness(acceptsDiscover);
  const stale = new WeakSet<T>();
  return {
    ...readiness,
    markToolsListed(outcome: AgentToolsListOutcome, connection?: T) {
      if (connection !== undefined && stale.has(connection)) return;
      onActiveOutcome?.(outcome);
      readiness.observe(outcome);
    },
    resetReadiness() {
      for (const connection of connections) {
        stale.add(connection);
        void connection.close().catch(() => undefined);
      }
      readiness.reset();
    },
  };
}

export function observeAgentTransport(
  inner: StdioServerTransport,
  onEvent: (outcome: AgentToolsListOutcome) => void,
  trace: (() => RequestTrace | undefined) | undefined,
): NonNullable<NonNullable<Parameters<typeof serveStdio>[1]>["transport"]> {
  const pendingList = new Set<string | number>();
  const pendingDiscover = new Set<string | number>();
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
        if (id !== undefined && id !== null) {
          pendingDiscover.delete(id);
          if (pendingList.delete(id)) onEvent("failed");
        }
        throw error;
      }
      if (id !== undefined && id !== null) {
        if (pendingDiscover.delete(id) && "result" in message) onEvent("discovered");
        if (pendingList.delete(id)) {
          if ("result" in message) {
            const tools =
              typeof message.result === "object" && message.result !== null
                ? (message.result as Record<string, unknown>).tools
                : undefined;
            onEvent(Array.isArray(tools) && tools.length > 0 ? "listed" : "empty");
          } else {
            onEvent("failed");
          }
        }
      }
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
              if (message.method === "tools/list") pendingList.add(message.id);
              if (message.method === "server/discover") pendingDiscover.add(message.id);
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

/** Builds a `ServedConnection` handle closing the wire first so nothing writes back to a dead socket. */
export function buildServedConnection(
  transport: { close(): Promise<void> },
  socket: { destroy(): unknown },
  handle: { close(): Promise<void> },
  onModelChanged: (ready: boolean) => void,
): { close(): Promise<void>; modelChanged(ready: boolean): void } {
  return {
    close: async () => {
      await transport.close();
      socket.destroy();
      await handle.close().catch(() => undefined);
    },
    modelChanged: onModelChanged,
  };
}

/** Wraps `raw` with `observeAgentTransport` when `grant` is present, forwarding the bound connection. */
export function transportForGrant(
  raw: StdioServerTransport,
  grant: string | undefined,
  toolsListed:
    | ((
        grant: string,
        outcome: AgentToolsListOutcome,
        connection?: { close(): Promise<void>; modelChanged(ready: boolean): void },
      ) => void)
    | undefined,
  connectionOf: () => { close(): Promise<void>; modelChanged(ready: boolean): void } | undefined,
  trace: (() => RequestTrace | undefined) | undefined,
) {
  return grant !== undefined
    ? observeAgentTransport(raw, (outcome) => toolsListed?.(grant, outcome, connectionOf()), trace)
    : raw;
}
