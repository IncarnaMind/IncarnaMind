import { type AiUseKind, type AiUseOutcome, aiUseKinds } from "./api";
import { InvalidInputError, isRecord } from "./errors";
import { parseIds, parseMindId } from "./minds";

const MAX_NAME_CHARACTERS = 200;

export interface TrackedBlock {
  id: string;
  /** Hash of the Block's text when it was inserted; null until the Block has been seen in the Mind. */
  hash: string | null;
}

export interface AiUseRow {
  id: string;
  mind_id: string;
  kind: string;
  outcome: string;
  provider_id: string | null;
  model_id: string | null;
  agent: string | null;
  check_request: string | null;
  characters: number;
  blocks: string;
  occurred_at: string;
}

export const AI_USE_COLUMNS =
  "id, mind_id, kind, outcome, provider_id, model_id, agent, check_request, characters, blocks, occurred_at";

export const isAiUseKind = (value: unknown): value is AiUseKind =>
  aiUseKinds.some((kind) => kind === value);

export const isAiUseOutcome = (value: string): value is AiUseOutcome =>
  value === "kept" || value === "edited" || value === "deleted" || value === "rejected";

export function parseTrackedBlocks(json: string): TrackedBlock[] {
  try {
    const parsed: unknown = JSON.parse(json);
    if (!Array.isArray(parsed)) return [];
    return parsed.flatMap((item): TrackedBlock[] =>
      isRecord(item) && typeof item.id === "string"
        ? [{ id: item.id, hash: typeof item.hash === "string" ? item.hash : null }]
        : [],
    );
  } catch {
    return [];
  }
}

function parseText(value: unknown, what: string): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string" || value.length > MAX_NAME_CHARACTERS) {
    throw new InvalidInputError(`${what} must be text.`);
  }
  return value;
}

export interface ParsedAiUseInput {
  mindId: string;
  kind: AiUseKind;
  providerId: string | null;
  modelId: string | null;
  agent: string | null;
  checkRequest: string | null;
  characters: number;
  blockIds: string[];
  occurredAt: string | null;
}

export function parseAiUseInput(input: unknown): ParsedAiUseInput {
  if (!isRecord(input)) throw new InvalidInputError("A record of AI use must be an object.");
  if (!isAiUseKind(input.kind)) throw new InvalidInputError("That isn't a kind of AI use.");
  const { characters } = input;
  if (typeof characters !== "number" || !Number.isInteger(characters) || characters < 0) {
    throw new InvalidInputError("characters must be a whole number, 0 or more.");
  }
  let occurredAt: string | null = null;
  if (input.occurredAt !== undefined) {
    if (typeof input.occurredAt !== "string" || Number.isNaN(Date.parse(input.occurredAt))) {
      throw new InvalidInputError("occurredAt must be a date and time.");
    }
    occurredAt = new Date(input.occurredAt).toISOString();
  }
  return {
    mindId: parseMindId(input.mindId),
    kind: input.kind,
    providerId: parseText(input.providerId, "providerId"),
    modelId: parseText(input.modelId, "modelId"),
    agent: parseText(input.agent, "agent"),
    checkRequest: parseText(input.checkRequest, "checkRequest"),
    characters,
    // A rejected proposal made no Blocks, so there is nothing to follow.
    blockIds:
      input.kind === "assistant-change-rejected" ? [] : parseIds(input.blockIds, "blockIds"),
    occurredAt,
  };
}
