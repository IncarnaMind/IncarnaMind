import type { AgentClient } from "../../../../core/api";
import { useT } from "../../i18n";
import { OpenExternallyIcon } from "../icons";
import { SettingsGroup, SettingsRow, SettingsSection } from "../settings/SettingsGroup";
import { buttonStyle } from "../ui";
import { AgentChip, AgentMark } from "./AgentMark";
import { clientName } from "./agentWords";

/**
 * Uninstalled command-line AI programs under Settings › AI ("Available to install"): each links
 * to its installer and keeps Connect available for manual or desktop setup.
 */
export function MissingProgramsSection({
  missing,
  onConnectMissing,
}: {
  missing: readonly AgentClient[];
  onConnectMissing?(client: AgentClient): void;
}) {
  const t = useT();
  if (missing.length === 0) return null;
  return (
    <SettingsSection
      testId="agents-programs-missing"
      title={
        <span className="flex flex-wrap items-center gap-2">
          <span>{t("agents.programs.notFoundTitle")}</span>
          <AgentChip>
            {t(
              missing.length === 1
                ? "agents.programs.notFoundCount.one"
                : "agents.programs.notFoundCount.other",
              { count: missing.length },
            )}
          </AgentChip>
        </span>
      }
    >
      <SettingsGroup>
        {missing.map((client) => {
          const label = client.id === "codex" ? "Codex" : clientName(client, t);
          return (
            <SettingsRow
              key={client.id}
              data-testid="agent-program-missing"
              data-client={client.id}
              leading={<AgentMark id={client.id} name={label} />}
              label={label}
              detail={t("agents.programs.notFoundDetail")}
              control={
                <span className="flex items-center gap-2">
                  {client.installUrl && (
                    <a
                      href={client.installUrl}
                      target="_blank"
                      rel="noreferrer"
                      data-testid="agent-program-install"
                      className={`${buttonStyle("secondary", "sm")} inline-flex items-center gap-1.5`}
                    >
                      <span>{t("agents.programs.installLink")}</span>
                      <OpenExternallyIcon className="size-3.5" />
                    </a>
                  )}
                  {onConnectMissing && (
                    <button
                      type="button"
                      data-testid="agent-connect"
                      aria-label={t("agents.settings.connectNamed", {
                        agent: label,
                      })}
                      onClick={() => onConnectMissing(client)}
                      className={buttonStyle("secondary", "sm")}
                    >
                      {t("agents.settings.connectButton")}
                    </button>
                  )}
                </span>
              }
            />
          );
        })}
      </SettingsGroup>
    </SettingsSection>
  );
}
