import type { CannotAnswerReason, ChatProviderKind, OtherModel } from "../../api";
import { OVERRIDES } from "./overrides";
import { catalogProvider, catalogProviderOf, kindOfCatalogId } from "./providers";
import type { CatalogModel, GeneratedProviderModels, ModelFacts, Role } from "./types";

export interface LoadedCatalog {
  readonly models: ReadonlyMap<string, ReadonlyMap<string, CatalogModel>>;
  readonly nonChat: ReadonlyMap<string, ReadonlySet<string>>;
  readonly cannotAnswer: ReadonlyMap<string, ReadonlyMap<string, CannotAnswerReason>>;
}

/** A generated model with the hand-written corrections: its own over its provider's. */
const corrected = (providerId: string, model: CatalogModel): CatalogModel => ({
  ...model,
  ...OVERRIDES.providers[providerId],
  ...OVERRIDES.models[providerId]?.[model.id],
});

export function buildCatalog(raw: {
  providers: Record<string, GeneratedProviderModels>;
}): LoadedCatalog {
  return {
    models: new Map(
      Object.entries(raw.providers).map(([providerId, { models }]) => [
        providerId,
        new Map(models.map((model) => [model.id, corrected(providerId, model)])),
      ]),
    ),
    nonChat: new Map(
      Object.entries(raw.providers).map(([providerId, { nonChat }]) => [
        providerId,
        new Set(nonChat),
      ]),
    ),
    cannotAnswer: new Map(
      Object.entries(raw.providers).map(([providerId, { cannotAnswer }]) => [
        providerId,
        new Map<string, CannotAnswerReason>([
          ...Object.entries(cannotAnswer ?? {}),
          ...Object.entries(OVERRIDES.cannotAnswer[providerId] ?? {}),
        ]),
      ]),
    ),
  };
}

/** A model id without a date suffix: "gpt-4o-2024-08-06" is "gpt-4o", "claude-haiku-4-5-20251001" is "claude-haiku-4-5". */
export const withoutDateSuffix = (modelId: string) =>
  modelId.replace(/-(?:\d{4}-\d{2}-\d{2}|\d{8})$/, "");

export const MAX_MENU_MODELS = 100;

/** One order for Settings' Default model menu and the key form's list, so the two agree (#890). */
export const withRolesFirst = (
  roles: Partial<Record<Role, string>> | undefined,
  inMenu: readonly string[],
): string[] => [
  ...new Set([
    ...[roles?.answers, roles?.strongest, roles?.quickTasks].filter(
      (id): id is string => id !== undefined && inMenu.includes(id),
    ),
    ...inMenu,
  ]),
];

/**
 * Shared catalog lookup rules over either the eagerly loaded Node/main catalog (`./index`)
 * or the lazily loaded renderer catalog (`./renderer`).
 */
export function catalogLookup(read: () => LoadedCatalog | null) {
  /** The catalog providers whose models the generated facts cover. */
  const providersWithModels = (): string[] => [...(read()?.models.keys() ?? [])];

  /** A provider's models in the catalog. */
  const catalogModels = (providerId: string): CatalogModel[] => [
    ...(read()?.models.get(providerId)?.values() ?? []),
  ];

  /**
   * A model's catalog entry: by its exact id, else by its id without a date
   * suffix (a dated snapshot of a model the catalog knows). Nothing further is
   * guessed from the name.
   */
  function catalogModel(
    providerId: string | null | undefined,
    modelId: string,
  ): CatalogModel | undefined {
    const models = providerId ? read()?.models.get(providerId) : undefined;
    return models?.get(modelId) ?? models?.get(withoutDateSuffix(modelId));
  }

  /** What the catalog says a model can do and costs; undefined for a model it doesn't know. */
  function catalogFacts(
    providerId: string | null | undefined,
    modelId: string,
  ): Partial<ModelFacts> | undefined {
    const model = catalogModel(providerId, modelId);
    if (!model) return undefined;
    const { id: _id, name: _name, status: _status, ...facts } = model;
    return facts;
  }

  /** Whether the provider's list has this id as something other than a chat model (an embedding model, speech, images…). */
  function isNonChatModel(providerId: string | null | undefined, modelId: string): boolean {
    const ids = providerId ? read()?.nonChat.get(providerId) : undefined;
    return !!ids && (ids.has(modelId) || ids.has(withoutDateSuffix(modelId)));
  }

  /** Which API other than chat a model needs, when a source says; a dated snapshot has its model's. */
  function cannotAnswerReason(
    providerId: string | null | undefined,
    modelId: string,
  ): CannotAnswerReason | undefined {
    const reasons = providerId ? read()?.cannotAnswer.get(providerId) : undefined;
    return reasons?.get(modelId) ?? reasons?.get(withoutDateSuffix(modelId));
  }

  /**
   * Where the catalog puts a listed id: in the menu by default (undefined), or
   * under Other models. In the menu: a chat model it knows by that id (or a
   * dated snapshot of one, when `listed` doesn't also have the model itself)
   * that isn't deprecated. A provider the catalog has no models for (a server
   * the User gives) offers everything it lists. `shuttingDown`: the provider
   * has announced the model's end.
   */
  function otherModel(
    providerId: string,
    modelId: string,
    listed: ReadonlySet<string>,
    shuttingDown = false,
  ): Omit<OtherModel, "id"> | undefined {
    const models = read()?.models.get(providerId);
    if (!models) return undefined;
    const reason = cannotAnswerReason(providerId, modelId);
    if (reason) return { why: "cannot-answer", reason };
    const known = models.get(modelId);
    const base = withoutDateSuffix(modelId);
    const snapshot = !known && listed.has(base) && models.has(base);
    const model = known ?? (snapshot ? undefined : models.get(base));
    if (snapshot || shuttingDown || model?.status === "deprecated") return { why: "older" };
    return model ? undefined : { why: "unknown" };
  }

  /**
   * The model set a provider kind uses on an endpoint: the kind's own, or its
   * preset's (`catalogId`), OpenAI's for the ChatGPT plan, which serves
   * OpenAI's models, and Anthropic's for a Claude account. A provider whose
   * regions differ in their models has a set for each region after the first
   * ("qwen/intl"); an endpoint without a set of its own, or none given, uses
   * the provider's.
   */
  function modelsProviderOfKind(
    kind: ChatProviderKind,
    endpoint?: string | null,
    catalogId?: string | null,
  ): string {
    if (kind === "chatgpt") return "openai";
    if (kind === "claude-account") return "anthropic";
    const set = catalogProviderOf(kind, catalogId)?.id ?? kind;
    const regional = endpoint ? `${set}/${endpoint}` : undefined;
    return regional && read()?.models.has(regional) ? regional : set;
  }

  /** Before a key is saved its provider can't be asked for its list, so the catalog stands in for it. */
  function catalogMenu(catalogId: string, endpoint?: string | null): string[] {
    const provider = catalogProvider(catalogId);
    if (!provider) return [];
    const providerId = modelsProviderOfKind(kindOfCatalogId(catalogId), endpoint, catalogId);
    const models = read()?.models.get(providerId);
    const ids = new Set(models?.keys());
    const current = models
      ? [...ids]
          .filter((id) => {
            const base = withoutDateSuffix(id);
            // A provider lists a model or its dated snapshot, never both.
            return !(base !== id && ids.has(base)) && !otherModel(providerId, id, ids);
          })
          .sort((a, b) => a.localeCompare(b))
      : [provider.roles.answers, provider.roles.strongest, provider.roles.quickTasks].filter(
          (id): id is string => id !== undefined,
        );
    return withRolesFirst(provider.roles, current).slice(0, MAX_MENU_MODELS);
  }

  return {
    providersWithModels,
    catalogModels,
    catalogModel,
    catalogFacts,
    isNonChatModel,
    cannotAnswerReason,
    otherModel,
    modelsProviderOfKind,
    catalogMenu,
  };
}
