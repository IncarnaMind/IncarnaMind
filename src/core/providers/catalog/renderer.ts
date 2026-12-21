/**
 * Renderer model catalog loader: keeps the 543 kB generated models.json out of first-load
 * JavaScript and loads it on demand when Settings opens or a catalog lookup needs it (#2006).
 * Aliased in place of `./index` for the renderer build only (electron.vite.config.ts).
 */
import type { CannotAnswerReason, ChatProviderKind, OtherModel } from "../../api";
import { OVERRIDES } from "./overrides";
import { catalogProvider, catalogProviderOf, kindOfCatalogId } from "./providers";
import type { CatalogModel, GeneratedProviderModels, ModelFacts, Role } from "./types";

export { LOCAL_MODEL_TIERS, LOCAL_MODELS, recommendedLocalModels } from "./local";
export {
  CATALOG_PROVIDERS,
  type CatalogProviderId,
  CHATGPT_PLAN_ROLES,
  catalogProvider,
  catalogProviderOf,
  catalogProviderOfKind,
  catalogRoleModel,
  endpointOf,
  isPreset,
  kindOfCatalogId,
  untestedForCitations,
} from "./providers";
export type * from "./types";

interface LoadedCatalog {
  readonly models: ReadonlyMap<string, ReadonlyMap<string, CatalogModel>>;
  readonly nonChat: ReadonlyMap<string, ReadonlySet<string>>;
  readonly cannotAnswer: ReadonlyMap<string, ReadonlyMap<string, CannotAnswerReason>>;
}

const corrected = (providerId: string, model: CatalogModel): CatalogModel => ({
  ...model,
  ...OVERRIDES.providers[providerId],
  ...OVERRIDES.models[providerId]?.[model.id],
});

let loaded: LoadedCatalog | null = null;
let inflight: Promise<void> | null = null;
let version = 0;
const listeners = new Set<() => void>();

function buildCatalog(raw: { providers: Record<string, GeneratedProviderModels> }): LoadedCatalog {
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

export function modelCatalogVersion(): number {
  return version;
}

export function subscribeModelCatalog(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function ensureModelCatalog(): Promise<void> {
  if (loaded) return Promise.resolve();
  inflight ??= import("./models.json")
    .then((module) => {
      loaded = buildCatalog(
        module.default as unknown as { providers: Record<string, GeneratedProviderModels> },
      );
      version += 1;
      for (const listener of listeners) listener();
    })
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

function peekCatalog(): LoadedCatalog | null {
  if (!loaded) void ensureModelCatalog();
  return loaded;
}

export const withoutDateSuffix = (modelId: string) =>
  modelId.replace(/-(?:\d{4}-\d{2}-\d{2}|\d{8})$/, "");

export const providersWithModels = (): string[] => {
  const catalog = peekCatalog();
  return catalog ? [...catalog.models.keys()] : [];
};

export const catalogModels = (providerId: string): CatalogModel[] => {
  const catalog = peekCatalog();
  return [...(catalog?.models.get(providerId)?.values() ?? [])];
};

export function catalogModel(
  providerId: string | null | undefined,
  modelId: string,
): CatalogModel | undefined {
  const catalog = peekCatalog();
  const models = providerId ? catalog?.models.get(providerId) : undefined;
  return models?.get(modelId) ?? models?.get(withoutDateSuffix(modelId));
}

export function catalogFacts(
  providerId: string | null | undefined,
  modelId: string,
): Partial<ModelFacts> | undefined {
  const model = catalogModel(providerId, modelId);
  if (!model) return undefined;
  const { id: _id, name: _name, status: _status, ...facts } = model;
  return facts;
}

export function isNonChatModel(providerId: string | null | undefined, modelId: string): boolean {
  const catalog = peekCatalog();
  const ids = providerId ? catalog?.nonChat.get(providerId) : undefined;
  return !!ids && (ids.has(modelId) || ids.has(withoutDateSuffix(modelId)));
}

export function cannotAnswerReason(
  providerId: string | null | undefined,
  modelId: string,
): CannotAnswerReason | undefined {
  const catalog = peekCatalog();
  const reasons = providerId ? catalog?.cannotAnswer.get(providerId) : undefined;
  return reasons?.get(modelId) ?? reasons?.get(withoutDateSuffix(modelId));
}

export function otherModel(
  providerId: string,
  modelId: string,
  listed: ReadonlySet<string>,
  shuttingDown = false,
): Omit<OtherModel, "id"> | undefined {
  const catalog = peekCatalog();
  const models = catalog?.models.get(providerId);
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

export function modelsProviderOfKind(
  kind: ChatProviderKind,
  endpoint?: string | null,
  catalogId?: string | null,
): string {
  if (kind === "chatgpt") return "openai";
  if (kind === "claude-account") return "anthropic";
  const set = catalogProviderOf(kind, catalogId)?.id ?? kind;
  const regional = endpoint ? `${set}/${endpoint}` : undefined;
  const catalog = peekCatalog();
  return regional && catalog?.models.has(regional) ? regional : set;
}

export const MAX_MENU_MODELS = 100;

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

export function catalogMenu(catalogId: string, endpoint?: string | null): string[] {
  const provider = catalogProvider(catalogId);
  if (!provider) return [];
  const providerId = modelsProviderOfKind(kindOfCatalogId(catalogId), endpoint, catalogId);
  const catalog = peekCatalog();
  const models = catalog?.models.get(providerId);
  const ids = new Set(models?.keys());
  const current = models
    ? [...ids]
        .filter((id) => {
          const base = withoutDateSuffix(id);
          return !(base !== id && ids.has(base)) && !otherModel(providerId, id, ids);
        })
        .sort((a, b) => a.localeCompare(b))
    : [provider.roles.answers, provider.roles.strongest, provider.roles.quickTasks].filter(
        (id): id is string => id !== undefined,
      );
  return withRolesFirst(provider.roles, current).slice(0, MAX_MENU_MODELS);
}
