import type { SearchMode } from "../api";
import { InvalidInputError, isRecord } from "../errors";

const DEFAULT_SEARCH_LIMIT = 20;
export const MAX_SEARCH_LIMIT = 200;

const SEARCH_MODES: readonly SearchMode[] = ["hybrid", "keyword", "vector"];

/** `searchPassages` options, checked and with their defaults. */
export function parseSearchOptions(options: unknown): {
  mode: SearchMode;
  limit: number;
  documentIds: string[] | undefined;
} {
  if (options === undefined) {
    return { mode: "hybrid", limit: DEFAULT_SEARCH_LIMIT, documentIds: undefined };
  }
  if (!isRecord(options)) throw new InvalidInputError("searchPassages expects an object.");
  const { mode = "hybrid", limit = DEFAULT_SEARCH_LIMIT, documentIds } = options;
  if (!SEARCH_MODES.includes(mode as SearchMode)) {
    throw new InvalidInputError(`The search mode must be one of ${SEARCH_MODES.join(", ")}.`);
  }
  const checked = searchLimit(limit);
  if (
    documentIds !== undefined &&
    (!Array.isArray(documentIds) || !documentIds.every((id) => typeof id === "string" && id !== ""))
  ) {
    throw new InvalidInputError("documentIds must be a list of Document ids.");
  }
  return {
    mode: mode as SearchMode,
    limit: checked,
    documentIds: documentIds as string[] | undefined,
  };
}

/** Documents a text search leaves out, as the core asks (the examples', see #1942). */
export function excludedIds(value: unknown): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || !value.every((id) => typeof id === "string" && id !== "")) {
    throw new InvalidInputError({ key: "error.search.options" });
  }
  return value as string[];
}

/** A search's `limit`, checked: a whole number from 1 to 200, 20 when not given. */
export function searchLimit(limit: unknown = DEFAULT_SEARCH_LIMIT): number {
  if (
    typeof limit !== "number" ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > MAX_SEARCH_LIMIT
  ) {
    throw new InvalidInputError({ key: "error.search.limit", values: { max: MAX_SEARCH_LIMIT } });
  }
  return limit;
}
