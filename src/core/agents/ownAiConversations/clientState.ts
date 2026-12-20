import type { OwnAiClient, OwnAiModel } from "../../adapters";
import type { AgentPairing } from "../../api";
import type { Database } from "../../storage";
import type { createNoteModelState } from "../noteModelState";
import * as notePairingModels from "../notePairingModels";
import * as noteChoices from "../notePendingChoices";
import { canRun, clientOf } from "./constants";
import type { ConversationRow, OwnAiConversationsOptions } from "./types";

export interface ClientStateContext {
  options: OwnAiConversationsOptions;
  db: Database;
  listed: Map<OwnAiClient, readonly OwnAiModel[]>;
  preflightReady: Set<OwnAiClient>;
  invalidatedClients: Set<OwnAiClient>;
  everInstalled: Set<OwnAiClient>;
  modelsChecked: Set<OwnAiClient>;
  ranOn: Map<string, string>;
  lastOwnModel: Map<string, string>;
  chosenModels: Map<string, noteChoices.ChosenModelEntry>;
  pendingModels: Map<string, Map<string, noteChoices.PendingModelEntry>>;
  modelState: ReturnType<typeof createNoteModelState>;
  readonly conversationById: (conversationId: string) => ConversationRow | null;
  readonly closeWarmLeases: (filter?: {
    pairingId?: string;
    client?: OwnAiClient;
    conversationId?: string;
    idleOnly?: boolean;
  }) => Promise<void>;
}

export function createClientState(ctx: ClientStateContext) {
  const {
    options,
    db,
    listed,
    preflightReady,
    invalidatedClients,
    everInstalled,
    modelsChecked,
    ranOn,
    lastOwnModel,
    chosenModels,
    pendingModels,
    modelState,
  } = ctx;

  const storedModelFor = (mindId: string, conversationId: string | null, pairingId: string) =>
    noteChoices.storedModelIn(chosenModels, pendingModels, mindId, conversationId, pairingId);
  const dropStoredModelsForClient = (client?: OwnAiClient, keep?: ReadonlySet<string>) => {
    const changed = noteChoices.dropStoredModelsIn(chosenModels, pendingModels, client, keep);
    if (changed) options.modeled?.(null, null);
    return changed;
  };
  const dropClientState = (
    client?: OwnAiClient,
    opts?: { replaced?: boolean; invalidated?: boolean },
  ) => {
    if (client !== undefined) {
      preflightReady.delete(client);
      modelsChecked.delete(client);
      listed.delete(client);
      if (opts?.invalidated) invalidatedClients.add(client);
      noteChoices.deletePairingMapsForClient(
        ranOn,
        lastOwnModel,
        ctx.conversationById,
        options.agentClient,
        client,
      );
    } else {
      preflightReady.clear();
      modelsChecked.clear();
      listed.clear();
      ranOn.clear();
      lastOwnModel.clear();
    }
    if (opts?.replaced) {
      const pairingIds = notePairingModels
        .listPairingIds(db)
        .filter((id) => client === undefined || options.agentClient?.(id) === client);
      modelState.rememberSaved(pairingIds, client);
      notePairingModels.clearModels(db, options.now(), pairingIds, { keepChosen: true });
    }
    void ctx.closeWarmLeases({ ...(client !== undefined && { client }), idleOnly: true });
  };
  const invalidatePreflight = (client?: OwnAiClient) => {
    dropClientState(client);
    options.runner?.invalidatePreflight?.(client);
  };
  const hostedCandidates = (askable: readonly AgentPairing[]): AgentPairing[] => {
    const eligible = askable.filter((each) => canRun(each));
    const enabledList = options.isHostedEnabled
      ? eligible.filter((each) => options.isHostedEnabled?.(each) === true)
      : [];
    const enabledIds = new Set(enabledList.map((each) => each.id));
    const rest = eligible.filter(
      (each) =>
        !enabledIds.has(each.id) &&
        options.isHostedTakenBack?.(each) !== true &&
        options.isTickedOnly?.(each) !== true,
    );
    return [...enabledList, ...rest];
  };
  const isCandidateInstalled = async (
    client: OwnAiClient,
    alwaysCheckInstalled = false,
  ): Promise<{ installed: boolean; fresh: boolean }> => {
    const runner = options.runner;
    if (!runner) return { installed: false, fresh: false };
    if (preflightReady.has(client) && !alwaysCheckInstalled) {
      if (runner.preflightFresh) {
        const fresh = await runner.preflightFresh(client);
        if (fresh) return { installed: true, fresh: true };
        const stillInstalled = await runner.installed(client);
        if (stillInstalled) everInstalled.add(client);
        dropClientState(client, { replaced: stillInstalled, invalidated: true });
        return { installed: stillInstalled, fresh: false };
      }
      everInstalled.add(client);
      return { installed: true, fresh: true };
    }
    const present = await runner.installed(client);
    if (present) everInstalled.add(client);
    if (!present && preflightReady.has(client)) {
      dropClientState(client, { replaced: false, invalidated: true });
    }
    return { installed: present, fresh: false };
  };
  const availableHostedCandidates = async (
    askable: readonly AgentPairing[],
    alwaysCheckInstalled = true,
  ): Promise<AgentPairing[]> => {
    const candidates = hostedCandidates(askable);
    if (!options.runner || candidates.length === 0) return [];
    const clients = new Set<OwnAiClient>();
    for (const pairing of candidates) {
      const client = clientOf(pairing);
      if (client) clients.add(client);
    }
    const entries = await Promise.all(
      [...clients].map(async (client) => {
        const { installed } = await isCandidateInstalled(client, alwaysCheckInstalled);
        return [client, installed] as const;
      }),
    );
    const installed = new Map<OwnAiClient, boolean>(entries);
    return candidates.filter((pairing) => {
      const client = clientOf(pairing);
      return client !== null && installed.get(client) === true;
    });
  };
  const pickDefaultPairing = async (
    askable: readonly AgentPairing[],
  ): Promise<{
    pairing: AgentPairing;
    verifiedInstalled: boolean;
    verifiedFresh: boolean;
  } | null> => {
    const candidates = hostedCandidates(askable);
    if (!options.runner || candidates.length === 0) return null;
    const checked = new Map<OwnAiClient, { installed: boolean; fresh: boolean }>();
    for (const pairing of candidates) {
      const client = clientOf(pairing);
      if (!client) continue;
      let result = checked.get(client);
      if (!result) {
        result = await isCandidateInstalled(client, false);
        checked.set(client, result);
      }
      if (result.installed) {
        return { pairing, verifiedInstalled: true, verifiedFresh: result.fresh };
      }
    }
    return null;
  };
  const defaultPairing = async (
    askable: readonly AgentPairing[],
  ): Promise<AgentPairing | undefined> => (await pickDefaultPairing(askable))?.pairing;

  return {
    storedModelFor,
    dropStoredModelsForClient,
    dropClientState,
    invalidatePreflight,
    hostedCandidates,
    isCandidateInstalled,
    availableHostedCandidates,
    pickDefaultPairing,
    defaultPairing,
  };
}
