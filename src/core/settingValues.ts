import { MAX_MONTHLY_CAP, type MonthlyCap } from "./api";
import { isRecord } from "./errors";

export const isPaneWidth = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 10_000;

export const isTipCounts = (value: unknown): value is Record<string, number> =>
  isRecord(value) &&
  Object.values(value).every(
    (count) => typeof count === "number" && Number.isInteger(count) && count >= 0 && count <= 100,
  );

export const isNonBlankText = (value: unknown): value is string =>
  typeof value === "string" && value.trim() !== "" && value.length <= 500;

/** A cap of up to a million a month, in dollars or yuan. */
export const isMonthlyCap = (value: unknown): value is MonthlyCap =>
  isRecord(value) &&
  Object.keys(value).length === 2 &&
  typeof value.amount === "number" &&
  Number.isFinite(value.amount) &&
  value.amount >= 0 &&
  value.amount <= MAX_MONTHLY_CAP &&
  (value.currency === "USD" || value.currency === "CNY");
