import type { ChatProviderKind } from "../core/api";
import {
  catalogModel,
  catalogProvider,
  modelsProviderOfKind,
  providersWithModels,
  withoutDateSuffix,
} from "../core/providers/catalog";
import { DECISION_HOST_ENTRIES } from "../core/providers/catalog/decisions";
import { LOCAL_MODELS } from "../core/providers/catalog/local";

/** What names a model: the provider it runs on, and the names that provider's own list gives. */
export interface ModelSource {
  kind?: ChatProviderKind | null;
  /** A hosted provider's endpoint, for the catalog set of its region. */
  endpoint?: string | null;
  /** The provider's own names by model id, where its list gives them (the ChatGPT plan's). */
  names?: Readonly<Record<string, string>> | undefined;
}

/** Providers whose model ids the User names: the catalog has nothing to say about them. */
const SERVERS: ReadonlySet<ChatProviderKind> = new Set(["ollama", "openai-compatible"]);

/** The sets searched when the provider isn't known: the first-class ones before OpenRouter's many. */
function searchSets(): string[] {
  const all = providersWithModels();
  return [
    ...all.filter((set) => !set.startsWith("openrouter")),
    ...all.filter((set) => set.startsWith("openrouter")),
  ];
}

const tidy = (name: string) => name.replace(/\s*\(latest\)$/i, "").trim();

const namesForRole = (set: string, modelId: string): boolean => {
  const provider = catalogProvider(set.split("/")[0] ?? set);
  const id = withoutDateSuffix(modelId);
  return Object.values(provider?.roles ?? {}).some(
    (each) => each !== undefined && withoutDateSuffix(each) === id,
  );
};

function catalogName(modelId: string, { kind, endpoint }: ModelSource): string | undefined {
  if (kind === "ollama") return LOCAL_MODELS.find((model) => model.tag === modelId)?.name;
  if (kind) {
    return SERVERS.has(kind)
      ? undefined
      : catalogModel(modelsProviderOfKind(kind, endpoint), modelId)?.name;
  }
  const sets = searchSets();
  // A model a provider names for a role is its own; another provider may resell it under a longer name (#1317).
  for (const set of sets) {
    if (!namesForRole(set, modelId)) continue;
    const name = catalogModel(set, modelId)?.name;
    if (name) return name;
  }
  for (const set of sets) {
    const name = catalogModel(set, modelId)?.name;
    if (name) return name;
  }
  return LOCAL_MODELS.find((model) => model.tag === modelId)?.name;
}

/** A decision model's name on any host that lists it: a check names the model that read a sentence (#3118). */
const decisionName = (modelId: string): string | undefined =>
  Object.values(DECISION_HOST_ENTRIES)
    .flatMap((host) => host.models)
    .find((model) => model.id === modelId)?.name;

/**
 * The name to show for a model, in every language (names aren't translated):
 * the provider catalog's, else the provider's own list's, else a decision host's, else the id itself,
 * for one nothing names (an Ollama tag, an OpenAI-compatible server's model).
 * Without a provider the catalog is searched whole.
 */
export function modelName(modelId: string, source: ModelSource = {}): string {
  const found = catalogName(modelId, source) ?? source.names?.[modelId] ?? decisionName(modelId);
  return (found && tidy(found)) || modelId;
}

/**
 * A model's name where room is short, as the composer's chip shows it: without Anthropic's
 * "Claude" and without the version between a family and its tier, so "Claude Haiku 5.5" is
 * "Haiku 5.5" and "DeepSeek V4.1 Flash" is "DeepSeek Flash". The full name stays in the chip's tooltip.
 */
export function shortModelName(name: string): string {
  return name.replace(/^Claude (?=\S)/, "").replace(/^(\S+) V\d+(?:\.\d+)* (?=\S)/, "$1 ");
}

/** Short label for a model id from an AI run (e.g. "claude-sonnet-5-5" -> "Sonnet 5.5"). */
export const shortModel = (id: string): string => {
  const found = id.match(/^claude-([a-z]+)-(\d+)(?:-(\d+))?/);
  if (!found) return id;
  const [, family = "", major = "", minor] = found;
  return `${family.charAt(0).toUpperCase()}${family.slice(1)} ${major}${minor ? `.${minor}` : ""}`;
};

/**
 * Full model name for a model id reported by the User's own AI (#4303): strips context tags like
 * "[1m]" and looks up the app's exact model catalog; never guesses or truncates unknown ids.
 */
export function ownAiModelName(modelId: string): string {
  const trimmed = modelId.trim();
  const base = trimmed.replace(/\[[^\]]+\]$/, "").trim();
  if (!base) return trimmed;
  const named = modelName(base, {});
  return named !== base ? named : trimmed;
}

/**
 * Formats a model name with its service/program place in one place across exports and cards
 * (#4303): collapses when place is absent or equals name ("Claude Code", never
 * "Claude Code (Claude Code)"), and formats with language-appropriate brackets via `format`.
 */
export function formatModelAtPlace(
  name: string,
  place: string | null | undefined,
  format: (name: string, place: string) => string,
): string {
  const cleanName = name.trim();
  const cleanPlace = place?.trim() || null;
  if (!cleanName) return cleanPlace ?? "";
  if (!cleanPlace || cleanPlace === cleanName) return cleanName;
  return format(cleanName, cleanPlace);
}
