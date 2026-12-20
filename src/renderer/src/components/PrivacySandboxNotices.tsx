import { andList } from "../../../shared/i18n";
import { useLanguage, useT } from "../i18n";
import { openCodeSandboxHelp, openSandboxHelp, useRunsWithoutSandbox } from "../sandbox";
import { useAppStore } from "../store";
import { ProblemLine } from "./ProblemLine";

export function PrivacySandboxNotices() {
  const t = useT();
  const language = useLanguage();
  const sandboxOff = useRunsWithoutSandbox();
  const sandboxProblem = useAppStore((state) => state.settings?.sandboxProblem ?? null);
  return (
    <>
      {sandboxOff && (
        <div className="px-4">
          <ProblemLine
            testId="privacy-no-sandbox"
            role="status"
            action={{
              label: t("sandbox.off.fix"),
              testId: "privacy-no-sandbox-fix",
              onClick: openSandboxHelp,
            }}
          >
            {t("sandbox.off")}
          </ProblemLine>
        </div>
      )}

      {sandboxProblem && (
        <div className="px-4">
          <ProblemLine
            testId="code-sandbox-problem"
            action={{
              label: t("analysis.unavailable.noSandbox.fix"),
              onClick: openCodeSandboxHelp,
            }}
          >
            {sandboxProblem.kind === "missing"
              ? t("scripts.settings.problem.sandboxMissing", {
                  packages: andList(language, sandboxProblem.packages),
                })
              : t("scripts.settings.problem.sandboxStart")}
          </ProblemLine>
        </div>
      )}
    </>
  );
}
