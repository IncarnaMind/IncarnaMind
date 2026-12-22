/** The embedding providers' own API keys, one for each index slot (#2879). */
import type { EmbeddingSlot } from "../documents/embeddingSlots";
import { storedApiKey } from "../providers/apiKey";
import type { Secrets } from "../secrets";
import { keyNameForSlot } from "./types";

export function createSlotKeys(secrets: Secrets) {
  let writing: EmbeddingSlot | null = null;

  const own = async (slot: EmbeddingSlot): Promise<string | null> =>
    storedApiKey(await secrets.tryGet(keyNameForSlot(slot)));

  const put = async (slot: EmbeddingSlot, key: string | null): Promise<void> => {
    if (key !== null) await secrets.set(keyNameForSlot(slot), key);
    else await secrets.delete(keyNameForSlot(slot));
  };

  const putAlone = async (slot: EmbeddingSlot, key: string | null): Promise<void> => {
    writing = slot;
    try {
      await put(slot, key);
    } finally {
      writing = null;
    }
  };

  return {
    own,
    put,
    /** Whether the slot's key is being replaced: its provider must send nothing meanwhile. */
    isWriting: (slot: EmbeddingSlot) => writing === slot,
    /**
     * Stores the key, then calls `apply`. When that throws, the slot's provider stays, so its own
     * key is put back: it must never send the refused provider's.
     */
    async replace(slot: EmbeddingSlot, key: string | null, apply: () => void): Promise<void> {
      const previous = await own(slot);
      await putAlone(slot, key);
      try {
        apply();
      } catch (failure) {
        await putAlone(slot, previous);
        throw failure;
      }
    },
  };
}
