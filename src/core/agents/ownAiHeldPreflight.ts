/**
 * Note-conversation preflight helpers for `ownAiConversations` (#4213): wraps `checkAskStatusWithWarm`
 * with shared warm-lease cleanup and coordinates a held follow-up run (started after Stop during
 * preflight) with any active single-flight verification so it never races another Note's entry.
 */
import type { OwnAiClient, OwnAiRunner } from "../adapters";
import type { AgentPairing, NoteTurnProblem } from "../api";
import {
  type AskStatusCheckResult,
  type ClientPreflightFlight,
  type ClientPreflightFlightResult,
  resolveHeldClientPreflight,
} from "./ownAiClientFlight";
import { checkAskStatusWithWarm, recheckHeldKeptPreflight } from "./ownAiKeptPreflight";

export interface HeldRunPreflightController {
  prepare(): Promise<
    { kind: "ready" } | { kind: "stopped" } | { kind: "failed"; problem: NoteTurnProblem }
  >;
  needsVerify(): boolean;
  markVerified(): void;
  recheck(): Promise<boolean>;
  releaseAborted(): void;
}

export interface ConversationPreflightToolkit {
  createFlight(client: OwnAiClient): {
    set(flight: ClientPreflightFlight | null): void;
    release(outcome: ClientPreflightFlightResult): void;
  };
  checkStatus(input: {
    runner: OwnAiRunner;
    pairing: AgentPairing;
    client: OwnAiClient;
    conversationId: string;
    mindId: string;
    stopSignal: AbortSignal;
    ensureSocket: () => Promise<boolean>;
    allowKeptPreflight: boolean;
    hasOtherRunning?: () => boolean;
  }): Promise<AskStatusCheckResult>;
  createHeldRun(input: {
    runner: OwnAiRunner;
    pairing: AgentPairing;
    client: OwnAiClient;
    conversationId: string;
    mindId: string;
    signal: AbortSignal;
    onReachCheck: () => boolean;
  }): HeldRunPreflightController;
}

export function createConversationPreflightToolkit<
  TEntry extends { inUse: boolean; conversationId: string },
>(deps: {
  lifetime: AbortSignal;
  verifying: Map<OwnAiClient, ClientPreflightFlight>;
  preflightReady: Set<OwnAiClient>;
  everInstalled: Set<OwnAiClient>;
  everWarm: Set<OwnAiClient>;
  warmLeases: Map<string, TEntry>;
  isRunning: (conversationId: string) => boolean;
  isPrewarmable: (client: OwnAiClient) => boolean;
  isTickedOnly?: (pairing: AgentPairing) => boolean;
  heldBack: (pairing: AgentPairing, mindId: string) => unknown;
  onReachChange: (listener: () => void) => () => void;
  ensureReachable?: () => Promise<void>;
  createPrewarm: (
    pairingId: string,
    client: OwnAiClient,
    conversationId: string,
    mindId: string,
  ) => { entry: TEntry; warm: NonNullable<Parameters<OwnAiRunner["status"]>[1]> } | null;
  closeLeaseEntry: (entry: TEntry) => Promise<void>;
  invalidate: (client: OwnAiClient) => void;
}): ConversationPreflightToolkit {
  const checkStatus: ConversationPreflightToolkit["checkStatus"] = ({
    runner,
    pairing,
    client,
    conversationId,
    mindId,
    stopSignal,
    ensureSocket,
    allowKeptPreflight,
    hasOtherRunning = () => deps.isRunning(conversationId),
  }) =>
    checkAskStatusWithWarm({
      runner,
      client,
      conversationId,
      allowKeptPreflight,
      stopped: stopSignal,
      lifetime: deps.lifetime,
      onReachChange: deps.onReachChange,
      isHeldBack: () => deps.heldBack(pairing, mindId) !== null,
      canPrewarm: deps.isPrewarmable(client),
      ensureSocket,
      createPrewarm: () => deps.createPrewarm(pairing.id, client, conversationId, mindId),
      closeUnusedPrewarm: async (entry) => {
        await deps.closeLeaseEntry(entry);
        const hasOtherLive =
          hasOtherRunning() ||
          [...deps.warmLeases.values()].some((each) => each.conversationId === conversationId);
        if (!hasOtherLive) {
          await runner.closeWarm?.(client, conversationId)?.catch(() => undefined);
        }
      },
    });

  return {
    createFlight(client) {
      let flight: ClientPreflightFlight | null = null;
      return {
        set(next) {
          flight = next;
        },
        release(outcome) {
          if (!flight) return;
          const owned = flight;
          flight = null;
          if (deps.verifying.get(client) === owned) deps.verifying.delete(client);
          owned.settle(outcome);
        },
      };
    },
    checkStatus,
    createHeldRun({ runner, pairing, client, conversationId, mindId, signal, onReachCheck }) {
      let flight: ClientPreflightFlight | null = null;
      let fromKeptPass = false;
      let verified = false;
      const release = (outcome: ClientPreflightFlightResult) => {
        if (!flight) return;
        const owned = flight;
        flight = null;
        if (deps.verifying.get(client) === owned) deps.verifying.delete(client);
        owned.settle(outcome);
      };
      const ensureSocket = () =>
        deps.ensureReachable
          ? deps.ensureReachable().then(
              () => true,
              () => false,
            )
          : Promise.resolve(true);
      const checkHeldStatus = (allowKeptPreflight: boolean) =>
        checkStatus({
          runner,
          pairing,
          client,
          conversationId,
          mindId,
          stopSignal: signal,
          ensureSocket,
          allowKeptPreflight,
          hasOtherRunning: () => false,
        });
      const markReady = () => {
        deps.preflightReady.add(client);
        deps.everWarm.add(client);
      };
      return {
        async prepare() {
          const offReach = deps.onReachChange(() => {
            onReachCheck();
          });
          const outcome = await resolveHeldClientPreflight({
            client,
            verifying: deps.verifying,
            isReady: () => deps.preflightReady.has(client),
            stopped: signal,
            wasPreviouslyKnown: () =>
              deps.everInstalled.has(client) ||
              deps.everWarm.has(client) ||
              deps.isTickedOnly?.(pairing) === true,
            checkStatus: () => checkHeldStatus(true),
            onVerified: markReady,
          }).finally(offReach);
          if (onReachCheck() || signal.aborted || outcome.kind === "stopped") {
            release({ kind: "aborted" });
            return { kind: "stopped" };
          }
          if (outcome.kind === "failed") return { kind: "failed", problem: outcome.problem };
          flight = outcome.flight;
          fromKeptPass = outcome.fromKeptPreflight;
          return { kind: "ready" };
        },
        needsVerify: () => fromKeptPass && !verified,
        markVerified() {
          if (!fromKeptPass) return;
          verified = true;
          release({ kind: "verified" });
        },
        recheck: () =>
          recheckHeldKeptPreflight({
            invalidate: () => deps.invalidate(client),
            checkLiveStatus: () => checkHeldStatus(false),
            onVerified: () => {
              markReady();
              verified = true;
              release({ kind: "verified" });
            },
            onFlightOutcome: release,
          }),
        releaseAborted() {
          release({ kind: "aborted" });
        },
      };
    },
  };
}
