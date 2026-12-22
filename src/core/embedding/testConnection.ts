/**
 * Tests an embedding provider input by embedding a fixed non-User string so Settings can validate
 * credentials and report vector dimensions without asking consent.
 */
import { embed } from "ai";
import type { EmbeddingConnectionTestResult, ExternalService } from "../api";
import { InvalidInputError } from "../errors";
import {
  type ApiEmbeddingChoice,
  type EmbeddingModelFactory,
  embeddingKeyRequired,
  embeddingProviderName,
  embeddingProviderOptions,
  embeddingServiceFor,
  type ParsedEmbeddingInput,
  parseEmbeddingInput,
} from "../providers/embeddings";
import { classifyProviderError } from "../providers/providerErrors";
import type { EmbeddingModel } from "./index";
import { normalised, type StoredProvider } from "./types";

export async function resolveEmbeddingApiKey(
  parsed: Extract<ParsedEmbeddingInput, { choice: ApiEmbeddingChoice }>,
  deps: {
    buildingProvider: StoredProvider | null;
    inUseProvider: StoredProvider | null;
    buildingOwnKey(): Promise<string | null>;
    ownKey(): Promise<string | null>;
    accountKey(kind: ApiEmbeddingChoice["kind"]): Promise<string | null>;
  },
): Promise<{ apiKey: string; own: boolean } | null> {
  if (parsed.apiKey !== undefined) return { apiKey: parsed.apiKey, own: true };
  const matches = (candidate: StoredProvider | null) =>
    candidate !== null &&
    candidate.kind === parsed.choice.kind &&
    candidate.baseUrl === parsed.choice.baseUrl;
  if (matches(deps.buildingProvider)) {
    const bOwn = await deps.buildingOwnKey();
    if (bOwn) return { apiKey: bOwn, own: true };
  }
  if (matches(deps.inUseProvider)) {
    const own = await deps.ownKey();
    if (own) return { apiKey: own, own: true };
  }
  const account = await deps.accountKey(parsed.choice.kind);
  return account ? { apiKey: account, own: false } : null;
}

const TEST_TIMEOUT_MS = 30_000;
/** Nothing of the User's, so any provider they chose may be sent it. */
export const TEST_TEXT = "IncarnaMind is checking that it can reach this embedding model.";

export interface ResolvedEmbeddingInput {
  targetStored: {
    kind: ApiEmbeddingChoice["kind"];
    baseUrl: string | null;
    modelId: string;
    dimensions: null;
  } | null;
  key: { apiKey: string; own: boolean } | null;
  service: ExternalService | null;
  explicitApiKey: string | undefined;
}

/** Validates a non-"off" `saveEmbeddingProvider` input and resolves its API key and external service. */
export async function resolveNonOffEmbeddingInput(
  parsed: Exclude<ParsedEmbeddingInput, { kind: "off" }>,
  deps: {
    refuseCloudInLocalMode(service: ExternalService | null): void;
    keyFor(
      parsed: Extract<ParsedEmbeddingInput, { choice: ApiEmbeddingChoice }>,
    ): Promise<{ apiKey: string; own: boolean } | null>;
  },
): Promise<ResolvedEmbeddingInput> {
  if (parsed.kind === "built-in") {
    return { targetStored: null, key: null, service: null, explicitApiKey: undefined };
  }
  const service = embeddingServiceFor(parsed.choice.kind, parsed.choice.baseUrl);
  deps.refuseCloudInLocalMode(service);
  const key = await deps.keyFor(parsed);
  if (!key && embeddingKeyRequired(parsed.choice.kind)) {
    throw new InvalidInputError({
      key: "error.provider.keyMissing",
      values: { provider: embeddingProviderName(parsed.choice) },
    });
  }
  return {
    targetStored: { ...parsed.choice, dimensions: null },
    key,
    service,
    explicitApiKey: parsed.apiKey,
  };
}

export async function testEmbeddingProviderInput(
  input: unknown,
  deps: {
    builtIn: EmbeddingModel;
    createModel: EmbeddingModelFactory;
    signal: AbortSignal;
    refuseCloudInLocalMode(service: ExternalService | null): void;
    keyFor(
      parsed: Extract<ParsedEmbeddingInput, { choice: ApiEmbeddingChoice }>,
    ): Promise<{ apiKey: string; own: boolean } | null>;
  },
): Promise<EmbeddingConnectionTestResult> {
  const parsed = parseEmbeddingInput(input);
  if (parsed.kind === "off") {
    throw new InvalidInputError({ key: "error.provider.embeddingsOff" });
  }
  if (parsed.kind === "built-in") {
    if (!(await deps.builtIn.load())) {
      const status = deps.builtIn.status();
      return {
        ok: false,
        error: {
          kind: "model",
          message: status.error?.message ?? "The built-in model isn't downloaded yet.",
        },
      };
    }
    try {
      return { ok: true, dimensions: (await deps.builtIn.embedQuery(TEST_TEXT)).length };
    } catch (failure) {
      return { ok: false, error: classifyProviderError(failure) };
    }
  }
  const { choice } = parsed;
  const service = embeddingServiceFor(choice.kind, choice.baseUrl);
  const key = await deps.keyFor(parsed);
  deps.refuseCloudInLocalMode(service);
  if (!key && embeddingKeyRequired(choice.kind)) {
    throw new InvalidInputError({
      key: "error.provider.keyMissing",
      values: { provider: embeddingProviderName(choice) },
    });
  }
  try {
    const { embedding } = await embed({
      model: deps.createModel({ ...choice, apiKey: key?.apiKey ?? null }),
      value: TEST_TEXT,
      maxRetries: 0,
      abortSignal: AbortSignal.any([deps.signal, AbortSignal.timeout(TEST_TIMEOUT_MS)]),
      providerOptions: embeddingProviderOptions(choice.kind, "query"),
    });
    return { ok: true, dimensions: normalised(embedding).length };
  } catch (failure) {
    return { ok: false, error: classifyProviderError(failure) };
  }
}
