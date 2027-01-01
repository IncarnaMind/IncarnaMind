/** The table caption and column heading given with a sentence in a Check task. */
export function tableScalesOf(key: string | undefined): string[] {
  if (!key) return [];
  const outer: unknown = JSON.parse(key);
  if (!Array.isArray(outer) || typeof outer[0] !== "string" || !outer[0]) return [];
  const context: unknown = JSON.parse(outer[0]);
  if (!Array.isArray(context) || typeof context[0] !== "string" || !context[0]) return [];
  const frame: unknown = JSON.parse(context[0]);
  if (!Array.isArray(frame)) return [];
  return [context[3], frame[2]].filter(
    (text): text is string => typeof text === "string" && text.length > 0,
  );
}
