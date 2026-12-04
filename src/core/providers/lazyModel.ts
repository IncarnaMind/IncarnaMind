/**
 * Defers loading each AI SDK provider package until a model of that provider actually runs a
 * request, so startup pays nothing for providers the User never uses.
 */
import type { EmbeddingModel, LanguageModel, RerankingModel } from "ai";

type LazyChatModel = Extract<LanguageModel, { specificationVersion: "v4" }>;
type LazyEmbeddingModel = Extract<EmbeddingModel, { specificationVersion: "v4" }>;
type LazyRerankingModel = Extract<RerankingModel, { specificationVersion: "v4" }>;

function lazyThenable<T>(load: () => Promise<T>): PromiseLike<T> {
  return {
    // biome-ignore lint/suspicious/noThenProperty: intentional lazy PromiseLike so wrapping a model does not eagerly import its provider.
    then(onfulfilled, onrejected) {
      return load().then(onfulfilled, onrejected);
    },
  };
}

function memoized<T>(load: () => Promise<T>): () => Promise<T> {
  let pending: Promise<T> | undefined;
  return () => {
    if (!pending) {
      pending = load().catch((error: unknown) => {
        pending = undefined;
        throw error;
      });
    }
    return pending;
  };
}

export function lazyLanguageModel(
  provider: string,
  modelId: string,
  load: () => Promise<LazyChatModel>,
): LazyChatModel {
  const resolve = memoized(load);
  return {
    specificationVersion: "v4",
    provider,
    modelId,
    supportedUrls: lazyThenable(() => resolve().then((model) => model.supportedUrls)),
    doGenerate: async (options) => (await resolve()).doGenerate(options),
    doStream: async (options) => (await resolve()).doStream(options),
  };
}

export function lazyEmbeddingModel(
  provider: string,
  modelId: string,
  load: () => Promise<LazyEmbeddingModel>,
): LazyEmbeddingModel {
  const resolve = memoized(load);
  return {
    specificationVersion: "v4",
    provider,
    modelId,
    maxEmbeddingsPerCall: lazyThenable(() => resolve().then((model) => model.maxEmbeddingsPerCall)),
    supportsParallelCalls: lazyThenable(() =>
      resolve().then((model) => model.supportsParallelCalls),
    ),
    doEmbed: async (options) => (await resolve()).doEmbed(options),
  };
}

export function lazyRerankingModel(
  provider: string,
  modelId: string,
  load: () => Promise<LazyRerankingModel>,
): LazyRerankingModel {
  const resolve = memoized(load);
  return {
    specificationVersion: "v4",
    provider,
    modelId,
    doRerank: async (options) => (await resolve()).doRerank(options),
  };
}
