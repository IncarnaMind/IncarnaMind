/**
 * Shared types and persisted-state parsers for the active and building embedding slots (#2879).
 */
import type { EmbeddingProvider, EmbeddingRebuild, ExternalService } from "../api";
import type { EmbeddingSlot } from "../documents/embeddingSlots";
import {
  type ApiEmbeddingChoice,
  type ApiEmbeddingProviderKind,
  embeddingModelKey,
  embeddingServiceFor,
  parseStoredChoice,
} from "../providers/embeddings";
import type { EmbeddingModel } from "./index";

/** The data the "embeddings" flow sends to a cloud provider. */
export const EMBEDDINGS_FLOW_SENDS = ["document-text", "queries"] as const;

/** Public provider description when Document search embeddings are off. */
export const OFF_EMBEDDING_PROVIDER: EmbeddingProvider = {
  kind: "off",
  baseUrl: null,
  modelId: "",
  hasApiKey: false,
  dimensions: null,
  service: null,
};

export type EmbeddingSwitchEvent = "reset" | "start-switch" | "cancel-switch";

/**
 * Thrown when the model can't be used now (the built-in model couldn't start again, or the
 * provider failed): Documents wait for it rather than fail, and hybrid search falls back to words.
 */
export class EmbeddingUnavailableError extends Error {
  override name = "EmbeddingUnavailableError";
}

/** The embedding model as Documents use it, whatever the provider. */
export interface SearchEmbedder {
  enabled(): boolean;
  isLocal?(): boolean;
  readonly id: string;
  readonly activeSlot?: EmbeddingSlot;
  readonly buildId?: string;
  readonly buildSlot?: EmbeddingSlot;
  isSwitching?(): boolean;
  readonly batchSize: number;
  isReady(): boolean;
  ensure(): void;
  load(): Promise<boolean>;
  loadForQuery?(): Promise<boolean>;
  embedPassages(documentName: string, texts: readonly string[]): Promise<Float32Array[]>;
  embedQuery(query: string, background?: boolean): Promise<Float32Array>;
  notReadyError(): Error;
  /**
   * Makes the building model answer searches, if it can be used and `isFinished` still says so once
   * the changes before it are done. With `nothingToSearch`, whether it can be used doesn't matter.
   */
  completeSwitch?(isFinished: () => boolean, nothingToSearch: () => boolean): Promise<boolean>;
  drainSlot?(): EmbeddingSlot | null;
  clearDrainSlot?(slot: EmbeddingSlot): void;
  fullScanOwed?(): boolean;
  fullScanDone?(): void;
  onReady(listener: () => void): void;
  onSwitch(listener: (kind?: EmbeddingSwitchEvent) => void): void;
}

/** One provider's model behind `SearchEmbedder`. */
export interface ProviderModel {
  readonly id: string;
  readonly batchSize: number;
  isReady(): boolean;
  ensure(): void;
  load(): Promise<boolean>;
  embedPassages(documentName: string, texts: readonly string[]): Promise<Float32Array[]>;
  embedQuery(query: string, background?: boolean): Promise<Float32Array>;
  notReadyError(): Error;
  release(): void;
}

/** What is stored for an API provider. */
export interface StoredProvider extends ApiEmbeddingChoice {
  dimensions: number | null;
}

/** Persisted state for the model being built in the inactive slot during a switch (#2879). */
export interface StoredBuilding {
  id: string;
  provider: StoredProvider | null;
  reason: EmbeddingRebuild["reason"];
  inUseUnusable?: boolean;
}

export function parseStoredProvider(value: unknown): StoredProvider | null {
  const choice = parseStoredChoice(value);
  if (!choice) return null;
  const dimensions = (value as { dimensions?: unknown }).dimensions;
  return {
    ...choice,
    dimensions:
      typeof dimensions === "number" && Number.isInteger(dimensions) && dimensions > 0
        ? dimensions
        : null,
  };
}

export const isRebuildReason = (value: unknown): value is EmbeddingRebuild["reason"] =>
  value === "provider-changed" || value === "local-mode" || value === "key-removed";

export function parseStoredBuilding(value: unknown): StoredBuilding | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Partial<Record<keyof StoredBuilding, unknown>>;
  if (typeof record.id !== "string" || !isRebuildReason(record.reason)) return null;
  const provider =
    record.provider === null || record.provider === undefined
      ? null
      : parseStoredProvider(record.provider);
  if (record.provider !== null && record.provider !== undefined && provider === null) return null;
  return {
    id: record.id,
    provider,
    reason: record.reason,
    ...(record.inUseUnusable === true ? { inUseUnusable: true } : {}),
  };
}

export const sameStoredProvider = (a: StoredProvider | null, b: StoredProvider | null): boolean =>
  a === null ? b === null : b !== null && embeddingModelKey(a) === embeddingModelKey(b);

export const serviceOfStored = (provider: StoredProvider | null): ExternalService | null =>
  provider ? embeddingServiceFor(provider.kind, provider.baseUrl) : null;

/** L2-normalised, as float32s. Throws for an empty or all-zero vector. */
export function normalised(vector: readonly number[]): Float32Array {
  let norm = 0;
  for (const value of vector) norm += value * value;
  norm = Math.sqrt(norm);
  if (!(norm > 0)) throw new Error("The embedding model returned an empty vector.");
  return Float32Array.from(vector, (value) => value / norm);
}

/** Public description of one provider role (built-in or API). */
export async function describeStoredProvider(
  stored: StoredProvider | null,
  builtIn: EmbeddingModel,
  hasKey: (kind: ApiEmbeddingProviderKind) => Promise<boolean>,
): Promise<EmbeddingProvider> {
  const local = { baseUrl: null, hasApiKey: false, service: null };
  if (!stored) {
    return {
      kind: "built-in",
      modelId: builtIn.status().name,
      dimensions: builtIn.dimensions,
      ...local,
    };
  }
  return {
    kind: stored.kind,
    baseUrl: stored.baseUrl,
    modelId: stored.modelId,
    hasApiKey: await hasKey(stored.kind),
    dimensions: stored.dimensions,
    service: embeddingServiceFor(stored.kind, stored.baseUrl),
  };
}

/** Keychain secret name owned by each embedding slot; slot 0 keeps the original name. */
export const keyNameForSlot = (slot: EmbeddingSlot): string =>
  slot === 0 ? "embedding-provider:api-key" : "embedding-provider:api-key-b";

/** Serializes async operations on one promise chain so slot flips and keychain writes never interleave. */
export function createOrderQueue() {
  let tail: Promise<void> = Promise.resolve();
  return <T>(run: () => Promise<T>): Promise<T> => {
    const next = tail.then(run, run);
    tail = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  };
}

/** Calls each listener, logging any error so later listeners still run. */
export function notifyListeners<T>(listeners: ReadonlySet<(arg: T) => void>, arg: T): void {
  for (const listener of listeners) {
    try {
      listener(arg);
    } catch (failure) {
      console.error(failure);
    }
  }
}
