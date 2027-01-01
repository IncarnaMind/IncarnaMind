import { formatShortDateTime } from "../../../shared/dates";
import { files } from "../core";
import { useLanguage, useT } from "../i18n";
import { dismissDamage, useLibraryDamage } from "../libraryDamage";
import { useNotices } from "../notices";
import { MetaLine } from "./MetaLine";
import { LineAction, ProblemMark } from "./ProblemLine";
import { buttonStyle } from "./ui";

export const useLibraryDamageShown = () => useLibraryDamage((state) => state.damage !== null);

export function LibraryDamageNotice() {
  const t = useT();
  const language = useLanguage();
  const damage = useLibraryDamage((state) => state.damage);
  if (!damage) return null;
  const { copyMadeAt } = damage;
  return (
    <div
      role="alert"
      data-testid="library-damage"
      className="flex items-start gap-3 rounded-lg bg-sheet py-2.5 pr-2.5 pl-4 text-ui leading-5 text-ink shadow-popover"
    >
      <ProblemMark className="mt-2 -mr-1.5" />
      <MetaLine
        className="min-w-0 flex-1 py-1"
        parts={
          copyMadeAt === null
            ? [
                t("library.damage.noCopy"),
                <LineAction
                  key="report"
                  action={{
                    label: t("feedback.report"),
                    testId: "library-damage-report",
                    onClick: saveReport,
                  }}
                />,
              ]
            : [
                t("library.damage.copy", { when: formatShortDateTime(copyMadeAt, language) }),
                <LineAction
                  key="restore"
                  action={{
                    label: t("library.damage.restart"),
                    testId: "library-damage-restart",
                    onClick: files.restartToRestore,
                  }}
                />,
              ]
        }
      />
      <button
        type="button"
        data-testid="library-damage-dismiss"
        onClick={dismissDamage}
        className={buttonStyle("ghost", "sm")}
      >
        {t("error.dismiss")}
      </button>
    </div>
  );
}

function saveReport(): void {
  const { confirm, showError } = useNotices.getState();
  files
    .saveProblemReport()
    .then((saved) => {
      if (saved) confirm("feedback.report.saved");
    })
    .catch(showError);
}
