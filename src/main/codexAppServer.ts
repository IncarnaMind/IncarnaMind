/**
 * What every run of the User's Codex through its app-server shares (ADR-0026): how it is started,
 * as newline-delimited JSON-RPC on its input and output, and the handshake that opens it.
 */
import type { Writable } from "node:stream";
import type { OwnAiModel } from "../core/adapters";
import { object } from "./agentCommand";

export { HOSTED_RUN_ENV } from "../shared/agentSocket";

/** `codex` started as its app-server, talking on its input and output. */
export const APP_SERVER_ARGS = ["app-server", "--listen", "stdio://"] as const;

/** The handshake's request, IncarnaMind named by `name`; `initialized` follows its answer. */
export const initializeParams = (name: string) => ({
  clientInfo: { name, version: "1" },
  capabilities: { experimentalApi: true },
});

/** One message to the app-server, as the line it reads. */
export const appServerLine = (message: Record<string, unknown>) => `${JSON.stringify(message)}\n`;

/**
 * Writes to an app-server's input: requests by an id of their own, answered by `answered` with the
 * message that answers each; answers to its own requests; notifications.
 */
export function appServerWriter<T>(stdin: Writable) {
  let observe: ((message: Record<string, unknown>) => void) | undefined;
  let last = 0;
  const waiting = new Map<number, (message: Record<string, unknown>) => T | undefined>();
  const write = (message: Record<string, unknown>) => {
    if (!stdin.writable) return;
    observe?.(message);
    stdin.write(appServerLine(message));
  };
  return {
    observe(listener?: typeof observe) {
      observe = listener;
    },
    request(
      method: string,
      params: Record<string, unknown>,
      then: (message: Record<string, unknown>) => T | undefined,
    ): void {
      const id = ++last;
      waiting.set(id, then);
      write({ id, method, params });
    },
    notify(method: string, params?: Record<string, unknown>): void {
      write({ method, ...(params && { params }) });
    },
    respond(id: unknown, result: Record<string, unknown>): void {
      write({ id, result });
    },
    /** A request of the app-server's that IncarnaMind doesn't take. */
    unsupported(id: unknown, method: string): void {
      write({ id, error: { code: -32601, message: `IncarnaMind doesn't take ${method}.` } });
    },
    /** The answer to one of this writer's requests, if `message` is one, handed to its `then`. */
    answered(message: Record<string, unknown>): { value: T | undefined } | null {
      if ("method" in message || typeof message.id !== "number") return null;
      const then = waiting.get(message.id);
      if (!then) return null;
      waiting.delete(message.id);
      return { value: then(message) };
    },
  };
}

const text = (value: unknown) => (typeof value === "string" ? value : "");

/**
 * Codex's approval policy as a mode: its name, "granular" for one set rule by rule; on its own
 * request, with no sandbox, "dangerFullAccess", since then nothing it does needs asking for.
 */
export function codexModeOf(result: Record<string, unknown>): string | null {
  const policy = result.approvalPolicy;
  if (
    object(result.sandbox).type === "dangerFullAccess" &&
    (policy === "on-request" || policy === "on-failure")
  ) {
    return "dangerFullAccess";
  }
  // A reviewer of Codex's own decides in the User's place: nothing reaches them.
  if (
    policy !== "never" &&
    text(result.approvalsReviewer) !== "" &&
    result.approvalsReviewer !== "user"
  ) {
    return text(result.approvalsReviewer);
  }
  if (typeof policy === "string") return policy;
  return policy !== null && typeof policy === "object" ? (Object.keys(policy)[0] ?? null) : null;
}

/** The models Codex offers, as `model/list` gives them; its hidden ones aren't. */
export function codexModelsOf(result: Record<string, unknown>): OwnAiModel[] {
  const data = Array.isArray(result.data) ? result.data.map(object) : [];
  return data.flatMap((each) => {
    const model = text(each.model);
    if (model === "" || each.hidden === true) return [];
    return [
      {
        value: model,
        resolvedModel: model,
        displayName: text(each.displayName) || model,
        description: text(each.description),
      },
    ];
  });
}
