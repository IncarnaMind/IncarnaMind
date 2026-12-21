import { useCallback, useEffect, useId, useState } from "react";
import type {
  NetworkTraffic,
  PrivacySettings as PrivacyChoices,
  PrivacySettingsPatch,
  RegisteredDataFlow,
} from "../../../core/api";
import { core } from "../core";
import { useT } from "../i18n";
import { useAppStore } from "../store";
import { type ServicesView, useTranscriptionServicesRead } from "../transcriptionServices";
import { AiUseSettings } from "./AiUseSettings";
import { DetailsLine } from "./DetailsLine";
import { ModelRuntimeFolderLine } from "./ModelRuntimeFolderLine";
import { useWordsWaiting } from "./meetings/WordsWaitingLine";
import { PrivacySandboxNotices } from "./PrivacySandboxNotices";
import { PrivacyServices, SERVICES_UNDO_PLACE } from "./PrivacyServices";
import { MovedToAi } from "./settings/MovedToAi";
import {
  SettingsGroup,
  SettingsHelp,
  SettingsRow,
  SettingsSection,
  SettingsSwitch,
  SettingsSwitchRow,
} from "./settings/SettingsGroup";
import {
  type SettingSaveFailure,
  SettingSaveProblem,
  useSettingSave,
} from "./settings/useSettingSave";
import { UndoLineAt } from "./UndoLine";
import { USAGE_DATA_DETAILS_URL } from "./UsageDataCard";
import { buttonStyle } from "./ui";

const reportError = (failure: unknown) => useAppStore.getState().reportError(failure);

export function PrivacySettings() {
  const t = useT();
  const localOnly = useAppStore((state) => state.embedding?.localOnly);
  const services = useTranscriptionServicesRead();
  const [flows, setFlows] = useState<RegisteredDataFlow[] | null>(null);
  const [traffic, setTraffic] = useState<NetworkTraffic[] | null>(null);
  // As loaded with the app, until the core's answer below.
  const [choices, setChoices] = useState<PrivacyChoices | null>(
    () => useAppStore.getState().privacy,
  );
  const updateCheckSave = useSettingSave();
  const usageDataSave = useSettingSave();
  const crashReportsSave = useSettingSave();

  const refreshFlows = useCallback(() => {
    core.listRegisteredDataFlows().then(setFlows, reportError);
  }, []);
  const refreshTraffic = useCallback(() => {
    core.listNetworkTraffic().then(setTraffic, reportError);
  }, []);

  useEffect(() => {
    refreshFlows();
    refreshTraffic();
    core.getPrivacySettings().then(setChoices, reportError);
    /** Rerank's kind, last seen: its download's progress changes neither flows nor traffic. */
    let rerankKind: string | null | undefined;
    const stops = [
      core.on("dataFlows.changed", setFlows),
      core.on("consent.resolved", refreshFlows),
      // A new provider or tagger moves a flow to another service.
      core.on("chatReadiness.changed", refreshFlows),
      core.on("jev.changed", refreshFlows),
      // So does switching the embedding model, or setting rerank up.
      core.on("embedding.changed", refreshFlows),
      // The built-in reranking model also downloads its files.
      core.on("rerank.changed", (rerank) => {
        if (rerank.kind === rerankKind) return;
        rerankKind = rerank.kind;
        refreshFlows();
        refreshTraffic();
      }),
      core.on("privacy.changed", (changed) => {
        setChoices(changed);
        refreshTraffic();
      }),
      core.on("chatGptPlan.changed", refreshTraffic),
    ];
    return () => {
      for (const stop of stops) stop();
    };
  }, [refreshFlows, refreshTraffic]);

  const update = async (
    patch: PrivacySettingsPatch,
    saveState: ReturnType<typeof useSettingSave>,
  ) => {
    const before = choices;
    // The switch moves at once; the core's answer then confirms it, or puts it back.
    setChoices(
      (current) =>
        current && {
          crashReports: {
            ...current.crashReports,
            enabled: patch.crashReports ?? current.crashReports.enabled,
          },
          automaticUpdateChecks: patch.automaticUpdateChecks ?? current.automaticUpdateChecks,
          usageData: {
            ...current.usageData,
            enabled: patch.usageData ?? current.usageData.enabled,
          },
        },
    );
    await saveState.run(
      async () => {
        setChoices(await core.updatePrivacySettings(patch));
      },
      () => {
        core.getPrivacySettings().then(setChoices, () => setChoices(before));
      },
    );
    refreshTraffic();
  };

  const inUse = flows?.filter((flow) => flow.services.length > 0) ?? [];

  return (
    <div data-testid="privacy-settings" className="flex flex-col gap-6">
      <SettingsSection title={t("consent.settings.title")} testId="consent-settings">
        {inUse.length > 0 ? (
          <PrivacyServices flows={inUse} />
        ) : (
          flows && (
            <SettingsGroup>
              <SettingsRow data-testid="data-flows-none" label={t("privacy.flows.none")} />
            </SettingsGroup>
          )
        )}
        <SettingsHelp>
          <DetailsLine testId="privacy-flows-intro" details={t("privacy.flows.intro.details")}>
            {t("privacy.flows.intro")}
          </DetailsLine>
        </SettingsHelp>
        {/* Here, not in the list: stopping the last service empties the list, and its Undo stays. */}
        <UndoLineAt place={SERVICES_UNDO_PLACE} />
      </SettingsSection>

      <MovedToAi
        testId="local-mode-moved"
        title="embeddingProviders.localOnly.label"
        at="local-mode"
        showMoved={false}
        value={
          localOnly === undefined
            ? undefined
            : t(localOnly ? "privacy.traffic.on" : "privacy.traffic.off")
        }
      />

      <SettingsSection title={t("privacy.traffic.title")} testId="network-traffic">
        {traffic && traffic.length > 0 && (
          <SettingsGroup role="list">
            {traffic.map((item) =>
              item.id === "usage-data" && choices ? (
                <UsageDataItem
                  key={`${item.id} ${item.service.id}`}
                  traffic={item}
                  usageData={choices.usageData}
                  failed={usageDataSave.failed}
                  onChange={(enabled) => void update({ usageData: enabled }, usageDataSave)}
                  onReset={() => usageDataSave.run(() => core.resetUsageInstallId())}
                />
              ) : (
                <TrafficItem
                  key={`${item.id} ${item.service.id}`}
                  traffic={item}
                  choices={choices}
                  failed={item.id === "update-check" ? updateCheckSave.failed : null}
                  onChange={(patch) => void update(patch, updateCheckSave)}
                />
              ),
            )}
          </SettingsGroup>
        )}
        <SettingsHelp className="flex flex-col gap-1">
          <p>{t("privacy.traffic.intro")}</p>
          {choices !== null && (
            <p>{t(choices.usageData.available ? "privacy.intro.usageData" : "privacy.intro")}</p>
          )}
        </SettingsHelp>
        <div className="px-4">
          <ModelRuntimeFolderLine />
        </div>
      </SettingsSection>

      <PrivacySandboxNotices />

      <MeetingsPrivacyNote services={services} />

      {/* What a Meeting reads from a shared window, and where it goes (ADR-0031). */}
      <div data-testid="shared-screen-note" role="note">
        <SettingsSection title={t("privacy.screen.title")}>
          <SettingsHelp>
            {[
              t("privacy.screen.body"),
              t("privacy.screen.sendsText"),
              t("privacy.screen.sendsPicture"),
              t("privacy.screen.stop"),
            ].join(" ")}
          </SettingsHelp>
        </SettingsSection>
      </div>

      <div data-testid="own-ai-steps-note" role="note">
        <SettingsSection title={t("privacy.ownAiSteps.title")}>
          <SettingsHelp>
            <DetailsLine
              testId="privacy-own-ai-steps"
              details={t("privacy.ownAiSteps.body.details")}
            >
              {t("privacy.ownAiSteps.body")}
            </DetailsLine>
          </SettingsHelp>
        </SettingsSection>
      </div>

      <AiUseSettings usageDataAvailable={choices ? choices.usageData.available : null} />

      {/* Only a copy built with a crash-report address can send reports, so only it offers them. */}
      {choices?.crashReports.available && (
        <CrashReports
          enabled={choices.crashReports.enabled}
          failed={crashReportsSave.failed}
          onChange={(enabled) => void update({ crashReports: enabled }, crashReportsSave)}
        />
      )}
    </div>
  );
}

export function MeetingsPrivacyNote({ services }: { services: ServicesView }) {
  const t = useT();
  const localMode = useAppStore((state) => state.embedding?.localOnly === true);
  const waiting = useWordsWaiting(services);
  const showWords = services.state === "ready" && !waiting && !localMode;
  return (
    <div data-testid="meetings-privacy-note" role="note">
      <SettingsSection title={t("settings.pages.meetings")}>
        <SettingsHelp className="flex flex-col gap-1.5">
          <p>{t("meetings.summary.disclosure")}</p>
          <p>{t(showWords ? "privacy.meetings.words" : "privacy.meetings.wordsHere")}</p>
        </SettingsHelp>
      </SettingsSection>
    </div>
  );
}

/**
 * Usage data, listed with the other traffic: where it goes, what it is, and
 * its switch, which local mode keeps off; the install ID's reset; and a link
 * to every event and field.
 */
function UsageDataItem({
  traffic,
  usageData,
  failed,
  onChange,
  onReset,
}: {
  traffic: NetworkTraffic;
  usageData: PrivacyChoices["usageData"];
  failed: SettingSaveFailure | null;
  onChange(enabled: boolean): void;
  onReset(): Promise<boolean>;
}) {
  const t = useT();
  const id = useId();
  const [reset, setReset] = useState(false);
  const resetId = async () => {
    setReset(false);
    if (await onReset()) setReset(true);
  };
  return (
    <SettingsRow
      role="listitem"
      data-testid="network-traffic-item"
      data-traffic-id={traffic.id}
      data-enabled={usageData.enabled}
      label={
        <>
          {t("privacy.traffic.usage-data")}
          <span className="text-ink-meta"> · {traffic.service.name}</span>
        </>
      }
      htmlFor={`${id}-switch`}
      tip={t("privacy.traffic.usage-data.tip")}
      detail={
        (usageData.testerBuild || usageData.localMode) && (
          <>
            {usageData.testerBuild && <p>{t("privacy.usageData.tester")}</p>}
            {usageData.localMode && (
              <p data-testid="usage-data-local-mode">{t("privacy.usageData.localMode")}</p>
            )}
          </>
        )
      }
      control={
        <SettingsSwitch
          id={`${id}-switch`}
          testId="usage-data-switch"
          disabled={usageData.localMode}
          checked={usageData.enabled}
          onChange={onChange}
        />
      }
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <a
          href={USAGE_DATA_DETAILS_URL}
          target="_blank"
          rel="noreferrer"
          className="text-ui leading-5 text-accent underline-offset-2 hover:text-accent-strong hover:underline"
        >
          {t("privacy.usageData.details")}
        </a>
        <button
          type="button"
          data-testid="usage-data-reset-id"
          onClick={() => void resetId()}
          className={buttonStyle("secondary", "sm")}
        >
          {t("privacy.usageData.resetId")}
        </button>
        {reset && (
          <span role="status" className="text-small leading-[18px] text-ink-meta">
            {t("privacy.usageData.resetDone")}
          </span>
        )}
      </div>
      <SettingSaveProblem
        failed={failed}
        setting={t("privacy.traffic.usage-data")}
        className="mt-1"
      />
    </SettingsRow>
  );
}

/** Traffic without the User's content: where it goes, and the switch for update checks. */
function TrafficItem({
  traffic,
  choices,
  failed,
  onChange,
}: {
  traffic: NetworkTraffic;
  choices: PrivacyChoices | null;
  failed: SettingSaveFailure | null;
  onChange(patch: PrivacySettingsPatch): void;
}) {
  const t = useT();
  const switchable = traffic.id === "update-check" && choices !== null;
  return (
    <SettingsRow
      role="listitem"
      data-testid="network-traffic-item"
      data-traffic-id={traffic.id}
      data-enabled={traffic.enabled}
      label={
        <>
          {t(`privacy.traffic.${traffic.id}`)}
          <span className="text-ink-meta"> · {traffic.service.name}</span>
        </>
      }
      tip={t(`privacy.traffic.${traffic.id}.tip`)}
      control={
        switchable ? (
          <SettingsSwitch
            ariaLabel={t("privacy.traffic.update-check.toggle")}
            testId="automatic-update-checks"
            checked={choices.automaticUpdateChecks}
            onChange={(enabled) => onChange({ automaticUpdateChecks: enabled })}
          />
        ) : (
          <span className="text-ui text-ink-meta">
            {traffic.enabled ? t("privacy.traffic.on") : t("privacy.traffic.off")}
          </span>
        )
      }
    >
      <SettingSaveProblem failed={failed} setting={t(`privacy.traffic.${traffic.id}`)} />
    </SettingsRow>
  );
}

function CrashReports({
  enabled,
  failed,
  onChange,
}: {
  enabled: boolean;
  failed: SettingSaveFailure | null;
  onChange(enabled: boolean): void;
}) {
  const t = useT();
  return (
    <SettingsSection title={t("privacy.crashReports.title")} testId="crash-reports">
      <SettingsGroup>
        <SettingsSwitchRow
          label={t("privacy.crashReports.toggle")}
          detail={
            <DetailsLine
              testId="crash-reports-description"
              details={t("privacy.crashReports.body.details")}
            >
              {t("privacy.crashReports.body")}
            </DetailsLine>
          }
          checked={enabled}
          onChange={onChange}
          switchTestId="crash-reports-switch"
        >
          <SettingSaveProblem failed={failed} setting={t("privacy.crashReports.toggle")} />
        </SettingsSwitchRow>
      </SettingsGroup>
    </SettingsSection>
  );
}
