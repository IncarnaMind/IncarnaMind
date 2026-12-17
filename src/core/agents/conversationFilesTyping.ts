import type { AgentPairing, NoteTypedInput } from "../api";
import { InvalidInputError, isRecord } from "../errors";
import type { Database } from "../storage";
import type { ConversationFilesTurnHooks } from "./conversationFilesReply";

const idOf = (value: unknown): string => {
  if (typeof value !== "string" || value === "" || value.length > 200) {
    throw new InvalidInputError({ key: "error.agent.askRequest" });
  }
  return value;
};

/**
 * Lays out a Note conversation's files when the User starts typing a request, so a Send rarely
 * waits for them (#4392). It sends nothing, and checks the program as the Send's preflight would. A conversation that has only
 * been typed into has no row yet: its id is reserved for the Note, and the conversation a Send
 * creates takes it over, so both use one layout.
 */
export function createConversationFilesTyping(
  db: Database,
  options: {
    conversationFiles?: ConversationFilesTurnHooks;
    askable(mindId: string): readonly AgentPairing[];
    heldBack(pairing: AgentPairing, mindId: string): string | null;
    newId(): string;
  },
  own: {
    runsOn(mindId: string): Promise<AgentPairing | null>;
    latestConversationId(mindId: string, pairingId: string): string | null;
    busy(conversationId: string): boolean;
    /** Checks the program that a Send in this conversation would use; never rejects. */
    check(pairing: AgentPairing, conversationId: string, mindId: string): Promise<void>;
  },
) {
  const files = options.conversationFiles;
  const reserved = new Map<string, string>();

  const pairingOf = (conversationId: string): string | null =>
    db.get<{ pairing_id: string }>(
      "SELECT pairing_id FROM own_ai_conversations WHERE id = ? AND deleted_at IS NULL",
      [conversationId],
    )?.pairing_id ?? null;

  const layOut = async (
    mindId: string,
    conversationId: string,
    pairing: AgentPairing | null | undefined,
    kept: () => boolean,
  ): Promise<void> => {
    if (!pairing || !files?.warm || own.busy(conversationId)) return;
    const allowed = () =>
      kept() &&
      options.askable(mindId).some((each) => each.id === pairing.id) &&
      options.heldBack(pairing, mindId) === null;
    if (!allowed()) return;
    await files.warm(conversationId, pairing.id, mindId, allowed);
  };
  // The program is checked with the switch off too (#4392).
  const checkAndLayOut = async (
    mindId: string,
    conversationId: string,
    pairing: AgentPairing | null | undefined,
    kept: () => boolean,
  ): Promise<void> => {
    await Promise.all([
      pairing && own.check(pairing, conversationId, mindId),
      layOut(mindId, conversationId, pairing, kept),
    ]);
  };

  async function typed(input: NoteTypedInput): Promise<void> {
    if (!isRecord(input)) throw new InvalidInputError({ key: "error.agent.askRequest" });
    const mindId = idOf(input.mindId);
    const requested =
      input.conversationId === undefined || input.conversationId === null
        ? input.conversationId
        : idOf(input.conversationId);
    const pairingId = input.pairingId === undefined ? undefined : idOf(input.pairingId);
    if (typeof requested === "string") {
      const rowPairing = pairingOf(requested);
      if (rowPairing === null) return;
      const pairing = options.askable(mindId).find((each) => each.id === rowPairing);
      await checkAndLayOut(mindId, requested, pairing, () => pairingOf(requested) !== null);
      return;
    }
    // Before anything is awaited, so a Send made meanwhile creates its conversation under this id.
    const reservation = reserved.get(mindId) ?? options.newId();
    reserved.set(mindId, reservation);
    const pairing =
      pairingId === undefined
        ? await own.runsOn(mindId)
        : options.askable(mindId).find((each) => each.id === pairingId);
    if (reserved.get(mindId) !== reservation) return;
    const latest =
      pairing && requested === undefined ? own.latestConversationId(mindId, pairing.id) : null;
    const kept =
      latest === null
        ? () => reserved.get(mindId) === reservation || pairingOf(reservation) !== null
        : () => pairingOf(latest) !== null;
    await checkAndLayOut(mindId, latest ?? reservation, pairing, kept);
  }

  return {
    typed,

    /** The id a Note's typed-only conversation was laid out under, for the conversation a Send creates. */
    takeReserved(mindId: string): string | undefined {
      const id = reserved.get(mindId);
      reserved.delete(mindId);
      return id;
    },

    /** The connections that have conversations kept, typed-only ones too, for consent to be checked against. */
    pairingsWithConversations(): string[] {
      const kept = db
        .all<{ pairing_id: string }>(
          "SELECT DISTINCT pairing_id FROM own_ai_conversations WHERE deleted_at IS NULL",
        )
        .map((row) => row.pairing_id);
      const owned = (files?.owned?.() ?? []).map((each) => each.pairingId);
      return [...new Set([...kept, ...owned])];
    },
  };
}
