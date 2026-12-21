/**
 * The provider catalog: what IncarnaMind knows about model providers and
 * their models, in one place, so that adding or updating a provider or a
 * model is a change of data.
 *
 * - The providers are written by hand (./providers).
 * - Their models' facts are generated from models.dev, cross-checked against
 *   LiteLLM (`node scripts/catalogModels.ts` writes ./models.json), and
 *   corrected by hand (./overrides).
 * - Models recommended for Ollama by this computer's memory are in ./local.
 *
 * The catalog ships with the app and changes only with its releases: nothing
 * fetches it at runtime. A provider's own model list, fetched after consent
 * (see ../modelLists), brings new model ids on the day they launch; until the
 * catalog knows them, their capabilities are unknown. What the catalog says
 * gives way to what the User set and what the server reports (see ../capabilities).
 */
import { buildCatalog, catalogLookup } from "./lookup";
import generated from "./models.json";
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

/** The generated facts; their sources' licence notice is resources/notices/model-catalog.txt. */
const GENERATED = generated as unknown as { providers: Record<string, GeneratedProviderModels> };
const LOADED = buildCatalog(GENERATED);

/** Always loaded in Node/main/tests; the renderer aliases this module to ./renderer.ts. */
export const ensureModelCatalog = (): Promise<void> => Promise.resolve();
export const modelCatalogVersion = (): number => 1;
export const subscribeModelCatalog =
  (_listener: () => void): (() => void) =>
  () => {};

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
} = catalogLookup(() => LOADED);
