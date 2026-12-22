/** What this device keeps of the search model and a switch under way (#2879). */
import type { EmbeddingRebuild } from "../api";
import {
  type EmbeddingSlot,
  otherSlot,
  parseEmbeddingSlot,
  parseOptionalSlot,
} from "../documents/embeddingSlots";
import type { SettingsStore } from "../settings";
import {
  isRebuildReason,
  parseStoredBuilding,
  parseStoredProvider,
  type StoredBuilding,
  type StoredProvider,
} from "./types";

const ENABLED = "embeddingsOn";
const PROVIDER = "embeddingProvider";
const ACTIVE_SLOT = "embeddingActiveSlot";
const BUILDING = "embeddingBuilding";
const DRAIN_SLOT = "embeddingDrainSlot";
const FULL_SCAN = "embeddingFullScan";
const LOCAL_ONLY = "localOnly";
const REBUILD = "embeddingRebuild";

export function createStoredState(settings: SettingsStore) {
  const read = (key: string) => settings.readDeviceValue(key);
  const write = (values: Readonly<Record<string, unknown>>) => settings.writeDeviceValues(values);

  if (typeof read(ENABLED) !== "boolean") {
    write({ [ENABLED]: parseStoredProvider(read(PROVIDER)) !== null });
  }
  const enabled = () => read(ENABLED) === true;

  return {
    enabled,
    localOnly: () => read(LOCAL_ONLY) === true,
    setLocalOnly: (on: boolean) => write({ [LOCAL_ONLY]: on }),

    activeSlot: () => parseEmbeddingSlot(read(ACTIVE_SLOT)),
    inUse: () => (enabled() ? parseStoredProvider(read(PROVIDER)) : null),
    building: () => (enabled() ? parseStoredBuilding(read(BUILDING)) : null),
    saveInUse: (provider: StoredProvider) => write({ [PROVIDER]: provider }),
    saveBuilding: (record: StoredBuilding) => write({ [BUILDING]: record }),

    turnedOn: (provider: StoredProvider | null) =>
      write({
        [PROVIDER]: provider,
        [ENABLED]: true,
        [BUILDING]: null,
        [REBUILD]: { reason: "provider-changed" },
        [FULL_SCAN]: true,
      }),
    turnedOff: (abandoned: EmbeddingSlot | null) =>
      write({
        [ENABLED]: false,
        [PROVIDER]: null,
        [BUILDING]: null,
        [REBUILD]: null,
        ...(abandoned === null ? {} : { [DRAIN_SLOT]: abandoned }),
      }),
    switchStarted: (record: StoredBuilding) =>
      write({ [DRAIN_SLOT]: null, [BUILDING]: record, [REBUILD]: { reason: record.reason } }),
    switchEnded: (abandoned: EmbeddingSlot) =>
      write({
        [BUILDING]: null,
        [REBUILD]: null,
        [DRAIN_SLOT]: abandoned,
        [FULL_SCAN]: true,
      }),
    flipped: (to: EmbeddingSlot, provider: StoredProvider | null) =>
      write({
        [ACTIVE_SLOT]: to,
        [PROVIDER]: provider,
        [BUILDING]: null,
        [REBUILD]: null,
        [DRAIN_SLOT]: otherSlot(to),
        [FULL_SCAN]: true,
      }),

    rebuildReason(): EmbeddingRebuild["reason"] | null {
      const value = read(REBUILD);
      const reason =
        value && typeof value === "object" ? (value as { reason?: unknown }).reason : null;
      return isRebuildReason(reason) ? reason : null;
    },
    endRebuild(): void {
      if (read(REBUILD) !== null) write({ [REBUILD]: null });
    },

    drainSlot: () => parseOptionalSlot(read(DRAIN_SLOT)),
    clearDrainSlot(slot: EmbeddingSlot): void {
      if (parseOptionalSlot(read(DRAIN_SLOT)) === slot) write({ [DRAIN_SLOT]: null });
    },

    /**
     * Whether every Document still has to be looked through for Passages without a vector. Owed in
     * the same write that changes what answers searches, so stopping in between can't lose it.
     */
    fullScanOwed: () => read(FULL_SCAN) === true,
    fullScanDone(): void {
      if (read(FULL_SCAN) === true) write({ [FULL_SCAN]: false });
    },
  };
}
