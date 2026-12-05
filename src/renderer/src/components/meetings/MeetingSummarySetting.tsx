import { useEffect, useId, useState } from "react";
import { meetingSummaryModelRoute } from "../../../../shared/meetingSummary";
import { useDisconnectedAgentNames } from "../../agentNote";
import { useAgentsToAskRead, useReadAgentsToAsk } from "../../askYourAi";
import { useT } from "../../i18n";
import { useModelNames } from "../../modelNames";
import { useAppStore } from "../../store";
import { PopUpSelect } from "../settings/PopUpButton";
import { SettingsRow } from "../settings/SettingsGroup";
import { buttonStyle } from "../ui";

interface SummaryOption {
  route: string;
  label: string;
  kind: "builtin" | "agent";
}

export function MeetingSummarySetting() {
  const id = useId();
  const detailId = useId();
  const t = useT();
  const selected = useAppStore((state) => state.settings?.device.meetingSummaryRoute) ?? "";
  const notesAgentId = useAppStore((state) => state.settings?.device.meetingNotesAgentId);
  const update = useAppStore((state) => state.updateSettings);
  const openSettings = useAppStore((state) => state.openSettings);
  const readiness = useAppStore((state) => state.chatReadiness);
  const nameOf = useModelNames();
  const savedNotesAgentId = notesAgentId ?? null;
  const [pendingState, setPendingState] = useState<{
    route: string;
    savedSelected: string;
    savedNotesAgentId: string | null;
  } | null>(null);
  const pendingRoute =
    pendingState &&
    pendingState.savedSelected === selected &&
    pendingState.savedNotesAgentId === savedNotesAgentId
      ? pendingState.route
      : null;

  useEffect(() => {
    setPendingState((current) =>
      current &&
      (current.savedSelected !== selected || current.savedNotesAgentId !== savedNotesAgentId)
        ? null
        : current,
    );
  }, [selected, savedNotesAgentId]);

  const builtIn =
    readiness?.ready && readiness.consent !== "needed"
      ? {
          route: meetingSummaryModelRoute(
            {
              modelId: readiness.modelId,
              providerId: readiness.provider.id,
            },
            readiness.provider.service?.id ?? null,
          ),
          model: nameOf(readiness.modelId, readiness.provider.id).name,
          provider:
            readiness.provider.service?.name ?? t(`providers.kind.${readiness.provider.kind}`),
        }
      : null;

  useReadAgentsToAsk(null);
  const agents = useAgentsToAskRead(null);
  const disconnectedNames = useDisconnectedAgentNames();
  const capableAgents =
    agents?.filter((agent) => agent.client === "codex" || agent.client === "claude-code") ?? [];

  const options: SummaryOption[] = [
    ...(builtIn
      ? [
          {
            route: builtIn.route,
            label: t("meetings.summary.builtin", builtIn),
            kind: "builtin" as const,
          },
        ]
      : []),
    ...capableAgents.map((agent) => ({
      route: agent.id,
      label: agent.name,
      kind: "agent" as const,
    })),
  ];

  // A saved summary grant only applies when it agrees with meetingNotesAgentId (summaryRoute.ts).
  const activeOption =
    selected === ""
      ? null
      : notesAgentId
        ? (options.find(
            (opt) => opt.kind === "agent" && opt.route === selected && selected === notesAgentId,
          ) ?? null)
        : (options.find((opt) => opt.kind === "builtin" && opt.route === selected) ?? null);

  const unavailable = selected !== "" && activeOption === null && agents !== null;
  const unavailableName = selected !== "" ? disconnectedNames[selected] : undefined;
  const unavailableLine = unavailableName
    ? t("meetings.summary.agentDisconnected", { ai: unavailableName })
    : t("meetings.summary.agentUnavailable");
  const pending = pendingRoute ? (options.find((opt) => opt.route === pendingRoute) ?? null) : null;
  const noAi = selected === "" && options.length === 0;
  const showSelect = !noAi && !(unavailable && options.length === 0);

  const choose = (value: string) => {
    if (value === "") {
      setPendingState(null);
      void update({ device: { meetingSummaryRoute: null } });
      return;
    }
    if (activeOption?.route === value) {
      setPendingState(null);
      return;
    }
    if (options.some((opt) => opt.route === value)) {
      setPendingState({ route: value, savedSelected: selected, savedNotesAgentId });
    }
  };

  const allow = () => {
    if (!pending) return;
    const chosen = pending;
    setPendingState(null);
    void update({
      device: {
        meetingNotesAgentId: chosen.kind === "agent" ? chosen.route : null,
        meetingSummaryRoute: chosen.route,
      },
    });
  };

  return (
    <SettingsRow
      label={t("meetings.summary.setting")}
      detail={
        unavailable ? (
          <>
            <p>{t("meetings.summary.body")}</p>
            <p data-testid="meeting-summary-unavailable" className="mt-0.5 text-ink-secondary">
              {unavailableLine}
              {options.length > 0 && (
                <>
                  {" · "}
                  <button
                    type="button"
                    data-testid="meeting-summary-connect-ai"
                    onClick={() => openSettings("ai")}
                    className="rounded-sm text-accent underline-offset-2 hover:underline"
                  >
                    {t("agents.install.connectYourAi")}
                  </button>
                </>
              )}
            </p>
          </>
        ) : (
          t("meetings.summary.body")
        )
      }
      detailId={detailId}
      htmlFor={showSelect ? id : undefined}
      control={
        noAi ? (
          agents === null ? (
            <span className="text-ui text-ink-meta">{t("meetings.summary.off")}</span>
          ) : (
            <>
              <span data-testid="meeting-summary-off" className="text-ui text-ink-meta">
                {t("meetings.summary.off")}
              </span>
              <button
                type="button"
                data-testid="meeting-summary-connect-ai"
                onClick={() => openSettings("ai")}
                className={buttonStyle("secondary", "sm")}
              >
                {t("agents.install.connectYourAi")}
              </button>
            </>
          )
        ) : unavailable && options.length === 0 ? (
          <>
            <button
              type="button"
              data-testid="meeting-summary-turn-off"
              onClick={() => choose("")}
              className={buttonStyle("ghost", "sm")}
            >
              {t("meetings.summary.off")}
            </button>
            <button
              type="button"
              data-testid="meeting-summary-connect-ai"
              onClick={() => openSettings("ai")}
              className={buttonStyle("secondary", "sm")}
            >
              {t("agents.install.connectYourAi")}
            </button>
          </>
        ) : (
          <PopUpSelect
            id={id}
            aria-describedby={detailId}
            data-testid="meeting-summary-route"
            value={pending?.route ?? (activeOption ? selected : unavailable ? selected : "")}
            onChange={(event) => choose(event.target.value)}
          >
            <option value="">{t("meetings.summary.off")}</option>
            {unavailable && (
              <option value={selected} disabled>
                {unavailableName
                  ? t("meetings.notesAgent.disconnectedNamed", { ai: unavailableName })
                  : t("meetings.summary.agentUnavailable")}
              </option>
            )}
            {options.map((option) => (
              <option key={option.route} value={option.route}>
                {option.label}
              </option>
            ))}
          </PopUpSelect>
        )
      }
    >
      {pending && (
        <div
          data-testid="meeting-summary-consent"
          className="mt-2 flex flex-col gap-2 border-t border-rule pt-2"
        >
          <p className="text-small leading-[18px] text-ink-secondary">
            {t("meetings.summary.confirm", { ai: pending.label })}
          </p>
          <div className="flex items-center gap-2">
            <button
              type="button"
              data-testid="meeting-summary-allow"
              onClick={allow}
              className={buttonStyle("primary", "sm")}
            >
              {t("meetings.summary.allow")}
            </button>
            <button
              type="button"
              data-testid="meeting-summary-cancel"
              onClick={() => setPendingState(null)}
              className={buttonStyle("secondary", "sm")}
            >
              {t("meetings.summary.cancel")}
            </button>
          </div>
        </div>
      )}
    </SettingsRow>
  );
}
