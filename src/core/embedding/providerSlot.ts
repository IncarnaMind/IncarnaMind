/**
 * Built-in and API provider adapters for `active.ts`, shared across the in-use and building roles.
 */
import { embed, embedMany } from "ai";
import { normaliseText } from "../../shared/text";
import type { ProviderError } from "../api";
import type { Consent } from "../consent";
import { ConsentDeclinedError, ConsentNeededError, EmbeddingModelNotReadyError } from "../errors";
import {
  type ApiEmbeddingChoice,
  type ApiEmbeddingModel,
  type ApiEmbeddingProviderKind,
  type EmbeddingModelFactory,
  embeddingKeyRequired,
  embeddingModelKey,
  embeddingProviderName,
  embeddingProviderOptions,
  embeddingServiceFor,
} from "../providers/embeddings";
import { classifyProviderError } from "../providers/providerErrors";
import type { createSendGate } from "../sendGate";
import type { EmbeddingModel } from "./index";
import {
  EMBEDDINGS_FLOW_SENDS,
  EmbeddingUnavailableError,
  normalised,
  type ProviderModel,
} from "./types";

const API_BATCH_SIZE = 32;
const BATCH_TIMEOUT_MS = 120_000;
const QUERY_TIMEOUT_MS = 20_000;
const RETRIES = 2;

export function createBuiltInProvider(model: EmbeddingModel, wanted: () => boolean): ProviderModel {
  const withRestart = async (embedOne: () => Promise<Float32Array>) => {
    try {
      return await embedOne();
    } catch {
      if (!wanted()) throw new EmbeddingUnavailableError("Stopped.");
      if (!(await model.load())) {
        throw new EmbeddingUnavailableError("The built-in embedding model couldn't start again.");
      }
      return embedOne();
    }
  };
  return {
    id: model.id,
    batchSize: 1,
    isReady: () => model.isReady(),
    ensure: () => model.ensure(),
    load: () => model.load(),
    async embedPassages(documentName, texts) {
      const vectors: Float32Array[] = [];
      for (const text of texts) {
        vectors.push(await withRestart(() => model.embedPassage(documentName, text)));
      }
      return vectors;
    },
    embedQuery: (query) => withRestart(() => model.embedQuery(query)),
    notReadyError: () => new EmbeddingModelNotReadyError(model.status()),
    release: () => model.unload(),
  };
}

export interface ApiProviderDeps {
  choice: ApiEmbeddingChoice;
  consent: Consent;
  gate: ReturnType<typeof createSendGate>;
  createModel: EmbeddingModelFactory;
  signal: AbortSignal;
  localOnly(): boolean;
  isPrimary(): boolean;
  isOutgoingQueryRole(): boolean;
  isDisabled(): boolean;
  readOwnKey(): Promise<string | null>;
  accountKey(kind: ApiEmbeddingProviderKind): Promise<string | null>;
  readDimensions(): number | null;
  writeDimensions(size: number): void;
  getError(): ProviderError | null;
  setError(next: ProviderError | null): void;
}

export function createApiProvider(deps: ApiProviderDeps): ProviderModel {
  const { consent, gate, createModel, signal } = deps;
  const choice: ApiEmbeddingChoice = {
    kind: deps.choice.kind,
    baseUrl: deps.choice.baseUrl,
    modelId: deps.choice.modelId,
  };
  const id = embeddingModelKey(choice);
  const service = embeddingServiceFor(choice.kind, choice.baseUrl);
  const inUse = new AbortController();
  const abortSignal = (timeoutMs: number) =>
    AbortSignal.any([inUse.signal, signal, AbortSignal.timeout(timeoutMs)]);
  const gated = (model: ApiEmbeddingModel) =>
    service ? gate.embeddingModel(model, "embeddings", service) : model;

  const key = async (): Promise<string | null> => {
    const apiKey = (await deps.readOwnKey()) ?? (await deps.accountKey(choice.kind));
    if (!apiKey && embeddingKeyRequired(choice.kind)) {
      throw new EmbeddingUnavailableError(
        `No API key for ${embeddingProviderName(choice)} can be read on this device.`,
      );
    }
    return apiKey;
  };

  const checked = (vectors: readonly (readonly number[])[]): Float32Array[] => {
    const result = vectors.map(normalised);
    const size = result[0]?.length;
    if (size === undefined) return result;
    if (result.some((vector) => vector.length !== size)) {
      throw new Error("The embedding model returned vectors of different sizes.");
    }
    const recorded = deps.readDimensions();
    if (recorded === null) {
      deps.writeDimensions(size);
    } else if (recorded !== size) {
      throw new Error(
        `The model now returns vectors of ${size} numbers instead of ${recorded}, which can't be compared with those it made before. Choose another model, or the built-in one.`,
      );
    }
    return result;
  };

  const blockedByPolicy = (): boolean => {
    if (deps.isDisabled()) return true;
    if (!service) return false;
    if (deps.localOnly()) return true;
    return deps.isOutgoingQueryRole() && consent.status("embeddings", service) !== "accepted";
  };

  const request = async <T>(
    send: (apiKey: string | null) => Promise<T>,
    background: boolean,
  ): Promise<T> => {
    if (blockedByPolicy()) throw new EmbeddingUnavailableError("Unavailable.");
    try {
      const apiKey = await key();
      if (inUse.signal.aborted || signal.aborted || blockedByPolicy()) {
        throw new EmbeddingUnavailableError("Stopped.");
      }
      if (service) await consent.ensure("embeddings", service, undefined, { background });
      const result = await send(apiKey);
      if (deps.isPrimary() && deps.getError() !== null) deps.setError(null);
      return result;
    } catch (failure) {
      if (inUse.signal.aborted || signal.aborted) throw new EmbeddingUnavailableError("Stopped.");
      if (failure instanceof ConsentNeededError) {
        throw new EmbeddingUnavailableError(failure.message);
      }
      const classified =
        failure instanceof EmbeddingUnavailableError
          ? { kind: "auth" as const, message: failure.message }
          : classifyProviderError(failure);
      if (classified.kind === "too-long") throw new Error(classified.message);
      if (deps.isPrimary()) deps.setError(classified);
      throw new EmbeddingUnavailableError(classified.message);
    }
  };

  return {
    id,
    batchSize: API_BATCH_SIZE,
    isReady: () => (!deps.isPrimary() ? !blockedByPolicy() : deps.getError() === null),
    ensure: () => {},
    async load() {
      if (blockedByPolicy()) return false;
      if (service && consent.status("embeddings", service) === "declined") {
        if (deps.isPrimary() && deps.getError()?.kind !== "consent-declined") {
          deps.setError({
            kind: "consent-declined",
            message: new ConsentDeclinedError({
              id: "embeddings",
              service,
              sends: [...EMBEDDINGS_FLOW_SENDS],
            }).message,
          });
        }
        return false;
      }
      try {
        await key();
        return true;
      } catch (failure) {
        const message = (failure as Error).message;
        if (deps.isPrimary() && deps.getError()?.message !== message) {
          deps.setError({ kind: "auth", message });
        }
        return false;
      }
    },
    embedPassages: (documentName, texts) =>
      request(async (apiKey) => {
        const { embeddings } = await embedMany({
          model: gated(createModel({ ...choice, apiKey })),
          values: texts.map((text) => `${normaliseText(documentName)}\n${normaliseText(text)}`),
          maxRetries: RETRIES,
          maxParallelCalls: 2,
          abortSignal: abortSignal(BATCH_TIMEOUT_MS),
          providerOptions: embeddingProviderOptions(choice.kind, "document"),
        });
        if (embeddings.length !== texts.length) {
          throw new Error(
            `The embedding model returned ${embeddings.length} vectors for ${texts.length} Passages.`,
          );
        }
        return checked(embeddings);
      }, true),
    embedQuery: (query, background = false) =>
      request(
        async (apiKey) => {
          const { embedding } = await embed({
            model: gated(createModel({ ...choice, apiKey })),
            value: normaliseText(query),
            maxRetries: 1,
            abortSignal: abortSignal(QUERY_TIMEOUT_MS),
            providerOptions: embeddingProviderOptions(choice.kind, "query"),
          });
          return checked([embedding])[0] as Float32Array;
        },
        deps.isOutgoingQueryRole() ? true : background,
      ),
    notReadyError: () =>
      new EmbeddingModelNotReadyError(null, deps.isPrimary() ? deps.getError() : null),
    release: () => inUse.abort(),
  };
}
