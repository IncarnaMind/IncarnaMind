import { useId } from "react";
import type { MessageKey } from "../../../shared/i18n";
import { CHINESE_SCRIPTS, type ChineseScript } from "../../../shared/meetingWords";
import { useT } from "../i18n";
import { useSettingsPageOffered } from "../settingsOffered";
import { useSettingsTarget } from "../settingsTarget";
import { transcribesHere } from "../speechModelDownload";
import { useAppStore } from "../store";
import { useAudioKeptKey, useTranscriptionServicesRead } from "../transcriptionServices";
import { CalendarSettings } from "./meetings/CalendarSettings";
import { HelpSettings } from "./meetings/HelpSettings";
import { MeetingNotesAgentSetting } from "./meetings/MeetingNotesAgentSetting";
import { MeetingSummarySetting } from "./meetings/MeetingSummarySetting";
import { downloadSpeechModel, SpeechModelStatus, useSpeechModel } from "./meetings/SpeechModel";
import { TranscriptionRouteSelect } from "./meetings/TranscriptionRouteSelect";
import { TranscriptionRouteLine } from "./meetings/TranscriptionSettings";
import { WordsToKnow } from "./meetings/WordsToKnow";
import { SkillsSettings } from "./SkillsSettings";
import { PopUpSelect } from "./settings/PopUpButton";
import {
  SettingsGroup,
  SettingsRow,
  SettingsSection,
  SettingsSwitchRow,
} from "./settings/SettingsGroup";
import { buttonStyle } from "./ui";

const SCRIPT_LABELS: Record<ChineseScript, MessageKey> = {
  simplified: "meetings.script.simplified",
  traditional: "meetings.script.traditional",
};

const SPEECH_MODEL_TARGET = ["speech-model"] as const;

export function MeetingsSettings() {
  const t = useT();
  const skillsPage = useSettingsPageOffered("skills");
  const templates = useSettingsTarget<HTMLDetailsElement>(
    ["meeting-templates"],
    !skillsPage,
    () => {
      if (templates.current) templates.current.open = true;
    },
  );
  const device = useAppStore((state) => state.settings?.device);
  const canRecord = useAppStore((state) => state.settings?.meetingAudio);
  const script = useAppStore((state) => state.settings?.chineseScript);
  const updateSettings = useAppStore((state) => state.updateSettings);
  const openSettings = useAppStore((state) => state.openSettings);
  const localMode = useAppStore((state) => state.embedding?.localOnly === true);
  const here = useAppStore(transcribesHere);
  const speechModel = useSpeechModel(here);
  const speechNotReady =
    here &&
    (speechModel.state === "failed" ||
      (speechModel.state === "ready" &&
        speechModel.data !== null &&
        speechModel.data.state !== "ready"));
  const speechDrawn = Boolean(
    device && canRecord && script && here && speechModel.state !== "loading",
  );
  const speechTarget = useSettingsTarget<HTMLDivElement>(SPEECH_MODEL_TARGET, speechDrawn, () =>
    speechTarget.current?.focus(),
  );
  const whatId = useId();
  const routeId = useId();
  const scriptId = useId();
  const keptKey = useAudioKeptKey();
  const services = useTranscriptionServicesRead();
  if (!device || !canRecord || !script) return null;
  const microphoneOnly = canRecord !== "both";
  const both = device.meetingSystemAudio && !microphoneOnly;

  return (
    <>
      <CalendarSettings />
      <SettingsSection title={t("meetings.settings.title")} testId="meetings-settings">
        <SettingsGroup>
          <SettingsRow
            label={t("meetings.settings.what")}
            htmlFor={whatId}
            detail={t(
              canRecord === "none"
                ? "meetings.settings.cantRecord"
                : microphoneOnly
                  ? "meetings.line.systemUnavailable"
                  : both
                    ? "meetings.settings.whatBoth"
                    : "meetings.settings.whatMe",
            )}
            control={
              <PopUpSelect
                id={whatId}
                data-testid="meetings-what"
                value={both ? "both" : "me"}
                disabled={microphoneOnly}
                onChange={(event) =>
                  void updateSettings({
                    device: { meetingSystemAudio: event.target.value === "both" },
                  })
                }
              >
                <option value="both">{t("meetings.audio.both")}</option>
                <option value="me">{t("meetings.audio.me")}</option>
              </PopUpSelect>
            }
          />
          <MeetingNotesAgentSetting />
          <MeetingSummarySetting />
          <SettingsSwitchRow
            label={t("meetings.settings.screen")}
            detail={t("meetings.settings.screenBody")}
            checked={device.meetingScreenAsk}
            onChange={(meetingScreenAsk) => void updateSettings({ device: { meetingScreenAsk } })}
            switchTestId="meetings-screen-ask"
          />
          <SettingsRow
            label={t("meetings.settings.pictureLimit")}
            htmlFor={`${whatId}-pictures`}
            detail={t("meetings.settings.pictureLimitBody")}
            control={
              <input
                id={`${whatId}-pictures`}
                className="w-20 rounded border border-rule px-2 py-1"
                type="number"
                min="0"
                step="1"
                key={device.meetingScreenPictureLimit}
                defaultValue={device.meetingScreenPictureLimit}
                onBlur={(event) => {
                  const limit = event.currentTarget.valueAsNumber;
                  if (Number.isSafeInteger(limit) && limit >= 0)
                    void updateSettings({ device: { meetingScreenPictureLimit: limit } });
                  else event.currentTarget.value = String(device.meetingScreenPictureLimit);
                }}
              />
            }
          />
          <SettingsSwitchRow
            label={t("meetings.settings.keepAudio")}
            detail={t(keptKey)}
            checked={device.keepMeetingAudio}
            onChange={(keepMeetingAudio) => void updateSettings({ device: { keepMeetingAudio } })}
            switchTestId="meetings-keep-audio"
          />
          <SettingsRow
            ref={speechTarget}
            tabIndex={-1}
            data-testid={here ? "meetings-speech-model" : undefined}
            label={t("meetings.settings.route")}
            htmlFor={routeId}
            detail={
              speechNotReady ? (
                <SpeechModelStatus read={speechModel} where="settings" />
              ) : (
                <TranscriptionRouteLine read={services} />
              )
            }
            control={
              <>
                <TranscriptionRouteSelect
                  id={routeId}
                  popUp
                  localOnly={localMode}
                  read={services}
                  onAddKey={() => openSettings("ai", "transcription")}
                />
                {here &&
                  speechModel.state === "ready" &&
                  speechModel.data?.state === "not-downloaded" && (
                    <button
                      type="button"
                      data-testid="speech-model-download"
                      className={buttonStyle("secondary", "sm")}
                      onClick={() => void downloadSpeechModel()}
                    >
                      {t("meetings.model.download")}
                    </button>
                  )}
              </>
            }
          />
          <SettingsRow
            label={t("meetings.script.title")}
            htmlFor={scriptId}
            detail={t("meetings.script.body")}
            control={
              <PopUpSelect
                id={scriptId}
                data-testid="meeting-script"
                value={script}
                onChange={(event) => {
                  const chosen = CHINESE_SCRIPTS.find((each) => each === event.target.value);
                  if (chosen) void updateSettings({ user: { transcriptScript: chosen } });
                }}
              >
                {CHINESE_SCRIPTS.map((each) => (
                  <option key={each} value={each}>
                    {t(SCRIPT_LABELS[each])}
                  </option>
                ))}
              </PopUpSelect>
            }
          />
        </SettingsGroup>
      </SettingsSection>
      <WordsToKnow services={services} />
      <HelpSettings />
      {!skillsPage && (
        <details ref={templates}>
          <summary
            data-testid="meeting-templates-disclosure"
            className="cursor-pointer text-ui text-ink"
          >
            {t("meetings.settings.templates")}
          </summary>
          <SkillsSettings meetingsOnly />
        </details>
      )}
    </>
  );
}
