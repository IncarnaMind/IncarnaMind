import type { CheckSentencesResult } from "../../core/api";
import type { ErrorWording } from "../../core/errors";

/** Why a check of a whole Note had nothing to check against, as an error says it. */
export const noDocumentsWording = ({
  sharedText,
  unsearchable,
}: Extract<CheckSentencesResult, { kind: "no-documents" }>): ErrorWording =>
  sharedText
    ? {
        key: "checks.problem.no-documents.sharedText",
        values: { name: sharedText.documentName },
      }
    : { key: `checks.problem.no-documents.${unsearchable ?? "all"}` };
