import type {
  ExportMindOptions,
  ExportPreferences,
  LeftFigures,
  NotesExportTold,
  SentenceChecksExported,
  UnnamedSources,
} from "../../core/api";
import type { Language } from "../../core/language";
import { optionsFor } from "../../shared/exportOptions";
import type { MessageKey } from "../../shared/i18n";
import { listOf, unitsOf } from "../../shared/i18n/join";
import type { Translate } from "../../shared/locations";
import { nameInLine, quotedName } from "../../shared/naming";

/** A Word file with choices of its own: a checked file with its check comments (#4170), or a clean copy. */
export type WordVariant = "checked" | "clean";

const variants = new Map<string, WordVariant>();

/** Records what `mindId`'s active export is; null for one with the User's own choices. */
export function markWordVariant(mindId: string, variant: WordVariant | null): void {
  if (variant) variants.set(mindId, variant);
  else variants.delete(mindId);
}

export const wordVariantOf = (mindId?: string): WordVariant | null =>
  mindId === undefined
    ? null
    : mindId.startsWith("file:")
      ? "checked"
      : (variants.get(mindId) ?? null);

/** Export options for `mindId` in `chosen`: a variant's own, or the User's choices. */
export const exportOptionsFor = (
  mindId: string,
  chosen: ExportMindOptions["format"],
  preferences: ExportPreferences,
  variant: WordVariant | null = null,
): ExportMindOptions =>
  chosen === "docx"
    ? wordOptionsFor(mindId, preferences, variant)
    : optionsFor(chosen, preferences);

/** Whether exporting `mindId` in `chosen` should update the User's saved default export format. */
export const savesExportFormat = (
  mindId: string,
  chosen: ExportMindOptions["format"],
  savedFormat: ExportPreferences["format"],
  variant: WordVariant | null,
): boolean =>
  variant === null &&
  !mindId.startsWith("file:") &&
  chosen !== savedFormat &&
  chosen !== "share-page";

/** Word export options for a Note, its clean copy, or a checked Word file (a file check or an earlier Note) with comments (#4170). */
export function wordOptionsFor(
  mindId: string,
  preferences: ExportPreferences,
  variant: WordVariant | null = null,
): ExportMindOptions {
  if (variant === "checked" || mindId.startsWith("file:")) {
    return { format: "docx", commentFailedChecks: true, checkComments: true };
  }
  if (variant === "clean") return { ...optionsFor("docx", preferences), cleanCopy: true };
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

/** The Saved line's part on the sources the file doesn't name, with the Folders they are kept inside. */
export function unnamedSourcesPart(
  sources: UnnamedSources | undefined,
  t: Translate,
  language: Language,
): string | null {
  if (!sources) return null;
  const folders =
    sources.folders.length === 0
      ? t("export.unnamedSources.someFolder")
      : unitsOf(
          sources.folders.map((folder) => t("export.unnamedSources.folder", { folder })),
          language,
        );
  return sources.count === 1
    ? t("export.unnamedSources.one", { folders })
    : t("export.unnamedSources.other", { count: sources.count, folders });
}

/** In the order a reader comes to them. */
const LEFT_IN = [
  "notes",
  "header",
  "footer",
  "textBox",
  "control",
  "table",
  "total",
  "chart",
  "diagram",
  "description",
  "footnote",
  "endnote",
  "title",
  "subject",
  "keywords",
  "comments",
] as const satisfies readonly LeftFigures["places"][number][];

/** How many figures, and how many places, the line names one by one. */
const NAMED = 3;

/** "4.2 million is still in the page header and a text box. Change it in Word." */
export function leftFiguresLine(
  { figures, places }: LeftFigures,
  t: Translate,
  language: Language,
  app: "Word" | "PowerPoint" = "Word",
): string {
  const named = LEFT_IN.filter((each) => places.includes(each)).map((each) =>
    t(`export.leftFigures.${each}`),
  );
  const where = listOf(
    named.length > NAMED ? [...named.slice(0, NAMED - 1), t("export.leftFigures.places")] : named,
    language,
  );
  if (figures.length > NAMED)
    return t("export.leftFigures.count", { count: figures.length, places: where, app });
  return t(figures.length === 1 ? "export.leftFigures.one" : "export.leftFigures.other", {
    figures: listOf(figures, language),
    places: where,
    app,
  });
}

/** The same for the files of several Notes, each named: "Old figures are still in “Lease.docx” and …". */
export function leftInFilesLine(
  { figures, files }: NonNullable<NotesExportTold["leftFigures"]>,
  t: Translate,
  language: Language,
): string {
  const named = files.map((place) =>
    quotedName([...place.slice(0, -1), nameInLine(place.at(-1) ?? "")].join(" › ")),
  );
  const params = { places: listOf(named, language), app: "Word" };
  if (figures.length === 1) {
    return t("export.leftFigures.one", { figures: figures.join(""), ...params });
  }
  // Which figure is in which file isn't said: naming them all would send the User to each file for each.
  return t("export.notes.leftFigures", params);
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

/**
 * The changes a clean copy still shows as tracked, by whose they are: the User hasn't decided on
 * them, and a copy never decides for them. Null for none.
 */
export function stillTracked(count: number, by: readonly string[], t: Translate): string | null {
  if (count === 0) return null;
  const [first, ...others] = by.filter((name) => name !== "");
  const [second] = others;
  if (first === undefined) {
    return count === 1
      ? t("export.clean.tracked.unnamed.one")
      : t("export.clean.tracked.unnamed", { count });
  }
  const person =
    second === undefined
      ? first
      : others.length === 1
        ? t("export.clean.two", { first, second })
        : t("export.clean.more", { first, count: others.length, total: others.length + 1 });
  return count === 1
    ? t("export.clean.tracked.one", { person })
    : t("export.clean.tracked", { count, person });
}

/** The suggested changes a clean copy was written without: the User hasn't accepted them. */
export function suggestedLeftOut(count: number, t: Translate): string | null {
  if (count === 0) return null;
  return count === 1 ? t("export.clean.suggested.one") : t("export.clean.suggested", { count });
}

/** The changes waiting that went into a Word file as tracked changes; null when none did. */
export function trackedChanges(count: number, t: Translate): string | null {
  if (count === 0) return null;
  return count === 1 ? t("export.tracked.one") : t("export.tracked", { count });
}
