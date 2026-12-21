import { randomUUID } from "node:crypto";
import { mindModelOf, sameModel, setMindModel } from "../../shared/mindModel";
import type { Logger } from "../adapters";
import {
  type ChatModelChoice,
  CONTENT_SCHEMA_VERSION,
  type NoteModelPick,
  type NoteModelPickGroup,
  type NoteModelPicks,
} from "../api";
import { InvalidInputError, isRecord } from "../errors";
import { isKnownKind } from "../mindAccess";
import { contentVersionOf, type MindContent, MindDamagedError } from "../mindContent";
import { isChatModelChoice, type SettingsStore } from "../settings";
import type { Database } from "../storage";
import { createYjsUpdateStore, docFromUpdatesAsync } from "../storage/yjsUpdates";
import type { DescribedModel } from "./chat";

/**
 * Every `setMindModel` write stores `{ providerId, modelId }` in the Note's Yjs settings map,
 * encoding `"providerId"` as UTF-8 bytes in its update row. A stored Note whose rows never contain
 * those bytes has never held a model pick and needs no Yjs decode.
 */
const PROVIDER_ID_BYTES = new TextEncoder().encode("providerId");

/** Keep each synchronous slice short so the main process never stalls past 50 ms on 5,000 Notes. */
const SLICE_MS = 4;

function holdsBytes(bytes: Uint8Array, part: Uint8Array): boolean {
  const [first = 0] = part;
  for (let at = bytes.indexOf(first); at !== -1; at = bytes.indexOf(first, at + 1)) {
    if (part.every((byte, each) => bytes[at + each] === byte)) return true;
  }
  return false;
}

const yieldTurn = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

const reasonOf = (error: unknown) => (error instanceof Error ? error.message : "unknown");

const modelKey = (choice: ChatModelChoice) => `${choice.providerId}\n${choice.modelId}`;

function parsePicks(raw: unknown, method: string): NoteModelPick[] {
  if (!Array.isArray(raw)) throw new InvalidInputError(`${method} expects a list of note picks.`);
  const seen = new Set<string>();
  const picks: NoteModelPick[] = [];
  for (const item of raw) {
    if (!isRecord(item) || typeof item.mindId !== "string" || item.mindId === "") {
      throw new InvalidInputError(`${method} expects each entry to have a mindId.`);
    }
    if (!isChatModelChoice(item.model)) {
      throw new InvalidInputError(`${method} expects each entry to have a valid model.`);
    }
    if (seen.has(item.mindId)) continue;
    seen.add(item.mindId);
    picks.push({
      mindId: item.mindId,
      model: { providerId: item.model.providerId, modelId: item.model.modelId },
    });
  }
  return picks;
}

export interface NoteModelPicksOptions {
  db: Database;
  settings: SettingsStore;
  chat: {
    describeModel(choice: ChatModelChoice): DescribedModel | undefined;
  };
  content: Pick<
    MindContent,
    "isLoaded" | "readSettings" | "editSettings" | "upgradeStoredSettings"
  >;
  signal: AbortSignal;
  onChanged?(): void;
  log: Logger;
}

/**
 * Reads, forgets and restores per-Note model picks left by earlier versions (#4902), in slices so
 * Settings › AI stays responsive with thousands of Notes and without adding a migration or table.
 */
export function createNoteModelPicks(options: NoteModelPicksOptions) {
  const { db, settings, chat, content, signal, onChanged, log } = options;
  const updates = createYjsUpdateStore({
    db,
    table: { table: "mind_updates", ownerColumn: "mind_id" },
    newId: randomUUID,
  });

  const liveKindOf = (mindId: string): string | null =>
    db.get<{ kind: string }>("SELECT kind FROM minds WHERE id = ? AND deleted_at IS NULL", [mindId])
      ?.kind ?? null;

  const readLoadedWritableModel = (mindId: string): ChatModelChoice | null =>
    content.readSettings(mindId, (mindSettings) => {
      const doc = mindSettings.doc;
      if (!doc || contentVersionOf(doc) > CONTENT_SCHEMA_VERSION) return null;
      return mindModelOf(doc);
    });

  const readLoadedWritableState = (
    mindId: string,
  ): { writable: false } | { writable: true; model: ChatModelChoice | null } =>
    content.readSettings(mindId, (mindSettings) => {
      const doc = mindSettings.doc;
      if (!doc || contentVersionOf(doc) > CONTENT_SCHEMA_VERSION) return { writable: false };
      return { writable: true, model: mindModelOf(doc) };
    });

  const empty = (settingsIsCloud: boolean): NoteModelPicks => ({
    total: 0,
    groups: [],
    hasLocal: false,
    localCount: 0,
    settingsIsCloud,
    notes: [],
  });

  async function readUnloadedModel(mindId: string): Promise<ChatModelChoice | null> {
    const rows = updates.readRows(mindId, false);
    if (rows.length === 0 || !rows.some((row) => holdsBytes(row.data, PROVIDER_ID_BYTES))) {
      return null;
    }
    try {
      const doc = await docFromUpdatesAsync(rows, yieldTurn);
      try {
        if (contentVersionOf(doc) > CONTENT_SCHEMA_VERSION) return null;
        return mindModelOf(doc);
      } finally {
        doc.destroy();
      }
    } catch (error) {
      log.error("settings.noteModelPicks.noteUnreadable", {
        mindId,
        reason: reasonOf(error),
      });
      return null;
    }
  }

  async function list(): Promise<NoteModelPicks> {
    if (signal.aborted) return empty(false);
    const fallback = settings.get().user.chatModel;
    const fallbackInfo = fallback ? chat.describeModel(fallback) : undefined;
    const settingsIsCloud = fallbackInfo ? fallbackInfo.service !== null : false;
    if (!fallback || !fallbackInfo) return empty(settingsIsCloud);

    const rows = db.all<{ id: string; kind: string }>(
      "SELECT id, kind FROM minds WHERE deleted_at IS NULL ORDER BY rowid",
    );
    const notes: NoteModelPick[] = [];
    const byModel = new Map<string, NoteModelPickGroup>();
    let sliceStart = performance.now();

    for (const row of rows) {
      if (signal.aborted) return empty(settingsIsCloud);
      if (!isKnownKind(row.kind)) continue;
      const own = content.isLoaded(row.id)
        ? readLoadedWritableModel(row.id)
        : await readUnloadedModel(row.id);
      if (signal.aborted) return empty(settingsIsCloud);
      if (own !== null && !sameModel(own, fallback)) {
        const described = chat.describeModel(own);
        if (described) {
          notes.push({ mindId: row.id, model: own });
          const key = modelKey(own);
          const group = byModel.get(key);
          if (group) group.count++;
          else {
            byModel.set(key, {
              model: own,
              name: described.name,
              count: 1,
              local: described.service === null,
            });
          }
        }
      }
      if (performance.now() - sliceStart >= SLICE_MS) {
        await yieldTurn();
        sliceStart = performance.now();
      }
    }

    const groups = [...byModel.values()].sort((a, b) => b.count - a.count);
    const localCount = groups.reduce((sum, group) => sum + (group.local ? group.count : 0), 0);
    return {
      total: notes.length,
      groups,
      hasLocal: localCount > 0,
      localCount,
      settingsIsCloud,
      notes,
    };
  }

  /** Applies a settings mutation to unloaded Notes in one time-sliced transaction, and loaded ones via `editSettings`. */
  async function mutateInSlices(
    targets: readonly NoteModelPick[],
    step: (mindId: string, entry: NoteModelPick, loaded: boolean) => NoteModelPick | null,
  ): Promise<NoteModelPick[]> {
    const changed: NoteModelPick[] = [];
    let index = 0;
    while (index < targets.length) {
      if (signal.aborted) break;
      const sliceStart = performance.now();
      const loadedBatch: NoteModelPick[] = [];
      db.transaction(() => {
        while (index < targets.length) {
          const entry = targets[index];
          if (!entry) break;
          index++;
          const kind = liveKindOf(entry.mindId);
          if (kind === null || !isKnownKind(kind)) continue;
          if (content.isLoaded(entry.mindId)) {
            loadedBatch.push(entry);
            continue;
          }
          const applied = step(entry.mindId, entry, false);
          if (applied) changed.push(applied);
          if (performance.now() - sliceStart >= SLICE_MS) break;
        }
      });
      for (const entry of loadedBatch) {
        if (signal.aborted) break;
        const applied = step(entry.mindId, entry, true);
        if (applied) changed.push(applied);
      }
      if (index < targets.length && !signal.aborted) await yieldTurn();
    }
    if (changed.length > 0 && !signal.aborted) onChanged?.();
    return changed;
  }

  async function forget(rawExpected?: unknown): Promise<NoteModelPick[]> {
    const targets =
      rawExpected === undefined
        ? (await list()).notes
        : parsePicks(rawExpected, "forgetNoteModelPicks");
    if (targets.length === 0 || signal.aborted) return [];

    return mutateInSlices(targets, (mindId, entry, loaded) => {
      const fallback = settings.get().user.chatModel;
      if (!fallback || !chat.describeModel(fallback)) return null;
      if (loaded) {
        const state = readLoadedWritableState(mindId);
        if (!state.writable || !state.model || !sameModel(state.model, entry.model)) return null;
        if (sameModel(state.model, fallback) || !chat.describeModel(state.model)) return null;
        let cleared = false;
        content.editSettings(mindId, (mindSettings) => {
          const doc = mindSettings.doc;
          if (!doc || !sameModel(mindModelOf(doc), entry.model)) return;
          setMindModel(doc, null);
          cleared = true;
        });
        return cleared ? entry : null;
      }
      let cleared = false;
      try {
        content.upgradeStoredSettings(mindId, null, (mindSettings) => {
          const doc = mindSettings.doc;
          if (!doc) return;
          const own = mindModelOf(doc);
          if (!own || !sameModel(own, entry.model)) return;
          if (sameModel(own, fallback) || !chat.describeModel(own)) return;
          setMindModel(doc, null);
          cleared = true;
        });
      } catch (error) {
        if (!(error instanceof MindDamagedError)) throw error;
        log.error("settings.noteModelPicks.noteUnreadable", {
          mindId,
          reason: reasonOf(error.cause),
        });
      }
      return cleared ? entry : null;
    });
  }

  async function restore(rawPicks: unknown): Promise<NoteModelPick[]> {
    const targets = parsePicks(rawPicks, "restoreNoteModelPicks");
    if (targets.length === 0 || signal.aborted) return [];

    return mutateInSlices(targets, (mindId, entry, loaded) => {
      if (loaded) {
        const state = readLoadedWritableState(mindId);
        if (!state.writable || state.model !== null) return null;
        let putBack = false;
        content.editSettings(mindId, (mindSettings) => {
          const doc = mindSettings.doc;
          if (!doc || mindModelOf(doc) !== null) return;
          setMindModel(doc, entry.model);
          putBack = true;
        });
        return putBack ? entry : null;
      }
      let putBack = false;
      try {
        content.upgradeStoredSettings(mindId, null, (mindSettings) => {
          const doc = mindSettings.doc;
          if (!doc || mindModelOf(doc) !== null) return;
          setMindModel(doc, entry.model);
          putBack = true;
        });
      } catch (error) {
        if (!(error instanceof MindDamagedError)) throw error;
        log.error("settings.noteModelPicks.noteUnreadable", {
          mindId,
          reason: reasonOf(error.cause),
        });
      }
      return putBack ? entry : null;
    });
  }

  return { list, forget, restore };
}
