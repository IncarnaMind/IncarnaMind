import { useEffect, useState } from "react";
import type { Meeting } from "../../../core/api";
import { core } from "../core";
import { errorMessage } from "../errors";
import { useT } from "../i18n";
import { useMeetingOffers } from "../meetingOffers";
import { useMeetings } from "../meetings";
import { ProblemLine } from "./ProblemLine";

/**
 * The call this Meeting was taken from ended (#208): "Did your meeting end? Stopping in 30
 * seconds", counting down, with Stop now and Keep recording. Left alone, the core stops it.
 */
export function CallEndingLine({ meeting }: { meeting: Meeting }) {
  const t = useT();
  const ending = useMeetingOffers((state) =>
    state.offers.ending?.meetingId === meeting.id ? state.offers.ending : null,
  );
  const stopsAt = ending ? Date.parse(ending.stopsAt) : null;
  const key = `${meeting.id}:${stopsAt ?? ""}`;
  const [now, setNow] = useState(() => Date.now());
  const [failed, setFailed] = useState<{ key: string; error: unknown } | null>(null);
  useEffect(() => {
    if (stopsAt === null) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [stopsAt]);
  if (stopsAt === null) return null;
  const problem = failed?.key === key ? failed.error : null;
  const seconds = Math.max(0, Math.ceil((stopsAt - now) / 1000));
  return (
    <>
      <ProblemLine
        testId="meeting-line-call-ended"
        role="status"
        className="meeting-line"
        action={{
          label: t("offers.end.stopNow"),
          testId: "meeting-line-stop-now",
          onClick: () => void useMeetings.getState().stop(meeting.id),
        }}
        also={{
          label: t("offers.end.keep"),
          testId: "meeting-line-keep-recording",
          onClick: () => {
            setFailed(null);
            void core
              .keepRecordingAfterCall(meeting.id)
              .catch((error: unknown) => setFailed({ key, error }));
          },
        }}
      >
        {t("offers.end.line", { seconds })}
      </ProblemLine>
      {problem !== null && (
        <ProblemLine testId="meeting-line-keep-problem" className="meeting-line">
          {errorMessage(problem, t)}
        </ProblemLine>
      )}
    </>
  );
}
