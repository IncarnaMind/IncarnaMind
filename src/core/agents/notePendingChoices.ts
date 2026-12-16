/**
 * Shared helpers for per-Note, per-pairing pending model/mode maps and saved own-mode lookup
 * (#4442).
 */
import type { OwnAiClient, OwnAiModel } from "../adapters";
import type { Database } from "../storage";
import * as notePairingModels from "./notePairingModels";

export interface ChosenModelEntry {
  pairingId: string;
  client: OwnAiClient;
  model: string;
}

export interface PendingModelEntry {
  client: OwnAiClient;
  model: string;
}

export function storedModelIn(
  chosenModels: ReadonlyMap<string, ChosenModelEntry>,
  pendingModels: ReadonlyMap<string, ReadonlyMap<string, PendingModelEntry>>,
  mindId: string,
  conversationId: string | null,
  pairingId: string,
): string | null {
  if (conversationId !== null) {
    const chosen = chosenModels.get(conversationId);
    return chosen && chosen.pairingId === pairingId ? chosen.model : null;
  }
  return pendingModels.get(mindId)?.get(pairingId)?.model ?? null;
}

export function dropStoredModelsIn(
  chosenModels: Map<string, ChosenModelEntry>,
  pendingModels: Map<string, Map<string, PendingModelEntry>>,
  client?: OwnAiClient,
  keep?: ReadonlySet<string>,
): boolean {
  let changed = false;
  for (const [conversationId, entry] of [...chosenModels.entries()]) {
    if (client !== undefined && entry.client !== client) continue;
    if (keep?.has(entry.model)) continue;
    chosenModels.delete(conversationId);
    changed = true;
  }
  for (const [mindId, byPairing] of [...pendingModels.entries()]) {
    for (const [pairingId, entry] of [...byPairing.entries()]) {
      if (client !== undefined && entry.client !== client) continue;
      if (keep?.has(entry.model)) continue;
      byPairing.delete(pairingId);
      changed = true;
    }
    if (byPairing.size === 0) pendingModels.delete(mindId);
  }
  return changed;
}

export function deletePairingMapsForClient(
  ranOn: Map<string, string>,
  lastOwnModel: Map<string, string>,
  conversationById: (id: string) => { pairing_id: string } | null,
  agentClient: ((pairingId: string) => string | null) | undefined,
  client: OwnAiClient,
): void {
  for (const conversationId of [...ranOn.keys()]) {
    const row = conversationById(conversationId);
    if (row && agentClient?.(row.pairing_id) === client) ranOn.delete(conversationId);
  }
  for (const pairingId of [...lastOwnModel.keys()]) {
    if (agentClient?.(pairingId) === client) lastOwnModel.delete(pairingId);
  }
}

export function setPendingByMind<T>(
  map: Map<string, Map<string, T>>,
  mindId: string,
  pairingId: string,
  value: T | null,
): void {
  const byPairing = map.get(mindId);
  if (value === null) {
    if (byPairing?.delete(pairingId) && byPairing.size === 0) map.delete(mindId);
    return;
  }
  if (byPairing) {
    byPairing.set(pairingId, value);
    return;
  }
  map.set(mindId, new Map([[pairingId, value]]));
}

export function deletePendingForPairing<T>(
  map: Map<string, Map<string, T>>,
  pairingId: string,
  exceptMindId?: string,
): void {
  for (const [mindId, byPairing] of [...map.entries()]) {
    if (exceptMindId !== undefined && mindId === exceptMindId) continue;
    if (byPairing.delete(pairingId) && byPairing.size === 0) map.delete(mindId);
  }
}

export function deleteChosenForPairing(
  map: Map<string, { pairingId: string }>,
  pairingId: string,
  exceptConversationId?: string | null,
): void {
  for (const [conversationId, entry] of [...map.entries()]) {
    if (entry.pairingId === pairingId && conversationId !== exceptConversationId) {
      map.delete(conversationId);
    }
  }
}

export function modelsListChanged(
  prev: readonly OwnAiModel[] | undefined,
  next: readonly OwnAiModel[],
): boolean {
  // Initial discovery precedes the first run's mode/model steps; broadcasting before mode renders
  // causes the model chip to appear at the right edge and shift left when mode arrives (#4442).
  if (prev === undefined) return false;
  return (
    prev.length !== next.length ||
    prev.some(
      (each, index) =>
        each.value !== next[index]?.value ||
        each.resolvedModel !== next[index]?.resolvedModel ||
        each.displayName !== next[index]?.displayName,
    )
  );
}

export function applyModelChoice(opts: {
  chosenModels: Map<string, ChosenModelEntry>;
  pendingModels: Map<string, Map<string, PendingModelEntry>>;
  mindId: string;
  conversationId: string | null;
  pairingId: string;
  client: OwnAiClient;
  cleaned: string | null;
}): void {
  const { chosenModels, pendingModels, mindId, conversationId, pairingId, client, cleaned } = opts;
  deleteChosenForPairing(chosenModels, pairingId, conversationId);
  deletePendingForPairing(pendingModels, pairingId, conversationId === null ? mindId : undefined);
  if (conversationId === null) {
    setPendingByMind(
      pendingModels,
      mindId,
      pairingId,
      cleaned === null ? null : { client, model: cleaned },
    );
  } else if (cleaned === null) {
    chosenModels.delete(conversationId);
  } else {
    chosenModels.set(conversationId, { pairingId, client, model: cleaned });
  }
}

export function clearPairingChoices(opts: {
  pairingId: string;
  lastOwnMode: Map<string, string>;
  lastOwnModel: Map<string, string>;
  pendingModes: Map<string, Map<string, string>>;
  chosenModels: Map<string, ChosenModelEntry>;
  pendingModels: Map<string, Map<string, PendingModelEntry>>;
}): void {
  opts.lastOwnMode.delete(opts.pairingId);
  opts.lastOwnModel.delete(opts.pairingId);
  deletePendingForPairing(opts.pendingModes, opts.pairingId);
  deleteChosenForPairing(opts.chosenModels, opts.pairingId);
  deletePendingForPairing(opts.pendingModels, opts.pairingId);
}

export function createNoteChoiceHelpers(deps: {
  db: Database;
  newId: () => string;
  now: () => string;
  ranOn: Map<string, string>;
  lastOwnModel: Map<string, string>;
  ownModes: Map<string, string>;
  lastOwnMode: Map<string, string>;
  pendingModes: Map<string, Map<string, string>>;
  chosenModels: Map<string, ChosenModelEntry>;
  pendingModels: Map<string, Map<string, PendingModelEntry>>;
}) {
  return {
    knownOwnMode: (conversationId: string, pairingId: string) =>
      knownOwnModeFor(deps.db, deps.lastOwnMode, deps.ownModes, conversationId, pairingId),
    recordOwnMode: (conversationId: string, pairingId: string, next: string) =>
      recordOwnModeChange(
        deps.db,
        deps.newId,
        deps.now(),
        deps.ownModes,
        deps.lastOwnMode,
        conversationId,
        pairingId,
        next,
      ),
    recordRanModel: (
      conversationId: string,
      pairingId: string,
      model: string,
      fromDefault: boolean,
    ) =>
      recordRanModelChange(
        deps.db,
        deps.newId,
        deps.now(),
        deps.ranOn,
        deps.lastOwnModel,
        conversationId,
        pairingId,
        model,
        fromDefault,
      ),
    clearPairing: (pairingId: string) =>
      clearPairingChoices({
        pairingId,
        lastOwnMode: deps.lastOwnMode,
        lastOwnModel: deps.lastOwnModel,
        pendingModes: deps.pendingModes,
        chosenModels: deps.chosenModels,
        pendingModels: deps.pendingModels,
      }),
  };
}

export function knownOwnModeFor(
  db: Database,
  lastOwnMode: ReadonlyMap<string, string>,
  ownModes: ReadonlyMap<string, string>,
  conversationId: string,
  pairingId: string,
): string | undefined {
  return (
    lastOwnMode.get(pairingId) ??
    ownModes.get(conversationId) ??
    notePairingModels.read(db, pairingId)?.ownMode ??
    undefined
  );
}

export function tellRunningMode(
  modeAnswers: Map<string, () => void>,
  conversationId: string,
  modeAnswerMs: number,
  hear: (mode: string, restore?: boolean) => void,
  told: string,
  restore: boolean,
): Promise<void> {
  modeAnswers.get(conversationId)?.();
  return new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer);
      if (modeAnswers.get(conversationId) === done) modeAnswers.delete(conversationId);
      resolve();
    };
    const timer = setTimeout(done, modeAnswerMs);
    modeAnswers.set(conversationId, done);
    hear(told, restore);
  });
}

export function recordOwnModeChange(
  db: Database,
  newId: () => string,
  at: string,
  ownModes: Map<string, string>,
  lastOwnMode: Map<string, string>,
  conversationId: string,
  pairingId: string,
  next: string,
): boolean {
  const hadOwn = lastOwnMode.get(pairingId) ?? notePairingModels.read(db, pairingId)?.ownMode;
  ownModes.set(conversationId, next);
  lastOwnMode.set(pairingId, next);
  notePairingModels.saveOwnMode(db, newId, at, pairingId, next);
  return hadOwn !== next;
}

export function recordRanModelChange(
  db: Database,
  newId: () => string,
  at: string,
  ranOn: Map<string, string>,
  lastOwnModel: Map<string, string>,
  conversationId: string,
  pairingId: string,
  model: string,
  fromDefault: boolean,
): boolean {
  const prevSaved = notePairingModels.read(db, pairingId)?.ranModel ?? null;
  const prevOwn = lastOwnModel.get(pairingId);
  ranOn.set(conversationId, model);
  if (fromDefault) lastOwnModel.set(pairingId, model);
  notePairingModels.saveRanModel(db, newId, at, pairingId, model);
  return prevSaved !== model || (fromDefault && prevOwn !== model);
}
