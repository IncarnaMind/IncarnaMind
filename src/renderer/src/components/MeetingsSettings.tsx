import { useId } from "react";
import type { MessageKey } from "../../../shared/i18n";
import { CHINESE_SCRIPTS, type ChineseScript } from "../../../shared/meetingWords";
import { useT } from "../i18n";
import { useSettingsTarget } from "../settingsTarget";
import { transcribesHere } from "../speechModelDownload";
import { useAppStore } from "../store";
import { useTranscriptionServicesRead } from "../transcriptionServices";
import { MeetingTemplatesSettings } from "./MeetingTemplatesSettings";
import { CalendarSettings } from "./meetings/CalendarSettings";
import { HelpSettings } from "./meetings/HelpSettings";
import { MeetingNotesAgentSetting } from "./meetings/MeetingNotesAgentSetting";
import { MeetingSummarySetting } from "./meetings/MeetingSummarySetting";
import { downloadSpeechModel, SpeechModelStatus, useSpeechModel } from "./meetings/SpeechModel";
import { TranscriptionRouteLine } from "./meetings/TranscriptionSettings";
import { WordsToKnow } from "./meetings/WordsToKnow";
import { PopUpSelect } from "./settings/PopUpButton";
import {
  SettingsGroup,
  SettingsRow,
  SettingsSection,
  SettingsSwitchRow,
} from "./settings/SettingsGroup";
import { SettingSaveProblem, useSettingSave } from "./settings/useSettingSave";
import { buttonStyle } from "./ui";

const SCRIPT_LABELS: Record<ChineseScript, MessageKey> = {
  simplified: "meetings.script.simplified",
  traditional: "meetings.script.traditional",
};

const SPEECH_MODEL_TARGET = ["speech-model"] as const;

export function MeetingsSettings() {
  const t = useT();
  const templates = useSettingsTarget<HTMLDetailsElement>(["meeting-templates"], true, () => {
    if (templates.current) templates.current.open = true;
  });
  const device = useAppStore((state) => state.settings?.device);
  const canRecord = useAppStore((state) => state.settings?.meetingAudio);
  const script = useAppStore((state) => state.settings?.chineseScript);
  const whatSave = useSettingSave();
  const screenSave = useSettingSave();
  const pictureLimitSave = useSettingSave();
  const keepAudioSave = useSettingSave();
  const scriptSave = useSettingSave();
  const openSettings = useAppStore((state) => state.openSettings);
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
  const scriptId = useId();
  const services = useTranscriptionServicesRead();
  if (!device || !canRecord || !script) return null;
  const cloud =
    device.transcriptionRoute !== undefined &&
    device.transcriptionRoute !== null &&
    device.transcriptionRoute !== "local";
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
                  void whatSave.save({
                    device: { meetingSystemAudio: event.target.value === "both" },
                  })
                }
              >
                <option value="both">{t("meetings.audio.both")}</option>
                <option value="me">{t("meetings.audio.me")}</option>
              </PopUpSelect>
            }
          >
            <SettingSaveProblem failed={whatSave.failed} setting={t("meetings.settings.what")} />
          </SettingsRow>
          <MeetingNotesAgentSetting />
          <MeetingSummarySetting />
          <SettingsSwitchRow
            label={t("meetings.settings.screen")}
            detail={t("meetings.settings.screenBody")}
            checked={device.meetingScreenAsk}
            onChange={(meetingScreenAsk) => void screenSave.save({ device: { meetingScreenAsk } })}
            switchTestId="meetings-screen-ask"
          >
            <SettingSaveProblem
              failed={screenSave.failed}
              setting={t("meetings.settings.screen")}
            />
          </SettingsSwitchRow>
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
                onChange={() => pictureLimitSave.clear()}
                onBlur={(event) => {
                  const input = event.currentTarget;
                  const limit = input.valueAsNumber;
                  if (Number.isSafeInteger(limit) && limit >= 0) {
                    void pictureLimitSave.save(
                      { device: { meetingScreenPictureLimit: limit } },
                      () => {
                        input.value = String(
                          useAppStore.getState().settings?.device.meetingScreenPictureLimit ??
                            device.meetingScreenPictureLimit,
                        );
                      },
                    );
                  } else {
                    input.value = String(device.meetingScreenPictureLimit);
                  }
                }}
              />
            }
          >
            <SettingSaveProblem
              failed={pictureLimitSave.failed}
              setting={t("meetings.settings.pictureLimit")}
            />
          </SettingsRow>
          <SettingsSwitchRow
            label={t("meetings.settings.keepAudio")}
            detail={t(
              device.keepMeetingAudio
                ? cloud
                  ? "meetings.settings.keepAudioOnCloud"
                  : "meetings.settings.keepAudioOn"
                : cloud
                  ? "meetings.settings.keepAudioOffCloud"
                  : "meetings.settings.keepAudioOff",
            )}
            checked={device.keepMeetingAudio}
            onChange={(keepMeetingAudio) =>
              void keepAudioSave.save({ device: { keepMeetingAudio } })
            }
            switchTestId="meetings-keep-audio"
          >
            <SettingSaveProblem
              failed={keepAudioSave.failed}
              setting={t("meetings.settings.keepAudio")}
            />
          </SettingsSwitchRow>
          <SettingsRow
            ref={speechTarget}
            tabIndex={-1}
            data-testid={here ? "meetings-speech-model" : undefined}
            label={t("meetings.settings.route")}
            detail={
              speechNotReady ? (
                <SpeechModelStatus read={speechModel} where="settings" />
              ) : (
                <TranscriptionRouteLine read={services} />
              )
            }
            control={
              <>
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
                <button
                  type="button"
                  data-testid="meetings-route-change"
                  onClick={() => openSettings("ai", "transcription")}
                  className={buttonStyle("secondary", "sm")}
                >
                  {t("meetings.settings.routeChange")}
                </button>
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
                  if (chosen) void scriptSave.save({ user: { transcriptScript: chosen } });
                }}
              >
                {CHINESE_SCRIPTS.map((each) => (
                  <option key={each} value={each}>
                    {t(SCRIPT_LABELS[each])}
                  </option>
                ))}
              </PopUpSelect>
            }
          >
            <SettingSaveProblem failed={scriptSave.failed} setting={t("meetings.script.title")} />
          </SettingsRow>
        </SettingsGroup>
      </SettingsSection>
      <WordsToKnow services={services} />
      <HelpSettings />
      <details ref={templates}>
        <summary
          data-testid="meeting-templates-disclosure"
          className="cursor-pointer text-ui text-ink"
        >
          {t("meetings.settings.templates")}
        </summary>
        <MeetingTemplatesSettings />
      </details>
    </>
  );
}
