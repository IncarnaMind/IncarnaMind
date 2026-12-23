import { clockTime } from "../../../shared/clock";
import { MicOffLineIcon } from "../components/icons";
import { MetaLine } from "../components/MetaLine";
import { LineAction } from "../components/ProblemLine";
import { useT } from "../i18n";

/** Where a live Transcript says the microphone has been paused since, with the way to resume it. */
export function MicrophonePausedRow({ fromMs, onResume }: { fromMs: number; onResume(): void }) {
  const t = useT();
  return (
    <li data-testid="transcript-mic-paused" data-quote-skip="" className="transcript-gap">
      <span className="transcript-time">{clockTime(fromMs)}</span>
      <MetaLine
        as="div"
        parts={[
          <span key="since">
            <MicOffLineIcon className="mr-1.5 inline align-[-2px]" />
            {t("meetings.mic.pausedSince", { time: clockTime(fromMs) })}
          </span>,
          <LineAction
            key="resume"
            action={{
              label: t("meetings.mic.resumeLine"),
              testId: "transcript-mic-resume",
              onClick: onResume,
            }}
          />,
        ]}
      />
    </li>
  );
}
