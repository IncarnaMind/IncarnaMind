/** The embedding providers' own API keys, one for each index slot (#2879). */
import type { EmbeddingSlot } from "../documents/embeddingSlots";
import { storedApiKey } from "../providers/apiKey";
import type { Secrets } from "../secrets";
import { keyNameForSlot } from "./types";

export function createSlotKeys(secrets: Secrets) {
  let shut: EmbeddingSlot | null = null;

  const own = async (slot: EmbeddingSlot): Promise<string | null> =>
    storedApiKey(await secrets.tryGet(keyNameForSlot(slot)));

  const remove = (slot: EmbeddingSlot): Promise<void> => secrets.delete(keyNameForSlot(slot));

  const put = (slot: EmbeddingSlot, key: string | null): Promise<void> =>
    key !== null ? secrets.set(keyNameForSlot(slot), key) : remove(slot);

  return {
    own,
    remove,
    async put(slot: EmbeddingSlot, key: string | null): Promise<void> {
      await put(slot, key);
      if (shut === slot) shut = null;
    },
    /** Whether the slot's key may not be its provider's: that provider must send nothing. */
    isShut: (slot: EmbeddingSlot) => shut === slot,
    /**
     * Gives a slot another provider with its key. The key and the provider are kept in two places,
     * so `release` first stores that the slot has no provider with a key: stopped at any point, a
     * restart never finds a provider beside another's key. When the key or `assign` fails, the
     * provider before gets its own key back, then `restore` stores it again.
     */
    async replace(
      slot: EmbeddingSlot,
      key: string | null,
      steps: { release(): void; assign(): void; restore(): void },
    ): Promise<void> {
      const previous = await own(slot);
      steps.release();
      shut = slot;
      try {
        await put(slot, key);
        shut = null;
        steps.assign();
      } catch (failure) {
        shut = slot;
        await put(slot, previous);
        shut = null;
        steps.restore();
        throw failure;
      }
    },
  };
}
