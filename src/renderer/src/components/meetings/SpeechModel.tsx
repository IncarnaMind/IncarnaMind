import { useEffect, useState } from "react";
import type { TranscriptionModelStatus } from "../../../../core/api";
import { formatBytes } from "../../../../shared/bytes";
import type { MessageKey } from "../../../../shared/i18n";
import { core } from "../../core";
import { useT } from "../../i18n";
import { useSettingsTarget } from "../../settingsTarget";
import { speechModelDownload, transcribesHere } from "../../speechModelDownload";
import { useAppStore } from "../../store";
import { type Read, useRead } from "../../useRead";
import { useDownloadSources } from "../DownloadSources";
import { CheckLineIcon } from "../icons";
import { ProblemLine } from "../ProblemLine";
import { ReadProblem } from "../ReadProblem";
import { SettingsRow } from "../settings/SettingsGroup";
import { buttonStyle } from "../ui";

type ModelRead = Read<TranscriptionModelStatus | null>;

/** Starts the download, or tries it again; one already going goes on. */
export const downloadSpeechModel = () =>
  core
    .downloadTranscriptionModel()
    .catch((error: unknown) => useAppStore.getState().reportError(error));

/** The speech model's state, read once and then as each step of its download is told. */
export function useSpeechModel(enabled = true): ModelRead {
  const [told, setTold] = useState<TranscriptionModelStatus | null>(null);
  useEffect(() => {
    setTold(null);
    if (enabled) return core.on("transcriptionModel.status", setTold);
  }, [enabled]);
  const read = useRead("The speech model's status", core.getTranscriptionModel, [], enabled);
  return enabled && told ? { state: "ready", data: told } : read;
}

const PROGRESS: Record<"sheet" | "settings", MessageKey> = {
  sheet: "meetings.model.progress",
  settings: "meetings.model.downloading",
};
const MISSING: Record<"sheet" | "settings", MessageKey> = {
  sheet: "meetings.model.once",
  settings: "meetings.model.missing",
};

/**
 * The speech model in a line: downloads once with its size, how far its download is, ready, or a
 * failure with Try again. `where` words it for the first Record's sheet, which names the model, or
 * for its row in Settings, whose label does.
 */
export function SpeechModelStatus({
  read,
  where,
}: {
  read: ModelRead;
  where: "sheet" | "settings";
}) {
  const t = useT();
  const failed = read.state === "ready" && read.data?.state === "failed" ? read.data.error : null;
  const sources = useDownloadSources(failed, () => void downloadSpeechModel(), "speech-model");
  if (read.state === "failed") {
    return (
      <ReadProblem read={read} words={t("meetings.model.readFailed")} testId="speech-model-read" />
    );
  }
  if (read.state !== "ready" || !read.data) return null;
  const model = read.data;
  if (model.state === "failed") {
    return (
      <ProblemLine
        testId="speech-model-failed"
        action={{
          label: t("meetings.transcript.retry"),
          testId: "speech-model-retry",
          onClick: () => void downloadSpeechModel(),
        }}
        disclosure={sources.toggle ? sources : undefined}
      >
        {t(model.error?.kind === "load" ? "meetings.model.loadFailed" : "meetings.model.failed")}
      </ProblemLine>
    );
  }
  const progress = speechModelDownload(model, t);
  if (model.state === "downloading" && progress) {
    return (
      <span data-testid="speech-model-downloading" className="flex items-center gap-3">
        <span className="min-w-0 grow tabular-nums">{t(PROGRESS[where], progress)}</span>
        <span
          role="progressbar"
          aria-label={t("meetings.model.label")}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={progress.percent}
          className="task-progress-bar w-[140px] shrink-0"
        >
          <span style={{ width: `${progress.percent}%` }} />
        </span>
      </span>
    );
  }
  if (model.state === "ready") {
    return (
      <span data-testid="speech-model-ready" className="flex items-center gap-1.5">
        {where === "sheet" && <CheckLineIcon className="shrink-0 text-ink-meta" />}
        {t(where === "sheet" ? "meetings.model.readyNamed" : "meetings.model.ready")}
      </span>
    );
  }
  return (
    <span data-testid="speech-model-not-downloaded">
      {t(MISSING[where], { size: formatBytes(model.totalBytes, t) })}
    </span>
  );
}

/** Settings › Meetings: the speech model's state, and its download ahead of the first Meeting (#1252). */
export function SpeechModelSetting() {
  const t = useT();
  const here = useAppStore(transcribesHere);
  const read = useSpeechModel(here);
  const drawn = here && read.state !== "loading" && !(read.state === "ready" && !read.data);
  const target = useSettingsTarget<HTMLDivElement>(["speech-model"], drawn, () =>
    target.current?.focus(),
  );
  if (!drawn) return null;
  return (
    <SettingsRow
      ref={target}
      tabIndex={-1}
      data-testid="meetings-speech-model"
      label={t("meetings.model.label")}
      detail={<SpeechModelStatus read={read} where="settings" />}
      control={
        read.state === "ready" &&
        read.data?.state === "not-downloaded" && (
          <button
            type="button"
            data-testid="speech-model-download"
            className={buttonStyle("secondary", "sm")}
            onClick={() => void downloadSpeechModel()}
          >
            {t("meetings.model.download")}
          </button>
        )
      }
    />
  );
}
