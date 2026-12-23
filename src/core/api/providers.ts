import type { ChatModelChoice } from "./accounts";

/**
 * The built-in embedding model, which Document search uses on this computer.
 * Its files are downloaded once into the data folder (about 135 MB). The
 * download sends nothing of the User's, so it needs no consent.
 * - "not-downloaded": nothing has asked for it yet.
 * - "downloading": see the byte counts.
 * - "ready": downloaded and checked. Embedding works offline from here on.
 * - "failed": see `error`; `downloadEmbeddingModel` tries again.
 */
export type EmbeddingModelState = "not-downloaded" | "downloading" | "ready" | "failed";

/**
 * Where the built-in models download from (#1578): Hugging Face, IncarnaMind's copy on
 * ModelScope, hf-mirror.com, IncarnaMind's copy on Cloudflare R2.
 */
export type ModelSourceId = "huggingface" | "modelscope" | "hf-mirror" | "r2";

export interface EmbeddingModelError {
  /**
   * "network": the download stopped, e.g. offline; a retry resumes it.
   * "integrity": a downloaded file didn't match its recorded size and SHA-256, so it was thrown away.
   * "storage": the files couldn't be written to the data folder, e.g. the disk is full.
   * "load": the files are there, but the model couldn't start on this computer.
   */
  kind: "network" | "integrity" | "storage" | "load";
  /** Technical detail in English, for logs and tooltips. */
  message: string;
  /** A download every source failed (#1578): what each one said, in the order tried. */
  sources?: { source: ModelSourceId; message: string }[];
}

/** The source the User picked on a failed download's line; "auto" tries them all in the probe's order. */
export type ModelSourceChoice = "auto" | "huggingface" | "modelscope";

export const MODEL_SOURCE_CHOICES: readonly ModelSourceChoice[] = [
  "auto",
  "huggingface",
  "modelscope",
];

export const CALL_HELP_MODELS = ["fastest", "answers"] as const;

export type CallHelpModel = (typeof CALL_HELP_MODELS)[number];

export interface EmbeddingModelStatus {
  /** The model's name, e.g. "multilingual-e5-small". */
  name: string;
  /** Where the files are downloaded from, e.g. "huggingface.co": traffic that carries no User content. */
  host: string;
  state: EmbeddingModelState;
  /** Bytes downloaded and checked so far. */
  downloadedBytes: number;
  totalBytes: number;
  /** Set when `state` is "failed". */
  error: EmbeddingModelError | null;
}

/**
 * Where Passages and search queries are embedded. "off", the default: nothing
 * is embedded, and search finds Passages by their words, reranked (ADR-0009,
 * 2026-10-10). "built-in" is the model above, on this computer. The others
 * trade privacy for quality: a cloud provider receives the text of every
 * Document, and every search query. "ollama" is Ollama's embeddings, normally
 * on this computer too. An install from before embeddings could be off keeps
 * them on only if the User had chosen a provider other than the built-in model.
 */
export const embeddingProviderKinds = [
  "off",
  "built-in",
  "openai",
  "google",
  "openai-compatible",
  "ollama",
] as const;

export type EmbeddingProviderKind = (typeof embeddingProviderKinds)[number];

/**
 * Prefilled when a provider is picked; any embedding model the account has
 * can be typed instead. Ollama's is multilingual (bge-m3, the best model in
 * ADR-0009's comparison); it must be pulled first.
 */
export const SUGGESTED_EMBEDDING_MODELS: Readonly<
  Record<Exclude<EmbeddingProviderKind, "off" | "built-in">, string>
> = {
  openai: "text-embedding-3-small",
  google: "gemini-embedding-001",
  "openai-compatible": "",
  ollama: "bge-m3",
};

export interface SaveEmbeddingProviderInput {
  kind: EmbeddingProviderKind;
  /** Required for "openai-compatible"; optional for "ollama" (Ollama's local port); not allowed otherwise. */
  baseUrl?: string;
  /** A new API key. Leave it out to keep the one stored for the same provider and server. */
  apiKey?: string;
  /** The embedding model. Required, except for "off" and "built-in", which take none. */
  modelId?: string;
}

/** Settings to test, which need not be saved. Without a key, the one stored for the same provider and server. */
export type TestEmbeddingConnectionInput = SaveEmbeddingProviderInput;

/**
 * Documents being embedded after embeddings were turned on, or again after
 * the embedding model changed. Each one goes through the usual statuses
 * ("embedding", then "ready"); until it is done, keyword search still finds
 * its Passages, but vector search doesn't: vectors from different models are
 * never compared. Turning embeddings off ends it: nothing is embedded.
 */
/** A job with a key of its own from before keys were one per company (#2835). */
export type OlderKeyJob = "embeddings" | "rerank";

/** One live Note's own model pick, as read from its settings document (#4902). */
export interface NoteModelPick {
  mindId: string;
  model: ChatModelChoice;
}

/** Notes that still have the same own model pick on a saved service (#4902). */
export interface NoteModelPickGroup {
  model: ChatModelChoice;
  /** The model's display name from the catalog, else its id. */
  name: string;
  /** How many live Notes still have this pick. */
  count: number;
  /** Whether this model runs on this computer (sends to no cloud service). */
  local: boolean;
}

/**
 * Live Notes that still have an own model pick from an earlier version (#4902): on a saved
 * service, and different from the model in Settings.
 */
export interface NoteModelPicks {
  /** Total live Notes counted across all groups. */
  total: number;
  /** Grouped by model, largest group first. */
  groups: NoteModelPickGroup[];
  /** Whether any counted Note uses a model on this computer. */
  hasLocal: boolean;
  /** How many counted Notes use a model on this computer. */
  localCount: number;
  /** Whether the Settings model is a cloud service. */
  settingsIsCloud: boolean;
  /** Each counted Note and the pick it held when read, to pass to `forgetNoteModelPicks`. */
  notes: NoteModelPick[];
}

export interface EmbeddingRebuild {
  /**
   * "provider-changed": the User turned embeddings on, or chose another embedding model.
   * "local-mode": local mode switched a cloud provider back to the built-in model.
   * "key-removed": the User removed the last key of the company whose model it was.
   */
  reason: "provider-changed" | "local-mode" | "key-removed";
  /** Documents with Passages to search. */
  total: number;
  /** Of those, the ones whose Passages are all embedded with the target model. */
  done: number;
  /**
   * The model still answering searches while the new one builds (#2879). Absent on first turn-on,
   * or when the previous model can no longer be used (Local mode, removed key, permission taken back).
   */
  previous?: EmbeddingProvider | null;
  /** Names this switch, for `cancelEmbeddingSwitch`. */
  switchId?: string;
  /** Whether the User can go back to `previous` without re-embedding existing Documents. */
  canRevert?: boolean;
}

/**
 * Where document search reranks its best matches. "built-in", the default, is
 * a small multilingual reranking model on this computer: nothing is sent, it
 * needs no key, and local mode doesn't pause it; its files are downloaded
 * once, when the first Documents are ready to search. The others are
 * reranking services, used with a key.
 */
export const rerankProviderKinds = ["built-in", "cohere", "voyage"] as const;

export type RerankProviderKind = (typeof rerankProviderKinds)[number];

/** The reranking services: the search query and the Passages it found are sent to them. */
export type RerankServiceKind = Exclude<RerankProviderKind, "built-in">;

/** The model each service reranks with unless the User names another: both are multilingual. */
export const DEFAULT_RERANK_MODELS: Readonly<Record<RerankServiceKind, string>> = {
  cohere: "rerank-v3.5",
  voyage: "rerank-2.5",
};

/**
 * The built-in reranking model's files, downloaded once into the data folder:
 * the same states as the built-in embedding model's.
 */
export type RerankingModelStatus = EmbeddingModelStatus;

export interface SaveRerankSettingsInput {
  kind: RerankProviderKind;
  /** A new key, for a service. Leave it out to keep the stored one (for the same kind); the first save needs one. */
  apiKey?: string;
  /** Null or empty: the service's default model (`DEFAULT_RERANK_MODELS`). Left out: unchanged. Not for "built-in". */
  modelId?: string | null;
}

/** Settings to test, which need not be saved; those left out are the saved ones. Services only. */
export interface TestRerankConnectionInput {
  kind?: RerankServiceKind;
  apiKey?: string;
  modelId?: string | null;
}

/**
 * Where Answers can come from. "ollama" is an OpenAI-compatible server run by
 * Ollama, normally on this computer; it also offers one-click model downloads.
 * "chatgpt" is the User's ChatGPT plan, used through Sign in with ChatGPT
 * instead of an API key (see `ChatGptPlanStatus`); "claude-account" the
 * User's Claude plan, signed in with their Claude account (see `ClaudeAccountStatus`);
 * "copilot" the User's GitHub Copilot plan, signed in with GitHub (see `CopilotStatus`).
 */
export const chatProviderKinds = [
  "openai",
  "anthropic",
  "google",
  "deepseek",
  "qwen",
  "kimi",
  "glm",
  "siliconflow",
  "mistral",
  "xai",
  "openrouter",
  "openai-compatible",
  "ollama",
  "chatgpt",
  "claude-account",
  "copilot",
] as const;

export type ChatProviderKind = (typeof chatProviderKinds)[number];

/** A service outside this computer that IncarnaMind can send data to. */
export interface ExternalService {
  /** The API's origin, e.g. "https://api.openai.com". Consent is recorded per service. */
  id: string;
  /** What the User sees, e.g. "OpenAI" or "api.deepseek.com". */
  name: string;
  /** The catalog entry for this service when another API shares the provider, such as reranking. */
  catalogId?: string;
  /**
   * For a connected agent: the client its pairing was set up for, so the consent it is asked for
   * says what that agent does (#3639).
   */
  agentClient?: string;
}

/** The embedding model search uses on this device, or "off". */
export interface EmbeddingProvider {
  kind: EmbeddingProviderKind;
  /** The server's URL for "openai-compatible" and "ollama"; null for the others. */
  baseUrl: string | null;
  /** The model, e.g. "text-embedding-3-small"; for "built-in", the built-in model's name; empty for "off". */
  modelId: string;
  /** Whether an API key is stored for it. Keys live in the keychain, never in the database. */
  hasApiKey: boolean;
  /** How many numbers the model's vectors have: known once it has made one (384 for the built-in model). */
  dimensions: number | null;
  /** Where Document text and search queries go, or null when they stay on this computer. */
  service: ExternalService | null;
}

/**
 * Rerank on this device. On by default, with the built-in model: the User can
 * choose a service instead, or turn it off, and search is then as it was.
 */
export interface RerankSettings {
  /** Reranking is on, built in or with a key: document search reranks its candidates. False: the User turned it off. */
  enabled: boolean;
  /** The User hasn't chosen on this device: reranking is on with the built-in model, the default. */
  byDefault: boolean;
  /** It went back to the built-in model when the last key of its company's account was removed (#2835). */
  keyRemoved?: boolean;
  kind: RerankProviderKind | null;
  /** The model, e.g. "rerank-v3.5" or the built-in model's name; null when rerank isn't set up. */
  modelId: string | null;
  /** Whether a service's key can be read on this device. Keys live in the keychain, never in the database. Always false for "built-in". */
  hasApiKey: boolean;
  /** Where the Question and candidate Passages go, while a service is set up; null for "built-in". */
  service: ExternalService | null;
  /** Local mode is on and a service is set up: nothing is reranked, though the settings are kept. */
  paused: boolean;
  /**
   * The built-in model (its name and download size), whichever is chosen, and
   * its download. While "built-in" is chosen and it isn't "ready", search
   * keeps its own order.
   */
  model: RerankingModelStatus;
  /**
   * Where the built-in model runs on this computer: on the GPU, or on the CPU
   * where no GPU can run it. Null until it has run since IncarnaMind started.
   */
  runsOn: "gpu" | "cpu" | null;
}

export interface ChatProvider {
  /** A random UUID generated on this device. */
  id: string;
  kind: ChatProviderKind;
  /**
   * The provider in the catalog of providers and models (`src/core/providers/catalog`);
   * null for one it doesn't have, the ChatGPT plan.
   */
  catalogId: string | null;
  /** A hosted provider's endpoint, by its id in the catalog (e.g. "global"); null for a server's. */
  endpoint: string | null;
  /** The server's URL for "openai-compatible" and "ollama"; null for the others. */
  baseUrl: string | null;
  /**
   * A key added for meeting transcription and Document search alone (#3767): its models answer
   * nothing here, and none is offered in a model picker or made a default. Absent otherwise.
   */
  jobsOnly?: true;
  /** Whether an API key is stored for it. Keys live in the keychain, never in the database. */
  hasApiKey: boolean;
  /**
   * True when a key is saved for it but this device can't open it, as after the
   * keyring that saved it changed. Absent when a key is readable or none is saved.
   */
  apiKeyUnreadable?: boolean;
  /** Where Questions go, or null when the server runs on this computer and nothing leaves it. */
  service: ExternalService | null;
}

export interface SaveChatProviderInput {
  kind: ChatProviderKind;
  /**
   * A preset of the "openai-compatible" kind, by its catalog id, e.g. "groq":
   * its endpoint and name come from the catalog. Left out: the kind's own.
   */
  catalogId?: string;
  /**
   * A hosted provider's endpoint (its region), by its id in the catalog, e.g.
   * "intl" for Qwen. Left out: its first. Each endpoint is its own provider
   * with its own key, as keys and model lists differ by region.
   */
  endpoint?: string;
  /** Required for "openai-compatible"; optional for "ollama" (Ollama's local port); not allowed otherwise. */
  baseUrl?: string;
  /**
   * The value an endpoint's address is built from, for an endpoint that needs
   * one (an AWS region, a Cloudflare account). Each value is its own provider.
   */
  endpointValue?: string;
  /** A new API key. Leave it out to keep the stored one; null removes it. */
  apiKey?: string | null;
  /** The model to make the default, e.g. "gpt-5.4-mini". */
  modelId: string;
  /**
   * The default model stays as it is when there is one; `modelId` becomes it only when there is
   * none. "always": it stays as it is, none included, for a key kept for something else alone.
   */
  keepDefault?: boolean | "always";
  /**
   * A key for meeting transcription and Document search alone (`ChatProvider.jobsOnly`). It
   * applies only to a company not saved yet: one saved before keeps what it is.
   */
  jobsOnly?: boolean;
}

export interface TestChatConnectionInput {
  kind: ChatProviderKind;
  catalogId?: string;
  /** The endpoint to test (see `SaveChatProviderInput`). */
  endpoint?: string;
  baseUrl?: string;
  endpointValue?: string;
  /** The key to test. Leave it out to test the key stored for the same provider. */
  apiKey?: string;
  modelId: string;
}

/** Why a request to a model provider failed, so the UI can say what to fix. */
export type ProviderErrorKind =
  | "auth"
  /** A saved key this device can't open (e.g. the keyring changed): the User enters it again. */
  | "api-key-unreadable"
  | "model"
  | "rate-limit"
  | "network"
  | "provider"
  /**
   * The provider refused the request as it was sent (an HTTP 4xx other than a refused key, an
   * unknown model, a timeout or a rate limit): sent again, it would be refused again.
   */
  | "refused"
  /** The provider says the account is out of credit (or its billing is stuck): only adding credit, or another model, helps. */
  | "out-of-credit"
  /** The provider doesn't serve the country or region the request came from, whatever the key. */
  | "region"
  | "consent-declined"
  /** The User turned off the flow to the model's service while the work was under way: nothing more was sent. */
  | "consent-revoked"
  /** "Keep everything on this computer" is on and the model isn't on this computer: nothing was sent, or the Answer was stopped. */
  | "local-mode"
  /** The model is in Ollama on this computer, and Ollama isn't running: found before anything was sent. */
  | "ollama-not-running"
  /** Anthropic: a model that requires 30-day data retention (Fable 5.1), asked by an organization or workspace that has it off. */
  | "data-retention"
  /** ChatGPT plan: there is no sign-in on this device, or it expired: sign in again. */
  | "not-signed-in"
  /** ChatGPT plan: the plan's usage limit, or the one the User set for IncarnaMind, is reached. */
  | "plan-limit"
  /**
   * ChatGPT plan: OpenAI refused a valid sign-in, e.g. the plan isn't one that
   * can be used in other apps, or the request came from a region it doesn't serve.
   */
  | "blocked"
  /**
   * A local model: the request doesn't fit its context window, even with the
   * oldest Question context left out. Nothing is cut silently.
   */
  | "too-long"
  /**
   * The model's context window can't hold what every request carries (its instructions and Tools)
   * with room left to read a Passage, however short the Question: nothing was sent (#3045).
   */
  | "window-too-small"
  /** The request could pass the User's monthly cap (`UserSettings.monthlyCap`): nothing was sent. */
  | "cost-cap"
  /** The model's reply ended with no text, or none that could be read. */
  | "no-answer"
  /** The model's reply reached its call's output limit and was cut off (#2275). */
  | "cut-short"
  /** As "cut-short", at an output cap the app lowered for the model's small window: asking again can't help (#3045). */
  | "cut-short-small-window"
  | "unknown";

// Keyed by every kind, so a new one that isn't listed fails to compile instead of being missed.
export const PROVIDER_ERROR_KINDS: Record<ProviderErrorKind, true> = {
  auth: true,
  "api-key-unreadable": true,
  model: true,
  "rate-limit": true,
  network: true,
  provider: true,
  refused: true,
  "out-of-credit": true,
  region: true,
  "consent-declined": true,
  "consent-revoked": true,
  "local-mode": true,
  "ollama-not-running": true,
  "data-retention": true,
  "not-signed-in": true,
  "plan-limit": true,
  blocked: true,
  "too-long": true,
  "window-too-small": true,
  "cost-cap": true,
  "no-answer": true,
  "cut-short": true,
  "cut-short-small-window": true,
  unknown: true,
};

/** The part of an Answer's request too long for the model's window, when it isn't the Question: text selected in a Note (#3045). */
export type TooLongPart = "selection";

export const TOO_LONG_PARTS: readonly TooLongPart[] = ["selection"];

/**
 * How a model's requests are paid for (src/core/providers/catalog/billing.ts):
 * per token on an API key, from a plan's own limits (the ChatGPT plan), or
 * not at all (a model on this computer).
 */
export type Billing = "per-token" | "plan" | "free";

export type Currency = "USD" | "CNY";

export interface Money {
  currency: Currency;
  amount: number;
}

export const MAX_MONTHLY_CAP = 1_000_000;

/**
 * The most IncarnaMind may spend in a calendar month on models billed per
 * token. Before each such request its most (its prompt and its output limit)
 * is reserved, and a request whose reservation would pass the cap isn't sent.
 * What is spent and what is still reserved both count against it. Spending
 * in the other currency counts at a fixed rate.
 */
export interface MonthlyCap {
  amount: number;
  currency: Currency;
}

/** One saved provider's use this month. */
export interface ProviderCost {
  providerId: string;
  billing: Billing;
  requests: number;
  /** What its settled requests cost, in each currency they were priced in. */
  spent: Money[];
  /** Reserved for its open requests, per currency. */
  setAside: Money[];
  /** Tokens of requests to models with no known price: counted here, not toward the cap. */
  unpricedTokens: number;
  /** Requests a quit cut short with no usage known: counted as costing nothing (#636). */
  interrupted: number;
}
