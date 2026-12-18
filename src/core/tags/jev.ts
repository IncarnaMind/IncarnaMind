/**
 * TypeSafe Jev's settings and key, as an earlier version saved them for sorting Documents.
 * Nothing asks Jev any more: they stay so the User can see the key is kept, and remove it.
 *
 * The settings are per device, like the key (in the keychain, never in SQLite).
 */
import {
  type ExternalService,
  JEV_DEFAULT_MODEL,
  JEV_DEFAULT_REVIEW_BAND,
  type JevReviewBand,
  type JevSettings,
} from "../api";
import { InvalidInputError, isRecord } from "../errors";
import { parseApiKey } from "../providers/apiKey";
import { JEV_HOSTED_URL, JEV_PATH, JEV_SERVICE } from "../providers/jev";
import { normalizeBaseUrl, serviceForUrl } from "../providers/kinds";
import type { Secrets } from "../secrets";
import type { SettingsStore } from "../settings";

const KEY_NAME = "jev:api-key";
/** A per-device value, outside `DeviceSettings`: only these methods change it. */
const SETTINGS_KEY = "jev";

/** What is stored: null fields mean the defaults. */
interface StoredJev {
  endpoint: string | null;
  model: string | null;
  reviewBand: JevReviewBand;
}

const isProbability = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1;

function isReviewBand(value: unknown): value is JevReviewBand {
  return (
    isRecord(value) &&
    isProbability(value.low) &&
    isProbability(value.high) &&
    value.low > 0 &&
    value.low <= value.high
  );
}

function parseStored(value: unknown): StoredJev | null {
  if (!isRecord(value)) return null;
  const { endpoint, model, reviewBand } = value;
  return {
    endpoint: typeof endpoint === "string" ? endpoint : null,
    model: typeof model === "string" ? model : null,
    reviewBand: isReviewBand(reviewBand) ? reviewBand : { ...JEV_DEFAULT_REVIEW_BAND },
  };
}

/** A base URL, without a trailing `/v1/systemone` if the whole endpoint was pasted; null for TypeSafe's. */
function parseEndpoint(value: unknown): string | null {
  if (value === null || (typeof value === "string" && value.trim() === "")) return null;
  if (typeof value !== "string") throw new InvalidInputError("The server URL must be text.");
  let url = normalizeBaseUrl(value);
  if (url.endsWith(JEV_PATH)) url = url.slice(0, -JEV_PATH.length);
  return url === JEV_HOSTED_URL ? null : url;
}

function parseModel(value: unknown): string | null {
  if (value === null || (typeof value === "string" && value.trim() === "")) return null;
  if (typeof value !== "string" || value.length > 200) {
    throw new InvalidInputError({ key: "error.provider.modelMissing" });
  }
  return value.trim();
}

function parseReviewBand(value: unknown): JevReviewBand {
  if (!isReviewBand(value)) {
    throw new InvalidInputError(
      "The review band runs from a probability above 0 to one no higher than 1, the lower first.",
    );
  }
  return { low: value.low, high: value.high };
}

export function createJevSettings(options: { settings: SettingsStore; secrets: Secrets }) {
  const { settings, secrets } = options;

  const stored = () => parseStored(settings.readDeviceValue(SETTINGS_KEY));
  const serviceOf = (endpoint: string | null): ExternalService | null =>
    endpoint === null ? JEV_SERVICE : serviceForUrl(endpoint);

  const status = async (): Promise<JevSettings> => {
    const jev = stored();
    return {
      enabled: jev !== null,
      hasApiKey: jev !== null && (await secrets.tryGet(KEY_NAME)) !== null,
      endpoint: jev?.endpoint ?? null,
      model: jev?.model ?? JEV_DEFAULT_MODEL,
      reviewBand: jev?.reviewBand ?? { ...JEV_DEFAULT_REVIEW_BAND },
      service: serviceOf(jev?.endpoint ?? null),
    };
  };

  return {
    status,

    /** Keeps Jev's settings and key. The key is stored first: if the keychain refuses it, nothing changes. */
    async save(input: unknown): Promise<JevSettings> {
      if (!isRecord(input)) throw new InvalidInputError("saveJevSettings expects an object.");
      for (const key of Object.keys(input)) {
        if (!["apiKey", "endpoint", "model", "reviewBand"].includes(key)) {
          throw new InvalidInputError(`Jev has no setting "${key}".`);
        }
      }
      const saved = stored();
      const apiKey = parseApiKey(input.apiKey);
      const next: StoredJev = {
        endpoint:
          input.endpoint === undefined ? (saved?.endpoint ?? null) : parseEndpoint(input.endpoint),
        model: input.model === undefined ? (saved?.model ?? null) : parseModel(input.model),
        reviewBand:
          input.reviewBand === undefined
            ? (saved?.reviewBand ?? { ...JEV_DEFAULT_REVIEW_BAND })
            : parseReviewBand(input.reviewBand),
      };
      if (apiKey === undefined && (saved === null || (await secrets.tryGet(KEY_NAME)) === null)) {
        throw new InvalidInputError({
          key: "error.provider.keyMissing",
          values: { provider: "Jev" },
        });
      }
      if (apiKey !== undefined) await secrets.set(KEY_NAME, apiKey);
      settings.writeDeviceValue(SETTINGS_KEY, next);
      return status();
    },

    /** Forgets Jev on this device: its settings, then its key. */
    async remove(): Promise<JevSettings> {
      settings.writeDeviceValue(SETTINGS_KEY, null);
      await secrets.delete(KEY_NAME);
      return status();
    },
  };
}
