import { useId } from "react";
import { useAgentPairings, useDisconnectedAgentNames } from "../../agentNote";
import { useT } from "../../i18n";
import { useAppStore } from "../../store";
import { PopUpSelect } from "../settings/PopUpButton";
import { SettingsRow } from "../settings/SettingsGroup";
import { buttonStyle } from "../ui";

export function MeetingNotesAgentSetting() {
  const id = useId();
  const t = useT();
  const pairings = useAgentPairings();
  const disconnectedNames = useDisconnectedAgentNames();
  const selected = useAppStore((state) => state.settings?.device.meetingNotesAgentId);
  const update = useAppStore((state) => state.updateSettings);
  const openSettings = useAppStore((state) => state.openSettings);
  if (!selected && !pairings?.length) return null;
  const disconnected = Boolean(selected && !pairings?.some((agent) => agent.id === selected));
  const disconnectedName = selected ? disconnectedNames[selected] : undefined;
  const noConnectedAi = disconnected && pairings !== null && pairings.length === 0;
  return (
    <SettingsRow
      label={t("meetings.notesAgent.setting")}
      detail={t("meetings.notesAgent.detail")}
      htmlFor={id}
      control={
        <>
          <PopUpSelect
            id={id}
            value={selected ?? ""}
            onChange={(event) =>
              void update({ device: { meetingNotesAgentId: event.target.value || null } })
            }
          >
            <option value="">{t("meetings.notesAgent.default")}</option>
            {disconnected && selected && (
              <option value={selected} disabled>
                {disconnectedName
                  ? t("meetings.notesAgent.disconnectedNamed", { ai: disconnectedName })
                  : t("meetings.notesAgent.disconnected")}
              </option>
            )}
            {pairings?.map((agent) => (
              <option key={agent.id} value={agent.id}>
                {agent.name}
              </option>
            ))}
          </PopUpSelect>
          {noConnectedAi && (
            <button
              type="button"
              data-testid="meeting-notes-agent-connect-ai"
              onClick={() => openSettings("ai")}
              className={buttonStyle("secondary", "sm")}
            >
              {t("agents.install.connectYourAi")}
            </button>
          )}
        </>
      }
    />
  );
}
