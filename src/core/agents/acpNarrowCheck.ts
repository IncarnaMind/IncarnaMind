/**
 * Single-sentence checks for ACP-only programs (Antigravity, Goose, Gemini CLI, Cursor CLI,
 * Copilot CLI, Custom ACP — `noteConversation: true`, `sealedCheck` absent) (#4265).
 *
 * Delegates through the Note's own-AI conversation path (`ownAiConversations.askNarrow`) with the
 * same `SingleSentenceCheckScope` narrowing and code confirmation as `ownRun.ts`, inheriting the
 * Note's conversation mode (Acts / Asks first), model, warm ACP session pool, ask-card handling,
 * and `<preloaded-check-data>` offer.
 */
import type { OwnAiClient, OwnAiRunner } from "../adapters";
import type { OwnAiNarrowOutcome, SingleSentenceCheckScope } from "../answers/checks/narrowCheck";
import {
  type AgentPairing,
  NOTE_MODES,
  type NoteMode,
  type NoteRequestInput,
  type NoteRequestStart,
  type NoteTurnEvent,
  type NoteTurnProblem,
  type OwnAiCheckProblem,
} from "../api";
import type { Consent } from "../consent";
import type { Database } from "../storage";
import { isNoteConversationClient, isSealedCheckClient } from "./clients";
import { serviceOf } from "./index";

const NARROW_ACP_REQUEST =
  "Check the one sentence given in the preloaded check task against the shared Documents and call report_check with your verdict. Reply with one short line once reported.";

function toCheckProblem(problem: NoteTurnProblem | null | undefined): OwnAiCheckProblem {
  switch (problem) {
    case "signed-out":
    case "plan-limit":
    case "billing":
    case "timeout":
    case "stalled":
    case "no-answer":
    case "access":
    case "beyond-reach":
    case "isolation":
    case "too-old":
    case "missing":
    case "unreachable":
      return problem;
    default:
      return "failed";
  }
}

export interface AcpNarrowChecksOptions {
  runner: OwnAiRunner | undefined;
  db: Database;
  askable(mindId: string): AgentPairing[];
  consent: Consent;
  localOnly(): boolean;
  isBusy(mindId: string): boolean;
  askNarrow(input: NoteRequestInput, narrow: SingleSentenceCheckScope): Promise<NoteRequestStart>;
  modeFor(conversationId: string, pairingId: string): string | undefined;
  turnNow(conversationId: string): NoteTurnEvent | null;
  stop(conversationId: string): void;
  onTurn(listener: (event: NoteTurnEvent) => void): () => void;
}

export function createAcpNarrowChecks(options: AcpNarrowChecksOptions) {
  const running = new Set<string>();

  const resolveInheritedMode = (mindId: string, pairingId: string): NoteMode | undefined => {
    const pending = options.modeFor("", pairingId);
    if (pending && (NOTE_MODES as readonly string[]).includes(pending)) return pending as NoteMode;
    const rows = options.db.all<{ conversation_id: string }>(
      `SELECT t.conversation_id FROM own_ai_turns t
       JOIN own_ai_conversations c ON c.id = t.conversation_id AND c.deleted_at IS NULL
       WHERE t.mind_id = ? AND c.pairing_id = ? AND t.deleted_at IS NULL
       ORDER BY t.created_at DESC, t.rowid DESC LIMIT 5`,
      [mindId, pairingId],
    );
    for (const row of rows) {
      const mode = options.modeFor(row.conversation_id, pairingId);
      if (mode && (NOTE_MODES as readonly string[]).includes(mode)) return mode as NoteMode;
    }
    return undefined;
  };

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
      for (const each of candidates) {
        if (signal.aborted) return { kind: "stopped" };
        if (await runner.installed(each.client)) {
          picked = each;
          break;
        }
      }
      if (!picked) {
        const first = candidates[0];
        return first
          ? { kind: "problem", pairing: first.pairing, problem: "missing" }
          : { kind: "no-own-ai" };
      }
      if (options.isBusy(mindId) || running.has(mindId)) return { kind: "running" };

      running.add(mindId);
      let activeConversationId: string | null = null;
      let activeTurnId: string | null = null;
      const buffered: NoteTurnEvent[] = [];
      let settled = false;
      let resolveDone!: (ev: NoteTurnEvent | null) => void;
      const donePromise = new Promise<NoteTurnEvent | null>((resolve) => {
        resolveDone = resolve;
      });
      const finishWith = (ev: NoteTurnEvent | null) => {
        if (settled) return;
        settled = true;
        resolveDone(ev);
      };
      const inspect = (ev: NoteTurnEvent) => {
        if (ev.turnId !== activeTurnId) return;
        if (ev.state !== "working") finishWith(ev);
      };
      const unsub = options.onTurn((ev) => {
        if (!activeTurnId) buffered.push(ev);
        else inspect(ev);
      });
      const onAbort = () => {
        if (activeConversationId) options.stop(activeConversationId);
        finishWith(null);
      };
      signal.addEventListener("abort", onAbort, { once: true });

      try {
        if (!onReady(picked.pairing.name)) {
          return { kind: "done", landed: false, problem: null };
        }
        const mode = resolveInheritedMode(mindId, picked.pairing.id);
        const start = await options.askNarrow(
          {
            mindId,
            pairingId: picked.pairing.id,
            words: NARROW_ACP_REQUEST,
            conversationId: null,
            ...(mode && { mode }),
          },
          narrow,
        );
        if (signal.aborted) {
          if (start.kind === "started") options.stop(start.conversationId);
          return { kind: "stopped" };
        }
        if (start.kind === "busy") return { kind: "running" };
        if (start.kind === "problem") {
          if (start.problem === "local-mode") return { kind: "local-mode" };
          return {
            kind: "done",
            landed: false,
            problem: toCheckProblem(start.problem),
            pairing: picked.pairing,
          };
        }
        if (start.kind !== "started") {
          return { kind: "done", landed: false, problem: "failed", pairing: picked.pairing };
        }

        activeConversationId = start.conversationId;
        activeTurnId = start.turnId;
        for (const ev of buffered) inspect(ev);
        buffered.length = 0;
        const nowEv = options.turnNow(start.conversationId);
        if (nowEv) inspect(nowEv);

        const finalEv = await donePromise;
        if (signal.aborted || !finalEv || finalEv.state === "stopped") return { kind: "stopped" };
        if (finalEv.state === "landed") {
          return { kind: "done", landed: true, problem: null, pairing: picked.pairing };
        }
        if (finalEv.problem === "local-mode") return { kind: "local-mode" };
        return {
          kind: "done",
          landed: false,
          problem: toCheckProblem(finalEv.problem),
          pairing: picked.pairing,
        };
      } finally {
        signal.removeEventListener("abort", onAbort);
        unsub();
        running.delete(mindId);
      }
    },
  };
}
