/**
 * Defers loading each AI SDK provider package until a model of that provider actually runs a
 * request, so startup pays nothing for providers the User never uses.
 */
import type { EmbeddingModel, LanguageModel, RerankingModel } from "ai";

type LazyChatModel = Extract<LanguageModel, { specificationVersion: "v4" }>;
type LazyEmbeddingModel = Extract<EmbeddingModel, { specificationVersion: "v4" }>;
type LazyRerankingModel = Extract<RerankingModel, { specificationVersion: "v4" }>;

const preloaders = new WeakMap<object, () => Promise<void> | null>();

/** Propagates a lazy model's preloader across outer middleware wrappers so sendGate checks after load. */
export function inheritPreload<T extends object>(outer: T, inner: object): T {
  const preload = preloaders.get(inner);
  if (preload) preloaders.set(outer, preload);
  return outer;
}

/**
 * Returns a promise that resolves once `model`'s lazy provider module has loaded, or null when
 * `model` is not lazy or is already loaded (avoiding any extra microtask on hot paths).
 */
export function pendingModelLoad(model: object): Promise<void> | null {
  return preloaders.get(model)?.() ?? null;
}

function lazyThenable<T>(load: () => Promise<T>): PromiseLike<T> {
  return {
    // biome-ignore lint/suspicious/noThenProperty: intentional lazy PromiseLike so wrapping a model does not eagerly import its provider.
    then(onfulfilled, onrejected) {
      return load().then(onfulfilled, onrejected);
    },
  };
}

function memoized<T>(load: () => Promise<T>): {
  resolve: () => Promise<T>;
  preload: () => Promise<void> | null;
} {
  let pending: Promise<T> | undefined;
  let ready = false;
  const resolve = () => {
    if (!pending) {
      pending = load().then(
        (value) => {
          ready = true;
          return value;
        },
        (error: unknown) => {
          pending = undefined;
          throw error;
        },
      );
    }
    return pending;
  };
  return {
    resolve,
    preload: () => (ready ? null : resolve().then(() => undefined)),
  };
}

export function lazyLanguageModel(
  provider: string,
  modelId: string,
  load: () => Promise<LazyChatModel>,
): LazyChatModel {
  const { resolve, preload } = memoized(load);
  const model: LazyChatModel = {
    specificationVersion: "v4",
    provider,
    modelId,
    supportedUrls: lazyThenable(() => resolve().then((inner) => inner.supportedUrls)),
    doGenerate: async (options) => (await resolve()).doGenerate(options),
    doStream: async (options) => (await resolve()).doStream(options),
  };
  preloaders.set(model, preload);
  return model;
}

export function lazyEmbeddingModel(
  provider: string,
  modelId: string,
  load: () => Promise<LazyEmbeddingModel>,
): LazyEmbeddingModel {
  const { resolve, preload } = memoized(load);
  const model: LazyEmbeddingModel = {
    specificationVersion: "v4",
    provider,
    modelId,
    maxEmbeddingsPerCall: lazyThenable(() => resolve().then((inner) => inner.maxEmbeddingsPerCall)),
    supportsParallelCalls: lazyThenable(() =>
      resolve().then((inner) => inner.supportsParallelCalls),
    ),
    doEmbed: async (options) => (await resolve()).doEmbed(options),
  };
  preloaders.set(model, preload);
  return model;
}

export function lazyRerankingModel(
  provider: string,
  modelId: string,
  load: () => Promise<LazyRerankingModel>,
): LazyRerankingModel {
  const { resolve, preload } = memoized(load);
  const model: LazyRerankingModel = {
    specificationVersion: "v4",
    provider,
    modelId,
    doRerank: async (options) => (await resolve()).doRerank(options),
  };
  preloaders.set(model, preload);
  return model;
}
