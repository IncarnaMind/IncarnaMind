/**
 * Single-sentence checks for ACP-only programs (Antigravity, Goose, Gemini CLI, Cursor CLI,
 * Copilot CLI, Custom ACP — `noteConversation: true`, `sealedCheck` absent) (#4265).
 *
 * Delegates through the Note's own-AI conversation path (`ownAiConversations.askNarrow`) with the
 * same `SingleSentenceCheckScope` narrowing and code confirmation as `ownRun.ts`, inheriting the
 * Note's conversation mode (Acts / Asks first), model, warm ACP session pool, ask-card handling,
 * and `<preloaded-check-data>` offer. The whole Note's Check on these programs goes the same way
 * (./conversationNoteCheck, #4343).
 */
import { translate } from "../../shared/i18n";
import type { OwnAiClient, OwnAiRunner } from "../adapters";
import type { ConversationOnly } from "../answers/checks/itemTypes";
import type { OwnAiNarrowOutcome, SingleSentenceCheckScope } from "../answers/checks/narrowCheck";
import {
  type AgentPairing,
  NOTE_MODES,
  type NoteMode,
  type NoteRequestInput,
  type NoteTurnEvent,
  type OwnAiCheckStart,
} from "../api";
import type { Consent } from "../consent";
import type { createEventHub } from "../events";
import type { Language } from "../language";
import type { Database } from "../storage";
import { AGENT_CLIENT_DEFINITIONS } from "./clientDefinitions";
import { isNoteConversationClient, isSealedCheckClient } from "./clients";
import { createConversationNoteChecks, isCheckRequest } from "./conversationNoteCheck";
import { type Agents, serviceOf } from "./index";
import type { OwnAiConversations } from "./ownAiConversations";
import { toCheckProblem } from "./ownCheckProblems";

const NARROW_ACP_REQUEST =
  "Check the one sentence given in the preloaded check task against the shared Documents and call report_check with your verdict. Reply with one short line once reported.";

export interface AcpNarrowChecksOptions {
  runner: OwnAiRunner | undefined;
  db: Database;
  agents: Pick<Agents, "askable" | "oneOffUses">;
  consent: Consent;
  localOnly(): boolean;
  isBusy(mindId: string): boolean;
  conversations: Pick<
    OwnAiConversations,
    "ask" | "askNarrow" | "modeFor" | "now" | "stop" | "discard" | "turnsForMind"
  >;
  events: Pick<ReturnType<typeof createEventHub>, "on" | "emit">;
  language(): Language;
  /** Programs seen installed on this computer before. */
  everInstalled: ReadonlySet<string>;
  /** Whether sentences of the Note still wait for a result. */
  unfinished(mindId: string): boolean;
}

export function createAcpNarrowChecks(options: AcpNarrowChecksOptions) {
  const running = new Set<string>();
  const { conversations, events } = options;

  /** The User's programs that check only in a Note's conversation, as they come for this Note. */
  const conversationCandidates = (mindId: string) =>
    options.agents.askable(mindId, undefined, { hosted: true }).flatMap((pairing) => {
      const client = pairing.client;
      if (!client || !isNoteConversationClient(client) || isSealedCheckClient(client)) return [];
      if (!options.consent.allows("hosted-agents", serviceOf(pairing))) return [];
      return [{ pairing, client: client as OwnAiClient }];
    });

  const installedCandidates = async (mindId: string) => {
    const installed: AgentPairing[] = [];
    for (const each of conversationCandidates(mindId)) {
      if (await options.runner?.installed(each.client)) installed.push(each.pairing);
    }
    return installed;
  };

  const whole = createConversationNoteChecks({
    candidates: installedCandidates,
    ask: (input) => conversations.ask(input),
    words: () => translate(options.language(), "checks.inConversation.request"),
    turnNow: (conversationId) => conversations.now(conversationId),
    turnsForMind: (mindId) => conversations.turnsForMind(mindId),
    stop: (conversationId) => conversations.stop(conversationId),
    discard: (conversationId, turnId) => conversations.discard(conversationId, turnId),
    onTurn: (listener) => events.on("agents.noteTurn", listener),
    onConversationsChanged: (listener) => events.on("agents.noteConversationsChanged", listener),
    started: (event) => events.emit("agents.ownCheckStarted", event),
    ended: (end) => {
      options.agents.oneOffUses.ended(end.mindId);
      events.emit("agents.ownCheck", end);
    },
    quiet: (event) => events.emit("agents.ownCheckQuiet", event),
    unfinished: options.unfinished,
    now: () => new Date().toISOString(),
  });

  const resolveInheritedMode = (mindId: string, pairingId: string): NoteMode | undefined => {
    const pending = conversations.modeFor("", pairingId, mindId);
    if (pending && (NOTE_MODES as readonly string[]).includes(pending)) return pending as NoteMode;
    const rows = options.db.all<{ conversation_id: string }>(
      `SELECT t.conversation_id FROM own_ai_turns t
       JOIN own_ai_conversations c ON c.id = t.conversation_id AND c.deleted_at IS NULL
       WHERE t.mind_id = ? AND c.pairing_id = ? AND t.deleted_at IS NULL
       ORDER BY t.created_at DESC, t.rowid DESC LIMIT 5`,
      [mindId, pairingId],
    );
    for (const row of rows) {
      const mode = conversations.modeFor(row.conversation_id, pairingId);
      if (mode && (NOTE_MODES as readonly string[]).includes(mode)) return mode as NoteMode;
    }
    return undefined;
  };

  return {
    isRunning: (mindId: string): boolean =>
      running.has(mindId) || whole.running().some((each) => each.mindId === mindId),

    /**
     * The Note's Check asked in its conversation, after `before`, the background Check's answer
     * (#4343): where no program of the User's runs one, or the one that does is missing, as a
     * single sentence's Check goes. Null when the answer before stands: no conversation program
     * takes it either, the missing background one still saying so.
     */
    async checkWhole(
      mindId: string,
      pairingId: string | undefined,
      again: boolean,
      before: OwnAiCheckStart,
      allDocuments = false,
    ): Promise<OwnAiCheckStart | null> {
      const missingBefore = before.kind === "problem" && before.problem === "missing";
      if (before.kind !== "link" && !missingBefore) return null;
      const started = await options.agents.oneOffUses.press(mindId, pairingId, () =>
        whole.check(mindId, pairingId, again, allDocuments),
      );
      if (started !== null || missingBefore) return started;
      const missing = conversationCandidates(mindId).find(
        (each) => pairingId === undefined || each.pairing.id === pairingId,
      );
      return missing ? { kind: "problem", pairing: missing.pairing, problem: "missing" } : null;
    },
    /** A request asked in a Note's conversation: one marked as a Check is the Note's Check. */
    ask: (input: NoteRequestInput) =>
      isCheckRequest(input) ? whole.ask(input) : conversations.ask(input),
    checkers: installedCandidates,
    stopWhole: (mindId: string, stopOptions?: { keepQueued?: boolean }): void =>
      whole.stop(mindId, stopOptions),
    runningWhole: () => whole.running(),
    wholeInProgress: whole.inProgress,

    /**
     * For a file, which no conversation checks: the User's program that checks only in a Note's
     * conversation, the asked one or the first installed, and the programs whose definitions run a
     * background Check, those installed or seen before, else all of them (#4343).
     */
    async conversationOnly(targetId: string, pairingId?: string): Promise<ConversationOnly | null> {
      const candidates = conversationCandidates(targetId).filter(
        (each) => pairingId === undefined || each.pairing.id === pairingId,
      );
      let first = candidates[0];
      for (const each of candidates) {
        if (await options.runner?.installed(each.client)) {
          first = each;
          break;
        }
      }
      if (!first) return null;
      const programs = AGENT_CLIENT_DEFINITIONS.filter((each) => isSealedCheckClient(each.id));
      const known: string[] = [];
      for (const each of programs) {
        const client = each.id;
        if (!isNoteConversationClient(client)) continue;
        if (options.everInstalled.has(client) || (await options.runner?.installed(client))) {
          known.push(each.name);
        }
      }
      return known.length > 0
        ? { agent: first.pairing.name, can: known, installed: true }
        : { agent: first.pairing.name, can: programs.map((each) => each.name), installed: false };
    },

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

      const candidates = conversationCandidates(mindId);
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
      const unsub = events.on("agents.noteTurn", (ev) => {
        if (!activeTurnId) buffered.push(ev);
        else inspect(ev);
      });
      const onAbort = () => {
        if (activeConversationId) conversations.stop(activeConversationId);
        finishWith(null);
      };
      signal.addEventListener("abort", onAbort, { once: true });

      try {
        if (!onReady(picked.pairing.name)) {
          return { kind: "done", landed: false, problem: null };
        }
        const mode = resolveInheritedMode(mindId, picked.pairing.id);
        const start = await conversations.askNarrow(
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
          if (start.kind === "started") conversations.stop(start.conversationId);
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
        const nowEv = conversations.now(start.conversationId);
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
