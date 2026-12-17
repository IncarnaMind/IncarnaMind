/**
 * Single-flight first-session preflight verification for persisted own-AI binary checks (#4213):
 * ensures a kept binary pass is never published as ready until one live `initialize` handshake has
 * verified the binary in this app session, while concurrent Notes wait on that single verification
 * and receive its exact outcome.
 */
import type { OwnAiClient, OwnAiStatus } from "../adapters";
import { decideOwnAiPreflight, type OwnAiAskPreflightProblem } from "./ownAiPreflight";

export type AskStatusCheckResult = { kind: "aborted" } | { kind: "status"; status: OwnAiStatus };

export type ClientPreflightFlightResult =
  | { kind: "verified" }
  | { kind: "failed"; installed: boolean; status?: OwnAiStatus }
  | { kind: "aborted" };

export interface ClientPreflightFlight {
  readonly done: Promise<ClientPreflightFlightResult>;
  settle(result: ClientPreflightFlightResult): void;
}

export function createClientPreflightFlight(): ClientPreflightFlight {
  const { promise, resolve } = Promise.withResolvers<ClientPreflightFlightResult>();
  let settled = false;
  return {
    done: promise,
    settle(result) {
      if (settled) return;
      settled = true;
      resolve(result);
    },
  };
}

/** Waits for an in-flight verification without aborting the leader if this caller stops. */
export function waitForClientFlight(
  done: Promise<ClientPreflightFlightResult>,
  stopped: AbortSignal,
): Promise<ClientPreflightFlightResult> {
  if (stopped.aborted) return Promise.resolve({ kind: "aborted" });
  return new Promise((resolve) => {
    const onAbort = () => resolve({ kind: "aborted" });
    stopped.addEventListener("abort", onAbort, { once: true });
    void done.then((result) => {
      stopped.removeEventListener("abort", onAbort);
      resolve(result);
    });
  });
}

/**
 * Coordinates the single first-session verification for an unverified `client` (#4213):
 * one leader checks status (and holds the flight until kept-pass `initialize` verifies or live
 * recheck finishes), while every concurrent Note waits on that same flight and takes its outcome.
 */
export async function resolveUnverifiedClientStatus(input: {
  client: OwnAiClient;
  verifying: Map<OwnAiClient, ClientPreflightFlight>;
  isReady: () => boolean;
  stopped: AbortSignal;
  checkStatus: () => Promise<AskStatusCheckResult>;
  onVerified: () => void;
}): Promise<
  | { kind: "stopped" }
  | { kind: "aborted" }
  | { kind: "status"; status: OwnAiStatus; flight: ClientPreflightFlight | null }
  | { kind: "flight-failed"; installed: boolean; status?: OwnAiStatus }
> {
  while (!input.isReady()) {
    const active = input.verifying.get(input.client);
    if (active) {
      const waited = await waitForClientFlight(active.done, input.stopped);
      if (input.stopped.aborted) return { kind: "stopped" };
      if (waited.kind === "verified") {
        return { kind: "status", status: { kind: "ready" }, flight: null };
      }
      if (waited.kind === "failed") {
        return {
          kind: "flight-failed",
          installed: waited.installed,
          ...(waited.status && { status: waited.status }),
        };
      }
      continue;
    }
    const flight = createClientPreflightFlight();
    input.verifying.set(input.client, flight);
    const release = (outcome: ClientPreflightFlightResult) => {
      if (input.verifying.get(input.client) === flight) input.verifying.delete(input.client);
      flight.settle(outcome);
    };
    // A stopped leader gives up the flight at once, so a request sent after the Stop checks for
    // itself rather than waiting on a check nobody needs (#4113).
    const onStop = () => release({ kind: "aborted" });
    input.stopped.addEventListener("abort", onStop, { once: true });
    let checked: AskStatusCheckResult;
    try {
      checked = await input.checkStatus();
    } catch (error) {
      release({ kind: "aborted" });
      throw error;
    } finally {
      input.stopped.removeEventListener("abort", onStop);
    }
    if (input.stopped.aborted) {
      release({ kind: "aborted" });
      return { kind: "stopped" };
    }
    if (checked.kind === "aborted") {
      release({ kind: "aborted" });
      return { kind: "aborted" };
    }
    const { status } = checked;
    if (status.kind === "ready") {
      if (status.fromKeptPreflight !== true) {
        input.onVerified();
        release({ kind: "verified" });
        return { kind: "status", status, flight: null };
      }
      return { kind: "status", status, flight };
    }
    release({ kind: "failed", installed: true, status });
    return { kind: "status", status, flight: null };
  }
  return { kind: "status", status: { kind: "ready" }, flight: null };
}

export type HeldPreflightOutcome =
  | { kind: "ready"; flight: ClientPreflightFlight | null; fromKeptPreflight: boolean }
  | { kind: "stopped" }
  | { kind: "failed"; problem: OwnAiAskPreflightProblem | "failed" };

/**
 * Coordinates an unverified held follow-up run (started after Stop during preflight) with any
 * active single-flight verification so it never races another Note's kept-pass entry (#4213).
 */
export async function resolveHeldClientPreflight(input: {
  client: OwnAiClient;
  verifying: Map<OwnAiClient, ClientPreflightFlight>;
  isReady: () => boolean;
  stopped: AbortSignal;
  wasPreviouslyKnown: () => boolean;
  checkStatus: () => Promise<AskStatusCheckResult>;
  onVerified: () => void;
}): Promise<HeldPreflightOutcome> {
  const resolved = await resolveUnverifiedClientStatus({
    client: input.client,
    verifying: input.verifying,
    isReady: input.isReady,
    stopped: input.stopped,
    checkStatus: input.checkStatus,
    onVerified: input.onVerified,
  });
  if (resolved.kind === "stopped" || resolved.kind === "aborted") return { kind: "stopped" };
  if (resolved.kind === "flight-failed") {
    const decision = decideOwnAiPreflight({
      installed: resolved.installed,
      wasPreviouslyKnown: input.wasPreviouslyKnown(),
      ...(resolved.status && { status: resolved.status }),
      mode: "ask",
    });
    return { kind: "failed", problem: decision.kind === "problem" ? decision.problem : "failed" };
  }
  if (resolved.status.kind === "ready") {
    return {
      kind: "ready",
      flight: resolved.flight,
      fromKeptPreflight: resolved.status.fromKeptPreflight === true,
    };
  }
  const decision = decideOwnAiPreflight({
    installed: true,
    wasPreviouslyKnown: input.wasPreviouslyKnown(),
    status: resolved.status,
    mode: "ask",
  });
  return { kind: "failed", problem: decision.kind === "problem" ? decision.problem : "failed" };
}

/** Runs Note Ask's pre-consent, freshness, and single-flight status resolution for `client`. */
export async function runAskStatusPreflight<TResult>(input: {
  client: OwnAiClient;
  verifying: Map<OwnAiClient, ClientPreflightFlight>;
  isReady: () => boolean;
  verifiedInstalled: boolean | null;
  verifiedFresh: boolean;
  stopped: AbortSignal;
  wasPreviouslyKnown: () => boolean;
  installed: () => Promise<boolean>;
  preflightFresh?: () => Promise<boolean>;
  consented: () => Promise<boolean>;
  resolveModel: () => string | undefined;
  checkStatus: (allowKeptPreflight: boolean) => Promise<AskStatusCheckResult>;
  onInstalled: () => void;
  onWarm: () => void;
  onDropReplaced: (stillInstalled: boolean) => void;
  onVerified: () => void;
  onStop: () => TResult;
  onLink: () => TResult;
  onProblem: (
    problem: OwnAiAskPreflightProblem,
    versions?: { found: string; lowest: string },
  ) => TResult;
}): Promise<
  | { kind: "done"; result: TResult }
  | {
      kind: "status";
      status: OwnAiStatus;
      flight: ClientPreflightFlight | null;
      explicitModel: string | undefined;
    }
> {
  const finishNotInstalled = (known: boolean): { kind: "done"; result: TResult } => {
    const decision = decideOwnAiPreflight({
      installed: false,
      wasPreviouslyKnown: known,
      mode: "ask",
    });
    return {
      kind: "done",
      result:
        decision.kind === "problem"
          ? input.onProblem(decision.problem, decision.versions)
          : input.onLink(),
    };
  };
  const checkConsent = async (): Promise<
    { ok: true; explicitModel: string | undefined } | { ok: false; result: TResult }
  > => {
    const explicitModel = input.resolveModel();
    if (!(await input.consented())) {
      return { ok: false, result: input.stopped.aborted ? input.onStop() : input.onLink() };
    }
    if (input.stopped.aborted) return { ok: false, result: input.onStop() };
    return { ok: true, explicitModel };
  };
  const runFlight = async (
    allowKept: boolean,
    known: boolean,
    explicitModel: string | undefined,
  ): Promise<
    | { kind: "done"; result: TResult }
    | {
        kind: "status";
        status: OwnAiStatus;
        flight: ClientPreflightFlight | null;
        explicitModel: string | undefined;
      }
  > => {
    const resolved = await resolveUnverifiedClientStatus({
      client: input.client,
      verifying: input.verifying,
      isReady: input.isReady,
      stopped: input.stopped,
      checkStatus: () => input.checkStatus(allowKept),
      onVerified: input.onVerified,
    });
    if (resolved.kind === "stopped") return { kind: "done", result: input.onStop() };
    if (resolved.kind === "aborted") {
      return { kind: "done", result: input.stopped.aborted ? input.onStop() : input.onLink() };
    }
    if (resolved.kind === "flight-failed") {
      if (!resolved.installed) return finishNotInstalled(known);
      return {
        kind: "status",
        status: resolved.status ?? { kind: "unknown" },
        flight: null,
        explicitModel,
      };
    }
    return {
      kind: "status",
      status: resolved.status,
      flight: resolved.flight,
      explicitModel,
    };
  };

  if (!input.isReady()) {
    const installed =
      input.verifiedInstalled !== null ? input.verifiedInstalled : await input.installed();
    if (input.stopped.aborted) return { kind: "done", result: input.onStop() };
    if (!installed) return finishNotInstalled(input.wasPreviouslyKnown());
    input.onInstalled();
    const consent = await checkConsent();
    if (!consent.ok) return { kind: "done", result: consent.result };
    return runFlight(true, input.wasPreviouslyKnown(), consent.explicitModel);
  }

  input.onWarm();
  if (input.preflightFresh && !input.verifiedFresh) {
    const fresh = await input.preflightFresh();
    if (input.stopped.aborted) return { kind: "done", result: input.onStop() };
    if (!fresh) {
      const stillInstalled = await input.installed();
      input.onDropReplaced(stillInstalled);
      if (input.stopped.aborted) return { kind: "done", result: input.onStop() };
      if (!stillInstalled) return finishNotInstalled(true);
      const consent = await checkConsent();
      if (!consent.ok) return { kind: "done", result: consent.result };
      return runFlight(false, true, consent.explicitModel);
    }
  }
  const consent = await checkConsent();
  if (!consent.ok) return { kind: "done", result: consent.result };
  return {
    kind: "status",
    status: { kind: "ready" },
    flight: null,
    explicitModel: consent.explicitModel,
  };
}
