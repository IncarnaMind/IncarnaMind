import type { KeyboardEvent, ReactNode } from "react";
import {
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { Document, Meeting } from "../../../core/api";
import { type Transcript, transcriptUnits } from "../../../core/documents/formats/vtt";
import { clockTime } from "../../../shared/clock";
import type { MessageKey } from "../../../shared/i18n";
import { partsOf, speakerName, type TranscriptLine, withLineSplit } from "../../../shared/speakers";
import { TURN_PAUSE_MS } from "../../../shared/transcriptTurns";
import { timeAt } from "../../../shared/wordTimes";
import { transcriptHandle, useHandle, useViewerHandle } from "../commands/handles";
import { MicOffLineIcon, SearchLineIcon } from "../components/icons";
import { MetaLine } from "../components/MetaLine";
import { LineAction, ProblemLine } from "../components/ProblemLine";
import { Popover } from "../editor/Popover";
import { useDismissOnEscape } from "../escapeDismiss";
import { useLanguage, useT } from "../i18n";
import { openSpeakerReview } from "../meetingSpeakerReview";
import { isLive, useMeetings } from "../meetings";
import { durationLabel } from "../meetingTime";
import { type SpeakersStep, useAppStore, type ViewerTarget } from "../store";
import { addTranscriptAction } from "../transcriptActions";
import { addLineToNote } from "../transcriptNotes";
import { useTranscriptPlayer } from "../transcriptPlayer";
import { useCitedArea } from "./citedArea";
import { citedPlaceGone, citedPlaceGoneLine } from "./citedPlace";
import { markQuote, textNodes, unmarkQuote } from "./domQuote";
import { FileStates } from "./FileStates";
import { useLineAnchor, useLineAnchors } from "./lineAnchors";
import { PdfFindBar } from "./PdfFindBar";
import { CitationMark, marginRoom, markTopFor, quoteMarkOf, quoteTone } from "./quoteMark";
import { CURRENT_QUOTE, markEachQuote, QuoteStepsLine, useQuoteSteps } from "./quoteSteps";
import { TranscriptHeadLine } from "./TranscriptHeadLine";
import { TranscriptPlayerBar } from "./TranscriptPlayerBar";
import { TranscriptSpeakerReview } from "./TranscriptSpeakerReview";
import { TranscriptTurn } from "./TranscriptTurn";
import { markTranscriptExcerpt, useTranscriptActionSelection } from "./transcriptActionSelection";
import {
  EMPTY_LINES,
  GAP_REASONS,
  lineBeside,
  NO_LINES,
  NOT_SAID,
  quoteLinesAt,
  type SheetTranscriptActions,
  speakerButtonOf,
  useMicPausedVisible,
  useSheetTranscriptActions,
  useTranscriptFile,
  wordBeside,
} from "./transcriptDom";
import { useTranscriptFind } from "./transcriptFind";
import {
  fileLineOf,
  lineId,
  type PartRow,
  turnHasLine,
  useTranscriptRows,
} from "./transcriptTurnRows";
import { ViewerFrameContext, ViewerHeader } from "./ViewerHeader";
import { ViewerMessage } from "./ViewerMessage";

/** Within this of the bottom, the view follows new lines as they come. */
const FOLLOW_PX = 48;

/**
 * A Transcript (#136): its lines, each with its time, and its speaker once
 * speakers are told apart (#140). While its Meeting records, lines arrive a
 * few seconds behind, the speech being transcribed shows greyed at the end,
 * each side's at once, and the view follows them unless the User has scrolled
 * up. Opened at a Citation, the quote is washed in the line it was said in.
 */
export function TranscriptView({ document, target }: { document: Document; target: ViewerTarget }) {
  const meeting = useMeetings((state) =>
    state.meetings.find((each) => each.transcript?.documentId === document.id),
  );
  const { loaded, reload } = useTranscriptFile(
    document.id,
    `${document.contentHash}:${meeting?.transcript?.lines ?? 0}:${meeting?.transcript?.state ?? ""}:${meeting?.microphonePausedAtMs ?? ""}`,
  );
  return (
    <FileStates
      document={document}
      loaded={loaded}
      quote={target.quote}
      reload={reload}
      ready={(transcript) => (
        <TranscriptContent
          document={document}
          transcript={transcript}
          target={target}
          meetingId={meeting?.id ?? null}
        />
      )}
    />
  );
}

/**
 * A Meeting's Transcript in its Note's page (#138): its words from the first one said, before
 * the Transcript's Document is made with its first finished line, then its lines as they come.
 * `aside`: the page's own control at the header's end ("Open beside"). `bare`: drawn inside
 * something that names it, says its line and draws Review speakers… itself (the call's sheet,
 * #3762): no header, no head line, no opener of its own. `onAdded`: what Add to note says, for
 * that something to show where the header would have. `onReview`: this view's own Review
 * speakers…, while it can open the review here, else null.
 */
export type { SheetTranscriptActions };

export function MeetingTranscriptView({
  meeting,
  document,
  target,
  aside,
  bare = false,
  onAdded,
  onReview,
  onSheetActions,
  onMicPausedVisible,
}: {
  meeting: Meeting;
  document: Document | undefined;
  target: ViewerTarget;
  aside?: ReactNode;
  bare?: boolean;
  onAdded?: (said: MessageKey | null) => void;
  onReview?: (review: SpeakerReviewOpener | null) => void;
  onSheetActions?: (actions: SheetTranscriptActions | null) => void;
  onMicPausedVisible?: (visible: boolean) => void;
}) {
  const t = useT();
  const documentId = meeting.transcript?.documentId ?? null;
  const { loaded, reload } = useTranscriptFile(
    document ? document.id : null,
    `${document?.contentHash ?? ""}:${meeting.transcript?.lines ?? 0}:${meeting.transcript?.state ?? ""}:${meeting.microphonePausedAtMs ?? ""}`,
  );
  const content = (transcript: Transcript) => (
    <TranscriptContent
      document={document ?? null}
      transcript={transcript}
      target={target}
      meetingId={meeting.id}
      aside={aside}
      bare={bare}
      onAdded={onAdded}
      onReview={onReview}
      onSheetActions={onSheetActions}
      onMicPausedVisible={onMicPausedVisible}
    />
  );
  // While the call records, the words being said stay in view as its first line is filed.
  if (!document && documentId && !isLive(meeting)) {
    return (
      <>
        {!bare && <ViewerHeader />}
        <ViewerMessage>{t("viewer.loading")}</ViewerMessage>
      </>
    );
  }
  if (!document || loaded.kind === "ready") {
    return content(loaded.kind === "ready" ? loaded.value : NO_LINES);
  }
  return (
    <FileStates
      document={document}
      loaded={loaded}
      quote={target.quote}
      reload={reload}
      ready={content}
    />
  );
}

/** How long "Added to the note" shows in the header. */
const ADDED_SHOWN_MS = 3000;

/** A Transcript view's own Review speakers…: it opens the review in that view. */
export interface SpeakerReviewOpener {
  open(): void;
}

function TranscriptContent({
  document,
  transcript,
  target,
  meetingId,
  aside,
  bare = false,
  onAdded,
  onReview,
  onSheetActions,
  onMicPausedVisible,
}: {
  document: Document | null;
  transcript: Transcript;
  target: ViewerTarget;
  meetingId: string | null;
  aside?: ReactNode;
  bare?: boolean;
  onAdded?: (said: MessageKey | null) => void;
  onReview?: (review: SpeakerReviewOpener | null) => void;
  onSheetActions?: (actions: SheetTranscriptActions | null) => void;
  onMicPausedVisible?: (visible: boolean) => void;
}) {
  const t = useT();
  const language = useLanguage();
  const meeting = useMeetings((state) => state.meetings.find((each) => each.id === meetingId));
  const live = meeting?.status === "recording";
  const inProgress = isLive(meeting);
  const state = meeting?.transcript?.state;
  const partials = (live && state === "live" && meeting?.transcript?.partials) || NOT_SAID;
  const scroller = useRef<HTMLDivElement>(null);
  const column = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLOListElement>(null);
  const anchors = useLineAnchors(list, inProgress ? "text" : "words");
  const following = useRef(true);
  const [atEnd, setAtEnd] = useState(true);
  const [highlighted, setHighlighted] = useState(0);
  const [markTop, setMarkTop] = useState<number | null>(null);
  const [markRoom, setMarkRoom] = useState(0);
  const mark = quoteMarkOf(target.citation);
  const hintId = useId();
  const owner = useId();
  // The line the User is on, by its id: the one Enter, the button and ⌘K add.
  const [active, setActive] = useState<string | null>(null);
  const activeId = useRef<string | null>(null);
  // The word a click or Left and Right put the caret before (#138): Enter splits the line there.
  const [caret, setCaret] = useState<{ line: string; at: number } | null>(null);
  const caretRef = useRef(caret);
  caretRef.current = caret;
  // Recording again, the words the caret sat before are text: nothing is left to split at.
  useEffect(() => {
    if (inProgress) setCaret(null);
  }, [inProgress]);
  const [rest, setRest] = useState<{ line: string; step: SpeakersStep; done(): void } | null>(null);
  const [added, setAdded] = useState<MessageKey | null>(null);
  const frame = useContext(ViewerFrameContext);

  const microphonePausedAtMs = meeting?.microphonePausedAtMs ?? null;
  const resumeMicrophone = () => {
    if (meetingId) void useMeetings.getState().setMicrophonePaused(meetingId, false);
  };
  const speakers = document?.speakers ?? null;
  const { parts, turns, rows } = useTranscriptRows(
    transcript,
    speakers,
    language,
    microphonePausedAtMs,
    rest?.line ?? null,
  );
  const partsRef = useRef(parts);
  partsRef.current = parts;
  // Words being said join the last turn when it is their Speaker's and goes on: else they show
  // as a turn of their own after it.
  const lastTurn = rows.at(-1)?.kind === "turn" ? turns.at(-1) : undefined;
  const lastEnd = lastTurn?.paragraphs.at(-1)?.at(-1)?.part.endMs ?? 0;
  const goesOn = partials.find(
    (partial) =>
      lastTurn !== undefined &&
      partial.speaker === lastTurn.speaker &&
      partial.startMs - lastEnd < TURN_PAUSE_MS,
  );
  const ownTurns = partials.filter((partial) => partial !== goesOn);
  const units = useMemo(() => transcriptUnits(transcript), [transcript]);
  const documents = useAppStore((state) =>
    state.status.kind === "ready" ? state.documents : null,
  );
  const placeGoneLine =
    !live && citedPlaceGone(target, units.length) ? citedPlaceGoneLine(target, t, documents) : null;
  const lines = useMemo<TranscriptLine[]>(
    () =>
      parts.flatMap(({ cue, part }) =>
        cue.speaker === null ? [] : [{ startMs: part.startMs, label: part.label }],
      ),
    [parts],
  );
  const canAddAction =
    meeting?.kind === "meeting" &&
    meeting.status === "stopped" &&
    state === "saved" &&
    document?.kind === "transcript" &&
    meeting.transcript?.documentId === document.id;
  // Who speaks is said on a Meeting's saved Transcript, once the speaker pass has settled (#138).
  const [selected, clearSelected] = useTranscriptActionSelection(list, canAddAction);
  const selectedRow =
    selected &&
    parts.find((row) => row.id === selected.lineId && row.part.text === selected.lineText);
  const nameable = canAddAction && !meeting?.transcript?.separating ? document : null;
  const reviewTrigger = useRef<HTMLButtonElement>(null);
  const reviewable = nameable !== null && meetingId !== null && transcript.cues.length > 0;
  // A saved Transcript plays while its audio is kept; never while it records (#138).
  const playable =
    meeting?.status === "stopped" && state === "saved" && meeting.audio.kept && document !== null;
  // Deleted, then recorded on after Resume: only what was said since has audio.
  const keptFromMs = meeting?.audio.keptFromMs;
  const heard = useCallback(
    (row: PartRow) => keptFromMs === undefined || row.part.endMs > keptFromMs,
    [keptFromMs],
  );
  const playableRow = useCallback((row: PartRow) => playable && heard(row), [playable, heard]);
  // With no lines the view's own sentence says so: a count and a head line would say it twice (#1031).
  const hasLines = transcript.cues.length > 0;
  // What puts a problem and Try again in the recording bar: until then no line comes as people
  // speak (#1031).
  const waitsForRetry = meeting?.status !== "stopped" && meeting?.transcript?.problem != null;
  const playerOpen = useTranscriptPlayer((player) => player.playback?.owner === owner);
  useEffect(() => {
    const player = useTranscriptPlayer.getState();
    if (!playable && player.playback?.owner === owner) player.stop();
  }, [playable, owner]);
  useEffect(
    () => () => {
      const player = useTranscriptPlayer.getState();
      if (player.playback?.owner === owner) player.stop();
    },
    [owner],
  );

  /** The lines of the cited Units, by the time they start. */
  const citedLines = useCallback(() => {
    const cited = units.filter(
      (unit) =>
        target.pageFrom !== undefined &&
        unit.page >= target.pageFrom &&
        unit.page <= (target.pageTo ?? target.pageFrom),
    );
    const from = cited[0]?.label?.from;
    const to = cited.at(-1)?.label?.to;
    return [...(list.current?.querySelectorAll<HTMLElement>("[data-start]") ?? [])].filter(
      (line) => {
        const start = Number(line.dataset.start);
        return from !== undefined && to !== undefined && start >= from && start <= to;
      },
    );
  }, [units, target.pageFrom, target.pageTo]);
  // A cited page drawn to save it (#133): the cited lines.
  const citedArea = useCallback(() => {
    const lines = citedLines();
    return lines.length > 0 ? lines : null;
  }, [citedLines]);
  useCitedArea(units.length > 0, citedArea);

  // A part's own words, cited at its file's line, whose quote shows it as the part (#138).
  const addLine = useCallback(
    async ({ cue, part }: PartRow) => {
      if (!meetingId || !document) return;
      const unit = units.find(
        ({ label }) =>
          label?.from !== undefined &&
          label.to !== undefined &&
          cue.startMs >= label.from &&
          cue.startMs <= label.to,
      );
      const result = await addLineToNote({
        document,
        meetingId,
        cue: { ...cue, text: part.text },
        page: unit?.page ?? null,
      });
      setAdded(
        result === "failed"
          ? null
          : result === "added"
            ? "transcript.addToNote.added"
            : "transcript.addToNote.already",
      );
    },
    [document, meetingId, units],
  );
  const addAction = useCallback(
    async ({ id, part: { startMs, endMs, text } }: PartRow) => {
      if (!canAddAction || !meetingId || !document) return;
      const result = await addTranscriptAction(
        meetingId,
        document.id,
        { startMs, endMs, text },
        id === selected?.lineId && text === selected.lineText ? selected.excerpt : undefined,
      );
      setAdded(result === "already" ? "transcript.action.already" : null);
    },
    [canAddAction, document, meetingId, selected],
  );
  useEffect(() => {
    if (added === null) return;
    const timer = setTimeout(() => setAdded(null), ADDED_SHOWN_MS);
    return () => clearTimeout(timer);
  }, [added]);
  useDismissOnEscape(added !== null, () => setAdded(null));
  useEffect(() => {
    onAdded?.(added);
    return () => onAdded?.(null);
  }, [added, onAdded]);

  const durationMs = meeting?.recordedMs ?? 0;
  const playFrom = useCallback(
    (ms: number) => {
      if (!playable || !meetingId) return;
      void useTranscriptPlayer
        .getState()
        .play(meetingId, Math.max(ms, keptFromMs ?? 0), durationMs, owner);
    },
    [playable, meetingId, durationMs, owner, keptFromMs],
  );
  const focusLine = useCallback((id: string) => {
    list.current?.querySelector<HTMLElement>(`[data-line="${CSS.escape(id)}"]`)?.focus();
  }, []);
  /** Splits there unless it is the part's first word: who speaks the rest is asked at once. */
  const splitAt = useCallback(
    async (row: PartRow, at: number) => {
      const first = row.pieces.find((piece) => piece.word);
      if (!nameable || row.cue.speaker === null || !first || at <= first.at) return;
      const line = fileLineOf(row.cue);
      const next = withLineSplit(nameable.speakers, line, at, timeAt(row.cue, at), lines);
      const made = partsOf(next, line).find((part) => part.at === at);
      if (!made) return;
      setCaret(null);
      const step = await useAppStore.getState().setTranscriptSpeakers(
        nameable.id,
        next,
        (t) => t("transcript.split.done"),
        (t) => t("undo.name.splitLine"),
      );
      if (!step) return;
      const id = lineId(made.startMs, made.endMs, row.cue.speaker);
      setRest({
        line: id,
        step,
        done: () => {
          setRest(null);
          focusLine(id);
        },
      });
    },
    [nameable, focusLine, lines],
  );

  const activeRow = useCallback(
    () => partsRef.current.find((row) => row.id === activeId.current) ?? null,
    [],
  );
  const lend = useMemo(
    () => ({
      hasLine: () => meetingId !== null && activeRow() !== null,
      addLine: async () => {
        const row = activeRow();
        if (row) await addLine(row);
      },
      canChangeSpeaker: () => nameable !== null && activeRow()?.cue.speaker != null,
      changeSpeaker: () => {
        const row = activeRow();
        if (!row) return;
        speakerButtonOf(
          list.current?.querySelector(`[data-line="${CSS.escape(row.id)}"]`),
        )?.click();
      },
      canPlay: (): true | MessageKey => {
        if (!playable)
          return meeting?.status === "stopped" && !meeting.audio.kept
            ? "meetings.command.noAudio"
            : "meetings.command.playAfterStop";
        const row = activeRow();
        return row && !heard(row) ? "meetings.command.lineAudioDeleted" : true;
      },
      play: () => {
        const row = activeRow();
        if (!row || !heard(row)) return;
        const at = caretRef.current?.line === row.id ? caretRef.current.at : null;
        playFrom(at === null ? row.part.startMs : timeAt(row.cue, at));
      },
      playing: () => {
        const playback = useTranscriptPlayer.getState().playback;
        return playback?.owner === owner ? playback.playing : null;
      },
      togglePlayback: () => useTranscriptPlayer.getState().toggle(),
      canSplit: (): true | MessageKey => {
        const row = activeRow();
        if (!nameable) return "meetings.command.noSpeaker";
        const at = row && caretRef.current?.line === row.id ? caretRef.current.at : null;
        const first = row?.pieces.find((piece) => piece.word);
        return row && at !== null && first && at > first.at ? true : "meetings.command.noWord";
      },
      canReviewSpeakers: () => reviewable,
      reviewSpeakers: () => {
        if (!nameable || !reviewable || !meetingId) return;
        reviewTrigger.current?.focus();
        openSpeakerReview(meetingId, nameable.id, owner);
      },
      split: async () => {
        const row = activeRow();
        if (row && caretRef.current?.line === row.id) await splitAt(row, caretRef.current.at);
      },
    }),
    [
      activeRow,
      addLine,
      heard,
      meeting,
      meetingId,
      nameable,
      owner,
      playFrom,
      playable,
      reviewable,
      splitAt,
    ],
  );
  useHandle(transcriptHandle, lend);
  // The commands' handle is whichever view lent it last, another view of the same Transcript
  // perhaps: what draws this view's opener gets this view's own.
  const { reviewSpeakers } = lend;
  useEffect(() => {
    if (!onReview) return;
    onReview(reviewable ? { open: reviewSpeakers } : null);
    return () => onReview(null);
  }, [onReview, reviewable, reviewSpeakers]);
  useViewerHandle(
    "transcriptActions",
    useMemo(
      () =>
        canAddAction
          ? {
              hasLine: () => !!selectedRow || activeRow() !== null,
              add: async () => {
                const row = selectedRow ?? activeRow();
                if (row) await addAction(row);
              },
            }
          : null,
      [activeRow, addAction, canAddAction, selectedRow],
    ),
    frame?.tabId,
  );
  const firstId = parts[0]?.id;

  // A focused line that a regrouping of turns moves to another turn is drawn anew: the focus follows it.
  const focusedLine = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const id = activeId.current;
    const gone = focusedLine.current && !focusedLine.current.isConnected;
    if (!id || !gone || globalThis.document.activeElement !== globalThis.document.body) return;
    focusedLine.current =
      list.current?.querySelector<HTMLElement>(`[data-line="${CSS.escape(id)}"]`) ?? null;
    focusedLine.current?.focus({ preventScroll: true });
  });

  const addLineRef = useRef(addLine);
  addLineRef.current = addLine;
  const addActionRef = useRef(addAction);
  addActionRef.current = addAction;
  const onAddRow = useCallback((row: PartRow) => {
    void addLineRef.current(row);
  }, []);
  const onAddActionRow = useCallback((row: PartRow) => {
    void addActionRef.current(row);
  }, []);
  const pauseFollowing = useCallback(() => {
    following.current = false;
    setAtEnd(false);
  }, []);
  const find = useTranscriptFind({
    owner,
    container: scroller,
    list,
    parts,
    anchors,
    tabId: frame?.tabId,
    onNavigate: pauseFollowing,
  });
  const onCopied = useCallback(() => setAdded("meetings.foot.copied"), []);
  useSheetTranscriptActions({
    cues: transcript.cues,
    speakers,
    t,
    openFind: find.openFind,
    onCopied,
    onSheetActions,
  });
  useMicPausedVisible(scroller, list, microphonePausedAtMs !== null, onMicPausedVisible);
  const splitAtRef = useRef(splitAt);
  splitAtRef.current = splitAt;
  const onFocusRow = useCallback((row: PartRow) => {
    setActive(row.id);
    activeId.current = row.id;
    focusedLine.current =
      list.current?.querySelector<HTMLElement>(`[data-line="${CSS.escape(row.id)}"]`) ?? null;
    if (caretRef.current && caretRef.current.line !== row.id) setCaret(null);
  }, []);

  const onWord = useCallback(
    (row: PartRow, at: number) => {
      if (nameable) setCaret({ line: row.id, at });
      if (!playable || !heard(row)) return;
      playFrom(timeAt(row.cue, at));
    },
    [heard, nameable, playFrom, playable],
  );

  const onLineKey = useCallback(
    (event: KeyboardEvent<HTMLElement>, row: PartRow) => {
      if (event.target !== event.currentTarget || event.nativeEvent.isComposing) return;
      if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
      const at = caretRef.current?.line === row.id ? caretRef.current.at : null;
      const player = useTranscriptPlayer.getState();
      const playing = player.playback?.owner === owner;
      if (event.key === " " && playing) {
        event.preventDefault();
        void player.toggle();
      } else if (event.key === "Escape" && (playing || at !== null)) {
        event.preventDefault();
        if (playing) player.stop();
        else setCaret(null);
      } else if ((event.key === "ArrowRight" || event.key === "ArrowLeft") && nameable) {
        const direction = event.key === "ArrowRight" ? 1 : -1;
        const word = list.current && wordBeside(list.current, event.currentTarget, at, direction);
        const line = word?.closest<HTMLElement>("[data-line]");
        if (!word || !line?.dataset.line) return;
        event.preventDefault();
        // Focus first: a line focused drops a caret in another, and this one goes there after.
        if (line !== event.currentTarget) line.focus();
        setCaret({ line: line.dataset.line, at: Number(word.dataset.at) });
        word.scrollIntoView({ block: "nearest" });
      } else if (event.key === "Enter") {
        event.preventDefault();
        if (at !== null) void splitAtRef.current(row, at);
        else void addLineRef.current(row);
      } else if (event.key === "F2" && nameable) {
        const button = speakerButtonOf(event.currentTarget);
        if (!button) return;
        event.preventDefault();
        button.click();
      } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        const next =
          list.current &&
          lineBeside(
            list.current,
            event.currentTarget,
            event.key === "ArrowDown" ? "next" : "previous",
          );
        if (!next) return;
        event.preventDefault();
        next.focus();
        next.scrollIntoView({ block: "nearest" });
      }
    },
    [nameable, owner],
  );

  // Opened at a Citation: the quote washed in the cited lines; the view goes there,
  // once for each open request: lines arriving afterwards don't pull the view back.
  const shownRequest = useRef<string | null>(null);
  const markCited = useCallback(
    (body: HTMLElement) => {
      const cue = target.transcriptCue;
      const quote = target.quote;
      if (!quote) return null;
      unmarkQuote(body);
      const cueLines = cue ? quoteLinesAt(body, cue, quote) : null;
      const lines = cueLines ?? citedLines();
      let range: Range | undefined;
      const first = lines[0];
      const last = lines.at(-1);
      if (first && last) {
        range = body.ownerDocument.createRange();
        range.setStartBefore(first);
        range.setEndAfter(last);
      }
      const marks = markEachQuote({ quote, quotes: target.quotes }, (each) =>
        cueLines && cue?.excerpt && each === quote
          ? markTranscriptExcerpt(cueLines, partsRef.current, cue, cue.excerpt, each)
          : cueLines
            ? markQuote(
                cueLines.flatMap((line) => textNodes(line)),
                each,
              )
            : target.pageFrom === undefined
              ? markQuote(textNodes(body), each)
              : ((range && markQuote(textNodes(body, range), each)) ?? null),
      );
      return { marks, anchor: marks?.[0] ?? (cue?.excerpt ? null : first) };
    },
    [citedLines, target.quote, target.quotes, target.pageFrom, target.transcriptCue],
  );
  useLayoutEffect(() => {
    const body = list.current;
    const container = scroller.current;
    const request = JSON.stringify([
      target.request,
      target.quote,
      target.quotes,
      target.pageFrom,
      target.pageTo,
      target.transcriptCue,
    ]);
    if (!body || !container || !target.quote || shownRequest.current === request) return;
    if (units.length === 0) return;
    shownRequest.current = request;
    const placed = markCited(body);
    setHighlighted((count) => (placed?.marks?.length ? count + 1 : 0));
    if (placed?.anchor) {
      following.current = false;
      const top =
        placed.anchor.getBoundingClientRect().top -
        container.getBoundingClientRect().top +
        container.scrollTop;
      container.scrollTop = Math.max(0, top - container.clientHeight / 3);
    }
  }, [
    units,
    markCited,
    target.request,
    target.quote,
    target.quotes,
    target.pageFrom,
    target.pageTo,
    target.transcriptCue,
  ]);
  useLineAnchor(anchors, "marks", () => {
    const body = list.current;
    if (!body || shownRequest.current === null) return;
    const placed = markCited(body);
    setHighlighted((count) => (placed?.marks?.length ? count + 1 : 0));
  });

  const { step, stepper } = useQuoteSteps({ target, root: list, drawn: highlighted });

  // New lines while live: followed, unless the User has scrolled up to read.
  // biome-ignore lint/correctness/useExhaustiveDependencies: placed again for each line
  useLayoutEffect(() => {
    const container = scroller.current;
    if (container && following.current) container.scrollTop = container.scrollHeight;
  }, [parts.length, partials]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: placed again beside the quote each step goes to
  useLayoutEffect(() => {
    const element = column.current;
    if (!element || !mark || highlighted === 0) {
      setMarkTop(null);
      return;
    }
    const place = () => {
      const first = element.querySelector(CURRENT_QUOTE);
      setMarkTop(first ? markTopFor(first, element) : null);
      setMarkRoom(marginRoom(element));
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(element);
    return () => observer.disconnect();
  }, [mark, highlighted, step]);

  const onScroll = () => {
    const container = scroller.current;
    if (!container) return;
    const end = container.scrollHeight - container.scrollTop - container.clientHeight <= FOLLOW_PX;
    following.current = end;
    setAtEnd(end);
  };

  const toEnd = () => {
    const container = scroller.current;
    if (!container) return;
    following.current = true;
    setAtEnd(true);
    container.scrollTop = container.scrollHeight;
  };

  return (
    <>
      {selected && selectedRow && (
        <Popover
          anchor={selected.anchor}
          still
          data-transcript-selection=""
          role="group"
          aria-label={t("transcript.action.selection")}
          onDismiss={clearSelected}
        >
          <button
            type="button"
            className="editor-menu-item"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              void addAction(selectedRow);
              clearSelected();
              window.getSelection()?.removeAllRanges();
            }}
          >
            {t("transcript.action.selection")}
          </button>
        </Popover>
      )}
      {!bare && (
        <ViewerHeader placeGone={!live && citedPlaceGone(target, units.length)}>
          {live && state === "live" && (
            <span data-testid="transcript-live" className="transcript-live">
              <span aria-hidden="true" className="recording-dot" />
              {t("transcript.live")}
            </span>
          )}
          {live && state === "behind" && (
            <span data-testid="transcript-behind" className="transcript-live">
              {t("transcript.recording")}
            </span>
          )}
          {added && (
            <span role="status" data-testid="transcript-added" className="viewer-meta">
              {t(added)}
            </span>
          )}
          {hasLines && (
            <span data-testid="transcript-count" className="viewer-meta">
              {t(transcript.cues.length === 1 ? "transcript.lines.one" : "transcript.lines.other", {
                count: transcript.cues.length,
              })}
            </span>
          )}
          <button
            type="button"
            data-testid="transcript-find-button"
            aria-label={t("viewer.find.label")}
            title={t("viewer.find.label")}
            onClick={find.open ? find.closeFind : find.openFind}
            className="viewer-icon-button"
          >
            <SearchLineIcon />
          </button>
          {aside}
        </ViewerHeader>
      )}
      {!bare && meeting && hasLines && <TranscriptHeadLine playable={playable} />}
      {/* With no header of its own, the place a Citation opened it at is said gone here. */}
      {bare && placeGoneLine && (
        <ProblemLine
          role="status"
          testId="viewer-citation-changed"
          className="shrink-0 px-4 pb-2 text-ui leading-5"
        >
          {placeGoneLine}
        </ProblemLine>
      )}
      <QuoteStepsLine stepper={stepper} />
      <div className="relative flex min-h-0 flex-1 flex-col">
        {find.open && <PdfFindBar {...find.barProps} />}
        {reviewable && nameable && meetingId && (
          <TranscriptSpeakerReview
            meetingId={meetingId}
            owner={owner}
            document={nameable}
            cues={transcript.cues}
            lines={lines}
            playClip={
              playable
                ? (startMs, endMs, source) =>
                    void useTranscriptPlayer
                      .getState()
                      .play(meetingId, startMs, durationMs, owner, {
                        startMs,
                        endMs,
                        source,
                      })
                : null
            }
            trigger={reviewTrigger}
            opener={!bare}
          />
        )}
        <div
          ref={scroller}
          data-testid="viewer-transcript"
          data-quote-tone={quoteTone(target.citation)}
          onScroll={onScroll}
          className="viewer-backdrop viewer-text-backdrop transcript-backdrop min-h-0 min-w-0 flex-1 overflow-auto select-text"
        >
          <article
            data-player={playerOpen || undefined}
            className="viewer-page viewer-text-page transcript-page"
          >
            <div ref={column} className="relative">
              {rows.length === 0 && partials.length === 0 && (
                <p data-testid="transcript-empty" className="transcript-empty">
                  {t(
                    waitsForRetry
                      ? "transcript.waiting.problem"
                      : live
                        ? "transcript.waiting"
                        : "transcript.none",
                  )}
                </p>
              )}
              {meetingId && (
                <p id={hintId} className="sr-only">
                  {t(nameable ? "transcript.line.hintSplit" : "transcript.line.hint")}
                </p>
              )}
              <ol
                ref={list}
                data-testid="transcript-lines"
                data-area-unit=""
                data-hours={(transcript.cues.at(-1)?.startMs ?? 0) >= 3_600_000 ? "" : undefined}
                className="transcript-lines"
              >
                {rows.map((row) =>
                  row.kind === "turn" ? (
                    <TranscriptTurn
                      key={`t${row.turn.id}`}
                      turn={row.turn}
                      meetingId={meetingId}
                      focused={
                        turnHasLine(row.turn, active ?? firstId) ? (active ?? firstId) : undefined
                      }
                      hintId={hintId}
                      nameable={nameable}
                      lines={nameable ? lines : EMPTY_LINES}
                      speakers={speakers}
                      playable={playableRow}
                      caret={caret && turnHasLine(row.turn, caret.line) ? caret : null}
                      rest={rest?.line === row.turn.id ? rest : null}
                      saying={row.turn === lastTurn && goesOn ? goesOn : null}
                      plainText={inProgress}
                      onFocus={onFocusRow}
                      onKeyDown={onLineKey}
                      onWord={onWord}
                      onAdd={onAddRow}
                      onAddAction={canAddAction ? onAddActionRow : undefined}
                      focusLine={focusLine}
                    />
                  ) : row.kind === "microphone" ? (
                    <li
                      key="microphone-paused"
                      data-testid="transcript-mic-paused"
                      data-quote-skip=""
                      className="transcript-gap"
                    >
                      <span className="transcript-time">{clockTime(row.fromMs)}</span>
                      <MetaLine
                        as="div"
                        parts={[
                          <span key="since">
                            <MicOffLineIcon className="mr-1.5 inline align-[-2px]" />
                            {t("meetings.mic.pausedSince", { time: clockTime(row.fromMs) })}
                          </span>,
                          <LineAction
                            key="resume"
                            action={{
                              label: t("meetings.mic.resumeLine"),
                              testId: "transcript-mic-resume",
                              onClick: resumeMicrophone,
                            }}
                          />,
                        ]}
                      />
                    </li>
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
                {ownTurns.map((partial) => (
                  <li
                    key={`p${partial.startMs}:${partial.speaker ?? ""}`}
                    data-testid="transcript-partial"
                    data-quote-skip=""
                    aria-live="polite"
                    className="transcript-turn transcript-turn--partial"
                  >
                    <span className="transcript-time">{clockTime(partial.startMs)}</span>
                    <div className="min-w-0">
                      {partial.speaker && (
                        <p data-testid="transcript-speaker" className="transcript-speaker">
                          {speakerName(partial.speaker, t)}
                        </p>
                      )}
                      <p className="transcript-text">{partial.text}</p>
                    </div>
                  </li>
                ))}
              </ol>
              {mark && markTop !== null && (
                <CitationMark
                  mark={mark}
                  room={markRoom}
                  style={{ top: markTop, left: "calc(100% + 12px)" }}
                />
              )}
            </div>
          </article>
        </div>
        {/* Always in the page, hidden: a sibling coming after the scroller made it stop being the
            last child, and Chromium restyled the whole Transcript for the :last-child rules (#4351). */}
        <button
          type="button"
          hidden={!live || atEnd}
          data-testid="transcript-follow"
          onClick={toEnd}
          className="transcript-follow"
        >
          {t("transcript.follow")}
        </button>
        <TranscriptPlayerBar owner={owner} />
      </div>
    </>
  );
}
