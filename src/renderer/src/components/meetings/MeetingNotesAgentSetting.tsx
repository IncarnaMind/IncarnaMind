import { useId } from "react";
import { type AgentPairing, ALL_SHARED_ID } from "../../../../core/api";
import { useAgentPairings, useDisconnectedAgentNames } from "../../agentNote";
import { useAgentsToAskRead, useNoteAgentsRead, useReadAgentsToAsk } from "../../askYourAi";
import { useT } from "../../i18n";
import { useModelNames } from "../../modelNames";
import { useAppStore } from "../../store";
import { PopUpSelect } from "../settings/PopUpButton";
import { SettingsRow } from "../settings/SettingsGroup";
import { SettingSaveProblem, useSettingSave } from "../settings/useSettingSave";
import { buttonStyle } from "../ui";

/**
 * Resolves what the core's meeting fill route (`core.ts`) will actually send a Transcript to when
 * no explicit `meetingNotesAgentId` and no built-in app model are configured.
 */
function resolveAutoAgent(
  hosted: readonly AgentPairing[] | null,
  askable: readonly AgentPairing[] | null,
): { kind: "single"; id: string } | { kind: "per-note" } | { kind: "none" } | { kind: "loading" } {
  if (hosted === null || askable === null) return { kind: "loading" };
  const primary = hosted[0] ?? askable[0];
  if (!primary) return { kind: "none" };
  if (primary.folderIds.includes(ALL_SHARED_ID)) {
    return { kind: "single", id: primary.id };
  }
  return { kind: "per-note" };
}

export function MeetingNotesAgentSetting() {
  const id = useId();
  const t = useT();
  const nameOf = useModelNames();
  const pairings = useAgentPairings();
  const disconnectedNames = useDisconnectedAgentNames();
  useReadAgentsToAsk(null);
  const askable = useAgentsToAskRead(null);
  const hosted = useNoteAgentsRead(null);
  const selected = useAppStore((state) => state.settings?.device.meetingNotesAgentId);
  const chatModel = useAppStore((state) => state.settings?.user?.chatModel ?? null);
  const chatReadiness = useAppStore((state) => state.chatReadiness);
  const { failed, save } = useSettingSave();
  const openSettings = useAppStore((state) => state.openSettings);
  if (!selected && !pairings?.length) return null;
  const activeModel =
    chatModel ??
    (chatReadiness?.ready
      ? { modelId: chatReadiness.modelId, providerId: chatReadiness.provider.id }
      : null);
  const hasAppModel = activeModel !== null;
  const appModelLabel =
    (activeModel ? nameOf(activeModel.modelId, activeModel.providerId).name : "") ||
    t("meetings.notesAgent.default");
  const disconnected = Boolean(selected && !pairings?.some((agent) => agent.id === selected));
  const disconnectedName = selected ? disconnectedNames[selected] : undefined;
  const noConnectedAi = disconnected && pairings !== null && pairings.length === 0;
  const autoAgent =
    !selected && !hasAppModel ? resolveAutoAgent(hosted, askable) : ({ kind: "loading" } as const);
  const effectiveValue =
    selected ?? (hasAppModel ? "" : autoAgent.kind === "single" ? autoAgent.id : "");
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
              void save({ device: { meetingNotesAgentId: event.target.value || null } })
            }
          >
            {hasAppModel && <option value="">{appModelLabel}</option>}
            {!hasAppModel && !selected && autoAgent.kind === "per-note" && (
              <option value="">{t("meetings.notesAgent.perNote")}</option>
            )}
            {!hasAppModel && !selected && autoAgent.kind === "none" && (
              <option value="" disabled>
                {t("meetings.notesAgent.noneReady")}
              </option>
            )}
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
    >
      <SettingSaveProblem failed={failed} setting={t("meetings.notesAgent.setting")} />
    </SettingsRow>
  );
}
