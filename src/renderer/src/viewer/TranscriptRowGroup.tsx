import { type KeyboardEvent, memo } from "react";
import type { Document, Meeting, TranscriptSpeakers } from "../../../core/api";
import { clockTime } from "../../../shared/clock";
import { speakerName, type TranscriptLine } from "../../../shared/speakers";
import { MicOffLineIcon } from "../components/icons";
import { useT } from "../i18n";
import { durationLabel } from "../meetingTime";
import type { SpeakersStep } from "../store";
import { MicrophonePausedRow } from "./MicrophonePausedRow";
import { type Saying, TranscriptTurn } from "./TranscriptTurn";
import { GAP_REASONS } from "./transcriptDom";
import { type PartRow, type TranscriptRow, type TurnRow, turnHasLine } from "./transcriptTurnRows";

type PartialSpeech = NonNullable<Meeting["transcript"]>["partials"][number];

const EMPTY_PARTIALS: readonly PartialSpeech[] = [];

/**
 * A fixed-size slice of Transcript rows (#4351) with CSS `content-visibility: auto` so Chromium
 * skips layout and post-layout walks for off-screen turns without creating one DisplayLock per turn.
 */
export const TranscriptRowGroup = memo(function TranscriptRowGroup({
  rows,
  meetingId,
  focused,
  hintId,
  nameable,
  lines,
  speakers,
  playable,
  caret,
  rest,
  lastTurn,
  goesOn,
  ownTurns = EMPTY_PARTIALS,
  plainText,
  onFocus,
  onKeyDown,
  onWord,
  onAdd,
  onAddAction,
  focusLine,
  onResumeMicrophone,
}: {
  rows: readonly TranscriptRow[];
  meetingId: string | null;
  focused: string | undefined;
  hintId: string;
  nameable: Document | null;
  lines: readonly TranscriptLine[];
  speakers: TranscriptSpeakers | null;
  playable(row: PartRow): boolean;
  caret: { line: string; at: number } | null;
  rest: { line: string; step: SpeakersStep; done(): void } | null;
  lastTurn: TurnRow | undefined;
  goesOn: Saying | null;
  ownTurns?: readonly PartialSpeech[];
  plainText: boolean;
  onFocus(row: PartRow): void;
  onKeyDown(event: KeyboardEvent<HTMLElement>, row: PartRow): void;
  onWord(row: PartRow, at: number): void;
  onAdd(row: PartRow): void;
  onAddAction?: (row: PartRow) => void;
  focusLine(id: string): void;
  onResumeMicrophone(): void;
}) {
  const t = useT();
  return (
    <ol data-turn-group="" className="transcript-row-group">
      {rows.map((row) =>
        row.kind === "turn" ? (
          <TranscriptTurn
            key={`t${row.turn.id}`}
            turn={row.turn}
            meetingId={meetingId}
            focused={focused && turnHasLine(row.turn, focused) ? focused : undefined}
            hintId={hintId}
            nameable={nameable}
            lines={lines}
            speakers={speakers}
            playable={playable}
            caret={caret && turnHasLine(row.turn, caret.line) ? caret : null}
            rest={rest?.line === row.turn.id ? rest : null}
            saying={row.turn === lastTurn && goesOn ? goesOn : null}
            plainText={plainText}
            onFocus={onFocus}
            onKeyDown={onKeyDown}
            onWord={onWord}
            onAdd={onAdd}
            onAddAction={onAddAction}
            focusLine={focusLine}
          />
        ) : row.kind === "microphone" ? (
          <MicrophonePausedRow
            key="microphone-paused"
            fromMs={row.fromMs}
            onResume={onResumeMicrophone}
          />
        ) : (
          <li
            key={`g${row.gap.fromMs}-${row.gap.toMs}`}
            data-testid="transcript-gap"
            data-reason={row.gap.reason}
            data-quote-skip=""
            className="transcript-gap"
          >
            <span className="transcript-time">{clockTime(row.gap.fromMs)}</span>
            <span>
              {row.gap.reason === "muted" ? (
                <>
                  <MicOffLineIcon className="mr-1.5 inline align-[-2px]" />
                  {t("meetings.mic.pausedSpan", {
                    from: clockTime(row.gap.fromMs),
                    to: clockTime(row.gap.toMs),
                  })}
                </>
              ) : row.gap.toMs > row.gap.fromMs ? (
                t("transcript.gap", {
                  duration: durationLabel(row.gap.toMs - row.gap.fromMs, t),
                  reason: t(GAP_REASONS[row.gap.reason]),
                })
              ) : (
                t(GAP_REASONS[row.gap.reason])
              )}
            </span>
          </li>
        ),
      )}
      {ownTurns.map((partial, index) => (
        <li
          key={`p${partial.startMs}:${partial.speaker ?? ""}`}
          data-testid="transcript-partial"
          data-quote-skip=""
          aria-live="polite"
          className={
            index < ownTurns.length - 1
              ? "transcript-turn transcript-turn--partial transcript-turn--partial-above"
              : "transcript-turn transcript-turn--partial"
          }
        >
          <span className="transcript-time">{clockTime(partial.startMs)}</span>
          <div className="min-w-0">
            {partial.speaker && (
              <p data-testid="transcript-speaker" className="transcript-speaker">
                {speakerName(partial.speaker, t)}
              </p>
            )}
            <p className="transcript-text">
              {partial.text}
              {/* Fresh trailing marker per update so Chromium does not count the moving ::after ellipsis as a layout shift (#5269). */}
              <span key={partial.text} aria-hidden="true" className="transcript-ellipsis" />
            </p>
          </div>
        </li>
      ))}
    </ol>
  );
});
