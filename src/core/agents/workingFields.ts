export const fields = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

export const words = (value: unknown): string => (typeof value === "string" ? value.trim() : "");
