/**
 * Per-program preflight cache for the User's own command-line AIs: remembers resolved executable
 * paths, version checks, and sign-in readiness once per program so ordinary turns run zero
 * preflight subprocesses. Rechecks only on explicit invalidation (a run failing in a way that
 * indicates sign-in or binary changed, the User changing the program, or app restart).
 *
 * Adapted from Orca (https://github.com/stablyai/orca, commit 4ecbd2556f032f4e586e661282b3524c8814c915),
 * licensed under the MIT License (see NOTICE).
 */
import type { OwnAiClient, OwnAiEnd, OwnAiFailure, OwnAiRunner, OwnAiStatus } from "../adapters";

/** Failure reasons that indicate the program's sign-in or binary may have changed. */
const RECHECK_PREFLIGHT_REASONS: ReadonlySet<OwnAiFailure> = new Set([
  "signed-out",
  "git-bash",
  "no-answer",
  "billing",
  "org-plan-off",
  "update",
  "unsupported",
  "check-unsupported",
  "bad-config",
  "settings-invalid",
  "settings-unreadable",
  "restricted-mode",
  "unreadable",
  "missing",
  "other",
]);

export type OwnAiAskPreflightProblem =
  | "missing"
  | "unreachable"
  | "signed-out"
  | "git-bash"
  | "restricted-mode"
  | "no-answer"
  | "too-old";

export type OwnAiCheckPreflightProblem =
  | "missing"
  | "unreachable"
  | "signed-out"
  | "git-bash"
  | "no-answer"
  | "too-old"
  | "check-unsupported"
  | "settings-invalid"
  | "settings-unreadable"
  | "failed";

export type OwnAiPreflightDecision<TProblem extends string> =
  | { kind: "ready" }
  | { kind: "link" }
  | {
      kind: "problem";
      problem: TProblem;
      versions?: { found: string; lowest: string };
    };

interface PreflightInputBase {
  installed: boolean;
  wasPreviouslyKnown: boolean;
  status?: OwnAiStatus;
  stillInstalled?: boolean;
}

/**
 * Shared preflight decision for both Note Ask and Note/Reply Check (#4260).
 * A binary absent from disk reports `"missing"` when previously seen installed or ticked on, else
 * `"link"`. A binary still on disk whose status probe returns `"missing"` reports `"unreachable"`,
 * never `"missing"`.
 */
export function decideOwnAiPreflight(
  input: PreflightInputBase & { mode: "ask"; hasLink?: boolean },
): OwnAiPreflightDecision<OwnAiAskPreflightProblem>;
export function decideOwnAiPreflight(
  input: PreflightInputBase & { mode: "check"; hasLink?: boolean },
): OwnAiPreflightDecision<OwnAiCheckPreflightProblem>;
export function decideOwnAiPreflight(
  input: PreflightInputBase & { mode: "ask" | "check"; hasLink?: boolean },
): OwnAiPreflightDecision<OwnAiAskPreflightProblem | OwnAiCheckPreflightProblem>;
export function decideOwnAiPreflight(
  input: PreflightInputBase & { mode: "ask" | "check"; hasLink?: boolean },
): OwnAiPreflightDecision<OwnAiAskPreflightProblem | OwnAiCheckPreflightProblem> {
  const { installed, wasPreviouslyKnown, status, mode, hasLink = false } = input;
  if (!installed) {
    return wasPreviouslyKnown ? { kind: "problem", problem: "missing" } : { kind: "link" };
  }
  if (!status || status.kind === "ready") return { kind: "ready" };
  if (status.kind === "settings-invalid" || status.kind === "settings-unreadable") {
    return mode === "check" ? { kind: "problem", problem: status.kind } : { kind: "link" };
  }
  if (status.kind === "missing") {
    const stillOnDisk = input.stillInstalled ?? installed;
    if (stillOnDisk) return { kind: "problem", problem: "unreachable" };
    return wasPreviouslyKnown ? { kind: "problem", problem: "missing" } : { kind: "link" };
  }
  if (status.kind === "unsupported") {
    if (mode === "check" && !hasLink) {
      return { kind: "problem", problem: "check-unsupported" };
    }
    return { kind: "link" };
  }
  if (status.kind === "git-bash") return { kind: "problem", problem: "git-bash" };
  // Its app may be signed in and up to date where its command line isn't.
  if (
    mode === "ask" &&
    hasLink &&
    (status.kind === "signed-out" || status.kind === "too-old" || status.kind === "unknown")
  ) {
    return { kind: "link" };
  }
  if (status.kind === "signed-out") return { kind: "problem", problem: "signed-out" };
  if (status.kind === "restricted-mode") {
    return { kind: "problem", problem: mode === "ask" ? "restricted-mode" : "failed" };
  }
  if (status.kind === "unknown") return { kind: "problem", problem: "no-answer" };
  return {
    kind: "problem",
    problem: "too-old",
    versions: { found: status.found, lowest: status.lowest },
  };
}

/** Why an Ask that goes by the link for `status` couldn't run here, in the words of its line (#4319). */
export function linkReasonOf(
  status: OwnAiStatus,
): "settings-invalid" | "settings-unreadable" | "signed-out" | "update" | "missing" {
  if (
    status.kind === "settings-invalid" ||
    status.kind === "settings-unreadable" ||
    status.kind === "signed-out"
  ) {
    return status.kind;
  }
  return status.kind === "unsupported" || status.kind === "too-old" ? "update" : "missing";
}

/** Returns which `clients` are currently installed and remembers each found client in `everInstalled`. */
export async function probeOwnAiRunsHere<T extends OwnAiClient>(
  runner: OwnAiRunner | undefined,
  clients: readonly T[],
  everInstalled: Set<OwnAiClient>,
): Promise<T[]> {
  if (!runner) return [];
  const here = await Promise.all(clients.map((client) => runner.installed(client)));
  const found = clients.filter((_, at) => here[at]);
  for (const client of found) everInstalled.add(client);
  return found;
}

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
 * cleared entry. `checked` hears what each probe found.
 */
export function createOwnAiPreflightCache<TClient extends string = OwnAiClient>(
  checked?: (client: TClient, result: OwnAiStatusProbeResult) => void,
): OwnAiPreflightCache<TClient> {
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
          checked?.(client, result);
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
