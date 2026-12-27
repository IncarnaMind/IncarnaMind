import { Fragment, type KeyboardEvent, memo, useEffect, useRef, useState } from "react";
import type { Document, TranscriptSpeakers } from "../../../core/api";
import { clockTime } from "../../../shared/clock";
import { shownSpeaker, type TranscriptLine } from "../../../shared/speakers";
import { joinsUnspaced } from "../../../shared/transcriptTurns";
import { atTime } from "../../../shared/wordTimes";
import { PlusLineIcon } from "../components/icons";
import { SpeakerMenu } from "../components/meetings/SpeakerMenu";
import { useT } from "../i18n";
import type { SpeakersStep } from "../store";
import { useTranscriptPlayer } from "../transcriptPlayer";
import { TranscriptLineActions } from "./TranscriptLineActions";
import { type PartRow, type TurnRow, turnLinesOf } from "./transcriptTurnRows";

/** Within this of the view's foot, the line being played is brought up. */
const FOOT_PX = 70;

/**
 * The pointer rests this long on a line before Add to note moves to it: on the way to the button
 * it crosses the next line on the same row, which must not become the one added.
 */
const AIM_REST_MS = 80;

/**
 * A part's words, the one being played washed and the caret before the one it is at. While the
 * Meeting is in progress nothing acts on a word, and `plainText` makes the part one text run:
 * Chromium walks every layout object after each layout (for the title bar's drag regions), so
 * each word element made every arriving line of a long Transcript slower (#4351). What is anchored
 * in the text is put back when this changes: `lineAnchors.ts`.
 */
const PartWords = memo(function PartWords({
  row,
  meetingId,
  plainText,
  playable,
  caretAt,
}: {
  row: PartRow;
  meetingId: string | null;
  plainText: boolean;
  playable: boolean;
  caretAt: number | null;
}) {
  const t = useT();
  const text = useRef<HTMLSpanElement>(null);
  const playingAt = useTranscriptPlayer((state) => {
    const playback = state.playback;
    const { part, cue, pieces } = row;
    if (!playback || playback.meetingId !== meetingId) return null;
    if (playback.positionMs < part.startMs || playback.positionMs >= part.endMs) return null;
    const at = atTime(cue, playback.positionMs);
    return (pieces.findLast((piece) => piece.word && piece.at <= at) ?? pieces[0])?.at ?? null;
  });
  const reached = playingAt !== null;
  // The caret's word says what Enter does there; a line's other words, while its audio is kept,
  // that a click plays from them.
  const wordTitle = (at: number) =>
    caretAt === at
      ? t(playable ? "transcript.word.playOrSplit" : "transcript.word.split")
      : playable
        ? t("transcript.word.play")
        : undefined;
  useEffect(() => {
    const line = text.current?.closest<HTMLElement>("[data-line]");
    const scroller = line?.closest<HTMLElement>("[data-testid='viewer-transcript']");
    if (!reached || !line || !scroller) return;
    const shown = line.getBoundingClientRect();
    const view = scroller.getBoundingClientRect();
    if (shown.bottom > view.bottom - FOOT_PX || shown.top < view.top) {
      scroller.scrollTop += shown.top - view.top - view.height / 3;
    }
  }, [reached]);
  // A key for each form: putting a quote's marks in and out leaves nodes React still holds
  // detached, and it throws removing them one by one; it takes the whole span out instead (#4351).
  if (plainText) {
    return (
      <span key="text" ref={text}>
        {row.pieces.map((piece) => piece.text).join("")}
      </span>
    );
  }
  return (
    <span key="words" ref={text}>
      {row.pieces.map((piece) =>
        piece.word ? (
          <span
            key={piece.at}
            data-word=""
            data-at={piece.at}
            data-playable={playable || undefined}
            data-playing={playingAt === piece.at || undefined}
            data-caret={caretAt === piece.at || undefined}
            title={wordTitle(piece.at)}
            className="transcript-word"
          >
            {piece.text}
          </span>
        ) : (
          <Fragment key={piece.at}>{piece.text}</Fragment>
        ),
      )}
    </span>
  );
});

/** Words being said, not yet final: at the end of the turn they go on, greyed. */
export interface Saying {
  text: string;
}

/**
 * A turn of a Transcript, as a script shows it (#136, #138): its time and Speaker once (a menu on
 * a saved Meeting's), then its lines, each a sentence the User can focus, add to the note (#139),
 * play from a word and split at one. Its lines run on in paragraphs; a line the transcriber cut
 * inside a sentence reads on without a break.
 */
export const TranscriptTurn = memo(function TranscriptTurn({
  turn,
  meetingId,
  focused,
  hintId,
  nameable,
  lines,
  speakers,
  playable,
  caret,
  rest,
  saying,
  plainText,
  onFocus,
  onKeyDown,
  onWord,
  onAdd,
  onAddAction,
  focusLine,
}: {
  turn: TurnRow;
  meetingId: string | null;
  /** The line in the Tab order: the one the User is on, else the first. */
  focused: string | undefined;
  hintId: string;
  nameable: Document | null;
  lines: readonly TranscriptLine[];
  speakers: TranscriptSpeakers | null;
  /** Whether a click on the line's words plays it: its audio may be gone up to a point in the turn. */
  playable(row: PartRow): boolean;
  caret: { line: string; at: number } | null;
  rest: { step: SpeakersStep; done(): void } | null;
  saying: Saying | null;
  /** Whether its Meeting is in progress: the lines are one text run, not an element a word. */
  plainText: boolean;
  onFocus(row: PartRow): void;
  onKeyDown(event: KeyboardEvent<HTMLElement>, row: PartRow): void;
  onWord(row: PartRow, at: number): void;
  onAdd(row: PartRow): void;
  onAddAction?: (row: PartRow) => void;
  focusLine(id: string): void;
}) {
  const t = useT();
  const body = useRef<HTMLDivElement>(null);
  const rows = turn.paragraphs.flat();
  const first = rows[0] as PartRow;
  const [aim, setAim] = useState<{ id: string; top: number } | null>(null);
  const focusedRow = rows.find((row) => row.id === focused);
  const aimed = rows.find((row) => row.id === aim?.id) ?? focusedRow ?? first;
  const aimAt = (row: PartRow, element: HTMLElement) => {
    const top = body.current?.getBoundingClientRect().top ?? 0;
    setAim({ id: row.id, top: Math.max(0, element.getBoundingClientRect().top - top) });
  };
  const resting = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stopAiming = () => {
    if (resting.current) clearTimeout(resting.current);
    resting.current = null;
  };
  useEffect(
    () => () => {
      if (resting.current) clearTimeout(resting.current);
    },
    [],
  );
  const aimWhenResting = (row: PartRow, element: HTMLElement) => {
    stopAiming();
    if (aim?.id === row.id) return;
    if (!aim) aimAt(row, element);
    else resting.current = setTimeout(() => aimAt(row, element), AIM_REST_MS);
  };
  const turnLines = turnLinesOf(turn);
  return (
    <li
      data-testid="transcript-turn"
      data-turn={turn.id}
      onPointerLeave={() => {
        stopAiming();
        setAim(null);
      }}
      className="transcript-turn group"
    >
      <span data-quote-skip="" className="transcript-time">
        {clockTime(turn.startMs)}
      </span>
      <div ref={body} className="min-w-0">
        {turn.speaker !== null &&
          (nameable ? (
            <SpeakerMenu document={nameable} lines={lines} turn={turnLines} rest={rest} />
          ) : (
            <p data-testid="transcript-speaker" data-quote-skip="" className="transcript-speaker">
              {shownSpeaker(speakers, first.part.startMs, first.part.label, t)}
            </p>
          ))}
        {turn.paragraphs.map((paragraph, index) => (
          <p key={(paragraph[0] as PartRow).id} className="transcript-text">
            {paragraph.map((row, at) => {
              const before = at > 0 ? (paragraph[at - 1] as PartRow) : null;
              const caretAt = caret?.line === row.id ? caret.at : null;
              return (
                <Fragment key={row.id}>
                  {before && !joinsUnspaced(before.part.text, row.part.text) && " "}
                  {/* biome-ignore lint/a11y/noStaticElementInteractions: a line the keys move through, as the list's rows */}
                  <span
                    data-testid="transcript-line"
                    data-start={row.part.startMs}
                    data-end={row.part.endMs}
                    data-cue-start={row.cue.startMs}
                    data-cue-end={row.cue.endMs}
                    data-line={row.id}
                    tabIndex={meetingId ? (focused === row.id ? 0 : -1) : undefined}
                    aria-describedby={meetingId ? hintId : undefined}
                    data-aimed={aim?.id === row.id ? "" : undefined}
                    onFocus={(event) => {
                      stopAiming();
                      onFocus(row);
                      aimAt(row, event.currentTarget);
                    }}
                    onPointerMove={(event) => aimWhenResting(row, event.currentTarget)}
                    onKeyDown={meetingId ? (event) => onKeyDown(event, row) : undefined}
                    onClick={(event) => {
                      const word = (event.target as Element).closest<HTMLElement>("[data-word]");
                      if (!word || !meetingId || !window.getSelection()?.isCollapsed) return;
                      onWord(row, Number(word.dataset.at));
                    }}
                    className="transcript-sentence"
                  >
                    <PartWords
                      row={row}
                      meetingId={meetingId}
                      plainText={plainText}
                      playable={playable(row)}
                      caretAt={caretAt}
                    />
                  </span>
                </Fragment>
              );
            })}
            {saying && index === turn.paragraphs.length - 1 && (
              <span
                data-testid="transcript-partial"
                data-quote-skip=""
                aria-live="polite"
                className="transcript-sentence--partial"
              >
                {joinsUnspaced((paragraph.at(-1) as PartRow).part.text, saying.text) ? "" : " "}
                {saying.text}
                <span key={saying.text} aria-hidden="true" className="transcript-ellipsis" />
              </span>
            )}
          </p>
        ))}
      </div>
      {onAddAction ? (
        <TranscriptLineActions
          row={aimed}
          focusedRow={focusedRow}
          top={aim?.top ?? 0}
          onPointerEnter={stopAiming}
          onAddToNote={onAdd}
          onAddAction={onAddAction}
          focusLine={focusLine}
        />
      ) : meetingId ? (
        <button
          type="button"
          tabIndex={-1}
          data-testid="transcript-add"
          data-quote-skip=""
          aria-label={t("transcript.addToNote.line", {
            time: clockTime(aimed.part.startMs),
            text: aimed.part.text,
          })}
          title={t(
            caret?.line === aimed.id ? "transcript.addToNote" : "transcript.addToNote.withKey",
          )}
          onPointerEnter={stopAiming}
          onClick={() => onAdd(aimed)}
          style={{ marginTop: aim?.top ?? 0 }}
          className="transcript-add"
        >
          <PlusLineIcon />
          <span className="transcript-add-word">{t("transcript.addToNote")}</span>
        </button>
      ) : null}
    </li>
  );
});
