/**
 * Request-path `initialize` guard for kept binary preflight passes (#4213): verifies the live
 * program version reported by `initialize` against the floor and kept row before opening any
 * session or thread, bounds a hung `initialize` by `PROBE_MS`, and wires per-client callbacks.
 */
import type { OwnAiClient, OwnAiPreflightStore, OwnAiRunner, OwnAiStatus } from "../core/adapters";
import { older, short } from "./agentCommand";
import {
  LOWEST_CLAUDE_CODE,
  matchesKeptOwnAiVersion,
  writePersistedCheck,
} from "./ownAiPersistedPreflight";

export const KEPT_INIT_PROBE_MS = 15_000;

export interface PendingKeptPass {
  readonly version: string;
  readonly fingerprint: string;
  readonly path: string;
  readonly gen: string;
  readonly binaryStatId?: string | null;
}

export interface KeptPassRegistry {
  set(client: OwnAiClient, pass: Omit<PendingKeptPass, "gen">): void;
  invalidate(client?: OwnAiClient): void;
  buildInitArgs(client: OwnAiClient, request: Parameters<OwnAiRunner["run"]>[0]): KeptInitCallbacks;
  stageKept(
    client: OwnAiClient,
    version: string,
    snap: { path: string; fingerprint: string },
  ): Promise<OwnAiStatus>;
  commitChecked(
    client: OwnAiClient,
    snap: { path: string; fingerprint: string },
    watchedKeyAdded: boolean,
    skipPersist: boolean,
  ): Promise<void>;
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

/**
 * Tracks unverified kept preflight passes per client keyed by an invalidation generation so one
 * run's `initialize` check is never failed by another run replacing or completing the pending slot,
 * while any explicit or binary-change invalidation still fences stale runs immediately (#4213).
 */
export function createKeptPassRegistry(deps: {
  persistedStore: () => OwnAiPreflightStore | null;
  appVersion: () => string;
  binaryStatId: (path: string) => Promise<string | null>;
  launchEnvKey: (client: OwnAiClient) => Promise<string>;
  preflight: {
    rememberFingerprint(client: OwnAiClient, fingerprint: string): void;
    resolvePath(client: OwnAiClient, get: () => Promise<string>): Promise<unknown>;
    versionOf(client: OwnAiClient): string | null;
  };
  onVerified: (client: OwnAiClient, pending: PendingKeptPass, verifiedVersion: string) => void;
  onCodexCustomProvider: () => void;
}): KeptPassRegistry {
  const pending = new Map<OwnAiClient, PendingKeptPass>();
  const clientGens = new Map<OwnAiClient, number>();
  let allGen = 0;
  const genOf = (client: OwnAiClient): string => `${allGen}:${clientGens.get(client) ?? 0}`;
  const set: KeptPassRegistry["set"] = (client, pass) => {
    pending.set(client, { ...pass, gen: genOf(client) });
  };
  return {
    set,
    invalidate(client) {
      if (client === undefined) {
        allGen += 1;
        pending.clear();
      } else {
        clientGens.set(client, (clientGens.get(client) ?? 0) + 1);
        pending.delete(client);
      }
    },
    buildInitArgs(client, request) {
      const entry = pending.get(client);
      if (!entry && !request.onPreflightVerified) return {};
      return {
        ...(entry && entry.version !== "" && { expectedVersion: entry.version }),
        verifyInitializeVersion: (reported) => {
          if (!entry || genOf(client) !== entry.gen) return false;
          return matchesKeptOwnAiVersion(client, reported, entry.version);
        },
        onInitializeVerified: (info) => {
          if (!entry || genOf(client) !== entry.gen) return;
          if (pending.get(client)?.gen === entry.gen) pending.delete(client);
          if (client === "codex" && info?.customProvider) {
            deps.onCodexCustomProvider();
            deps.persistedStore()?.delete("codex");
          }
          const verifiedVersion =
            info?.version && info.version !== "" ? info.version : entry.version;
          deps.onVerified(client, entry, verifiedVersion);
          request.onPreflightVerified?.();
        },
      };
    },
    async stageKept(client, version, snap) {
      const statId = client === "opencode" ? await deps.binaryStatId(snap.path) : undefined;
      set(client, {
        version,
        fingerprint: snap.fingerprint,
        path: snap.path,
        ...(statId !== undefined && { binaryStatId: statId }),
      });
      await deps.preflight.resolvePath(client, async () => snap.path);
      return { kind: "ready", fromKeptPreflight: true };
    },
    async commitChecked(client, snap, watchedKeyAdded, skipPersist) {
      let fingerprint = snap.fingerprint;
      if (watchedKeyAdded) {
        const [envKey, statId] = await Promise.all([
          deps.launchEnvKey(client),
          deps.binaryStatId(snap.path),
        ]);
        if (statId !== null) fingerprint = `${envKey}\u0000${snap.path}\u0000${statId}`;
      }
      deps.preflight.rememberFingerprint(client, fingerprint);
      await deps.preflight.resolvePath(client, async () => snap.path);
      if (!skipPersist) {
        writePersistedCheck(
          deps.persistedStore(),
          client,
          fingerprint,
          deps.appVersion(),
          deps.preflight.versionOf(client) ?? "",
        );
      }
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
