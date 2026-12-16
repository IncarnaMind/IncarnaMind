/**
 * Request-path `initialize` guard for kept binary preflight passes (#4213): verifies the live
 * program version reported by `initialize` against the floor and kept row before opening any
 * session or thread, bounds a hung `initialize` by `PROBE_MS`, and wires per-client callbacks.
 */
import type { OwnAiClient, OwnAiPreflightStore, OwnAiRunner, OwnAiStatus } from "../core/adapters";
import { older, short } from "./agentCommand";
import { LOWEST_CLAUDE_CODE, matchesKeptOwnAiVersion } from "./ownAiPersistedPreflight";

export const KEPT_INIT_PROBE_MS = 15_000;

export interface PendingKeptPass {
  readonly version: string;
  readonly fingerprint: string;
  readonly path: string;
  readonly binaryStatId?: string | null;
}

export interface KeptInitCallbacks {
  expectedVersion?: string;
  verifyInitializeVersion?: (version: string) => boolean;
  onInitializeVerified?: (info?: { version?: string; customProvider?: boolean }) => void;
}

export interface KeptInitGuard {
  arm(): void;
  clear(): void;
  check(reported: string, notify?: boolean): boolean;
  timedOut(): boolean;
}

export function createKeptInitGuard(options: {
  verify?: (version: string) => boolean;
  onVerified?: (reported: string) => void;
  timeoutMs: number;
  onTimeout: () => void;
}): KeptInitGuard {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let didTimeout = false;
  return {
    arm() {
      if (!options.verify || timer !== undefined) return;
      timer = setTimeout(() => {
        didTimeout = true;
        options.onTimeout();
      }, options.timeoutMs);
    },
    clear() {
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
    },
    check(reported: string, notify = true): boolean {
      this.clear();
      if (!options.verify) return true;
      if (!options.verify(reported)) return false;
      if (notify) options.onVerified?.(reported);
      return true;
    },
    timedOut: () => didTimeout,
  };
}

/** Builds `initialize` verification callbacks for a kept-preflight run on `client` (#4213). */
export function buildKeptInitArgs(deps: {
  client: OwnAiClient;
  request: Parameters<OwnAiRunner["run"]>[0];
  keptPassPending: Map<OwnAiClient, PendingKeptPass>;
  persistedStore: () => OwnAiPreflightStore | null;
  onVerified: (pending: PendingKeptPass, verifiedVersion: string) => void;
  onCodexCustomProvider: () => void;
}): KeptInitCallbacks {
  const { client, request, keptPassPending } = deps;
  const pending = keptPassPending.get(client);
  if (!pending && !request.onPreflightVerified) return {};
  return {
    ...(pending && pending.version !== "" && { expectedVersion: pending.version }),
    verifyInitializeVersion: (reported) => {
      if (!pending || keptPassPending.get(client) !== pending) return false;
      return matchesKeptOwnAiVersion(client, reported, pending.version);
    },
    onInitializeVerified: (info) => {
      if (!pending || keptPassPending.get(client) !== pending) return;
      keptPassPending.delete(client);
      if (client === "codex" && info?.customProvider) {
        deps.onCodexCustomProvider();
        deps.persistedStore()?.delete("codex");
      }
      const verifiedVersion = info?.version && info.version !== "" ? info.version : pending.version;
      deps.onVerified(pending, verifiedVersion);
      request.onPreflightVerified?.();
    },
  };
}

/** Checks Claude Code's version floor and sign-in status (never persisted across restarts; #4213). */
export async function claudeCodeStatus(
  executable: string,
): Promise<{ status: OwnAiStatus; version?: string }> {
  const version = await short(executable, ["--version"]);
  if (version.kind === "no-answer") return { status: { kind: "unknown" } };
  if (version.kind === "absent" || version.code !== 0) return { status: { kind: "missing" } };
  const found = version.out.match(/\d+\.\d+\.\d+/)?.[0];
  if (!found || older(found, LOWEST_CLAUDE_CODE)) {
    return { status: { kind: "too-old", found: found ?? "", lowest: LOWEST_CLAUDE_CODE } };
  }
  const signedIn = await short(executable, ["auth", "status"]);
  if (signedIn.kind === "exited" && signedIn.code === 0) {
    return { status: { kind: "ready" }, version: found };
  }
  if (signedIn.kind === "exited" && signedIn.code === 1) {
    return { status: { kind: "signed-out" } };
  }
  return { status: { kind: "unknown" } };
}
