import { useT } from "../i18n";
import { openSandboxHelp, useRunsWithoutSandbox } from "../sandbox";
import { ProblemLine } from "./ProblemLine";

export function PrivacySandboxNotices() {
  const t = useT();
  const sandboxOff = useRunsWithoutSandbox();
  if (!sandboxOff) return null;
  return (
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
  );
}
