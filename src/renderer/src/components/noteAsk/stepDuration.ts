import type { NoteStep } from "../../../../core/api";
import type { useT } from "../../i18n";

type Translate = ReturnType<typeof useT>;

/** Formats a finished step's duration when it lasted at least one second, matching live and reopened rows (#4213). */
export function formatStepDuration(
  durationMs: number | undefined,
  t: Translate,
): string | undefined {
  if (durationMs === undefined || !Number.isFinite(durationMs) || durationMs < 1_000) {
    return undefined;
  }
  return t("noteAsk.seconds", { count: Math.round(durationMs / 1_000) });
}

/** Duration label for a single non-running step row, or undefined when still going or under 1 s. */
export function stepDurationOf(step: NoteStep, going: boolean, t: Translate): string | undefined {
  if (going || step.kind === "said" || step.kind === "reasoning" || step.going) return undefined;
  return formatStepDuration(step.durationMs, t);
}

/** Sums recorded durations across a collapsed read group; undefined when none recorded. */
export function sumReadDurationMs(
  documents: readonly { readonly durationMs?: number }[],
): number | undefined {
  let total = 0;
  let hasAny = false;
  for (const doc of documents) {
    if (
      typeof doc.durationMs === "number" &&
      Number.isFinite(doc.durationMs) &&
      doc.durationMs >= 0
    ) {
      total += doc.durationMs;
      hasAny = true;
    }
  }
  return hasAny ? total : undefined;
}
