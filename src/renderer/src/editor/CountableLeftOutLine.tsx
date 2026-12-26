import type * as Y from "yjs";
import type { Document, ExcludedEvidence } from "../../../core/api";
import type { MessageKey, MessageParams } from "../../../shared/i18n";
import { wordFileOf } from "../../../shared/wordFiles";
import { CountItLine } from "../components/CountItLine";
import { ProblemLine } from "../components/ProblemLine";
import { useT } from "../i18n";

const LEFT_OUT = {
  "own-file": "evidence.excluded.ownFile",
  "shared-text": "evidence.excluded.sharedText",
} as const;

/** Line for a left-out copy of the checked file, naming the imported file on an imported Note. */
export function excludedCopyWords(
  reason: "checked-document" | "same-text",
  documentId: string,
  name: string,
  doc: Y.Doc | null | undefined,
  fileCheck: boolean,
  t: (key: MessageKey, params?: MessageParams) => string,
): string {
  const imported = fileCheck || !doc ? null : wordFileOf(doc);
  if (imported) {
    if (
      reason === "checked-document" &&
      imported.documentId !== null &&
      documentId === imported.documentId
    ) {
      return t("evidence.excluded.importedFile", { name });
    }
    return t(
      reason === "same-text"
        ? "evidence.excluded.sameTextImported"
        : "evidence.excluded.checkedImported",
      { name, file: imported.name },
    );
  }
  return t(reason === "same-text" ? "evidence.excluded.sameText" : "evidence.excluded.checked", {
    name,
  });
}

/**
 * A Document a result left out that the User can count, with Count it. Once it counts, the result
 * is still the earlier one, so the line offers the check again where the card can run it.
 */
export function CountableLeftOutLine({
  document,
  name,
  reason,
  checking,
  onCheckAgain,
}: {
  document: Document;
  name: string;
  reason: Extract<ExcludedEvidence["reason"], keyof typeof LEFT_OUT>;
  checking: boolean;
  /** None where one sentence can't be checked again: a file's is checked again whole. */
  onCheckAgain?: () => void;
}) {
  const t = useT();
  if (document.counted || document.ownFile?.counted) {
    return (
      <ProblemLine
        role="status"
        testId="claim-counted"
        action={
          onCheckAgain && {
            label: t("claim.checkAgain"),
            testId: "claim-counted-again",
            disabled: checking,
            onClick: onCheckAgain,
          }
        }
      >
        {t("evidence.counted", { name })}
      </ProblemLine>
    );
  }
  return (
    <CountItLine document={document} testId="claim-left-out">
      {t(LEFT_OUT[reason], { name })}
    </CountItLine>
  );
}
