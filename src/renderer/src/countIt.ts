import type { SharedTextDocument } from "../../core/api";
import type { Translate } from "../../shared/locations";
import type { ProblemAction } from "./components/ProblemLine";
import { countAsEvidence } from "./evidence";
import { useAppStore } from "./store";

/** Count it, under a check with nothing else to check against: counts the Document, then `after` (#4978). */
export const countItAction = (
  { documentId, documentName }: SharedTextDocument,
  t: Translate,
  after: () => void,
): ProblemAction => ({
  label: t("evidence.countIt"),
  testId: "count-it",
  onClick: () => {
    countAsEvidence([{ id: documentId, name: documentName, title: null }], true)
      .then(after)
      .catch(useAppStore.getState().reportError);
  },
});
