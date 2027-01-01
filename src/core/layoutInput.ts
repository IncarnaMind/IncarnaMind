/** The smaller parts of a change to a window's layout, as the renderer sent them or as they were saved. */
import type { LookedPlace, OpenWhere } from "./api";
import { InvalidInputError, isRecord } from "./errors";

export const isId = (value: unknown): value is string =>
  typeof value === "string" && value.trim() !== "" && value.length <= 200;

export function requireId(value: unknown, name: string): string {
  if (!isId(value)) throw new InvalidInputError(`The change needs its ${name}.`);
  return value;
}

export function parseWhere(value: unknown): OpenWhere {
  if (value === undefined) return { in: "place" };
  if (isRecord(value)) {
    if (value.in === "place" || value.in === "beside") return { in: value.in };
    if (value.in === "side" && (value.from === undefined || isId(value.from))) {
      return value.from === undefined ? { in: "side" } : { in: "side", from: value.from };
    }
    if (
      value.in === "group" &&
      (value.groupId === undefined || isId(value.groupId)) &&
      (value.before === undefined || value.before === null || isId(value.before))
    ) {
      return {
        in: "group",
        ...(value.groupId !== undefined && { groupId: value.groupId }),
        ...(value.before !== undefined && { before: value.before }),
      };
    }
  }
  throw new InvalidInputError("Open it in place, to the side, beside or in a group.");
}

const isCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

/** The place of a file's check last gone to; null for anything else. */
export function readLooked(value: unknown): LookedPlace | null {
  if (!isRecord(value) || !isId(value.checkId)) return null;
  const { checkId, rank, at } = value;
  return isCount(rank) && isCount(at) ? { checkId, rank, at } : null;
}

const WINDOW_ID = /^[A-Za-z0-9_-]{1,64}$/;

export function parseWindowId(value: unknown): string {
  if (typeof value !== "string" || !WINDOW_ID.test(value)) {
    throw new InvalidInputError("A window is named by a short ID.");
  }
  return value;
}
