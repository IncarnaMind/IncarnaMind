import { CITATION_PLACES, EXPORT_FORMATS, type ExportFormat } from "../api";
import { InvalidInputError, isRecord } from "../errors";
import type { ParsedExportOptions } from "./sentenceChecks";

/** The export a request asks for, every choice filled in; throws InvalidInputError for one that isn't. */
export function parseExportOptions(input: unknown): ParsedExportOptions {
  if (!isRecord(input)) throw new InvalidInputError("Export options must be an object.");
  const { format, includeQuestions, theirChanges, citationPlace } = input;
  const choice = (
    name:
      | "trackChanges"
      | "markAiText"
      | "commentFailedChecks"
      | "citationCards"
      | "checkedLine"
      | "cleanCopy"
      | "withoutSources",
    absent = false,
  ) => {
    const value = input[name];
    if (value !== undefined && typeof value !== "boolean") {
      throw new InvalidInputError({ key: "error.export.choice", values: { name } });
    }
    return value ?? absent;
  };
  if (!EXPORT_FORMATS.some((each) => each === format)) {
    throw new InvalidInputError(
      'The export format must be "markdown", "docx", "pdf", "source-pack", "html" or "share-page".',
    );
  }
  if (includeQuestions !== undefined && typeof includeQuestions !== "boolean") {
    throw new InvalidInputError("includeQuestions must be true or false.");
  }
  if (input.includeMyComments !== undefined && typeof input.includeMyComments !== "boolean") {
    throw new InvalidInputError({
      key: "error.export.choice",
      values: { name: "includeMyComments" },
    });
  }
  if (theirChanges !== undefined && theirChanges !== "shown" && theirChanges !== "accepted") {
    throw new InvalidInputError({ key: "error.export.theirChanges" });
  }
  const place = CITATION_PLACES.find((each) => each === citationPlace);
  if (citationPlace !== undefined && place === undefined) {
    throw new InvalidInputError({ key: "error.export.citationPlace" });
  }
  const cleanCopy = choice("cleanCopy") && format === "docx";
  // Markdown is an archive, so it keeps Questions; the others are deliverables, so they don't.
  return {
    format: format as ExportFormat,
    includeQuestions: includeQuestions ?? format === "markdown",
    cleanCopy,
    withoutSources: choice("withoutSources"),
    trackChanges: choice("trackChanges") && !cleanCopy,
    markAiText: choice("markAiText") && !cleanCopy,
    commentFailedChecks: choice("commentFailedChecks") && !cleanCopy,
    citationCards: choice("citationCards", true),
    checkedLine: choice("checkedLine"),
    theirChanges: theirChanges ?? "shown",
    citationPlace: place ?? "footnotes",
    ...(typeof input.includeMyComments === "boolean" && {
      includeMyComments: input.includeMyComments,
    }),
  };
}
