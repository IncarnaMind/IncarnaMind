/**
 * After the call, a Meeting's speakers told apart from its audio while it is kept (#138), as
 * DESIGN.md › Speakers words them: in a call the microphone stays "Me", and the other side is
 * "Them" while one voice speaks and "Speaker 1, 2…" when several do; in a room every voice is
 * "Speaker 1, 2…". When the pass can't tell the voices apart, every line keeps the label of
 * where it came from. The voices a cloud service numbered as they spoke are rough, and start
 * again at each new connection: over the lines the pass is run on, its voices are the final ones.
 */
import { lineKey, numberedVoice, SPEAKER_ME, SPEAKER_THEM } from "../../shared/speakers";
import type { Logger, SpeakerSeparator, VoiceTurn } from "../adapters";
import type { AudioSource, TranscriptSpeakers } from "../api";
import type { Cue } from "../documents/formats/vtt";
import type { SpeakerModel } from "../transcription/speakerModel";
import type { AudioPart } from "./audioFiles";
import { mostOverlap, overlap, speakerCuts, type TimeRange } from "./speakerCuts";

/** Less of the lines' speech than this in a voice, and the pass is taken as having failed. */
const MIN_COVERED = 0.5;

/** A call has the computer's sound: its lines say "Me" or "Them". */
export const isCall = (cues: readonly Cue[]) =>
  cues.some((cue) => cue.speaker === SPEAKER_ME || cue.speaker === SPEAKER_THEM);

/** The source whose voices the pass tells apart: the other side in a call, the room otherwise. */
const sourceToSeparate = (call: boolean): AudioSource => (call ? "system" : "microphone");

/** A line of the side the pass tells apart: in a call every line but the User's. */
const separated = (cue: Cue, call: boolean) =>
  cue.speaker !== null && !(call && cue.speaker === SPEAKER_ME);

const distance = (cue: Cue, turn: VoiceTurn) =>
  Math.max(0, turn.startMs - cue.endMs, cue.startMs - turn.endMs);

/**
 * The lines with the voices the pass found, or null when too little of their speech has a
 * voice to trust it. Each line takes the voice it overlaps most, and a line no voice overlaps
 * takes the nearest one's, so no line is left with the label the others lost.
 */
export function labelled(
  cues: readonly Cue[],
  turns: readonly VoiceTurn[],
  call: boolean,
): Cue[] | null {
  let speech = 0;
  let covered = 0;
  const speechRanges: TimeRange[] = [];
  for (const { startMs, endMs } of turns.toSorted((a, b) => a.startMs - b.startMs)) {
    const last = speechRanges.at(-1);
    if (last && startMs <= last.endMs) last.endMs = Math.max(last.endMs, endMs);
    else speechRanges.push({ startMs, endMs });
  }
  const voices = cues.map((cue) => {
    if (!separated(cue, call)) return null;
    speech += cue.endMs - cue.startMs;
    covered += speechRanges.reduce((sum, range) => sum + overlap(cue, range), 0);
    return mostOverlap(cue, turns);
  });
  if (speech === 0 || covered / speech < MIN_COVERED) return null;
  const names = new Map<number, string>();
  for (const voice of voices) {
    if (voice !== null && !names.has(voice)) names.set(voice, numberedVoice(names.size + 1));
  }
  if (call && names.size < 2) for (const voice of names.keys()) names.set(voice, SPEAKER_THEM);
  const named = turns.filter((turn) => names.has(turn.voice));
  const nearest = (cue: Cue) =>
    named.reduce<VoiceTurn | null>(
      (best, turn) => (!best || distance(cue, turn) < distance(cue, best) ? turn : best),
      null,
    )?.voice ?? -1;
  return cues.map((cue, at) => {
    if (!separated(cue, call)) return cue;
    const name = names.get(voices[at] ?? nearest(cue));
    return name ? { ...cue, speaker: name } : cue;
  });
}

/** Keep post-call attribution in the same metadata as a manual split. */
export function speakerLabels(
  cues: readonly Cue[],
  turns: readonly VoiceTurn[],
  call: boolean,
): TranscriptSpeakers | null {
  const used = new Set(
    cues.flatMap((cue) => (cue.speaker ? [lineKey(Math.round(cue.startMs), cue.speaker)] : [])),
  );
  const ordered = turns.toSorted((a, b) => a.startMs - b.startMs);
  const lines = cues.map((cue) => {
    const cuts = separated(cue, call) ? speakerCuts(cue, ordered, used) : [];
    const parts = [{ at: 0, ms: cue.startMs }, ...cuts];
    return {
      cue,
      cuts,
      parts: parts.map(({ ms }, at) => ({
        ...cue,
        startMs: ms,
        endMs: parts[at + 1]?.ms ?? cue.endMs,
      })),
    };
  });
  const labelledParts = labelled(
    lines.flatMap(({ parts }) => parts),
    ordered,
    call,
  );
  if (!labelledParts) return null;
  const speakers: TranscriptSpeakers = { labels: {}, lines: {} };
  let at = 0;
  for (const { cue, cuts, parts } of lines) {
    const label = cue.speaker;
    const who = labelledParts.slice(at, at + parts.length);
    at += parts.length;
    if (!label) continue;
    const start = lineKey(Math.round(cue.startMs), label);
    const first = who[0]?.speaker;
    if (first && first !== label) speakers.lines[start] = first;
    const changes = cuts.filter((_cut, index) => who[index]?.speaker !== who[index + 1]?.speaker);
    if (changes.length === 0) continue;
    speakers.splits ??= {};
    speakers.splits[start] = { text: cue.text, parts: changes };
    for (const [index, cut] of cuts.entries()) {
      const next = who[index + 1]?.speaker;
      if (next && next !== label && who[index]?.speaker !== next) {
        speakers.lines[lineKey(cut.ms, label)] = next;
      }
    }
  }
  return speakers;
}

export interface SpeakerPassOptions {
  separator: SpeakerSeparator;
  model: SpeakerModel;
  partsOf(meetingId: string): AudioPart[];
  log: Logger;
}

export function createSpeakerPass(options: SpeakerPassOptions) {
  const { separator, model, log } = options;
  // One pass at a time: each holds about a gigabyte per hour of audio while it runs.
  let queue: Promise<unknown> = Promise.resolve();

  async function tellApart(
    meetingId: string,
    cues: readonly Cue[],
    call: boolean,
  ): Promise<TranscriptSpeakers | null> {
    const source = sourceToSeparate(call);
    const parts = options.partsOf(meetingId).filter((part) => part.source === source);
    if (parts.length === 0) return null;
    const turns = await separator.separate({
      parts: parts.map((part) => ({ path: part.path, offsetMs: part.offsetMs })),
      model: await model.files(),
      spans: cues
        .filter((cue) => separated(cue, call))
        .map(({ startMs, endMs }) => ({ startMs, endMs })),
    });
    const result = speakerLabels(cues, turns, call);
    log.info("speakers.separated", {
      meetingId,
      voices: new Set(turns.map((turn) => turn.voice)).size,
      kept: result === null,
    });
    return result;
  }

  return {
    /** A Meeting starts recording: the models download now if they haven't. */
    prepare(): void {
      model.ensure();
    },
    /**
     * Speaker labels and splits for the Transcript, or null when the pass can't tell the voices
     * apart. Rejects when the pass couldn't run: the models couldn't be downloaded, or the
     * audio couldn't be read or separated. `call`: the Meeting heard the computer's sound.
     */
    run(
      meetingId: string,
      cues: readonly Cue[],
      call: boolean,
    ): Promise<TranscriptSpeakers | null> {
      const result = queue.then(() => tellApart(meetingId, cues, call));
      queue = result.catch(() => {});
      return result;
    },
  };
}

export type SpeakerPass = ReturnType<typeof createSpeakerPass>;
