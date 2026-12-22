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
import { randomUUID } from "node:crypto";
import type { EmbeddingProvider, EmbeddingRebuild, ExternalService, ProviderError } from "../api";
import type { Consent } from "../consent";
import { type EmbeddingSlot, otherSlot } from "../documents/embeddingSlots";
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
import { createReplacementCheck, modelAnswers } from "./replacementCheck";
import { createSlotKeys } from "./slotKeys";
import { createStoredState } from "./storedState";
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
  notifyListeners,
  OFF_EMBEDDING_PROVIDER,
  type ProviderModel,
  type SearchEmbedder,
  type StoredBuilding,
  type StoredProvider,
  sameStoredProvider,
  serviceOfStored,
} from "./types";

export { type EmbeddingSwitchEvent, EmbeddingUnavailableError, type SearchEmbedder };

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
  const { builtIn, consent, createModel, signal } = options;
  const readyListeners = new Set<() => void>();
  const switchListeners = new Set<(kind?: EmbeddingSwitchEvent) => void>();
  let error: ProviderError | null = null;

  const stored = createStoredState(options.settings);
  const { enabled, localOnly } = stored;
  const slotKeys = createSlotKeys(options.secrets);
  const replacement = createReplacementCheck();
  const accountKeyOf = async (kind: ApiEmbeddingProviderKind): Promise<string | null> =>
    isHostedKind(kind) && options.accountKey ? options.accountKey(kind) : null;
  const gate = createSendGate(consent, localOnly);

  let activeSlot: EmbeddingSlot = stored.activeSlot();
  let inUseStored = stored.inUse();
  let buildingRecord: StoredBuilding | null = stored.building();
  const buildSlot = () => otherSlot(activeSlot);
  /** A slot's own key; none while it is shut, since it may then be another provider's. */
  const keyOf = async (slot: EmbeddingSlot) => (slotKeys.isShut(slot) ? null : slotKeys.own(slot));
  const ownKey = () => keyOf(activeSlot);
  const buildingOwnKey = () => keyOf(buildSlot());
  const inOrder = createOrderQueue();
  if (inUseStored === null) inOrder(() => slotKeys.remove(activeSlot)).catch(console.error);
  if (!buildingRecord?.provider) inOrder(() => slotKeys.remove(buildSlot())).catch(console.error);

  const notifyReady = () => notifyListeners(readyListeners, undefined);
  const notifySwitch = (kind: EmbeddingSwitchEvent) => notifyListeners(switchListeners, kind);
  const announceAll = () => {
    options.onChange();
    options.onDataFlowsChange?.();
  };

  const setError = (next: ProviderError | null) => {
    const recovered = error !== null && next === null;
    if (next !== null) replacement.forget();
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
        slotKeys.isShut(slot) ||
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
          if (!slotKeys.isShut(slot)) stored.saveBuilding(buildingRecord);
          options.onChange();
        } else if (inUse === provider && inUseStored && embeddingModelKey(inUseStored) === id) {
          inUseStored = { ...inUseStored, dimensions: size };
          stored.saveInUse(inUseStored);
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
      ? makeApiProvider(buildingRecord.provider, buildSlot())
      : builtInModel
    : null;

  builtIn.onReady(() => {
    if (enabled() && (building ?? inUse) === builtInModel) notifyReady();
  });

  const primaryModel = () => building ?? inUse;
  /** The replacement as a whole can be used, whether or not it could embed every Document. */
  const replacementWorks = () =>
    replacement.answered() &&
    (building === builtInModel
      ? builtIn.isReady()
      : error === null && !slotKeys.isShut(buildSlot()));
  const askReplacement = async (model: ProviderModel): Promise<boolean> => {
    if (model === builtInModel) {
      if (builtIn.status().state === "not-downloaded") builtIn.ensure();
      return builtIn.load();
    }
    return error === null && modelAnswers(model, (next) => building === model && setError(next));
  };
  /** Whether the replacement's service may still be sent what search needs. */
  const replacementAllowed = () => {
    const service = serviceOfStored(buildingRecord?.provider ?? null);
    return (
      service === null || (!localOnly() && consent.status("embeddings", service) === "accepted")
    );
  };
  const inUseUsableForQueries = () => {
    if (!enabled()) return false;
    if (buildingRecord?.inUseUnusable) return false;
    const service = serviceOfStored(inUseStored);
    if (service && localOnly()) return false;
    return true;
  };

  /** Whether the model in use may answer searches, and is still allowed to. */
  const inUseAllowed = () => {
    const service = serviceOfStored(inUseStored);
    return (
      inUseUsableForQueries() &&
      (service === null || consent.status("embeddings", service) === "accepted")
    );
  };

  function beginSwitch(
    targetStored: StoredProvider | null,
    reason: EmbeddingRebuild["reason"],
    inUseUnusable: boolean,
  ): void {
    const nextRecord: StoredBuilding = {
      id: randomUUID(),
      provider: targetStored,
      reason,
      ...(inUseUnusable ? { inUseUnusable: true } : {}),
    };
    stored.switchStarted(nextRecord);
    const nextBuilding = targetStored ? makeApiProvider(targetStored, buildSlot()) : builtInModel;
    const prevBuilding = building;
    building = nextBuilding;
    buildingRecord = nextRecord;
    error = null;
    replacement.forget();
    if (prevBuilding && prevBuilding !== inUse && prevBuilding !== nextBuilding) {
      prevBuilding.release();
    }
    notifySwitch("start-switch");
    announceAll();
  }

  async function cancelSwitch(): Promise<void> {
    const prevBuilding = building;
    const abandonedSlot = buildSlot();
    stored.switchEnded(abandonedSlot);
    building = null;
    buildingRecord = null;
    error = null;
    if (prevBuilding && prevBuilding !== inUse) prevBuilding.release();
    notifySwitch("cancel-switch");
    announceAll();
    await slotKeys.remove(abandonedSlot);
  }

  function turnOff(): void {
    const prevInUse = inUse;
    const prevBuilding = building;
    stored.turnedOff(building !== null ? buildSlot() : null);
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

  async function completeSwitch(
    isFinished: () => boolean,
    nothingToSearch: () => boolean,
  ): Promise<boolean> {
    const expected = building;
    const id = buildingRecord?.id;
    if (!expected || !id || signal.aborted) return false;
    const mayTakeOver = () => replacementAllowed() && (nothingToSearch() || replacementWorks());
    if (!mayTakeOver()) {
      replacement.ask(() => askReplacement(expected), notifyReady);
      return false;
    }
    return inOrder(async () => {
      if (
        !buildingRecord ||
        building !== expected ||
        buildingRecord.id !== id ||
        signal.aborted ||
        !mayTakeOver() ||
        !isFinished()
      ) {
        return false;
      }
      const targetStored = buildingRecord.provider;
      const oldInUse = inUse;
      const oldSlot = activeSlot;
      stored.flipped(buildSlot(), targetStored);
      activeSlot = buildSlot();
      inUse = expected;
      inUseStored = targetStored;
      building = null;
      buildingRecord = null;
      if (oldInUse !== expected) oldInUse.release();
      notifySwitch("reset");
      announceAll();
      await slotKeys.remove(oldSlot);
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
      return building !== null ? buildSlot() : activeSlot;
    },
    isSwitching: () => building !== null,
    get batchSize() {
      return primaryModel().batchSize;
    },
    isReady: () => primaryModel().isReady(),
    ensure: () => primaryModel().ensure(),
    load: () => primaryModel().load(),
    loadForQuery: async () => (inUseUsableForQueries() ? inUse.load() : false),
    embedPassages: async (documentName, texts) => {
      const model = primaryModel();
      const passed = replacement.started();
      const vectors = await model.embedPassages(documentName, texts);
      if (model === building) passed();
      return vectors;
    },
    embedQuery: async (query, background) => {
      if (!inUseUsableForQueries()) throw new EmbeddingUnavailableError("Unavailable.");
      return inUse.embedQuery(query, background);
    },
    notReadyError: () => inUse.notReadyError(),
    completeSwitch,
    drainSlot: stored.drainSlot,
    clearDrainSlot: stored.clearDrainSlot,
    fullScanOwed: stored.fullScanOwed,
    fullScanDone: stored.fullScanDone,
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

  const canRevert = () => building !== null && inUseAllowed();

  /** Keys go after the switch is stored, so stopping in between leaves no provider without a way on. */
  const retireToBuiltIn = async (
    reason: EmbeddingRebuild["reason"],
    inUseAffected: boolean,
    buildingAffected: boolean,
    canCancelToInUse: boolean,
  ): Promise<boolean> => {
    const unusable = buildingRecord?.inUseUnusable === true || inUseAffected;
    const switches = buildingRecord === null || buildingAffected;
    if (inUseAffected) inUse.release();
    if (buildingAffected && canCancelToInUse && !unusable) {
      await cancelSwitch();
      return true;
    }
    if (buildingRecord !== null && !buildingAffected) {
      buildingRecord = { ...buildingRecord, inUseUnusable: true };
      stored.saveBuilding(buildingRecord);
      announceAll();
    } else {
      beginSwitch(null, reason, buildingRecord === null || unusable);
    }
    if (inUseAffected) await slotKeys.remove(activeSlot);
    if (switches) await slotKeys.remove(buildSlot());
    return switches;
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

    switchId: () => buildingRecord?.id ?? null,

    async previousProvider(): Promise<EmbeddingProvider | null> {
      if (!canRevert()) return null;
      return describeStoredProvider(
        inUseStored,
        builtIn,
        async (kind) => (await ownKey()) !== null || (await accountKeyOf(kind)) !== null,
      );
    },

    error: () => error,

    localOnly,

    rebuildReason: () => buildingRecord?.reason ?? stored.rebuildReason(),

    endRebuild(): void {
      if (building === null) stored.endRebuild();
    },

    /**
     * Keeps the model in use instead of the one switch `switchId` names. It allows no service and
     * writes no provider or key; once that switch is over, or the model in use may no longer be
     * used, it does nothing.
     */
    cancel(switchId: unknown): Promise<void> {
      return inOrder(async () => {
        if (buildingRecord?.id === switchId && canRevert()) await cancelSwitch();
      });
    },

    save(input: unknown): Promise<void> {
      const parsed = parseEmbeddingInput(input);
      return inOrder(async () => {
        const wasOn = enabled();
        if (parsed.kind === "off") {
          if (wasOn) turnOff();
          await slotKeys.remove(0);
          await slotKeys.remove(1);
          return;
        }
        const { targetStored, key, service, explicitApiKey } = await resolveNonOffEmbeddingInput(
          parsed,
          { refuseCloudInLocalMode, keyFor },
        );
        const newOwnKey = key?.own ? key.apiKey : null;
        const allowService = () => {
          if (service) consent.choose(["embeddings"], service);
        };
        const updateOwnKey = async (slot: EmbeddingSlot) => {
          await slotKeys.put(slot, newOwnKey);
          allowService();
        };
        if (!wasOn) {
          return slotKeys.replace(activeSlot, newOwnKey, {
            release: () => {},
            assign: () => {
              allowService();
              stored.turnedOn(targetStored);
              inUseStored = targetStored;
              const prev = inUse;
              inUse = targetStored ? makeApiProvider(targetStored, activeSlot) : builtInModel;
              error = null;
              if (prev !== inUse) prev.release();
              notifySwitch("reset");
              announceAll();
            },
            restore: () => {},
          });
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
          if (targetStored) await updateOwnKey(buildSlot());
          replacement.forget();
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
        const inUseUnusable = buildingRecord?.inUseUnusable === true;
        const { reason } = buildingRecord ?? { reason: "provider-changed" };
        await slotKeys.replace(buildSlot(), newOwnKey, {
          release() {
            if (!buildingRecord) return;
            // Without a model in use to go back to, a restart builds the built-in one, which has no key.
            if (inUseUnusable) {
              stored.switchStarted({ id: randomUUID(), provider: null, reason, inUseUnusable });
            } else stored.switchEnded(buildSlot());
          },
          assign() {
            allowService();
            beginSwitch(targetStored, "provider-changed", inUseUnusable);
          },
          restore() {
            if (buildingRecord) stored.switchStarted(buildingRecord);
          },
        });
      });
    },

    test: (input: unknown) =>
      testEmbeddingProviderInput(input, {
        builtIn,
        createModel,
        signal,
        refuseCloudInLocalMode,
        // In turn, so a save never puts another provider's key in the slot in between.
        keyFor: (parsed) => inOrder(() => keyFor(parsed)),
      }),

    retry(): void {
      if (!enabled()) return;
      replacement.forget();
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
        stored.setLocalOnly(nextLocal);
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
        await slotKeys.remove(buildingRecord ? buildSlot() : activeSlot);
        replacement.forget();
        if (error !== null) setError(null);
        options.onChange();
      });
    },
  };
}
