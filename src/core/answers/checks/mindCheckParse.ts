import type { CheckMindMode } from "../../api";
import { parseModel } from "../../edits";
import { InvalidInputError, isRecord } from "../../errors";
import { parseMindId } from "../../minds";

const MODES: readonly CheckMindMode[] = ["all", "changed", "added"];

/** The figures a run checks: a non-empty list of distinct ids, or null for the whole Note. */
export function parseFigureIds(value: unknown): string[] | null {
  if (value === undefined) return null;
  if (
    !Array.isArray(value) ||
    value.length === 0 ||
    !value.every((id): id is string => typeof id === "string" && id !== "") ||
    new Set(value).size !== value.length
  )
    throw new InvalidInputError({ key: "error.mindCheck.request" });
  return value;
}

/** The Blocks a run checks the sentences of, a write's: a non-empty list of distinct ids, or null for the whole Note. */
export function parseBlockIds(value: unknown): string[] | null {
  if (value === undefined) return null;
  if (
    !Array.isArray(value) ||
    value.length === 0 ||
    !value.every((id): id is string => typeof id === "string" && id !== "") ||
    new Set(value).size !== value.length
  )
    throw new InvalidInputError({ key: "error.mindCheck.request" });
  return value;
}

export function parseCheckMind(input: unknown) {
  if (!isRecord(input)) throw new InvalidInputError({ key: "error.mindCheck.request" });
  const { requestId } = input;
  if (typeof requestId !== "string" || requestId === "") {
    throw new InvalidInputError({ key: "error.mindCheck.request" });
  }
  return {
    requestId,
    figureIds: parseFigureIds(input.figureIds),
    blockIds: parseBlockIds(input.blockIds),
    mindId: parseMindId(input.mindId),
    mode: parseMode(input.mode),
    allDocuments: input.allDocuments === true,
    model: parseModel(input.model),
  };
}

export function parseMode(mode: unknown): CheckMindMode {
  const known = MODES.find((each) => each === mode);
  if (!known) throw new InvalidInputError({ key: "error.mindCheck.request" });
  return known;
}
