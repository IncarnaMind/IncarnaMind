/**
 * Per-program preflight cache for the User's own command-line AIs: remembers resolved executable
 * paths, version checks, and sign-in readiness once per program so ordinary turns run zero
 * preflight subprocesses. Rechecks only on explicit invalidation (a run failing in a way that
 * indicates sign-in or binary changed, the User changing the program, or app restart).
 *
 * Adapted from Orca (https://github.com/stablyai/orca, commit 4ecbd2556f032f4e586e661282b3524c8814c915),
 * licensed under the MIT License (see NOTICE).
 */
import type { OwnAiClient, OwnAiEnd, OwnAiFailure, OwnAiStatus } from "../adapters";

/** Failure reasons that indicate the program's sign-in or binary may have changed. */
const RECHECK_PREFLIGHT_REASONS: ReadonlySet<OwnAiFailure> = new Set([
  "signed-out",
  "billing",
  "update",
  "unsupported",
  "check-unsupported",
  "bad-config",
  "restricted-mode",
  "unreadable",
  "missing",
  "other",
]);

/** Whether `end` indicates the program's sign-in or binary changed and preflight must recheck. */
export function shouldRecheckOwnAiPreflight(end: OwnAiEnd): boolean {
  const reason = end.kind === "failed" ? end.reason : end.endedBy;
  return reason !== undefined && RECHECK_PREFLIGHT_REASONS.has(reason);
}

export interface OwnAiStatusProbeResult {
  status: OwnAiStatus;
  version?: string;
}

export interface OwnAiPreflightCache<TClient extends string = OwnAiClient> {
  /** Resolves and remembers a found executable path once; missing paths stay recheckable. */
  resolvePath(client: TClient, find: () => Promise<string | null>): Promise<string | null>;
  /** Probes readiness once per program, deduplicating concurrent checks and caching only "ready". */
  checkStatus(client: TClient, probe: () => Promise<OwnAiStatusProbeResult>): Promise<OwnAiStatus>;
  /**
   * Compares `fingerprint` (launch environment plus resolved executable identity) against the
   * cached entry for `client`. Invalidates `client` when null or mismatched, and returns true only
   * when `client` is cached as ready for the same `fingerprint`.
   */
  syncFingerprint(client: TClient, fingerprint: string | null): boolean;
  /** Remembered fingerprint for `client`, or null when none is bound yet. */
  fingerprintOf(client: TClient): string | null;
  /** Binds `fingerprint` to `client`'s current cache entry. */
  rememberFingerprint(client: TClient, fingerprint: string): void;
  /** Remembered verified version for `client`, or null when none has been verified yet. */
  versionOf(client: TClient): string | null;
  /** Records a verified version learned during a direct run before `status()` ran. */
  rememberVersion(client: TClient, version: string): void;
  /** Clears remembered preflight facts for `client`, or for every program when omitted. */
  invalidate(client?: TClient): void;
}

/**
 * Deduplicates concurrent probes per program and remembers positive binary/readiness/version facts
 * until invalidated, using per-program generations so stale in-flight probes never repopulate a
 * cleared entry.
 */
export function createOwnAiPreflightCache<
  TClient extends string = OwnAiClient,
>(): OwnAiPreflightCache<TClient> {
  const generations = new Map<TClient, number>();
  const paths = new Map<TClient, string>();
  const finding = new Map<TClient, { gen: number; promise: Promise<string | null> }>();
  const ready = new Set<TClient>();
  const versions = new Map<TClient, string>();
  const fingerprints = new Map<TClient, string>();
  const probing = new Map<TClient, { gen: number; promise: Promise<OwnAiStatus> }>();

  const generationOf = (client: TClient): number => generations.get(client) ?? 0;

  const invalidateOne = (client: TClient): void => {
    generations.set(client, generationOf(client) + 1);
    paths.delete(client);
    finding.delete(client);
    ready.delete(client);
    versions.delete(client);
    fingerprints.delete(client);
    probing.delete(client);
  };

  return {
    async resolvePath(client, find) {
      const remembered = paths.get(client);
      if (remembered !== undefined) return remembered;
      const gen = generationOf(client);
      const inFlight = finding.get(client);
      if (inFlight && inFlight.gen === gen) return inFlight.promise;
      const promise = find()
        .then((found) => {
          if (found !== null && generationOf(client) === gen) {
            paths.set(client, found);
          }
          return found;
        })
        .finally(() => {
          if (finding.get(client)?.promise === promise) finding.delete(client);
        });
      finding.set(client, { gen, promise });
      return promise;
    },

    async checkStatus(client, probe) {
      if (ready.has(client)) return { kind: "ready" };
      const gen = generationOf(client);
      const inFlight = probing.get(client);
      if (inFlight && inFlight.gen === gen) return inFlight.promise;
      const promise = probe()
        .then((result) => {
          if (result.status.kind === "ready" && generationOf(client) === gen) {
            ready.add(client);
            if (result.version) versions.set(client, result.version);
          }
          return result.status;
        })
        .finally(() => {
          if (probing.get(client)?.promise === promise) probing.delete(client);
        });
      probing.set(client, { gen, promise });
      return promise;
    },

    syncFingerprint(client, fingerprint) {
      if (fingerprint === null) {
        if (
          paths.has(client) ||
          ready.has(client) ||
          versions.has(client) ||
          fingerprints.has(client)
        ) {
          invalidateOne(client);
        }
        return false;
      }
      const prev = fingerprints.get(client);
      if (prev !== undefined && prev !== fingerprint) {
        invalidateOne(client);
        return false;
      }
      return prev === fingerprint && ready.has(client);
    },

    fingerprintOf(client) {
      return fingerprints.get(client) ?? null;
    },

    rememberFingerprint(client, fingerprint) {
      if (fingerprint !== "") fingerprints.set(client, fingerprint);
    },

    versionOf(client) {
      return versions.get(client) ?? null;
    },

    rememberVersion(client, version) {
      if (version !== "") versions.set(client, version);
    },

    invalidate(client) {
      if (client !== undefined) {
        invalidateOne(client);
        return;
      }
      const all = new Set<TClient>([
        ...generations.keys(),
        ...paths.keys(),
        ...finding.keys(),
        ...ready.values(),
        ...versions.keys(),
        ...fingerprints.keys(),
        ...probing.keys(),
      ]);
      for (const each of all) invalidateOne(each);
    },
  };
}
