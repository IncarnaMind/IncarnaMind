import { useId } from "react";
import { useAgentPairings, useDisconnectedAgentNames } from "../../agentNote";
import { useT } from "../../i18n";
import { useModelNames } from "../../modelNames";
import { useAppStore } from "../../store";
import { PopUpSelect } from "../settings/PopUpButton";
import { SettingsRow } from "../settings/SettingsGroup";
import { buttonStyle } from "../ui";

export function MeetingNotesAgentSetting() {
  const id = useId();
  const t = useT();
  const nameOf = useModelNames();
  const pairings = useAgentPairings();
  const disconnectedNames = useDisconnectedAgentNames();
  const selected = useAppStore((state) => state.settings?.device.meetingNotesAgentId);
  const chatModel = useAppStore((state) => state.settings?.user?.chatModel ?? null);
  const update = useAppStore((state) => state.updateSettings);
  const openSettings = useAppStore((state) => state.openSettings);
  if (!selected && !pairings?.length) return null;
  const hasAppModel = chatModel !== null;
  const appModelLabel =
    (chatModel ? nameOf(chatModel.modelId, chatModel.providerId).name : "") ||
    t("meetings.notesAgent.default");
  const disconnected = Boolean(selected && !pairings?.some((agent) => agent.id === selected));
  const disconnectedName = selected ? disconnectedNames[selected] : undefined;
  const noConnectedAi = disconnected && pairings !== null && pairings.length === 0;
  const effectiveValue = selected ?? (hasAppModel ? "" : (pairings?.[0]?.id ?? ""));
  return (
    <SettingsRow
      label={t("meetings.notesAgent.setting")}
      htmlFor={id}
      control={
        <>
          <PopUpSelect
            id={id}
            data-testid="meeting-notes-agent"
            value={effectiveValue}
            onChange={(event) =>
              void update({ device: { meetingNotesAgentId: event.target.value || null } })
            }
          >
            {hasAppModel && <option value="">{appModelLabel}</option>}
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
