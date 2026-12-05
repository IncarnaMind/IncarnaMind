import type { NoteStep } from "../../../../core/api";
import { countUniqueReads } from "../../../../shared/noteRead";
import type { useT } from "../../i18n";

type Translate = ReturnType<typeof useT>;

/** What a stopped run had done: what it read, as one line. */
export function stoppedOf(steps: readonly NoteStep[], t: Translate): string {
  const what = readOf(steps, t);
  return what ? t("noteColumn.stopped", { what }) : t("noteColumn.stopped.nothing");
}

/** What a run read, in words: the Note and the Documents; null when it read none. */
export function readOf(steps: readonly NoteStep[], t: Translate): string | null {
  const mind = steps.find(
    (step) =>
      step.kind === "call" &&
      step.tool === "read_mind" &&
      !step.going &&
      !step.stopped &&
      step.done !== false,
  );
  const reads = steps.filter(
    (step): step is Extract<NoteStep, { kind: "call" }> =>
      step.kind === "call" &&
      step.tool === "read_passages" &&
      !step.going &&
      !step.stopped &&
      step.done !== false,
  );
  const count = countUniqueReads(reads);
  const only =
    count === 1
      ? (reads
          .map((step) => (step.readBatch ? (step.readBatch.names[0] ?? "") : step.summary.trim()))
          .find((name) => name !== "") ?? null)
      : null;
  const named = mind?.kind === "call" && mind.summary.trim() !== "" ? mind.summary : null;
  if (named && count > 1) return t("noteColumn.what.mindAnd", { mind: named, count });
  if (named && only) return t("noteColumn.what.mindAndOne", { mind: named, document: only });
  if (named && count === 1) return t("noteColumn.what.mindAndOneDoc", { mind: named });
  if (named) return t("noteColumn.what.mind", { mind: named });
  if (count > 1) return t("noteColumn.what.docs", { count });
  if (only) return t("noteColumn.what.doc", { document: only });
  if (count === 1) return t("noteColumn.what.oneDoc");
  return null;
}
