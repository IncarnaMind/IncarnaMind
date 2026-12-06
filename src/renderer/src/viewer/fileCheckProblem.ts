import type { MessageKey, MessageParams } from "../../../shared/i18n";
import type { FileCheckOutcome } from "../itemCheck";

type Translate = (key: MessageKey, params?: MessageParams) => string;

/** What a file's check that gave nothing says, and what helps: null when its results say it all. */
export function fileCheckProblem(
  outcome: FileCheckOutcome,
  t: Translate,
): { words: string; next: "again" | "settings" | "connect" } | null {
  switch (outcome.kind) {
    case "checked":
      return null;
    case "failed":
      return outcome.error.kind === "cost-cap"
        ? { words: t("answer.error.cost-cap"), next: "settings" }
        : { words: t("checks.problem.failed"), next: "again" };
    case "not-ready":
      return { words: t("checks.problem.no-provider"), next: "connect" };
    case "local-mode":
      return { words: t("checks.problem.local-mode"), next: "settings" };
    case "nothing":
      return { words: t("checks.file.none"), next: "again" };
    case "busy":
      return { words: t("checks.file.busy"), next: "again" };
    case "no-folder":
    case "only-cited":
      return { words: t("verify.noDocuments.folder"), next: "again" };
    case "no-documents":
      return {
        words: outcome.unsearchable
          ? t(`checks.problem.no-documents.${outcome.unsearchable}`)
          : t(outcome.folderId === null ? "verify.noDocuments.all" : "verify.noDocuments.folder"),
        next: "again",
      };
    case "not-asked":
      switch (outcome.reason) {
        case "not-ready":
          return { words: t("checks.problem.no-provider"), next: "connect" };
        case "consent-needed":
          return { words: t("noteColumn.saved.notChecked.consent-needed"), next: "settings" };
        case "local-mode":
          return { words: t("checks.problem.local-mode"), next: "settings" };
        case "beyond-reach":
          return { words: t("checks.file.beyondReach"), next: "settings" };
        case "no-documents":
          return { words: t("verify.noDocuments.all"), next: "again" };
      }
  }
}
