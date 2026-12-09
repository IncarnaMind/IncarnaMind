/**
 * Single-sentence checks for ACP-only programs (Antigravity, Goose, Gemini CLI, Cursor CLI,
 * Copilot CLI, Custom ACP — `noteConversation: true`, `sealedCheck` absent) (#4265).
 *
 * Uses the same `SingleSentenceCheckScope` narrowing and code confirmation as `ownRun.ts`, delivered
 * through a one-shot `conversationGrant` with `prepareCheckTask` (`<preloaded-check-data>`) so the
 * program can call `report_check` directly without a second judge or second rule set.
 */
import { randomUUID } from "node:crypto";
import type { Logger, OwnAiClient, OwnAiRunner } from "../adapters";
import type { OwnAiNarrowOutcome, SingleSentenceCheckScope } from "../answers/checks/narrowCheck";
import type { AgentLaunch, AgentPairing, OwnAiCheckProblem } from "../api";
import type { Consent } from "../consent";
import type { Language } from "../language";
import type { ConversationHears, ConversationRun } from "./askedChecks";
import { isNoteConversationClient, isSealedCheckClient } from "./clients";
import { serviceOf } from "./index";
import { createTurnChecks } from "./noteCheckShares";
import { instructionsOf, promptOf } from "./noteRequestPrompt";
import { PROBLEM_OF } from "./ownCheckProblems";
import { buildPreloadChecks } from "./preloadCheckTask";
import { type RequestTraceStore, traceBackgroundCheck, traceForRun } from "./requestTrace";

const NARROW_ACP_REQUEST =
  "Check the one sentence given in the preloaded check task against the shared Documents and call report_check with your verdict. Reply with one short line once reported.";

export interface AcpNarrowChecksOptions {
  runner: OwnAiRunner | undefined;
  requestTraces?: RequestTraceStore;
  askable(mindId: string): AgentPairing[];
  ensureReachable(): Promise<void>;
  conversationGrant(
    pairingId: string,
    front: ConversationRun["front"],
    hears?: ConversationHears,
  ): {
    launch: AgentLaunch;
    waitForToolsListed?(signal: AbortSignal, fresh?: boolean): Promise<void>;
    prepareCheckTask?(): Promise<string | null>;
    deliverPreloadedCheckTask?(record?: boolean): string | null;
    end(): Promise<void>;
  };
  titleOf(mindId: string): string;
  language(): Language | null;
  consent: Consent;
  localOnly(): boolean;
  isBusy(mindId: string): Promise<boolean> | boolean;
  log: Logger;
}

export function createAcpNarrowChecks(options: AcpNarrowChecksOptions) {
  const running = new Set<string>();

  return {
    isRunning: (mindId: string): boolean => running.has(mindId),

    async checkNarrowed(input: {
      mindId: string;
      narrow: SingleSentenceCheckScope;
      signal: AbortSignal;
      onReady(agentName: string): boolean;
    }): Promise<OwnAiNarrowOutcome> {
      const { mindId, narrow, signal, onReady } = input;
      if (options.localOnly()) return { kind: "local-mode" };
      const { runner } = options;
      if (!runner) return { kind: "no-own-ai" };

      const candidates = options.askable(mindId).flatMap((pairing) => {
        const client = pairing.client;
        if (!client || !isNoteConversationClient(client) || isSealedCheckClient(client)) return [];
        if (!options.consent.allows("hosted-agents", serviceOf(pairing))) return [];
        return [{ pairing, client: client as OwnAiClient }];
      });
      if (candidates.length === 0) return { kind: "no-own-ai" };

      let picked: { pairing: AgentPairing; client: OwnAiClient } | null = null;
      let firstProblem: OwnAiCheckProblem | null = null;
      for (const each of candidates) {
        if (signal.aborted) return { kind: "stopped" };
        const installed = await runner.installed(each.client);
        if (!installed) {
          firstProblem ??= "failed";
          continue;
        }
        const status = await runner.status(each.client);
        if (status.kind === "ready") {
          picked = each;
          break;
        }
        firstProblem ??= status.kind === "signed-out" ? "signed-out" : "failed";
      }
      if (!picked) {
        return { kind: "done", landed: false, problem: firstProblem ?? "failed" };
      }
      if ((await options.isBusy(mindId)) || running.has(mindId)) return { kind: "running" };

      running.add(mindId);
      const runId = randomUUID();
      const conversationKey = `narrow-check-${runId}`;
      const checkRunPrefix = `narrow-${runId}:`;
      await options.ensureReachable();
      const turnChecks = createTurnChecks({ log: options.log });
      let landed = false;
      let stopped = false;
      const onAbort = () => {
        stopped = true;
      };
      signal.addEventListener("abort", onAbort, { once: true });
      const traceChannel = traceBackgroundCheck(
        options,
        mindId,
        picked.pairing.id,
        picked.client,
        signal,
      );
      const rootTrace = traceChannel?.current();
      const runTrace =
        traceChannel && rootTrace ? traceForRun(traceChannel, rootTrace, 1) : undefined;
      const hears: ConversationHears = {
        narrow,
        checkRunPrefix,
        requestTrace: () => runTrace?.current(),
        preloadChecks: () =>
          buildPreloadChecks(
            turnChecks,
            () => stopped || signal.aborted,
            signal,
            () => false,
          ),
        calling: () => ({
          own: new Set<string>(),
          asked: () => undefined,
          ended: () => undefined,
          stopped: () => stopped || signal.aborted,
          signal,
          checkShare: (targetId, create) => turnChecks.share(targetId, create),
          peekShare: (targetId) => turnChecks.peekShare(targetId),
          checkNumbering: (targetId) => turnChecks.numbering(targetId),
          onShareTask: (targetId, task) => turnChecks.claim(targetId, task),
          called: (call) => {
            if (call.tool === "report_check" && call.outcome === "done") landed = true;
          },
        }),
        called: (call) => {
          if (call.tool === "report_check" && call.outcome === "done") landed = true;
        },
      };

      const grant = options.conversationGrant(
        picked.pairing.id,
        { mindId, selection: null, words: "", folder: null },
        hears,
      );
      try {
        if (!onReady(picked.pairing.name)) {
          return { kind: "done", landed: false, problem: null };
        }
        const preloaded = await grant.prepareCheckTask?.();
        if (signal.aborted) return { kind: "stopped" };
        const lang = options.language();
        const title = options.titleOf(mindId);
        const buildPrompt = (recordDelivery: boolean) =>
          promptOf(
            title,
            mindId,
            NARROW_ACP_REQUEST,
            "",
            "",
            null,
            lang,
            false,
            null,
            false,
            false,
            preloaded
              ? (grant.deliverPreloadedCheckTask?.(recordDelivery) ?? preloaded)
              : undefined,
          );
        const end = await runner.run({
          client: picked.client,
          server: grant.launch,
          ...(grant.waitForToolsListed && { waitForToolsListed: grant.waitForToolsListed }),
          tools: "all",
          conversation: { key: conversationKey, sessionId: conversationKey, resume: false },
          own: { ask: async () => "deny" },
          ...(runTrace && { trace: runTrace }),
          instructions: instructionsOf(lang),
          prompt: buildPrompt(false),
          ...(preloaded && { deliverPrompt: () => buildPrompt(true) }),
          signal,
        });
        if (signal.aborted) return { kind: "stopped" };
        const problem: OwnAiCheckProblem | null =
          end.kind === "failed" ? (PROBLEM_OF[end.reason] ?? "failed") : null;
        rootTrace?.finish(landed ? "landed" : (problem ?? "nothing"));
        return { kind: "done", landed, problem };
      } finally {
        signal.removeEventListener("abort", onAbort);
        turnChecks.finish(false, checkRunPrefix);
        await grant.end().catch(() => undefined);
        await runner.purge(conversationKey).catch(() => undefined);
        running.delete(mindId);
      }
    },
  };
}
