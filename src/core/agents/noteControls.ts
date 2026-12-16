/**
 * Model and permission-mode controls for a Note's conversation (#3677, #3765, #4442): combines
 * live session state with per-connection models/own mode and per-conversation chosen mode.
 */
import type { OwnAiClient, OwnAiModel, OwnAiRunner } from "../adapters";
import { type AgentClientId, type AgentPairing, NOTE_MODES, type NoteMode } from "../api";
import { InvalidInputError } from "../errors";
import type { Database } from "../storage";
import * as notePairingModels from "./notePairingModels";

export const EMPTY_NOTE_MODELS = {
  pairingId: null as string | null,
  models: [] as readonly OwnAiModel[],
  chosenModel: null as string | null,
  ran: null as string | null,
  mode: null as string | null,
  chosen: false,
  refused: null as string | null,
};

export interface NoteControlsDeps {
  db: Database;
  newId: () => string;
  now: () => string;
  runner?: OwnAiRunner;
  modeAnswerMs: number;
  controlChars: RegExp;
  words: (value: unknown, max: number) => string;
  askable: (mindId: string) => readonly AgentPairing[];
  heldBack: (pairing: AgentPairing, mindId: string) => unknown;
  canRun: (pairing: AgentPairing) => boolean;
  clientOf: (pairing: AgentPairing) => OwnAiClient | null;
  defaultPairing: (askable: readonly AgentPairing[]) => Promise<AgentPairing | undefined>;
  conversationById: (
    id: string,
  ) => { id: string; pairing_id: string; chosen_mode: string | null } | null;
  saveConversationMode: (conversationId: string, mode: string | null) => void;
  latestConversationId: (mindId: string, pairingId?: string) => string | null;
  runningPairingOf: (conversationId: string) => AgentPairing | undefined;
  runningModeOf: (conversationId: string) => string | undefined;
  preflightReady: ReadonlySet<OwnAiClient>;
  invalidatedClients: ReadonlySet<OwnAiClient>;
  listed: ReadonlyMap<OwnAiClient, readonly OwnAiModel[]>;
  ranOn: ReadonlyMap<string, string>;
  chosenModels: Map<string, { pairingId: string; client: OwnAiClient; model: string }>;
  pendingModels: Map<string, Map<string, { client: OwnAiClient; model: string }>>;
  chosenModes: Map<string, string>;
  ownModes: ReadonlyMap<string, string>;
  lastOwnMode: ReadonlyMap<string, string>;
  pendingModes: Map<string, string>;
  modeBefore: Map<string, string | undefined>;
  modeHears: ReadonlyMap<string, (mode: string, restore?: boolean) => void>;
  refusedModes: Map<string, string>;
  modeAnswers: Map<string, () => void>;
  storedModelFor: (
    mindId: string,
    conversationId: string | null,
    pairingId: string,
  ) => string | null;
  offersFor: (pairingId: string, client: OwnAiClient, model: string) => boolean;
  dropClientState: (
    client?: OwnAiClient,
    opts?: { replaced?: boolean; invalidated?: boolean },
  ) => void;
  modeled?: (conversationId: string | null, mindId: string | null) => void;
  moded: (conversationId: string | null, mindId: string) => void;
}

export function createNoteControls(deps: NoteControlsDeps) {
  const resolvePairingForBlank = async (
    askable: readonly AgentPairing[],
    pairingId?: string | null,
  ): Promise<AgentPairing | undefined> =>
    typeof pairingId === "string" && pairingId !== ""
      ? askable.find((each) => each.id === pairingId && deps.canRun(each))
      : deps.defaultPairing(askable);

  return {
    async models(
      mindId: string,
      conversationId?: string | null,
      pairingId?: string | null,
    ): Promise<{
      pairingId: string | null;
      client?: AgentClientId | null;
      models: readonly OwnAiModel[];
      chosenModel: string | null;
      ran: string | null;
      mode: string | null;
      chosen: boolean;
      refused: string | null;
      offeredModes?: readonly NoteMode[];
    }> {
      if (
        deps.listed.size === 0 &&
        deps.chosenModels.size === 0 &&
        deps.pendingModels.size === 0 &&
        deps.ownModes.size === 0 &&
        deps.chosenModes.size === 0 &&
        deps.pendingModes.size === 0 &&
        deps.lastOwnMode.size === 0 &&
        !notePairingModels.hasAny(deps.db) &&
        deps.db.get<{ found: number }>(
          "SELECT 1 AS found FROM own_ai_conversations WHERE chosen_mode IS NOT NULL AND deleted_at IS NULL LIMIT 1",
        ) === undefined
      ) {
        return EMPTY_NOTE_MODELS;
      }
      const existing =
        typeof conversationId === "string" ? deps.conversationById(conversationId) : null;
      const runPairing =
        typeof conversationId === "string" ? deps.runningPairingOf(conversationId) : undefined;
      const askable = deps.askable(mindId);
      const pairing =
        runPairing ??
        (existing
          ? askable.find((each) => each.id === existing.pairing_id && deps.canRun(each))
          : undefined) ??
        (await resolvePairingForBlank(askable, pairingId));
      const client = pairing && deps.clientOf(pairing);
      if (client && deps.preflightReady.has(client) && deps.runner?.preflightFresh) {
        const fresh = await deps.runner.preflightFresh(client);
        if (!fresh) {
          const stillInstalled = await deps.runner.installed(client);
          deps.dropClientState(client, { replaced: stillInstalled, invalidated: true });
        }
      }
      if (!pairing || !client || deps.heldBack(pairing, mindId)) return EMPTY_NOTE_MODELS;
      const targetId =
        existing?.id ??
        (conversationId === undefined ? deps.latestConversationId(mindId, pairing.id) : null);
      const saved = notePairingModels.read(deps.db, pairing.id);
      const invalidated = deps.invalidatedClients.has(client);
      const models = deps.listed.get(client) ?? (invalidated ? [] : (saved?.models ?? []));
      const stored =
        deps.storedModelFor(mindId, conversationId === null ? null : targetId, pairing.id) ??
        (invalidated ? null : (saved?.chosenModel ?? null));
      const chosenModel =
        models.length === 0
          ? stored
          : stored !== null && models.some((each) => each.value === stored)
            ? stored
            : null;
      const ran =
        (targetId && deps.ranOn.get(targetId)) || (invalidated ? null : (saved?.ranModel ?? null));
      const picks = deps.runner?.choosesModes(client) === true;
      const offeredModes = picks ? (deps.runner?.offeredModes?.(client) ?? NOTE_MODES) : undefined;
      const savedOwnMode = saved?.ownMode ?? undefined;
      const modeMeta =
        offeredModes && offeredModes.length < NOTE_MODES.length ? { offeredModes } : {};
      const clientMeta = client !== "claude-code" ? { client } : {};
      if (conversationId === null) {
        const chosen = picks ? deps.pendingModes.get(pairing.id) : undefined;
        const own = deps.lastOwnMode.get(pairing.id) ?? savedOwnMode;
        return {
          pairingId: pairing.id,
          ...clientMeta,
          models,
          chosenModel,
          ran,
          mode: picks ? (chosen ?? own ?? null) : null,
          chosen: picks && chosen !== undefined,
          refused: null,
          ...modeMeta,
        };
      }
      const targetConv =
        targetId === existing?.id
          ? existing
          : targetId !== null
            ? deps.conversationById(targetId)
            : null;
      const savedConvMode =
        picks &&
        targetConv?.chosen_mode &&
        (offeredModes ?? NOTE_MODES).includes(targetConv.chosen_mode as NoteMode)
          ? targetConv.chosen_mode
          : undefined;
      const chosen = picks
        ? ((targetId ? deps.chosenModes.get(targetId) : undefined) ?? savedConvMode)
        : undefined;
      const own =
        (targetId ? deps.runningModeOf(targetId) : undefined) ??
        (targetId ? deps.ownModes.get(targetId) : undefined) ??
        deps.lastOwnMode.get(pairing.id) ??
        savedOwnMode;
      return {
        pairingId: pairing.id,
        ...clientMeta,
        models,
        chosenModel,
        ran,
        mode: picks ? (chosen ?? own ?? null) : null,
        chosen: picks && chosen !== undefined,
        refused: picks ? ((targetId && deps.refusedModes.get(targetId)) ?? null) : null,
        ...modeMeta,
      };
    },

    async chooseModel(
      mindId: string,
      conversationId: string | null,
      model: string | null,
      pairingId?: string | null,
    ): Promise<void> {
      const cleaned = model === null ? null : deps.words(model, 100);
      if (cleaned !== null && (cleaned === "" || deps.controlChars.test(cleaned))) {
        throw new InvalidInputError({ key: "error.agent.askRequest" });
      }
      const askable = deps.askable(mindId);
      let pairing: AgentPairing | undefined;
      if (conversationId === null) {
        pairing = await resolvePairingForBlank(askable, pairingId);
      } else {
        const conversation = deps.conversationById(conversationId);
        if (!conversation) return;
        pairing =
          deps.runningPairingOf(conversation.id) ??
          askable.find((each) => each.id === conversation.pairing_id && deps.canRun(each));
      }
      const client = pairing && deps.clientOf(pairing);
      if (!pairing || !client) return;
      if (cleaned !== null && !deps.offersFor(pairing.id, client, cleaned)) {
        throw new InvalidInputError({ key: "error.agent.askRequest" });
      }
      if (conversationId === null) {
        if (cleaned === null) {
          const byPairing = deps.pendingModels.get(mindId);
          if (byPairing) {
            byPairing.delete(pairing.id);
            if (byPairing.size === 0) deps.pendingModels.delete(mindId);
          }
        } else {
          let byPairing = deps.pendingModels.get(mindId);
          if (!byPairing) {
            byPairing = new Map();
            deps.pendingModels.set(mindId, byPairing);
          }
          byPairing.set(pairing.id, { client, model: cleaned });
        }
      } else if (cleaned === null) {
        deps.chosenModels.delete(conversationId);
      } else {
        deps.chosenModels.set(conversationId, { pairingId: pairing.id, client, model: cleaned });
      }
      notePairingModels.saveChosenModel(deps.db, deps.newId, deps.now(), pairing.id, cleaned);
      deps.modeled?.(conversationId, mindId);
      deps.modeled?.(null, null);
    },

    async chooseMode(
      mindId: string,
      conversationId: string | null,
      mode: string | null,
      pairingId?: string | null,
    ): Promise<void> {
      const askable = deps.askable(mindId);
      const offeredFor = (targetClient: OwnAiClient): readonly string[] =>
        deps.runner?.offeredModes?.(targetClient) ?? NOTE_MODES;
      if (conversationId === null) {
        const pairing = await resolvePairingForBlank(askable, pairingId);
        const client = pairing && deps.clientOf(pairing);
        if (!pairing || !client || !deps.runner?.choosesModes(client)) return;
        if (mode !== null && !offeredFor(client).includes(mode)) return;
        if (mode === null) deps.pendingModes.delete(pairing.id);
        else deps.pendingModes.set(pairing.id, mode);
        deps.moded(null, mindId);
        return;
      }
      const conversation = deps.conversationById(conversationId);
      if (!conversation) return;
      const pairing =
        deps.runningPairingOf(conversation.id) ??
        askable.find((each) => each.id === conversation.pairing_id && deps.canRun(each));
      const client = pairing && deps.clientOf(pairing);
      if (!client || !deps.runner?.choosesModes(client)) return;
      if (mode !== null && !offeredFor(client).includes(mode)) return;
      const before = deps.chosenModes.get(conversation.id);
      deps.refusedModes.delete(conversation.id);
      if (mode === null) deps.chosenModes.delete(conversation.id);
      else deps.chosenModes.set(conversation.id, mode);
      deps.saveConversationMode(conversation.id, mode);
      deps.moded(conversation.id, mindId);
      const told =
        mode ?? deps.ownModes.get(conversation.id) ?? deps.lastOwnMode.get(conversation.pairing_id);
      const hear = deps.modeHears.get(conversation.id);
      if (!hear || (told === undefined && (mode !== null || client === "claude-code"))) return;
      deps.modeBefore.set(conversation.id, before);
      deps.modeAnswers.get(conversation.id)?.();
      await new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(timer);
          if (deps.modeAnswers.get(conversation.id) === done) {
            deps.modeAnswers.delete(conversation.id);
          }
          resolve();
        };
        const timer = setTimeout(done, deps.modeAnswerMs);
        deps.modeAnswers.set(conversation.id, done);
        hear(told ?? "", mode === null);
      });
    },
  };
}
