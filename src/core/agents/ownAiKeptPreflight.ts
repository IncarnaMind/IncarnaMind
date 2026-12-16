/**
 * Note Ask preflight helpers for persisted binary checks (#4213): gates a kept-preflight run on
 * `initialize` version verification before reporting "started", falls back to the live preflight
 * check on any pre-verification failure, and manages abortable prewarm leases around `status()`.
 */
import type { OwnAiClient, OwnAiRunner, OwnAiStatus } from "../adapters";
import type { AskStatusCheckResult, ClientPreflightFlightResult } from "./ownAiClientFlight";
import { decideOwnAiPreflight, type OwnAiAskPreflightProblem } from "./ownAiPreflight";

export type KeptPreflightVerdict = "verified" | "recheck";

export interface KeptPreflightGate {
  readonly promise: Promise<KeptPreflightVerdict>;
  readonly verified: boolean;
  verify(): void;
  recheck(): void;
}

export function createKeptPreflightGate(): KeptPreflightGate {
  const { promise, resolve } = Promise.withResolvers<KeptPreflightVerdict>();
  let settled = false;
  let isVerified = false;
  return {
    promise,
    get verified() {
      return isVerified;
    },
    verify() {
      if (settled) return;
      settled = true;
      isVerified = true;
      resolve("verified");
    },
    recheck() {
      if (settled) return;
      settled = true;
      resolve("recheck");
    },
  };
}

/** Waits for a kept-preflight run's `initialize` verdict, aborting it if the User presses Stop. */
export async function awaitKeptPreflightGate(
  gate: KeptPreflightGate,
  stopped: AbortSignal,
  abortRun: () => void,
  ended: Promise<unknown>,
): Promise<KeptPreflightVerdict> {
  const onAbort = () => abortRun();
  if (stopped.aborted) onAbort();
  else stopped.addEventListener("abort", onAbort, { once: true });
  try {
    const verdict = await gate.promise;
    if (verdict === "recheck") await ended;
    return verdict;
  } finally {
    stopped.removeEventListener("abort", onAbort);
  }
}

export interface AskPreflightLiveDeps<TResult> {
  stopped: AbortSignal;
  lifetime: AbortSignal;
  reachable: () => boolean;
  heldBack: () => boolean;
  wasPreviouslyKnown: () => boolean;
  installed: () => Promise<boolean>;
  status: () => Promise<AskStatusCheckResult>;
  ensureSocket: () => Promise<unknown>;
  onReady: () => void;
  onFlightOutcome?: (outcome: ClientPreflightFlightResult) => void;
  onStop: () => TResult;
  onLink: () => TResult;
  onProblem: (
    problem: OwnAiAskPreflightProblem,
    versions?: { found: string; lowest: string },
  ) => TResult;
}

/** Finalizes an `OwnAiStatus` result into `"ready"` or a Note Ask preflight failure/link outcome. */
export async function finalizeAskStatusPreflight<TResult>(
  status: OwnAiStatus,
  input: Omit<AskPreflightLiveDeps<TResult>, "status" | "onReady">,
): Promise<"ready" | TResult> {
  if (status.kind === "ready") {
    await input.ensureSocket();
    if (input.stopped.aborted) return input.onStop();
  }
  const stillInstalled = status.kind === "missing" ? await input.installed() : true;
  if (input.stopped.aborted) return input.onStop();
  const decision = decideOwnAiPreflight({
    installed: true,
    stillInstalled,
    wasPreviouslyKnown: input.wasPreviouslyKnown(),
    status,
    mode: "ask",
  });
  if (decision.kind === "problem") return input.onProblem(decision.problem, decision.versions);
  if (
    decision.kind === "link" ||
    input.lifetime.aborted ||
    !input.reachable() ||
    input.heldBack()
  ) {
    return input.onLink();
  }
  return "ready";
}

/** Runs the live preflight check after a persisted binary pass failed before `initialize` verified. */
export async function recheckLivePreflight<TResult>(
  input: AskPreflightLiveDeps<TResult>,
): Promise<"ready" | TResult> {
  const installed = await input.installed();
  if (input.stopped.aborted) {
    input.onFlightOutcome?.({ kind: "aborted" });
    return input.onStop();
  }
  if (input.lifetime.aborted || input.heldBack()) {
    if (!input.lifetime.aborted && !input.stopped.aborted) await input.ensureSocket();
    input.onFlightOutcome?.({ kind: "aborted" });
    return input.onLink();
  }
  const installDecision = decideOwnAiPreflight({
    installed,
    wasPreviouslyKnown: input.wasPreviouslyKnown(),
    mode: "ask",
  });
  if (installDecision.kind === "problem") {
    input.onFlightOutcome?.({ kind: "failed", installed: false });
    return input.onProblem(installDecision.problem, installDecision.versions);
  }
  if (installDecision.kind === "link") {
    input.onFlightOutcome?.({ kind: "failed", installed: false });
    return input.onLink();
  }
  const checked = await input.status();
  if (input.stopped.aborted) {
    input.onFlightOutcome?.({ kind: "aborted" });
    return input.onStop();
  }
  if (checked.kind === "aborted") {
    input.onFlightOutcome?.({ kind: "aborted" });
    return input.onLink();
  }
  const { status } = checked;
  if (status.kind === "ready") {
    input.onReady();
  } else {
    input.onFlightOutcome?.({ kind: "failed", installed: true, status });
  }
  return finalizeAskStatusPreflight(status, input);
}

/** Rechecks live status when a held follow-up leading a kept-pass `initialize` fails before verify. */
export async function recheckHeldKeptPreflight(input: {
  invalidate: () => void;
  checkLiveStatus: () => Promise<AskStatusCheckResult>;
  onVerified: () => void;
  onFlightOutcome: (outcome: ClientPreflightFlightResult) => void;
}): Promise<boolean> {
  input.invalidate();
  const checked = await input.checkLiveStatus();
  if (checked.kind === "aborted") {
    input.onFlightOutcome({ kind: "aborted" });
    return false;
  }
  if (checked.status.kind === "ready") {
    input.onVerified();
    return true;
  }
  input.onFlightOutcome({ kind: "failed", installed: true, status: checked.status });
  return false;
}

/**
 * Starts a Note run directly, or gates it on `initialize` version verification when running on a
 * kept preflight pass and falls back to the live preflight check on any pre-verification failure (#4213).
 */
export async function startOrRecheckKeptPreflight<TResult>(input: {
  fromKeptPreflight: boolean;
  start: (keptGate?: KeptPreflightGate) => { stop: AbortController; ended: Promise<unknown> };
  stopped: AbortSignal;
  lifetime: AbortSignal;
  heldBack: () => boolean;
  invalidate: () => void;
  recheck: () => Promise<"ready" | TResult>;
  onVerified?: () => void;
  onStarted: () => TResult;
  onStop: () => TResult;
  onLink: () => TResult;
}): Promise<TResult> {
  if (!input.fromKeptPreflight) {
    const run = input.start();
    if (input.stopped.aborted) run.stop.abort();
    return input.onStarted();
  }
  const keptGate = createKeptPreflightGate();
  const run = input.start(keptGate);
  const verdict = await awaitKeptPreflightGate(
    keptGate,
    input.stopped,
    () => run.stop.abort(),
    run.ended,
  );
  if (verdict === "verified") input.onVerified?.();
  if (input.stopped.aborted) return input.onStop();
  if (verdict === "verified") return input.onStarted();
  if (input.lifetime.aborted || input.heldBack()) return input.onLink();
  input.invalidate();
  const live = await input.recheck();
  if (live !== "ready") return live;
  const freshRun = input.start();
  if (input.stopped.aborted) freshRun.stop.abort();
  return input.onStarted();
}

/** Runs `runner.status` with an optional abortable warm prewarm lease for prewarmable ACP programs. */
export async function checkAskStatusWithWarm<TEntry extends { inUse: boolean }>(input: {
  runner: OwnAiRunner;
  client: OwnAiClient;
  conversationId: string;
  allowKeptPreflight: boolean;
  stopped: AbortSignal;
  lifetime: AbortSignal;
  onReachChange: (listener: () => void) => () => void;
  isHeldBack: () => boolean;
  canPrewarm: boolean;
  ensureSocket: () => Promise<boolean>;
  createPrewarm: () => {
    entry: TEntry;
    warm: NonNullable<Parameters<OwnAiRunner["status"]>[1]>;
  } | null;
  closeUnusedPrewarm: (entry: TEntry) => Promise<void>;
}): Promise<AskStatusCheckResult> {
  let prewarm: {
    entry: TEntry;
    warm: NonNullable<Parameters<OwnAiRunner["status"]>[1]>;
  } | null = null;
  const prewarmAbort = new AbortController();
  const abortPrewarm = () => prewarmAbort.abort();
  input.stopped.addEventListener("abort", abortPrewarm, { once: true });
  input.lifetime.addEventListener("abort", abortPrewarm, { once: true });
  const offReach = input.onReachChange(() => {
    if (input.isHeldBack()) prewarmAbort.abort();
  });
  const isAborted = () =>
    input.stopped.aborted ||
    input.lifetime.aborted ||
    prewarmAbort.signal.aborted ||
    input.isHeldBack();
  try {
    if (isAborted()) {
      prewarmAbort.abort();
      if (!input.stopped.aborted && !input.lifetime.aborted && input.isHeldBack()) {
        await input.ensureSocket();
      }
      return { kind: "aborted" };
    }
    if (input.canPrewarm && (await input.ensureSocket())) {
      if (isAborted()) return { kind: "aborted" };
      prewarm = input.createPrewarm();
    }
    if (isAborted()) {
      if (prewarm !== null && !prewarm.entry.inUse) await input.closeUnusedPrewarm(prewarm.entry);
      if (!input.stopped.aborted && !input.lifetime.aborted && input.isHeldBack()) {
        await input.ensureSocket();
      }
      return { kind: "aborted" };
    }
    const warmArg =
      prewarm !== null
        ? { ...prewarm.warm, conversationKey: input.conversationId, signal: prewarmAbort.signal }
        : undefined;
    const checked = await input.runner.status(input.client, warmArg, {
      allowKeptPreflight: input.allowKeptPreflight,
    });
    const aborted = isAborted();
    if ((checked.kind !== "ready" || aborted) && prewarm !== null && !prewarm.entry.inUse) {
      await input.closeUnusedPrewarm(prewarm.entry);
    }
    if (aborted) {
      if (!input.stopped.aborted && !input.lifetime.aborted && input.isHeldBack()) {
        await input.ensureSocket();
      }
      return { kind: "aborted" };
    }
    return { kind: "status", status: checked };
  } finally {
    offReach();
    input.stopped.removeEventListener("abort", abortPrewarm);
    input.lifetime.removeEventListener("abort", abortPrewarm);
  }
}
