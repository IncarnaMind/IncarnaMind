/**
 * Formats pre-start autorun cleanup notices and extracts any failed path for a conversation turn
 * (#4049).
 */
import type { NoteStep } from "../../../../core/agents/noteStep";
import type { MessageKey } from "../../../../shared/i18n/types";

/** Maximum number of removed file names shown directly before collapsing the rest into a count. */
export const MAX_REMOVED_AUTORUN_SHOWN = 3;

type Translate = (key: MessageKey, values?: Record<string, string | number>) => string;

/** Formats a capped, plain-words removal notice across one turn's `removedAutorun` steps. */
export function formatRemovedAutorunNotice(
  steps: readonly NoteStep[],
  t: Translate,
): string | null {
  const seen = new Set<string>();
  const unique: string[] = [];
  let omitted = 0;
  for (const step of steps) {
    if (step.kind !== "removedAutorun") continue;
    for (const path of step.paths) {
      if (path === "" || seen.has(path)) continue;
      seen.add(path);
      unique.push(path);
    }
    if (typeof step.omitted === "number" && step.omitted > 0) omitted += step.omitted;
  }
  if (unique.length === 0) return null;
  const shown = unique.slice(0, MAX_REMOVED_AUTORUN_SHOWN);
  const more = Math.max(0, unique.length - shown.length) + omitted;
  const names = shown.join(", ");
  return more > 0
    ? t("ownAsk.removedAutorun.more", { names, count: String(more) })
    : t("ownAsk.removedAutorun", { names });
}

/** Returns the first relative path that failed pre-start autorun cleanup in `steps`, if any. */
export function failedAutorunPathOf(steps?: readonly NoteStep[]): string | undefined {
  if (!steps) return undefined;
  for (const step of steps) {
    if (step.kind === "removedAutorun" && step.failedPath) return step.failedPath;
  }
  return undefined;
}
