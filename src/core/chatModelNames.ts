import { translate } from "../shared/i18n";
import { modelName, ownAiModelName } from "../shared/modelName";
import type { ChatProvider, ClaimCheckBasis } from "./api";
import type { Language } from "./language";

/** Model that checked a figure: a built-in provider/model pair, or the User's own AI program and optional model (#4303). */
export interface FigureScheduleModel {
  providerId: string | null;
  modelId: string | null;
  agent?: string | null;
}

export type ClaimPartJudgmentKey =
  | "id"
  | "request"
  | "action"
  | "text"
  | "scope"
  | "checkedAt"
  | "providerId"
  | "modelId"
  | "agent";

export type FigureScheduleReason =
  | "contradicted"
  | "unsupported"
  | "not-found"
  | "quote-not-found"
  | "needs-recheck"
  | "doesnt-add-up"
  | "differs-from-analysis"
  | "units-may-differ"
  | "overstated"
  | "partly-supported";

export type ModelLookup = (
  providerId: string | null,
  modelId: string | null,
  agent?: string | null,
) => ModelDescription | null;

export function scheduleModelOf(
  check: Pick<ClaimCheckBasis, "providerId" | "modelId" | "agent"> | null | undefined,
): FigureScheduleModel | null {
  if (check?.providerId && check.modelId) {
    return { providerId: check.providerId, modelId: check.modelId };
  }
  if (check?.agent) {
    return { providerId: null, modelId: check.modelId ?? null, agent: check.agent };
  }
  return null;
}

export type ModelPlace =
  | { kind: "service"; name: string }
  | { kind: "this-computer" }
  | { kind: "unknown" };

export interface ModelDescription {
  name: string;
  place: ModelPlace;
}

/**
 * The model a record of AI use names, or null when it names none. A provider
 * that is no longer saved leaves the place unknown: the model may have run on
 * a service, and a record never guesses. An own-AI program names its program
 * as the service, and its reported model when known.
 */
export function describeModel(
  providers: readonly ChatProvider[],
  providerId: string | null,
  modelId: string | null,
  agent?: string | null,
): ModelDescription | null {
  const cleanAgent = agent?.trim() || null;
  if (cleanAgent) {
    const cleanModel = modelId?.trim() || null;
    return {
      name: cleanModel ? ownAiModelName(cleanModel) : cleanAgent,
      place: { kind: "service", name: cleanAgent },
    };
  }
  if (!modelId) return null;
  const provider = providers.find((each) => each.id === providerId);
  if (!provider) return { name: modelName(modelId, {}), place: { kind: "unknown" } };
  return {
    name: modelName(modelId, { kind: provider.kind, endpoint: provider.endpoint }),
    place: provider.service
      ? { kind: "service", name: provider.service.name }
      : { kind: "this-computer" },
  };
}

/** Formats a Figure schedule's model line: built-in models unchanged, own AI names program and optional model (#4303). */
export function formatScheduleModel(
  providers: readonly ChatProvider[],
  model: FigureScheduleModel,
  language: Language,
): string {
  const described = describeModel(providers, model.providerId, model.modelId, model.agent);
  if (!described) return model.modelId ?? "";
  if (!model.agent) return described.name;
  return described.place.kind === "service" && described.place.name !== described.name
    ? translate(language, "checkRecord.modelAt", {
        name: described.name,
        place: described.place.name,
      })
    : described.name;
}
