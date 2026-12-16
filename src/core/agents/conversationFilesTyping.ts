import type { Logger } from "../adapters";
import type { AgentPairing, NoteTypedInput } from "../api";
import { InvalidInputError, isRecord } from "../errors";
import type { Database } from "../storage";
import { type conversationFilesCleanup, markPendingClearMany } from "./conversationFilesCleanup";
import type { ConversationFilesTurnHooks } from "./conversationFilesReply";

type Cleanup = ReturnType<typeof conversationFilesCleanup>;

const idOf = (value: unknown): string => {
  if (typeof value !== "string" || value === "" || value.length > 200) {
    throw new InvalidInputError({ key: "error.agent.askRequest" });
  }
  return value;
};

/**
 * Lays out a Note conversation's files when the User starts typing a request, so a Send rarely
 * waits for them (#4392). It starts no program and sends nothing. A conversation that has only
 * been typed into has no row yet: its id is kept here, given to the conversation a Send creates,
 * and cleared with the rest when consent is taken back, Local mode starts or its Note is deleted.
 */
export function createConversationFilesTyping(
  db: Database,
  options: {
    conversationFiles?: ConversationFilesTurnHooks;
    askable(mindId: string): readonly AgentPairing[];
    heldBack(pairing: AgentPairing, mindId: string): string | null;
    newId(): string;
    log: Logger;
  },
  cleanup: Cleanup,
  own: {
    runsOn(mindId: string): Promise<AgentPairing | null>;
    latestConversationId(mindId: string, pairingId: string): string | null;
    busy(conversationId: string): boolean;
  },
) {
  const files = options.conversationFiles;
  const typedOnly = new Map<string, { mindId: string; pairingId: string }>();
  const keyOf = (mindId: string, pairingId: string) => `${mindId}\u0000${pairingId}`;
  const reserved = new Map<string, string>();

  const reserve = (mindId: string, pairingId: string): string => {
    const key = keyOf(mindId, pairingId);
    const id = reserved.get(key) ?? options.newId();
    reserved.set(key, id);
    typedOnly.set(id, { mindId, pairingId });
    return id;
  };
  const forget = (ids: readonly string[]) => {
    for (const id of ids) {
      const entry = typedOnly.get(id);
      typedOnly.delete(id);
      if (entry && reserved.get(keyOf(entry.mindId, entry.pairingId)) === id) {
        reserved.delete(keyOf(entry.mindId, entry.pairingId));
      }
    }
  };
  const typedIds = (pick: (entry: { mindId: string; pairingId: string }) => boolean) =>
    [...typedOnly].filter(([, entry]) => pick(entry)).map(([id]) => id);
  const clearTyped = async (ids: readonly string[]) => {
    if (!files || ids.length === 0) return;
    await files.clearMany(ids);
    forget(ids);
  };

  const pairingOf = (conversationId: string): string | null =>
    db.get<{ pairing_id: string }>(
      "SELECT pairing_id FROM own_ai_conversations WHERE id = ? AND deleted_at IS NULL",
      [conversationId],
    )?.pairing_id ?? null;

  async function typed(input: NoteTypedInput): Promise<void> {
    if (!isRecord(input)) throw new InvalidInputError({ key: "error.agent.askRequest" });
    const mindId = idOf(input.mindId);
    const requested =
      input.conversationId === undefined || input.conversationId === null
        ? input.conversationId
        : idOf(input.conversationId);
    const pairingId = input.pairingId === undefined ? undefined : idOf(input.pairingId);
    if (!files?.warm) return;
    const existingPairing = typeof requested === "string" ? pairingOf(requested) : null;
    if (typeof requested === "string" && existingPairing === null) return;
    const wanted = existingPairing ?? pairingId;
    const pairing =
      wanted === undefined
        ? await own.runsOn(mindId)
        : options.askable(mindId).find((each) => each.id === wanted);
    if (!pairing || options.heldBack(pairing, mindId) !== null) return;
    const conversationId =
      (typeof requested === "string" ? requested : null) ??
      (requested === undefined ? own.latestConversationId(mindId, pairing.id) : null) ??
      reserve(mindId, pairing.id);
    if (own.busy(conversationId)) return;
    await files.warm(conversationId, pairing.id, mindId);
  }

  return {
    typed,

    /** The id a typed-only conversation's files were laid out under, for the conversation a Send creates. */
    takeReserved(mindId: string, pairingId: string): string | undefined {
      const id = reserved.get(keyOf(mindId, pairingId));
      if (id !== undefined) forget([id]);
      return id;
    },

    cleanup: {
      ...cleanup,
      async markPairingConversationFilesPendingClear(pairingId: string): Promise<void> {
        await cleanup.markPairingConversationFilesPendingClear(pairingId);
        const ids = typedIds((entry) => entry.pairingId === pairingId);
        await markPendingClearMany(files, ids, false, options.log);
      },
      async clearPairingConversationFiles(pairingId: string): Promise<void> {
        await cleanup.clearPairingConversationFiles(pairingId);
        await clearTyped(typedIds((entry) => entry.pairingId === pairingId));
      },
      async clearAfterStop(pairingId: string, skip?: boolean): Promise<void> {
        await cleanup.clearAfterStop(pairingId, skip);
        if (skip) return;
        await clearTyped(typedIds((entry) => entry.pairingId === pairingId)).catch(
          (error: unknown) => {
            options.log.warn("agents.conversationFiles.clearAfterStopFailed", {
              error: error instanceof Error ? error.name : "unknown",
            });
          },
        );
      },
      async clearMindConversationFiles(mindId: string): Promise<void> {
        await cleanup.clearMindConversationFiles(mindId);
        await clearTyped(typedIds((entry) => entry.mindId === mindId));
      },
      async clearMindsConversationFiles(mindIds: readonly string[]): Promise<void> {
        await cleanup.clearMindsConversationFiles(mindIds);
        const minds = new Set(mindIds);
        await clearTyped(typedIds((entry) => minds.has(entry.mindId))).catch((error: unknown) => {
          options.log.warn("agents.conversationFiles.clearOnMindDeleteFailed", {
            error: error instanceof Error ? error.name : "unknown",
          });
        });
      },
      async clearConversationFiles(): Promise<void> {
        await cleanup.clearConversationFiles();
        forget([...typedOnly.keys()]);
      },
    },

    /** The connections that have conversations kept, typed-only ones too, for consent to be checked against. */
    pairingsWithConversations(): string[] {
      const kept = db
        .all<{ pairing_id: string }>(
          "SELECT DISTINCT pairing_id FROM own_ai_conversations WHERE deleted_at IS NULL",
        )
        .map((row) => row.pairing_id);
      return [...new Set([...kept, ...[...typedOnly.values()].map((each) => each.pairingId)])];
    },
  };
}
