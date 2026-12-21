/**
 * Renderer model catalog loader: keeps the 543 kB generated models.json out of first-load
 * JavaScript and loads it on demand when Settings opens or a catalog lookup needs it (#2006).
 * Aliased in place of `./index` for the renderer build only (electron.vite.config.ts).
 */
import { buildCatalog, catalogLookup, type LoadedCatalog } from "./lookup";
import type { GeneratedProviderModels } from "./types";

export { LOCAL_MODEL_TIERS, LOCAL_MODELS, recommendedLocalModels } from "./local";
export { MAX_MENU_MODELS, withoutDateSuffix, withRolesFirst } from "./lookup";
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

let loaded: LoadedCatalog | null = null;
let inflight: Promise<void> | null = null;
let version = 0;
const listeners = new Set<() => void>();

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

export const {
  providersWithModels,
  catalogModels,
  catalogModel,
  catalogFacts,
  isNonChatModel,
  cannotAnswerReason,
  otherModel,
  modelsProviderOfKind,
  catalogMenu,
} = catalogLookup(peekCatalog);
