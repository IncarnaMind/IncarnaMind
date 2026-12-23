import type { ExportMindOptions, ExportPreferences, SentenceChecksExported } from "../../core/api";
import { optionsFor } from "../../shared/exportOptions";
import type { MessageKey } from "../../shared/i18n";
import type { Translate } from "../../shared/locations";

/** Targets whose last export came from a checked Word file's ⋯ menu (#4170). */
const checkedWordTargets = new Set<string>();

/** Records whether `mindId`'s active export is a checked Word file export from the result card menu. */
export function markCheckedWordExport(mindId: string, on: boolean): void {
  if (on) checkedWordTargets.add(mindId);
  else checkedWordTargets.delete(mindId);
}

/** Whether `mindId` is a file check or its last export came from the checked Word file's ⋯ menu. */
export const isCheckedWordExport = (mindId?: string): boolean =>
  mindId !== undefined && (mindId.startsWith("file:") || checkedWordTargets.has(mindId));

/** Export options for `mindId` in `chosen`, using check comments for a checked Word file (#4170). */
export const exportOptionsFor = (
  mindId: string,
  chosen: ExportMindOptions["format"],
  preferences: ExportPreferences,
  checkedWord = false,
): ExportMindOptions =>
  chosen === "docx"
    ? wordOptionsFor(mindId, preferences, checkedWord)
    : optionsFor(chosen, preferences);

/** Whether exporting `mindId` in `chosen` should update the User's saved default export format. */
export const savesExportFormat = (
  mindId: string,
  chosen: ExportMindOptions["format"],
  savedFormat: ExportPreferences["format"],
  checkedWord: boolean,
): boolean =>
  !checkedWord && !mindId.startsWith("file:") && chosen !== savedFormat && chosen !== "share-page";

/** Word export options for a Note, or for a checked Word file (a file check or an earlier Note) with comments (#4170). */
export function wordOptionsFor(
  mindId: string,
  preferences: ExportPreferences,
  checkedWord = false,
): ExportMindOptions {
  if (checkedWord || mindId.startsWith("file:")) {
    return { format: "docx", commentFailedChecks: true, checkComments: true };
  }
  const mine =
    preferences.docx.myCommentsFile === mindId ? preferences.docx.includeMyComments : undefined;
  return {
    ...optionsFor("docx", preferences),
    ...(mine !== undefined && { includeMyComments: mine }),
  };
}

const RESULTS = [
  ["contradicted", "contradicted"],
  ["notFound", "notFound"],
  ["unsupported", "unsupported"],
  ["recheck", "needsRecheck"],
] as const;

type Result = (typeof RESULTS)[number][0];

/** The results that have sentences as one list, "2 Contradicted and 1 Unsupported", with the last count. */
function listed(
  checks: SentenceChecksExported,
  part: (result: Result, count: number) => string,
  t: Translate,
): { text: string; last: number } | null {
  const found = RESULTS.flatMap(([result, field]) =>
    checks[field] > 0 ? [{ text: part(result, checks[field]), count: checks[field] }] : [],
  );
  const last = found.at(-1);
  if (!last) return null;
  const head = found
    .slice(0, -1)
    .map((each) => each.text)
    .join(t("export.parts.separator"));
  return {
    text: head ? `${head}${t("export.parts.last")}${last.text}` : last.text,
    last: last.count,
  };
}

const needsLook = (checks: SentenceChecksExported) =>
  RESULTS.some(([, field]) => checks[field] > 0);

/** Whether a Word file holds check comments, or was written without the ones it would. */
export const hasCheckComments = (checks: SentenceChecksExported): boolean =>
  checks.commented ? checks.comments > 0 : needsLook(checks);

/**
 * The Saved line's part on check comments, before Change: how many a Word file holds, or, for
 * someone else's Word file written without them while a claim needs a look, that they are off
 * (#110); null when there is nothing to say.
 */
export function checkComments(
  checks: SentenceChecksExported,
  t: Translate,
  othersWord = false,
): string | null {
  if (!checks.commented)
    return othersWord && needsLook(checks) ? t("export.checkComments.off") : null;
  if (checks.comments === 0) return null;
  return checks.comments === 1
    ? t("export.checkComments.one")
    : t("export.checkComments", { count: checks.comments });
}

/**
 * The Saved line's part on the User's own comments in a Word file (#328): how many it holds,
 * or that someone else's file leaves them out; null when there are none.
 */
export function myCommentsPart(count: number, shown: boolean, t: Translate): string | null {
  if (count === 0) return null;
  if (shown) {
    return count === 1 ? t("export.myComments.one") : t("export.myComments.other", { count });
  }
  return count === 1
    ? t("export.myComments.leftOut.one")
    : t("export.myComments.leftOut.other", { count });
}

/**
 * The Saved line's part on comments already in the original Word file (#3821): how many the
 * exported Word file keeps; null when there are none.
 */
export function fileCommentsPart(count: number, t: Translate): string | null {
  if (count === 0) return null;
  return count === 1 ? t("export.fileComments.one") : t("export.fileComments.other", { count });
}

/** The Saved line's part on the comments from an earlier check a Word file was written without. */
export function earlierCommentsPart(count: number | undefined, t: Translate): string | null {
  if (!count) return null;
  return count === 1 ? t("export.earlierComments.one") : t("export.earlierComments", { count });
}

/**
 * The Export dialog's Word-options disclosure for comments already in the original Word file
 * (#3821); null when there are none.
 */
export function fileCommentsHint(count: number, t: Translate): string | null {
  if (count === 0) return null;
  return count === 1
    ? t("export.fileComments.hint.one")
    : t("export.fileComments.hint.other", { count });
}

/** `changed`: the file written beside, which had changed after it was saved (#110). */
export function rewrittenLine(
  t: Translate,
  added: boolean,
  count: number,
  name: string,
  changed: string | null = null,
): string {
  if (!added) return t("export.rewritten.removed", { name });
  if (changed) {
    return count === 1
      ? t("export.rewritten.copy.one", { name, changed })
      : t("export.rewritten.copy", { count, name, changed });
  }
  return count === 1
    ? t("export.rewritten.added.one", { name })
    : t("export.rewritten.added", { count, name });
}

/** The comment switch's hint: what it covers, or, on for someone else's file, what its comments give away (#110). */
export const commentsHint = (othersChecked: boolean | null): MessageKey =>
  othersChecked ? "export.commentFailedChecks.hint.others" : "export.commentFailedChecks.hint";

/** What went out with no comment, for the line's warning; null when every one is in a comment. */
export function unmarkedChecks(checks: SentenceChecksExported, t: Translate): string | null {
  if (checks.commented) return null;
  const list = listed(checks, (result, count) => t(`export.unmarked.${result}`, { count }), t);
  return (
    list &&
    t(list.last === 1 ? "export.unmarked.one" : "export.unmarked.other", { list: list.text })
  );
}

/** The changes waiting that went into a Word file as tracked changes; null when none did. */
export function trackedChanges(count: number, t: Translate): string | null {
  if (count === 0) return null;
  return count === 1 ? t("export.tracked.one") : t("export.tracked", { count });
}
