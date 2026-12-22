/**
 * The embedding model document search uses on this device (ADR-0005, #2879): none by default,
 * since embeddings are off and search finds Passages by their words, reranked (ADR-0009).
 *
 * When switching from one enabled model to another, two roles run side by side until the new
 * index is complete: `inUse` answers queries from `activeSlot`, while `building` embeds Passages
 * into `otherSlot(activeSlot)`. Once complete, one pointer flip promotes `building` to `inUse`
 * and schedules the old slot to drain in small batches.
 *
 * Local mode and declined consent never send a query to a refused cloud service, even during a
 * switch; Settings › Privacy names both services while both are used.
 */
import type { EmbeddingProvider, EmbeddingRebuild, ExternalService, ProviderError } from "../api";
import type { Consent } from "../consent";
import {
  type EmbeddingSlot,
  otherSlot,
  parseEmbeddingSlot,
  parseOptionalSlot,
} from "../documents/embeddingSlots";
import { InvalidInputError } from "../errors";
import {
  type ApiEmbeddingChoice,
  type ApiEmbeddingProviderKind,
  type EmbeddingModelFactory,
  embeddingModelKey,
  type HostedEmbeddingKind,
  isHostedKind,
  type ParsedEmbeddingInput,
  parseEmbeddingInput,
  shortError,
} from "../providers/embeddings";
import type { Secrets } from "../secrets";
import { createSendGate } from "../sendGate";
import type { SettingsStore } from "../settings";
import type { EmbeddingModel } from "./index";
import { createApiProvider, createBuiltInProvider } from "./providerSlot";
import { createSlotKeys } from "./slotKeys";
import {
  resolveEmbeddingApiKey,
  resolveNonOffEmbeddingInput,
  testEmbeddingProviderInput,
} from "./testConnection";
import {
  createOrderQueue,
  describeStoredProvider,
  EMBEDDINGS_FLOW_SENDS,
  type EmbeddingSwitchEvent,
  EmbeddingUnavailableError,
  isRebuildReason,
  keyNameForSlot,
  notifyListeners,
  OFF_EMBEDDING_PROVIDER,
  type ProviderModel,
  parseStoredBuilding,
  parseStoredProvider,
  type SearchEmbedder,
  type StoredBuilding,
  type StoredProvider,
  sameStoredProvider,
  serviceOfStored,
} from "./types";

export { type EmbeddingSwitchEvent, EmbeddingUnavailableError, type SearchEmbedder };

const ENABLED_VALUE = "embeddingsOn";
const PROVIDER_VALUE = "embeddingProvider";
const ACTIVE_SLOT_VALUE = "embeddingActiveSlot";
const BUILDING_VALUE = "embeddingBuilding";
const DRAIN_SLOT_VALUE = "embeddingDrainSlot";
const LOCAL_ONLY_VALUE = "localOnly";
const REBUILD_VALUE = "embeddingRebuild";

export function createActiveEmbedding(options: {
  builtIn: EmbeddingModel;
  settings: SettingsStore;
  secrets: Secrets;
  consent: Consent;
  createModel: EmbeddingModelFactory;
  signal: AbortSignal;
  onChange(): void;
  onDataFlowsChange?(): void;
  accountKey?(kind: HostedEmbeddingKind): Promise<string | null>;
}) {
  const { builtIn, settings, secrets, consent, createModel, signal } = options;
  const readyListeners = new Set<() => void>();
  const switchListeners = new Set<(kind?: EmbeddingSwitchEvent) => void>();
  let error: ProviderError | null = null;

  const slotKeys = createSlotKeys(secrets);
  const accountKeyOf = async (kind: ApiEmbeddingProviderKind): Promise<string | null> =>
    isHostedKind(kind) && options.accountKey ? options.accountKey(kind) : null;
  const localOnly = () => settings.readDeviceValue(LOCAL_ONLY_VALUE) === true;
  const gate = createSendGate(consent, localOnly);

  let activeSlot: EmbeddingSlot = parseEmbeddingSlot(settings.readDeviceValue(ACTIVE_SLOT_VALUE));
  let inUseStored = parseStoredProvider(settings.readDeviceValue(PROVIDER_VALUE));
  if (typeof settings.readDeviceValue(ENABLED_VALUE) !== "boolean") {
    settings.writeDeviceValue(ENABLED_VALUE, inUseStored !== null);
  }
  const enabled = () => settings.readDeviceValue(ENABLED_VALUE) === true;
  let buildingRecord: StoredBuilding | null = enabled()
    ? parseStoredBuilding(settings.readDeviceValue(BUILDING_VALUE))
    : null;
  const ownKey = () => slotKeys.own(activeSlot);
  const buildingOwnKey = () => slotKeys.own(otherSlot(activeSlot));
  const inOrder = createOrderQueue();
  if (buildingRecord === null) {
    void inOrder(() => secrets.delete(keyNameForSlot(otherSlot(activeSlot))).catch(() => {}));
  }

  const notifyReady = () => notifyListeners(readyListeners, undefined);
  const notifySwitch = (kind: EmbeddingSwitchEvent) => notifyListeners(switchListeners, kind);
  const announceAll = () => {
    options.onChange();
    options.onDataFlowsChange?.();
  };

  const setError = (next: ProviderError | null) => {
    const recovered = error !== null && next === null;
    error = next && shortError(next);
    options.onChange();
    if (recovered) notifyReady();
  };

  function makeApiProvider(choice: ApiEmbeddingChoice, slot: EmbeddingSlot): ProviderModel {
    const id = embeddingModelKey(choice);
    const provider: ProviderModel = createApiProvider({
      choice,
      consent,
      gate,
      createModel,
      signal,
      localOnly,
      isPrimary: () => (building ?? inUse) === provider,
      isOutgoingQueryRole: () => building !== null && inUse === provider,
      isDisabled: () =>
        slotKeys.isWriting(slot) ||
        (building !== null && inUse === provider && buildingRecord?.inUseUnusable === true),
      readOwnKey: () => slotKeys.own(slot),
      accountKey: accountKeyOf,
      readDimensions: () => {
        if (building === provider) return buildingRecord?.provider?.dimensions ?? null;
        return inUseStored?.dimensions ?? null;
      },
      writeDimensions: (size) => {
        if (
          building === provider &&
          buildingRecord?.provider &&
          embeddingModelKey(buildingRecord.provider) === id
        ) {
          buildingRecord = {
            ...buildingRecord,
            provider: { ...buildingRecord.provider, dimensions: size },
          };
          settings.writeDeviceValue(BUILDING_VALUE, buildingRecord);
          options.onChange();
        } else if (inUse === provider && inUseStored && embeddingModelKey(inUseStored) === id) {
          inUseStored = { ...inUseStored, dimensions: size };
          settings.writeDeviceValue(PROVIDER_VALUE, inUseStored);
          options.onChange();
        }
      },
      getError: () => error,
      setError,
    });
    return provider;
  }

  const builtInModel = createBuiltInProvider(
    builtIn,
    () => !signal.aborted && enabled() && (inUse === builtInModel || building === builtInModel),
  );
  let inUse: ProviderModel = inUseStored ? makeApiProvider(inUseStored, activeSlot) : builtInModel;
  let building: ProviderModel | null = buildingRecord
    ? buildingRecord.provider
      ? makeApiProvider(buildingRecord.provider, otherSlot(activeSlot))
      : builtInModel
    : null;

  builtIn.onReady(() => {
    if (enabled() && (building ?? inUse) === builtInModel) notifyReady();
  });

  const primaryModel = () => building ?? inUse;
  /** The replacement as a whole can't be used, unlike one Document it couldn't embed. */
  const replacementFailed = () =>
    building === builtInModel ? builtIn.status().state === "failed" : error !== null;
  const inUseUsableForQueries = () => {
    if (!enabled()) return false;
    if (buildingRecord?.inUseUnusable) return false;
    const service = serviceOfStored(inUseStored);
    if (service && localOnly()) return false;
    return true;
  };

  function beginSwitch(
    targetStored: StoredProvider | null,
    reason: EmbeddingRebuild["reason"],
    inUseUnusable: boolean,
  ): void {
    const buildSlot = otherSlot(activeSlot);
    const nextRecord: StoredBuilding = {
      provider: targetStored,
      reason,
      ...(inUseUnusable ? { inUseUnusable: true } : {}),
    };
    settings.writeDeviceValues({
      [DRAIN_SLOT_VALUE]: null,
      [BUILDING_VALUE]: nextRecord,
      [REBUILD_VALUE]: { reason },
    });
    const nextBuilding = targetStored ? makeApiProvider(targetStored, buildSlot) : builtInModel;
    const prevBuilding = building;
    building = nextBuilding;
    buildingRecord = nextRecord;
    error = null;
    if (prevBuilding && prevBuilding !== inUse && prevBuilding !== nextBuilding) {
      prevBuilding.release();
    }
    notifySwitch("start-switch");
    announceAll();
  }

  async function cancelSwitch(): Promise<void> {
    const prevBuilding = building;
    const abandonedSlot = otherSlot(activeSlot);
    settings.writeDeviceValues({
      [BUILDING_VALUE]: null,
      [REBUILD_VALUE]: null,
      [DRAIN_SLOT_VALUE]: abandonedSlot,
    });
    building = null;
    buildingRecord = null;
    error = null;
    if (prevBuilding && prevBuilding !== inUse) prevBuilding.release();
    notifySwitch("cancel-switch");
    announceAll();
    await secrets.delete(keyNameForSlot(abandonedSlot));
  }

  function turnOff(): void {
    const hadBuilding = building !== null;
    const prevInUse = inUse;
    const prevBuilding = building;
    settings.writeDeviceValues({
      [ENABLED_VALUE]: false,
      [PROVIDER_VALUE]: null,
      [BUILDING_VALUE]: null,
      [REBUILD_VALUE]: null,
      ...(hadBuilding ? { [DRAIN_SLOT_VALUE]: otherSlot(activeSlot) } : {}),
    });
    inUse = builtInModel;
    inUseStored = null;
    building = null;
    buildingRecord = null;
    error = null;
    prevInUse.release();
    if (prevBuilding && prevBuilding !== prevInUse) prevBuilding.release();
    notifySwitch("reset");
    announceAll();
  }

  async function completeSwitch(): Promise<boolean> {
    const expected = building;
    const expectedRecord = buildingRecord;
    if (!expected || !expectedRecord || signal.aborted) return false;
    return inOrder(async () => {
      if (
        building !== expected ||
        buildingRecord !== expectedRecord ||
        signal.aborted ||
        replacementFailed()
      ) {
        return false;
      }
      const target = building;
      const targetStored = buildingRecord.provider;
      const oldInUse = inUse;
      const oldSlot = activeSlot;
      const nextSlot = otherSlot(activeSlot);
      settings.writeDeviceValues({
        [ACTIVE_SLOT_VALUE]: nextSlot,
        [PROVIDER_VALUE]: targetStored,
        [BUILDING_VALUE]: null,
        [REBUILD_VALUE]: null,
        [DRAIN_SLOT_VALUE]: oldSlot,
      });
      activeSlot = nextSlot;
      inUse = target;
      inUseStored = targetStored;
      building = null;
      buildingRecord = null;
      if (oldInUse !== target) oldInUse.release();
      notifySwitch("reset");
      announceAll();
      await secrets.delete(keyNameForSlot(oldSlot));
      return true;
    });
  }

  const keyFor = (parsed: Extract<ParsedEmbeddingInput, { choice: ApiEmbeddingChoice }>) =>
    resolveEmbeddingApiKey(parsed, {
      buildingProvider: buildingRecord?.provider ?? null,
      inUseProvider: inUseStored,
      buildingOwnKey,
      ownKey,
      accountKey: accountKeyOf,
    });

  function refuseCloudInLocalMode(service: ExternalService | null): void {
    if (service && localOnly()) {
      throw new InvalidInputError({ key: "error.provider.embeddingLocalMode" });
    }
  }

  const model: SearchEmbedder = {
    enabled,
    isLocal: () => serviceOfStored(inUseStored) === null,
    get id() {
      return inUse.id;
    },
    get activeSlot() {
      return activeSlot;
    },
    get buildId() {
      return primaryModel().id;
    },
    get buildSlot() {
      return building !== null ? otherSlot(activeSlot) : activeSlot;
    },
    isSwitching: () => building !== null,
    get batchSize() {
      return primaryModel().batchSize;
    },
    isReady: () => primaryModel().isReady(),
    ensure: () => primaryModel().ensure(),
    load: () => primaryModel().load(),
    loadForQuery: async () => (inUseUsableForQueries() ? inUse.load() : false),
    embedPassages: (documentName, texts) => primaryModel().embedPassages(documentName, texts),
    embedQuery: async (query, background) => {
      if (!inUseUsableForQueries()) throw new EmbeddingUnavailableError("Unavailable.");
      return inUse.embedQuery(query, background);
    },
    notReadyError: () => inUse.notReadyError(),
    completeSwitch,
    drainSlot: () => parseOptionalSlot(settings.readDeviceValue(DRAIN_SLOT_VALUE)),
    clearDrainSlot: (slot) => {
      if (parseOptionalSlot(settings.readDeviceValue(DRAIN_SLOT_VALUE)) === slot) {
        settings.writeDeviceValue(DRAIN_SLOT_VALUE, null);
      }
    },
    onReady: (listener) => {
      readyListeners.add(listener);
    },
    onSwitch: (listener) => {
      switchListeners.add(listener);
    },
  };

  consent.registry.register({
    id: "embeddings",
    sends: EMBEDDINGS_FLOW_SENDS,
    async services() {
      if (!enabled()) return [];
      const found: ExternalService[] = [];
      const add = (service: ExternalService | null) => {
        if (service && !found.some((each) => each.id === service.id)) found.push(service);
      };
      if (inUseUsableForQueries()) add(serviceOfStored(inUseStored));
      if (buildingRecord) add(serviceOfStored(buildingRecord.provider));
      return found;
    },
  });

  const canRevert = () =>
    building !== null &&
    buildingRecord !== null &&
    !buildingRecord.inUseUnusable &&
    !(serviceOfStored(inUseStored) !== null && localOnly());

  const retireToBuiltIn = async (
    reason: EmbeddingRebuild["reason"],
    inUseAffected: boolean,
    buildingAffected: boolean,
    canCancelToInUse: boolean,
  ): Promise<boolean> => {
    const buildSlot = otherSlot(activeSlot);
    if (inUseAffected) inUse.release();
    if (building === null) {
      await secrets.delete(keyNameForSlot(buildSlot));
      beginSwitch(null, reason, true);
      return true;
    }
    if (buildingAffected) {
      if (canCancelToInUse && !buildingRecord?.inUseUnusable) {
        await cancelSwitch();
        return true;
      }
      await secrets.delete(keyNameForSlot(buildSlot));
      beginSwitch(null, reason, buildingRecord?.inUseUnusable === true || inUseAffected);
      return true;
    }
    buildingRecord = { ...buildingRecord, inUseUnusable: true } as StoredBuilding;
    settings.writeDeviceValue(BUILDING_VALUE, buildingRecord);
    announceAll();
    return false;
  };

  return {
    model,

    isSwitching: () => building !== null,

    completeSwitch,

    canRevert,

    async provider(): Promise<EmbeddingProvider> {
      if (!enabled()) return OFF_EMBEDDING_PROVIDER;
      const chosen = buildingRecord ? buildingRecord.provider : inUseStored;
      const readKey = buildingRecord ? buildingOwnKey : ownKey;
      return describeStoredProvider(
        chosen,
        builtIn,
        async (kind) => (await readKey()) !== null || (await accountKeyOf(kind)) !== null,
      );
    },

    async previousProvider(): Promise<EmbeddingProvider | null> {
      if (!enabled() || building === null || !inUseUsableForQueries()) return null;
      return describeStoredProvider(
        inUseStored,
        builtIn,
        async (kind) => (await ownKey()) !== null || (await accountKeyOf(kind)) !== null,
      );
    },

    error: () => error,

    localOnly,

    rebuildReason(): EmbeddingRebuild["reason"] | null {
      if (buildingRecord) return buildingRecord.reason;
      const value = settings.readDeviceValue(REBUILD_VALUE);
      const reason =
        value && typeof value === "object" ? (value as { reason?: unknown }).reason : null;
      return isRebuildReason(reason) ? reason : null;
    },

    endRebuild(): void {
      if (building === null && settings.readDeviceValue(REBUILD_VALUE) !== null) {
        settings.writeDeviceValue(REBUILD_VALUE, null);
      }
    },

    save(input: unknown): Promise<void> {
      const parsed = parseEmbeddingInput(input);
      return inOrder(async () => {
        const wasOn = enabled();
        if (parsed.kind === "off") {
          await secrets.delete(keyNameForSlot(0));
          await secrets.delete(keyNameForSlot(1));
          if (wasOn) turnOff();
          return;
        }
        const { targetStored, key, service, explicitApiKey } = await resolveNonOffEmbeddingInput(
          parsed,
          { refuseCloudInLocalMode, keyFor },
        );
        const buildSlot = otherSlot(activeSlot);
        const newOwnKey = key?.own ? key.apiKey : null;
        const allowService = () => {
          if (service) consent.choose(["embeddings"], service);
        };
        const updateOwnKey = async (slot: EmbeddingSlot) => {
          await slotKeys.put(slot, newOwnKey);
          allowService();
        };
        if (!wasOn) {
          await updateOwnKey(activeSlot);
          await slotKeys.put(buildSlot, null);
          settings.writeDeviceValues({
            [PROVIDER_VALUE]: targetStored,
            [ENABLED_VALUE]: true,
            [BUILDING_VALUE]: null,
            [REBUILD_VALUE]: { reason: "provider-changed" },
          });
          inUseStored = targetStored;
          const prev = inUse;
          inUse = targetStored ? makeApiProvider(targetStored, activeSlot) : builtInModel;
          building = null;
          buildingRecord = null;
          error = null;
          if (prev !== inUse) prev.release();
          notifySwitch("reset");
          announceAll();
          return;
        }
        const refreshError = () => (error !== null ? setError(null) : options.onChange());
        if (building === null && sameStoredProvider(targetStored, inUseStored)) {
          if (targetStored) await updateOwnKey(activeSlot);
          return refreshError();
        }
        if (
          building !== null &&
          sameStoredProvider(targetStored, buildingRecord?.provider ?? null)
        ) {
          if (targetStored) await updateOwnKey(buildSlot);
          return refreshError();
        }
        if (
          building !== null &&
          sameStoredProvider(targetStored, inUseStored) &&
          !buildingRecord?.inUseUnusable
        ) {
          if (explicitApiKey !== undefined) await slotKeys.put(activeSlot, explicitApiKey);
          allowService();
          return cancelSwitch();
        }
        await slotKeys.replace(buildSlot, newOwnKey, () => {
          allowService();
          beginSwitch(targetStored, "provider-changed", buildingRecord?.inUseUnusable === true);
        });
      });
    },

    test: (input: unknown) =>
      testEmbeddingProviderInput(input, {
        builtIn,
        createModel,
        signal,
        refuseCloudInLocalMode,
        keyFor,
      }),

    retry(): void {
      if (!enabled()) return;
      if (primaryModel() === builtInModel) {
        builtIn.retry();
        return;
      }
      error = null;
      options.onChange();
      notifyReady();
    },

    setLocalOnly(nextLocal: unknown): Promise<boolean> {
      if (typeof nextLocal !== "boolean") {
        return Promise.reject(
          new InvalidInputError("“Keep everything on this computer” takes true or false."),
        );
      }
      return inOrder(async () => {
        settings.writeDeviceValue(LOCAL_ONLY_VALUE, nextLocal);
        if (!nextLocal || !enabled()) {
          options.onChange();
          return false;
        }
        const inUseCloud = serviceOfStored(inUseStored) !== null;
        const buildingCloud =
          building !== null && serviceOfStored(buildingRecord?.provider ?? null) !== null;
        if (!inUseCloud && !buildingCloud) {
          options.onChange();
          return false;
        }
        if (inUseCloud) await secrets.delete(keyNameForSlot(activeSlot));
        return retireToBuiltIn("local-mode", inUseCloud, buildingCloud, !inUseCloud);
      });
    },

    accountGone(kind: string): Promise<boolean> {
      return inOrder(async () => {
        if (!enabled()) return false;
        const depends = async (c: StoredProvider | null, readOwn: () => Promise<string | null>) =>
          c !== null &&
          c.kind === kind &&
          c.baseUrl === null &&
          (await readOwn()) === null &&
          (await accountKeyOf(c.kind)) === null;
        const inUseGone = await depends(inUseStored, ownKey);
        const buildingGone =
          building !== null && (await depends(buildingRecord?.provider ?? null, buildingOwnKey));
        if (!inUseGone && !buildingGone) return false;
        return retireToBuiltIn("key-removed", inUseGone, buildingGone, inUseStored === null);
      });
    },

    async olderKey(): Promise<"same" | "other" | null> {
      const chosen = buildingRecord ? buildingRecord.provider : inUseStored;
      const own = buildingRecord ? await buildingOwnKey() : await ownKey();
      if (!chosen || own === null) return null;
      const account = await accountKeyOf(chosen.kind);
      if (account === null) return null;
      return account === own ? "same" : "other";
    },

    forgetOlderKey(): Promise<void> {
      return inOrder(async () => {
        await secrets.delete(keyNameForSlot(buildingRecord ? otherSlot(activeSlot) : activeSlot));
        if (error !== null) setError(null);
        options.onChange();
      });
    },
  };
}
