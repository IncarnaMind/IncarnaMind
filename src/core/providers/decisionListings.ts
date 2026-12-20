/**
 * A host's own listing of its decision models (OpenRouter's), kept for a while. The request
 * carries no key and nothing of the User's; the caller decides whether it may be made at all.
 */
import { isRecord } from "../errors";
import {
  DECISION_HOST_ENTRIES,
  type DecisionHost,
  type DecisionModel,
  isDecisionModelId,
} from "./catalog/decisions";

/** How long a host's list of models is kept before it is asked again. */
const MODEL_LIST_TTL_MS = 6 * 60 * 60 * 1000;
const MODEL_LIST_TIMEOUT_MS = 15_000;
const LIST_FAILURE_TTL_MS = 5 * 60 * 1000;

/**
 * OpenRouter's listing of its decision models (`data[].id`, `name` as "Maker: Model",
 * `pricing.prompt` in dollars a token). A `:free` variant is left out: its daily cap would stop
 * a check part way.
 */
function listedModels(body: unknown): DecisionModel[] {
  if (!isRecord(body) || !Array.isArray(body.data)) return [];
  return body.data.flatMap((item: unknown): DecisionModel[] => {
    if (!isRecord(item) || !isDecisionModelId(item.id) || item.id.endsWith(":free")) return [];
    const label = typeof item.name === "string" ? item.name : item.id;
    const [maker, name] = label.includes(": ") ? label.split(": ", 2) : ["", label];
    const prompt = isRecord(item.pricing) ? Number(item.pricing.prompt) : Number.NaN;
    return [
      {
        id: item.id,
        name: name || item.id,
        maker: maker || "",
        inputPerMillion: Number.isFinite(prompt) ? prompt * 1e6 : null,
      },
    ];
  });
}

export interface DecisionListingsOptions {
  /** Where a host's listing is read from; null while its address can't be worked out. */
  originOf(host: DecisionHost): string | null;
  signal: AbortSignal;
  now(): number;
}

/**
 * Returns the reader of a host's listing: the models it lists, or null when the listing can't be
 * read. One read serves every view that asks meanwhile.
 */
export function createDecisionListings({ originOf, signal, now }: DecisionListingsOptions) {
  /** A host's own listing as last read; null when that read failed. */
  const listings = new Map<DecisionHost, { at: number; models: DecisionModel[] | null }>();
  const reading = new Map<DecisionHost, Promise<DecisionModel[] | null>>();

  async function read(host: DecisionHost): Promise<DecisionModel[] | null> {
    try {
      const response = await fetch(`${originOf(host)}/api/v1/models?output_modalities=decisions`, {
        headers: { accept: "application/json" },
        signal: AbortSignal.any([signal, AbortSignal.timeout(MODEL_LIST_TIMEOUT_MS)]),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const models = listedModels(await response.json());
      listings.set(host, { at: now(), models });
      return models;
    } catch (error) {
      if (signal.aborted) throw error;
      console.error(
        `${DECISION_HOST_ENTRIES[host].name.en}'s list of decision models couldn't be read.`,
        error,
      );
      // Offline, Settings doesn't wait on it again for a while.
      listings.set(host, { at: now(), models: null });
      return null;
    }
  }

  return (host: DecisionHost): Promise<DecisionModel[] | null> => {
    const kept = listings.get(host);
    if (kept && now() - kept.at < (kept.models ? MODEL_LIST_TTL_MS : LIST_FAILURE_TTL_MS)) {
      return Promise.resolve(kept.models);
    }
    let asking = reading.get(host);
    if (!asking) {
      asking = read(host).finally(() => reading.delete(host));
      reading.set(host, asking);
    }
    return asking;
  };
}
