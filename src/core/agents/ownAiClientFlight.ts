/**
 * Single-flight first-session preflight verification for persisted own-AI binary checks (#4213):
 * ensures a kept binary pass is never published as ready until one live `initialize` handshake has
 * verified the binary in this app session, while concurrent Notes wait on that single verification
 * and receive its exact outcome.
 */
import type { OwnAiClient, OwnAiStatus } from "../adapters";
import { decideOwnAiPreflight, type OwnAiAskPreflightProblem } from "./ownAiPreflight";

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
  checkStatus: () => Promise<OwnAiStatus>;
  onVerified: () => void;
}): Promise<
  | { kind: "stopped" }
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
    let status: OwnAiStatus;
    try {
      status = await input.checkStatus();
    } catch (error) {
      release({ kind: "aborted" });
      throw error;
    }
    if (input.stopped.aborted) {
      release({ kind: "aborted" });
      return { kind: "stopped" };
    }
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
  checkStatus: (allowKeptPreflight: boolean) => Promise<OwnAiStatus>;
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

  if (!input.isReady()) {
    const installed =
      input.verifiedInstalled !== null ? input.verifiedInstalled : await input.installed();
    if (input.stopped.aborted) return { kind: "done", result: input.onStop() };
    if (!installed) return finishNotInstalled(input.wasPreviouslyKnown());
    input.onInstalled();
    const consent = await checkConsent();
    if (!consent.ok) return { kind: "done", result: consent.result };
    const resolved = await resolveUnverifiedClientStatus({
      client: input.client,
      verifying: input.verifying,
      isReady: input.isReady,
      stopped: input.stopped,
      checkStatus: () => input.checkStatus(true),
      onVerified: input.onVerified,
    });
    if (resolved.kind === "stopped") return { kind: "done", result: input.onStop() };
    if (resolved.kind === "flight-failed") {
      if (!resolved.installed) return finishNotInstalled(input.wasPreviouslyKnown());
      return {
        kind: "status",
        status: resolved.status ?? { kind: "unknown" },
        flight: null,
        explicitModel: consent.explicitModel,
      };
    }
    return {
      kind: "status",
      status: resolved.status,
      flight: resolved.flight,
      explicitModel: consent.explicitModel,
    };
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
      const status = await input.checkStatus(false);
      if (input.stopped.aborted) return { kind: "done", result: input.onStop() };
      if (status.kind === "ready" && status.fromKeptPreflight !== true) input.onVerified();
      return { kind: "status", status, flight: null, explicitModel: consent.explicitModel };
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
