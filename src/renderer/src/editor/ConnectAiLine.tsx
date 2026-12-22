import { installClaudeCodeFromEntry, useClaudeCodeInstallAvailability } from "../claudeCodeInstall";
import { type ProblemAction, ProblemLine } from "../components/ProblemLine";
import { buttonStyle } from "../components/ui";
import { useT } from "../i18n";
import { useAppStore } from "../store";

/** A check with no AI to run it, on a Note's card and a file's (#4956): install Claude Code where it can be, or connect one. */
export function ConnectAiLine({
  testId,
  onLeave,
  also,
}: {
  testId: string;
  /** Before either action takes the User to Settings. */
  onLeave(): void;
  also?: ProblemAction;
}) {
  const t = useT();
  const openSettings = useAppStore((state) => state.openSettings);
  const availability = useClaudeCodeInstallAvailability();
  const connect = {
    label: t("agents.install.connectYourAi"),
    testId: "checks-connect-ai",
    onClick: () => {
      onLeave();
      openSettings("ai");
    },
  };
  if (availability?.supported !== true || availability.cliAgentPresent) {
    return (
      <ProblemLine testId={testId} className="mind-health-line" action={connect} also={also}>
        {t("checks.problem.no-provider")}
      </ProblemLine>
    );
  }
  return (
    <div data-testid={testId} role="status" className="mind-health-line flex flex-col gap-2">
      <p className="text-ink">{t("checks.problem.no-provider")}</p>
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          data-testid="checks-install-claude-code"
          onClick={() => {
            onLeave();
            installClaudeCodeFromEntry();
          }}
          className={buttonStyle("primary", "sm")}
        >
          {t("agents.install.action")}
        </button>
        <button
          type="button"
          data-testid={connect.testId}
          onClick={connect.onClick}
          className={buttonStyle("secondary", "sm")}
        >
          {connect.label}
        </button>
      </div>
      <p className="text-small leading-4 text-ink-meta">{t("agents.install.disclosure")}</p>
    </div>
  );
}
