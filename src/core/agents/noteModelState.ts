import type { OwnAiClient, OwnAiModel } from "../adapters";
import { InvalidInputError } from "../errors";
import type { Database } from "../storage";
import * as notePairingModels from "./notePairingModels";
import {
  type ChosenModelEntry,
  type PendingModelEntry,
  setPendingByMind,
  storedModelIn,
} from "./notePendingChoices";

export interface NoteModelStateDeps {
  db: Database;
  newId: () => string;
  now: () => string;
  listed: ReadonlyMap<OwnAiClient, readonly OwnAiModel[]>;
  previouslyOffered: Map<OwnAiClient, Set<string>>;
  invalidatedClients: ReadonlySet<OwnAiClient>;
  chosenModels: Map<string, ChosenModelEntry>;
  pendingModels: Map<string, Map<string, PendingModelEntry>>;
  agentClient?: (pairingId: string) => OwnAiClient | null;
  modeled?: (conversationId: string | null, mindId: string | null) => void;
}

/**
 * Pairing-bound model choice resolution and blank-to-conversation handoff (#4104, #4442):
 * choices stay bound to the pairing whose list they came from and survive empty/invalidated lists.
 */
export function createNoteModelState(deps: NoteModelStateDeps) {
  const modelsForPairing = (pairingId: string, client: OwnAiClient): readonly OwnAiModel[] =>
    deps.listed.get(client) ??
    (deps.invalidatedClients.has(client)
      ? []
      : (notePairingModels.read(deps.db, pairingId)?.models ?? []));

  const offersFor = (pairingId: string, client: OwnAiClient, model: string) =>
    modelsForPairing(pairingId, client).some((each) => each.value === model);

  const wasOffered = (client: OwnAiClient, model: string) =>
    deps.previouslyOffered.get(client)?.has(model) === true;

  const canChooseFor = (pairingId: string, client: OwnAiClient, model: string): boolean => {
    const current = modelsForPairing(pairingId, client);
    if (current.length > 0) return current.some((each) => each.value === model);
    return (
      wasOffered(client, model) ||
      (notePairingModels.read(deps.db, pairingId)?.models.some((each) => each.value === model) ??
        false)
    );
  };

  const resolveExplicit = (
    pairingId: string,
    client: OwnAiClient,
    requested: string | undefined,
  ): string | undefined => {
    if (requested === undefined) return undefined;
    if (offersFor(pairingId, client, requested)) return requested;
    if (wasOffered(client, requested)) return undefined;
    throw new InvalidInputError({ key: "error.agent.askRequest" });
  };

  const resolveStored = (
    mindId: string,
    conversationId: string | null,
    pairingId: string,
    client: OwnAiClient,
  ): string | undefined => {
    const stored =
      storedModelIn(deps.chosenModels, deps.pendingModels, mindId, conversationId, pairingId) ??
      notePairingModels.read(deps.db, pairingId)?.chosenModel ??
      null;
    if (stored === null) return undefined;
    const currentList = deps.listed.get(client);
    if (
      currentList &&
      currentList.length > 0 &&
      !currentList.some((each) => each.value === stored)
    ) {
      if (conversationId !== null) deps.chosenModels.delete(conversationId);
      else setPendingByMind(deps.pendingModels, mindId, pairingId, null);
      notePairingModels.saveChosenModel(deps.db, deps.newId, deps.now(), pairingId, null);
      deps.modeled?.(conversationId, mindId);
      deps.modeled?.(null, null);
      return undefined;
    }
    return stored;
  };

  const movePending = (mindId: string, conversationId: string, pairingId: string): boolean => {
    const pending = deps.pendingModels.get(mindId)?.get(pairingId);
    if (!pending) return false;
    setPendingByMind(deps.pendingModels, mindId, pairingId, null);
    if (!deps.chosenModels.has(conversationId)) {
      deps.chosenModels.set(conversationId, {
        pairingId,
        client: pending.client,
        model: pending.model,
      });
    }
    deps.modeled?.(conversationId, mindId);
    deps.modeled?.(null, mindId);
    return true;
  };

  const syncBlankOnBegin = (
    mindId: string,
    conversationId: string,
    pairingId: string,
    client: OwnAiClient,
    explicitRequested: string | undefined,
    effectiveModel: string | undefined,
  ): void => {
    movePending(mindId, conversationId, pairingId);
    if (explicitRequested !== undefined) {
      if (effectiveModel !== undefined) {
        deps.chosenModels.set(conversationId, { pairingId, client, model: effectiveModel });
      } else {
        deps.chosenModels.delete(conversationId);
      }
    } else if (effectiveModel !== undefined && !deps.chosenModels.has(conversationId)) {
      deps.chosenModels.set(conversationId, { pairingId, client, model: effectiveModel });
    }
  };

  const rememberSaved = (pairingIds: readonly string[], client?: OwnAiClient): void => {
    for (const pairingId of pairingIds) {
      const saved = notePairingModels.read(deps.db, pairingId)?.models;
      if (!saved || saved.length === 0) continue;
      const target = client ?? deps.agentClient?.(pairingId);
      if (!target) continue;
      let seen = deps.previouslyOffered.get(target);
      if (!seen) {
        seen = new Set<string>();
        deps.previouslyOffered.set(target, seen);
      }
      for (const each of saved) seen.add(each.value);
    }
  };

  return {
    offersFor,
    wasOffered,
    canChooseFor,
    rememberSaved,
    resolveExplicit,
    resolveStored,
    movePending,
    syncBlankOnBegin,
  };
}
