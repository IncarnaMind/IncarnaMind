import { type RefObject, useCallback, useEffect, useRef, useState } from "react";
import type { Meeting, TranscriptSpeakers } from "../../../core/api";
import {
  type Cue,
  type GapReason,
  readVtt,
  type Transcript,
} from "../../../core/documents/formats/vtt";
import { clockTime } from "../../../shared/clock";
import type { MessageKey, MessageParams } from "../../../shared/i18n";
import { shownSpeaker, type TranscriptLine } from "../../../shared/speakers";
import { writeClipboardText } from "../clipboard";
import type { ViewerTarget } from "../store";
import { loadDocumentBytes, MissingDocumentError, TooLargeDocumentError } from "./documentBytes";
import { MOST_CUES } from "./drawLimits";
import type { LoadedFile } from "./useDocumentFile";

type Translate = (key: MessageKey, params?: MessageParams) => string;

export const NOT_SAID: NonNullable<Meeting["transcript"]>["partials"] = [];
export const EMPTY_LINES: readonly TranscriptLine[] = [];

export const GAP_REASONS: Record<Exclude<GapReason, "muted">, MessageKey> = {
  restarted: "transcript.gap.restarted",
  sleep: "transcript.gap.sleep",
  interrupted: "transcript.gap.interrupted",
  lost: "transcript.gap.lost",
  uncaptured: "transcript.gap.uncaptured",
  permission: "transcript.gap.permission",
  stalled: "transcript.gap.stalled",
  cloud: "transcript.gap.cloud",
  unread: "transcript.gap.unread",
};

function read(bytes: Uint8Array): Transcript {
  const transcript = readVtt(new TextDecoder().decode(bytes));
  if (transcript.cues.length > MOST_CUES) {
    throw new TooLargeDocumentError(`Not drawn: ${transcript.cues.length} lines.`);
  }
  return transcript;
}

export const NO_LINES: Transcript = { cues: [], gaps: [] };

/**
 * Reload key for a Transcript Document: advances as its file or live Meeting grows, and holds
 * steady if its Meeting disappears (e.g. deleted with its Note before `documents.changed` arrives)
 * so the view does not fire a 404 fetch for a Document that is going away.
 */
export function useTranscriptVersion(
  documentId: string,
  contentHash: string,
  meeting: Meeting | undefined,
): string {
  const held = useRef({ key: "", tag: "" });
  const key = `${documentId}:${contentHash}`;
  if (held.current.key !== key) held.current = { key, tag: "" };
  if (meeting) {
    held.current.tag = `${meeting.transcript?.lines ?? 0}:${meeting.transcript?.state ?? ""}:${meeting.microphonePausedAtMs ?? ""}`;
  }
  return `${contentHash}:${held.current.tag}`;
}

/**
 * The Transcript's file, read again whenever `version` changes, the last read
 * kept on screen meanwhile: a Meeting's lines arrive every few seconds. Before
 * its first line there is no file, and it has no lines.
 */
export function useTranscriptFile(
  documentId: string | null,
  version: string,
): { loaded: LoadedFile<Transcript>; loadedVersion: string; reload(): void } {
  const [state, setState] = useState<{ loaded: LoadedFile<Transcript>; version: string }>(() => ({
    loaded: documentId ? { kind: "loading" } : { kind: "ready", value: NO_LINES },
    version,
  }));
  const [attempt, setAttempt] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `version` says when to read again
  useEffect(() => {
    if (!documentId) {
      setState({ loaded: { kind: "ready", value: NO_LINES }, version });
      return;
    }
    const controller = new AbortController();
    loadDocumentBytes(documentId, controller.signal)
      .then((bytes) => {
        if (!controller.signal.aborted) {
          setState({ loaded: { kind: "ready", value: read(bytes) }, version });
        }
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        const failed: LoadedFile<Transcript> =
          error instanceof MissingDocumentError
            ? { kind: "missing" }
            : error instanceof TooLargeDocumentError
              ? { kind: "too-large" }
              : {
                  kind: "failed",
                  message: error instanceof Error ? error.message : String(error),
                };
        setState({ loaded: failed, version });
      });
    return () => controller.abort();
  }, [documentId, version, attempt]);
  return {
    loaded: state.loaded,
    loadedVersion: state.version,
    reload: () => setAttempt((count) => count + 1),
  };
}

/** The word before or after the caret, or the line's first or last when it has none. */
export function wordBeside(
  list: HTMLElement,
  line: HTMLElement,
  at: number | null,
  direction: 1 | -1,
): HTMLElement | null {
  if (at === null) {
    const own = [...line.querySelectorAll<HTMLElement>("[data-word]")];
    return (direction === 1 ? own[0] : own.at(-1)) ?? null;
  }
  const words = [...list.querySelectorAll<HTMLElement>("[data-word]")];
  const index = words.findIndex(
    (word) => word.closest("[data-line]") === line && Number(word.dataset.at) === at,
  );
  return index < 0 ? null : (words[index + direction] ?? null);
}

/** The Speaker button of the turn a line is in. */
export const speakerButtonOf = (line: Element | null | undefined) =>
  line?.closest("[data-turn]")?.querySelector<HTMLButtonElement>("[data-speaker-button]") ?? null;

/** The line after or before this one, in this turn or the next: gaps and Speakers aren't lines. */
export function lineBeside(
  list: HTMLElement,
  from: Element,
  direction: "next" | "previous",
): HTMLElement | null {
  const all = [...list.querySelectorAll<HTMLElement>("[data-line]")];
  const index = all.indexOf(from as HTMLElement);
  return index < 0 ? null : (all[index + (direction === "next" ? 1 : -1)] ?? null);
}

export function quoteLinesAt(
  body: HTMLElement,
  { startMs, endMs, part, excerpt }: NonNullable<ViewerTarget["transcriptCue"]>,
  quote: string,
) {
  const selector = part
    ? `[data-start="${startMs}"][data-end="${endMs}"]`
    : `[data-cue-start="${startMs}"][data-cue-end="${endMs}"]`;
  const lines = Array.from(body.querySelectorAll<HTMLElement>(selector));
  if (!part || excerpt) return lines;
  const exact = lines.filter((line) => line.textContent === quote);
  return exact.length === 1 ? exact : [];
}

/** Plain-text Transcript for clipboard copy: one timestamped line per cue. */
export function formatTranscriptText(
  cues: readonly Cue[],
  speakers: TranscriptSpeakers | null,
  t: Translate,
): string {
  return cues
    .map((cue) => {
      const time = clockTime(cue.startMs);
      const who = cue.speaker ? shownSpeaker(speakers, cue.startMs, cue.speaker, t) : null;
      return who ? `${time} ${who}: ${cue.text}` : `${time} ${cue.text}`;
    })
    .join("\n");
}

export interface SheetTranscriptActions {
  openFind(): void;
  copyTranscript: (() => Promise<void>) | null;
}

/** Exposes Find and Copy transcript actions to the hosting MeetingSheet. */
export function useSheetTranscriptActions({
  cues,
  speakers,
  t,
  openFind,
  onCopied,
  onSheetActions,
}: {
  cues: readonly Cue[];
  speakers: TranscriptSpeakers | null;
  t: Translate;
  openFind(): void;
  onCopied(): void;
  onSheetActions?: (actions: SheetTranscriptActions | null) => void;
}): void {
  const hasLines = cues.length > 0;
  const latest = useRef({ cues, speakers, t, onCopied });
  latest.current = { cues, speakers, t, onCopied };
  const copyTranscript = useCallback(async () => {
    const { cues: c, speakers: s, t: translate, onCopied: copied } = latest.current;
    const text = formatTranscriptText(c, s, translate);
    if (!text) return;
    await writeClipboardText(text);
    copied();
  }, []);
  useEffect(() => {
    if (!onSheetActions) return;
    onSheetActions({ openFind, copyTranscript: hasLines ? copyTranscript : null });
    return () => onSheetActions(null);
  }, [onSheetActions, openFind, hasLines, copyTranscript]);
}

/** Tracks whether the inline mic-paused gap row is currently visible in the Transcript scroller. */
export function useMicPausedVisible(
  scroller: RefObject<HTMLDivElement | null>,
  list: RefObject<HTMLElement | null>,
  active: boolean,
  onVisible?: (visible: boolean) => void,
  rowGroup = -1,
): void {
  // biome-ignore lint/correctness/useExhaustiveDependencies: rebind if a late turn shifts the row to another group
  useEffect(() => {
    if (!onVisible) return;
    if (!active) {
      onVisible(false);
      return;
    }
    const root = scroller.current;
    const row = list.current?.querySelector<HTMLElement>('[data-testid="transcript-mic-paused"]');
    if (!root || !row || typeof IntersectionObserver === "undefined") {
      onVisible(true);
      return;
    }
    onVisible(true);
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries.at(-1);
        if (entry) onVisible(entry.isIntersecting);
      },
      { root, threshold: 0.1 },
    );
    observer.observe(row);
    return () => {
      observer.disconnect();
      onVisible(false);
    };
  }, [scroller, list, active, onVisible, rowGroup]);
}
