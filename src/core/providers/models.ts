/**
 * The seam between provider settings and the AI SDK: everything that builds a
 * chat model goes through a `ChatModelFactory`. The core uses the AI SDK
 * providers by default; tests inject AI SDK mock models instead (ADR-0005).
 * Where a hosted provider's API is, and what every request to it carries,
 * come from the catalog (see ./catalog).
 */
import { APICallError, type LanguageModel, wrapLanguageModel } from "ai";
import type { ChatProviderKind } from "../api";
import type { OAuthCredentials } from "../oauthAccount";
import { catalogFacts, modelsProviderOfKind, withoutDateSuffix } from "./catalog";
import { catalogProviderOf, catalogProviderOfKind } from "./catalog/providers";
import type { ProviderOptions, RequestQuirks, ThinkingKind } from "./catalog/types";
import { createPlanChatModel } from "./chatgpt/planEndpoint";
import { createClaudeAccountChatModel } from "./claudeAccount/messages";
import { createCopilotChatModel } from "./copilot/requests";
import { withoutEmptyTurns } from "./emptyTurns";
import { endpointUrl } from "./kinds";
import { inheritPreload, lazyLanguageModel } from "./lazyModel";
import { createOllamaChatModel } from "./ollamaChat";
import { DEFAULT_OLLAMA_SETTINGS, type OllamaModelSettings } from "./ollamaModels";
import { withOpenRouterRouting } from "./openrouterRouting";
import { withCacheBreakpoints } from "./promptCache";
import { withOptionsOver, withoutStorage } from "./responsesStore";
import type { RequestTransform } from "./signedFetch";
import { strictSchema } from "./strictSchema";

/** A model object, never a model id string (which the AI SDK would send to its gateway). */
export type ChatLanguageModel = Exclude<LanguageModel, string>;

/** Everything needed to build a chat model. */
export interface ChatModelSpec {
  kind: ChatProviderKind;
  /**
   * The API's base URL: a hosted provider's endpoint from the catalog (null:
   * the one `endpoint` names), the server's for "openai-compatible" and
   * "ollama", the plan's model endpoint for "chatgpt".
   */
  baseUrl: string | null;
  /** A hosted provider's endpoint id: which region's address and models it is (its first when left out). */
  endpoint?: string | null;
  /** A preset's catalog id, whose endpoint and request quirks it takes. */
  catalogId?: string | null;
  /**
   * "off": a small call that doesn't write the Answer (tagging, classifying),
   * which asks a model that thinks to skip it, where the provider lets it.
   * "summary": a call that writes the Answer, which asks a model that thinks
   * for its provider's summary of its reasoning, where there is one, at the
   * provider's default effort. A kind of call (`ThinkingKind`) asks for the
   * same at the effort the catalog gives that kind (`thinkingOptions`).
   */
  thinking?: "off" | "summary" | ThinkingKind;
  /** Small-call options reported by the server, ahead of the bundled catalog. */
  thinkingOff?: ProviderOptions;
  apiKey: string | null;
  modelId: string;
  /** "chatgpt", "claude-account" and "copilot": the User's sign-in, which signs (and refreshes) every request. */
  credentials?: OAuthCredentials;
  /** "claude-account" and "copilot": what the client profile adds to every request. */
  request?: RequestTransform;
  /** "ollama" only: the settings every request to the model carries (see ./ollamaModels). */
  ollama?: OllamaModelSettings;
}

/**
 * A model's context window: what one request may hold, in tokens, output
 * included, and how much of it is kept for the output. For a local model it
 * is the window IncarnaMind sets, and its server refuses a longer request
 * rather than cut it; for a cloud model it is the model's own, from the
 * catalog (see ./capabilities). The Answer engine keeps each request within it.
 */
export interface ContextWindow {
  tokens: number;
  outputTokens: number;
  /**
   * The least output cap an Answer's requests may be given where the window is small (see
   * ../answers/window.ts): its default there when absent. A model that can only think keeps its
   * whole cap, which its reasoning fills before the first word.
   */
  outputFloor?: number;
  /**
   * The most a request may send, where its provider declares a limit: an Answer's requests never
   * pass it, even where the room to write gives way (#3045).
   */
  maxInput?: number;
}

export type ChatModelFactory = (spec: ChatModelSpec) => ChatLanguageModel;

function requireKey(spec: ChatModelSpec): string {
  // Never fall back to the AI SDK's environment variables: keys come from the keychain only.
  if (!spec.apiKey) throw new Error(`An API key is required for ${spec.kind}.`);
  return spec.apiKey;
}

function requireBaseUrl(spec: ChatModelSpec): string {
  if (!spec.baseUrl) throw new Error(`A server URL is required for ${spec.kind}.`);
  return spec.baseUrl;
}

const hostedUrl = (spec: ChatModelSpec): string =>
  spec.baseUrl ?? endpointUrl(spec.kind, spec.endpoint, spec.catalogId) ?? requireBaseUrl(spec);

/**
 * The APIs sent a reply schema as it is written: Anthropic closes objects
 * itself, Gemini reads a smaller schema language, and the local server of
 * Ollama constrains a small model's decoding by the schema, where every
 * property forced would change what it writes. Every other API either
 * enforces OpenAI's strict rules (OpenAI, xAI, OpenRouter, DeepSeek, Kimi,
 * any server that takes `json_schema`) or accepts a schema that meets them
 * (#2146).
 */
const SCHEMA_AS_WRITTEN: ReadonlySet<ChatProviderKind> = new Set([
  "anthropic",
  "claude-account",
  "google",
  "ollama",
]);

function withStrictSchema(model: ChatLanguageModel): ChatLanguageModel {
  return wrapLanguageModel({
    model,
    middleware: {
      specificationVersion: "v4",
      transformParams: async ({ params }) => {
        const { responseFormat } = params;
        if (responseFormat?.type !== "json" || !responseFormat.schema) return params;
        return {
          ...params,
          responseFormat: { ...responseFormat, schema: strictSchema(responseFormat.schema) },
        };
      },
    },
  });
}

/**
 * The AI SDK provider for each kind, with what every request to its provider
 * carries: for OpenAI and xAI, `store: false`, as the Responses API keeps
 * requests unless every one says not to; for a small call, thinking off; for
 * the Answer's, the request for a summary of the model's reasoning; and for
 * an API that enforces a reply schema, the schema in its strict form.
 */
export const createAiSdkChatModel: ChatModelFactory = (spec) => {
  const request = catalogProviderOf(anthropicFor(spec.kind), spec.catalogId)?.request;
  const base = providerModel(spec);
  let model = base;
  if (!SCHEMA_AS_WRITTEN.has(spec.kind)) model = withStrictSchema(model);
  if (request?.store === false) {
    model = withoutStorage(model, spec.kind === "xai" ? "xai" : "openai");
  }
  if (anthropicFor(spec.kind) === "anthropic") model = withCacheBreakpoints(model);
  // The ChatGPT plan has no catalog entry of its own: it thinks as OpenAI's models do (#3354).
  const thinkingOff = (spec.kind === "chatgpt" ? thinkingQuirks(spec.kind) : request)?.thinkingOff;
  if (spec.thinking === "off" && thinkingOff && canSkipThinking(spec, thinkingOff)) {
    model = withThinkingOff(model, spec, thinkingOff);
  }
  const thinking = thinkingOptions(spec);
  if (thinking) model = withAnswerThinking(model, spec, thinking);
  // Last, so that no request of any provider carries a turn that said nothing (#2701).
  return inheritPreload(withoutEmptyTurns(model), base);
};

/** A Claude account's requests are Anthropic's Messages API, with what the catalog says of it. */
const anthropicFor = (kind: ChatProviderKind): ChatProviderKind =>
  kind === "claude-account" ? "anthropic" : kind;

/** The ChatGPT plan is OpenAI's Responses API: it thinks as OpenAI's models do. */
const thinkingQuirks = (kind: ChatProviderKind) =>
  catalogProviderOfKind(kind === "chatgpt" ? "openai" : anthropicFor(kind))?.request;

const summaryQuirk = (kind: ChatProviderKind) => thinkingQuirks(kind)?.reasoningSummary;

/**
 * Whether a provider's reasoning comes back as its own summary (Anthropic,
 * OpenAI's Responses API), which an Answer may show; any other's is raw chain
 * of thought, which is never kept or shown (#391).
 */
export const summarizesReasoning = (kind: ChatProviderKind): boolean =>
  summaryQuirk(kind) !== undefined;

/**
 * The provider options of a call that thinks: its provider's summary of the reasoning, where it
 * gives one, and the effort the catalog gives the call's kind. None for a small call, a model the
 * summary leaves out (one that doesn't think by default: thinking isn't turned on for it), or one
 * the catalog knows doesn't reason; on a provider without a summary, only the effort its entry
 * names for the model.
 */
function thinkingOptions(
  spec: Pick<ChatModelSpec, "kind" | "modelId" | "endpoint" | "catalogId" | "thinking">,
): ProviderOptions | null {
  if (spec.thinking === undefined || spec.thinking === "off") return null;
  const set = modelsProviderOfKind(spec.kind, spec.endpoint, spec.catalogId);
  if (catalogFacts(set, spec.modelId)?.reasoning === false) return null;
  const quirks = thinkingQuirks(spec.kind);
  const summary = quirks?.reasoningSummary;
  if (summary?.only && !summary.only.some((prefix) => spec.modelId.startsWith(prefix))) return null;
  const effort =
    spec.thinking === "summary" ? undefined : effortOf(quirks?.effort, spec.modelId, spec.thinking);
  if (!summary) return effort ?? null;
  return effort
    ? withOptionsOver({ providerOptions: summary.options }, effort).providerOptions
    : summary.options;
}

function effortOf(
  effort: RequestQuirks["effort"],
  modelId: string,
  kind: ThinkingKind,
): ProviderOptions | undefined {
  const own = effort?.models?.[modelId] ?? effort?.models?.[withoutDateSuffix(modelId)];
  return own && kind in own ? own[kind] : effort?.kinds?.[kind];
}

/** Whether thinking can be turned off on this model: not on one the provider says always thinks, nor one the catalog knows doesn't think. */
function canSkipThinking(
  spec: ChatModelSpec,
  { unless = [], except = [] }: NonNullable<RequestQuirks["thinkingOff"]>,
): boolean {
  if (unless.some((prefix) => spec.modelId.startsWith(prefix))) return false;
  if (except.includes(spec.modelId) || except.includes(withoutDateSuffix(spec.modelId))) {
    return false;
  }
  const set = modelsProviderOfKind(spec.kind, spec.endpoint, spec.catalogId);
  return spec.thinkingOff !== undefined || catalogFacts(set, spec.modelId)?.reasoning !== false;
}

const namedByRefusal = new Map<string, ProviderOptions>();

function refusedForm(
  error: unknown,
  refused: readonly { names: string; options: ProviderOptions }[] | undefined,
): ProviderOptions | undefined {
  if (!APICallError.isInstance(error) || error.statusCode !== 400) return undefined;
  const said = `${error.message} ${error.responseBody ?? ""}`;
  return refused?.find((each) => said.includes(each.names))?.options;
}

/**
 * Every call carries the options of the model's form; a call a model refuses is asked again once
 * in the form `named` gives for its refusal, judged against the options that call sent, and that
 * form is kept for the model's later calls.
 */
function withRememberedForm(
  model: ChatLanguageModel,
  key: string,
  initial: () => ProviderOptions,
  named: (error: unknown, sent: ProviderOptions) => ProviderOptions | undefined,
): ChatLanguageModel {
  const options = () => namedByRefusal.get(key) ?? initial();
  const sentBy = new WeakMap<object, ProviderOptions>();
  return wrapLanguageModel({
    model,
    middleware: {
      specificationVersion: "v4",
      transformParams: async ({ params }) => {
        const sent = options();
        const next = withOptionsOver(params, sent);
        sentBy.set(next, sent);
        return next;
      },
      wrapGenerate: async ({ doGenerate, params, model: inner }) => {
        try {
          return await doGenerate();
        } catch (error) {
          const form = named(error, sentBy.get(params) ?? options());
          if (!form) throw error;
          namedByRefusal.set(key, form);
          return inner.doGenerate(withOptionsOver(params, form));
        }
      },
      wrapStream: async ({ doStream, params, model: inner }) => {
        try {
          return await doStream();
        } catch (error) {
          const form = named(error, sentBy.get(params) ?? options());
          if (!form) throw error;
          namedByRefusal.set(key, form);
          return inner.doStream(withOptionsOver(params, form));
        }
      },
    },
  });
}

// A model the catalog doesn't know yet may refuse the provider's form; its refusal names the one it takes (#907).
function withThinkingOff(
  model: ChatLanguageModel,
  spec: ChatModelSpec,
  thinkingOff: NonNullable<RequestQuirks["thinkingOff"]>,
): ChatLanguageModel {
  const set = modelsProviderOfKind(spec.kind, spec.endpoint, spec.catalogId);
  return withRememberedForm(
    model,
    `${spec.catalogId ?? spec.kind}\n${spec.modelId}`,
    () => spec.thinkingOff ?? catalogFacts(set, spec.modelId)?.thinkingOff ?? thinkingOff.options,
    (error, sent) => {
      const form = refusedForm(error, thinkingOff.refused);
      return form && form !== sent ? form : undefined;
    },
  );
}

// A model must never fail for its thinking budget: one that refuses it is asked again without it (#899).
function withAnswerThinking(
  model: ChatLanguageModel,
  spec: ChatModelSpec,
  options: ProviderOptions,
): ChatLanguageModel {
  const refused = thinkingQuirks(spec.kind)?.effort?.refused;
  return withRememberedForm(
    model,
    `answers\n${spec.catalogId ?? spec.kind}\n${spec.modelId}`,
    () => options,
    (error, sent) => {
      const without = refusedForm(error, refused);
      const dropsSomething = Object.entries(without ?? {}).some(([provider, values]) =>
        Object.keys(values).some((name) => sent[provider]?.[name] !== undefined),
      );
      return without && dropsSomething
        ? withOptionsOver({ providerOptions: sent }, without).providerOptions
        : undefined;
    },
  );
}

function providerModel(spec: ChatModelSpec): ChatLanguageModel {
  switch (spec.kind) {
    case "openai": {
      const apiKey = requireKey(spec);
      const baseURL = hostedUrl(spec);
      return lazyLanguageModel("openai.responses", spec.modelId, async () => {
        const { createOpenAI } = await import("@ai-sdk/openai");
        return createOpenAI({ apiKey, baseURL }).responses(spec.modelId);
      });
    }
    case "anthropic": {
      const apiKey = requireKey(spec);
      const baseURL = hostedUrl(spec);
      return lazyLanguageModel("anthropic.messages", spec.modelId, async () => {
        const { createAnthropic } = await import("@ai-sdk/anthropic");
        return createAnthropic({ apiKey, baseURL })(spec.modelId);
      });
    }
    case "google": {
      const apiKey = requireKey(spec);
      const baseURL = hostedUrl(spec);
      return lazyLanguageModel("google.generative-ai", spec.modelId, async () => {
        const { createGoogle } = await import("@ai-sdk/google");
        return createGoogle({ apiKey, baseURL })(spec.modelId);
      });
    }
    case "deepseek": {
      const apiKey = requireKey(spec);
      const baseURL = hostedUrl(spec);
      return lazyLanguageModel("deepseek.chat", spec.modelId, async () => {
        const { createDeepSeek } = await import("@ai-sdk/deepseek");
        return createDeepSeek({ apiKey, baseURL })(spec.modelId);
      });
    }
    case "qwen": {
      const apiKey = requireKey(spec);
      const baseURL = hostedUrl(spec);
      return lazyLanguageModel("alibaba.chat", spec.modelId, async () => {
        const { createAlibaba } = await import("@ai-sdk/alibaba");
        return createAlibaba({ apiKey, baseURL })(spec.modelId);
      });
    }
    case "kimi": {
      const apiKey = requireKey(spec);
      const baseURL = hostedUrl(spec);
      return lazyLanguageModel("moonshotai.chat", spec.modelId, async () => {
        const { createMoonshotAI } = await import("@ai-sdk/moonshotai");
        return createMoonshotAI({ apiKey, baseURL })(spec.modelId);
      });
    }
    case "glm": {
      const apiKey = requireKey(spec);
      const baseURL = hostedUrl(spec);
      return lazyLanguageModel("zai.chat", spec.modelId, async () => {
        const { createZai } = await import("@ai-sdk/zai");
        return createZai({ apiKey, baseURL })(spec.modelId);
      });
    }
    case "mistral": {
      const apiKey = requireKey(spec);
      const baseURL = hostedUrl(spec);
      return lazyLanguageModel("mistral.chat", spec.modelId, async () => {
        const { createMistral } = await import("@ai-sdk/mistral");
        return createMistral({ apiKey, baseURL })(spec.modelId);
      });
    }
    case "xai": {
      const apiKey = requireKey(spec);
      const baseURL = hostedUrl(spec);
      // The Responses API, which is the AI SDK's default for xAI (made through `withoutStorage`).
      return lazyLanguageModel("xai.responses", spec.modelId, async () => {
        const { createXai } = await import("@ai-sdk/xai");
        return createXai({ apiKey, baseURL })(spec.modelId);
      });
    }
    case "openrouter": {
      const apiKey = requireKey(spec);
      const baseURL = hostedUrl(spec);
      const extraBody = catalogProviderOfKind("openrouter")?.request?.body ?? {};
      // "strict" asks for streamed token usage; the body carries the provider's routing
      // preferences (no providers that keep or train on prompts).
      const base = lazyLanguageModel("openrouter", spec.modelId, async () => {
        const { createOpenRouter } = await import("@openrouter/ai-sdk-provider");
        return createOpenRouter({
          apiKey,
          baseURL,
          compatibility: "strict",
          extraBody,
        })(spec.modelId);
      });
      return inheritPreload(withOpenRouterRouting(base, baseURL, globalThis.fetch), base);
    }
    case "siliconflow":
    case "openai-compatible": {
      const provider = catalogProviderOf(spec.kind, spec.catalogId);
      const quirks = provider?.request?.openAiCompatible;
      const name = provider?.id ?? spec.kind;
      const baseURL = hostedUrl(spec);
      const apiKey =
        provider?.apiKey === "required" ? requireKey(spec) : (spec.apiKey ?? undefined);
      const includeUsage = quirks?.includeUsage ?? false;
      const supportsStructuredOutputs = quirks?.supportsStructuredOutputs ?? false;
      return lazyLanguageModel(`${name}.chat`, spec.modelId, async () => {
        const { createOpenAICompatible } = await import("@ai-sdk/openai-compatible");
        return createOpenAICompatible({
          name,
          baseURL,
          apiKey,
          includeUsage,
          supportsStructuredOutputs,
        })(spec.modelId);
      });
    }
    case "ollama":
      // Ollama's own API, which sets the context window and refuses rather than cuts a
      // longer request (see ./ollamaChat). It holds a reply to a JSON schema too, which
      // Answers from models without Tools use for their Citations (#30).
      return createOllamaChatModel({
        baseUrl: requireBaseUrl(spec),
        modelId: spec.modelId,
        settings: spec.ollama ?? DEFAULT_OLLAMA_SETTINGS,
      });
    case "chatgpt":
      if (!spec.credentials) throw new Error("A ChatGPT sign-in is required.");
      return createPlanChatModel({
        baseUrl: requireBaseUrl(spec),
        modelId: spec.modelId,
        credentials: spec.credentials,
      });
    case "claude-account":
      if (!spec.credentials) throw new Error("A Claude sign-in is required.");
      return createClaudeAccountChatModel({
        baseUrl: requireBaseUrl(spec),
        modelId: spec.modelId,
        credentials: spec.credentials,
        request: spec.request ?? {},
      });
    case "copilot":
      if (!spec.credentials) throw new Error("A GitHub sign-in is required.");
      return createCopilotChatModel({
        baseUrl: requireBaseUrl(spec),
        modelId: spec.modelId,
        credentials: spec.credentials,
        headers: spec.request?.headers ?? {},
      });
  }
}
