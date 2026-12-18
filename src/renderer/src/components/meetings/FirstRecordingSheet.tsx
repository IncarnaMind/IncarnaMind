import { useEffect, useRef } from "react";
import { useT } from "../../i18n";
import { useRequests } from "../../requests";
import { transcribesHere } from "../../speechModelDownload";
import { useAppStore } from "../../store";
import { CloseLineIcon, ComputerLineIcon, InfoLineIcon } from "../icons";
import {
  buttonStyle,
  dialogActionsClass,
  dialogBodyClass,
  dialogClass,
  dialogTitleClass,
} from "../ui";
import { useBackdropClose, useModal } from "../useModal";
import { downloadSpeechModel, SpeechModelStatus, useSpeechModel } from "./SpeechModel";

const close = () => useRequests.getState().clear("firstRecording");

/**
 * The first Record on a device (#1252): tell everyone, where the audio is transcribed and the speech
 * model's download, which starts as the sheet opens. Start recording doesn't wait for it; Cancel
 * and Esc make no Meeting and leave the download going. Where the first run chose the route, the
 * sheet only says to tell everyone.
 */
export function FirstRecordingSheet() {
  const t = useT();
  const open = useRequests((state) => state.firstRecording !== null);
  const chosen = useAppStore((state) => state.settings?.device.transcriptionRoute != null);
  const here = useAppStore(transcribesHere);
  const model = open && !chosen && here;
  const read = useSpeechModel(model);
  const state = read.state === "ready" ? read.data?.state : undefined;
  const start = useRef<HTMLButtonElement>(null);
  const dialog = useModal(open, { initialFocus: start });
  useBackdropClose(dialog, close);
  useEffect(() => {
    if (model && state === "not-downloaded") void downloadSpeechModel();
  }, [model, state]);

  const record = () => {
    const recording = useRequests.getState().firstRecording;
    close();
    recording?.();
  };
  return (
    <dialog
      ref={dialog}
      onClose={close}
      data-testid="first-recording"
      aria-labelledby="first-recording-title"
      aria-describedby="first-recording-tell"
      className={`${dialogClass} w-[520px]`}
    >
      <div className={dialogBodyClass}>
        <header className="flex items-center justify-between gap-3">
          <h2 id="first-recording-title" className={dialogTitleClass}>
            {t("meetings.first.title")}
          </h2>
          <button
            type="button"
            aria-label={t("meetings.foot.tipClose")}
            title={t("meetings.foot.tipClose")}
            className={buttonStyle("ghost", "sm")}
            onClick={close}
          >
            <CloseLineIcon />
          </button>
        </header>
        <p
          id="first-recording-tell"
          className="flex items-start gap-2 rounded-lg bg-frame px-3 py-2.5 text-ui text-ink"
        >
          <InfoLineIcon className="mt-0.5 shrink-0 text-ink-meta" />
          {t("meetings.foot.tell")}
        </p>
        {!chosen && here && (
          <div className="rounded-lg p-3 ring-1 ring-rule ring-inset">
            <div className="flex items-center gap-3">
              <ComputerLineIcon className="shrink-0 text-ink-meta" />
              <div className="min-w-0">
                <p className="text-ui font-semibold text-ink">{t("meetings.route.here")}</p>
                <p className="text-small text-ink-meta">{t("meetings.route.hereLine")}</p>
              </div>
            </div>
            <div
              data-testid="first-recording-model"
              className="mt-2.5 text-small text-ink-secondary"
            >
              <SpeechModelStatus read={read} where="sheet" />
            </div>
          </div>
        )}
        <div className={dialogActionsClass}>
          <button type="button" className={buttonStyle("ghost")} onClick={close}>
            {t("meetings.notice.cancel")}
          </button>
          <button
            ref={start}
            type="button"
            data-testid="first-recording-start"
            className={buttonStyle("primary")}
            onClick={record}
          >
            {t("meetings.start.record")}
          </button>
        </div>
      </div>
    </dialog>
  );
}
