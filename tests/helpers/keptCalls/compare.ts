/** Holds what a call kept against what was said in it (#5203). */
import { MEETING_SAMPLE_RATE } from "../../../src/core/adapters";
import type { AudioSource } from "../../../src/core/api";
import { listedGaps, MIN_GAP_MS } from "../../../src/core/documents/formats/vtt";
import { isEcho } from "../../../src/core/meetings/echoLines";
import { addRange } from "../../../src/core/meetings/ranges";
import { SPEAKER_ME } from "../../../src/shared/speakers";
import { type Kept, meetingMs, sourceOf } from "./call";
import type { Reading } from "./engine";
import { lineOf, WORD_SOUND, type Word } from "./speech";

export type Fault =
  | "lost"
  | "left in a gap"
  /** One word, where one reading of the speech stops and the next starts: neither has it whole. */
  | "cut in two"
  /** The User's, at the same moment as the same words of the others': left out as their echo. */
  | "taken for an echo"
  /** The engine failed on it, and it wasn't read again, or nothing in the Transcript says so. */
  | "couldn't be read"
  | "doubled"
  | "wrong side"
  | "wrong time"
  | "out of order"
  | "kept while paused"
  | "recorded while paused"
  | "read while paused"
  | "no line says it is missing"
  | "said to be missing, and it isn't"
  | "plays something else"
  | "not a line of the call"
  | "the screen"
  | "not saved";

export interface Found {
  fault: Fault;
  atMs: number;
  says: string;
}

const PER_MS = MEETING_SAMPLE_RATE / 1000;
/** A line may start this much before or after its first word: the host reads a little before it. */
const NEAR_MS = 1500;
/** A word this close to where a source was cut off may be cut with it. */
const EDGE = 250 * PER_MS;
/** As long a stretch without the microphone has to be said in the Transcript. */
const MISSED_MS = 2000;

export function compare(kept: Kept): { found: Found[]; said: number } {
  const calls = [
    kept,
    ...kept.others.map((other) => ({
      ...kept,
      ...other,
      muted: [],
      untrue: [],
      unsaved: [],
      played: [],
      keptWhilePaused: [],
    })),
  ].map(held);
  return {
    found: calls.flatMap(({ found }) => found),
    said: calls.reduce((sum, { said }) => sum + said, 0),
  };
}

type Stretch = { fromMs: number; toMs: number };

/** What the app's log says happened to this call, and from when to when. */
function logged(kept: Kept, event: string): (Stretch & { line: string })[] {
  return kept.log
    .filter((line) => line.includes(event) && line.includes(kept.meeting.id))
    .map((line) => {
      const field = (name: string) => Number(new RegExp(`"${name}":(\\d+)`).exec(line)?.[1] ?? 0);
      const fromMs = field("atMs");
      return { line, fromMs, toMs: fromMs + field("gapMs") + field("durationMs") };
    });
}

/** The audio the full disk didn't take. */
const notSaved = (kept: Kept) =>
  logged(kept, "capture.audioLost").filter(({ line }) => line.includes('"denied"'));

function held(kept: Kept): { found: Found[]; said: number } {
  const { words, heard, recorded, muted, readings, cues, gaps, meeting } = kept;
  const found: Found[] = [];
  const add = (fault: Fault, atMs: number, says: string) => found.push({ fault, atMs, says });
  if (meeting.transcript?.state !== "saved" && meeting.transcript?.state !== "empty")
    add("not saved", 0, `${meeting.transcript?.state} ${meeting.transcript?.problem?.message}`);
  for (const { atMs, said } of kept.untrue) add("the screen", atMs, said);

  // Where the engine was changed, or crashed and was started again.
  const restarted = logged(kept, "capture.restarted");
  const engineEdges = [...logged(kept, "capture.switched"), ...restarted].flatMap((each) => [
    each.fromMs,
    each.toMs,
  ]);
  /** In a stretch a crash took of audio that couldn't be saved: under a second has no line. */
  const inShortLoss = (word: Word, ms: number) => {
    const lost = notSaved(kept)
      .filter(({ line }) => line.includes(`"${word.source}"`))
      .flatMap((part) =>
        restarted.map(({ fromMs, toMs }) => ({
          fromMs: Math.max(fromMs, part.fromMs),
          toMs: Math.min(toMs, part.toMs),
        })),
      )
      .filter(({ fromMs, toMs }) => toMs > fromMs)
      .reduce(addRange, [] as Stretch[]);
    return lost.some(
      ({ fromMs, toMs }) => toMs - fromMs < MIN_GAP_MS && fromMs - 250 <= ms && toMs + 250 >= ms,
    );
  };
  // A second try the engine crashed in was its second try too.
  const crashed = kept.log.some((line) => line.includes("transcript.secondTryStopped"));
  const failedTwice = new Set(
    kept.unread
      .filter((word, at) => crashed || kept.unread.indexOf(word) !== at)
      .map(({ id }) => id),
  );
  const inUnread = (ms: number) =>
    gaps.some((gap) => gap.reason === "unread" && gap.fromMs - 500 <= ms && gap.toMs + 500 >= ms);
  const timeOf = (word: Word) => meetingMs(recorded, word.at) ?? Number.NaN;
  const echo = new Set(
    readings.flatMap((spoken) => {
      const [first] = spoken;
      if (first?.source !== "microphone") return [];
      const startMs = timeOf(first);
      const endMs = startMs + ((spoken.at(-1)?.at ?? 0) - first.at + WORD_SOUND) / PER_MS;
      // The engine's line starts a moment before its first word.
      const cue = {
        startMs: startMs - 300,
        endMs,
        text: lineOf(spoken.map(({ text }) => text)),
        speaker: SPEAKER_ME,
      };
      return isEcho(cue, cues) ? spoken.map(({ id }) => id) : [];
    }),
  );
  const unsaved = ({ at }: Word) => kept.unsaved.some(({ from, to }) => at >= from && at <= to);
  const readAs = readAgain(readings);
  const wasRead = new Set(readings.flatMap((spoken) => spoken.map(({ id }) => id)));
  const times = new Map<number, number>();
  let last = 0;
  for (const [index, cue] of cues.entries()) {
    if (cue.startMs < last) add("out of order", cue.startMs, cue.text);
    last = cue.startMs;
    // The same words may have been said twice: their lines are in the order they were said.
    const nearest = readAs(cue.text).toSorted(
      (a, b) => away(a, cue.startMs) - away(b, cue.startMs),
    );
    const free = nearest.filter(
      (each) => away(each, cue.startMs) <= NEAR_MS && !times.has(each[0]?.id ?? -1),
    );
    const spoken =
      free
        .filter((each) => each[0]?.source === sourceOf(cue))
        .toSorted((a, b) => (a[0]?.at ?? 0) - (b[0]?.at ?? 0))[0] ??
      free[0] ??
      nearest[0];
    if (!spoken) {
      add("not a line of the call", cue.startMs, cue.text);
      continue;
    }
    const [first] = spoken;
    const at = first ? timeOf(first) : Number.NaN;
    if (first && first.source !== sourceOf(cue) && kept.plan.systemAudio)
      add("wrong side", cue.startMs, `${cue.speaker}: ${cue.text}`);
    if (!(Math.abs(at - cue.startMs) <= NEAR_MS))
      add(
        "wrong time",
        cue.startMs,
        `${Math.round(at)} ms, said to be ${cue.startMs}: ${cue.text}`,
      );
    for (const word of spoken) times.set(word.id, (times.get(word.id) ?? 0) + 1);
    const played = kept.played[index];
    const missing = played && spoken.filter((word) => !unsaved(word) && !played.includes(word.id));
    if (missing && missing.length > 1)
      add("plays something else", cue.startMs, `${cue.text} without ${textOf(missing)}`);
  }
  function away(said: readonly Word[], ms: number): number {
    const [first] = said;
    const at = first ? timeOf(first) : Number.NaN;
    return Number.isNaN(at) ? Number.POSITIVE_INFINITY : Math.abs(at - ms);
  }

  const wasHeard = (source: AudioSource, from: number, to: number) =>
    heard.some(
      (each) => each.source === source && !each.mute && each.from <= from && each.to >= to,
    );
  const groups = new Map<string, Word[]>();
  const group = (fault: Fault, word: Word) => {
    const key = `${fault}:${word.source}`;
    const open = groups.get(key);
    const before = open?.at(-1);
    if (open && before && word.at - before.at < 3 * MEETING_SAMPLE_RATE) open.push(word);
    else {
      close(key);
      groups.set(key, [word]);
    }
  };
  function close(key: string): void {
    const open = groups.get(key);
    const [first] = open ?? [];
    // Nothing under a second is listed as missing.
    const listed =
      !key.startsWith("couldn't") ||
      ((open?.at(-1)?.at ?? 0) - (first?.at ?? 0) + WORD_SOUND) / PER_MS >= MIN_GAP_MS;
    if (open && first && listed)
      add(
        key.split(":")[0] as Fault,
        Math.round(timeOf(first)),
        `${first.source}: ${textOf(open)}`,
      );
    groups.delete(key);
  }
  let said = 0;
  for (const word of words) {
    const end = word.at + WORD_SOUND;
    const count = times.get(word.id) ?? 0;
    const paused = muted.some(({ from, to }) => word.at >= from + EDGE && end <= to - EDGE);
    if (word.source === "microphone" && paused && count > 0) group("kept while paused", word);
    if (!wasHeard(word.source, word.at, end) || Number.isNaN(timeOf(word))) continue;
    said++;
    if (count > 1) group("doubled", word);
    if (count > 0 || !wasHeard(word.source, word.at - EDGE, end + EDGE)) continue;
    const ms = timeOf(word);
    const within = (edge: number) =>
      gaps.some((gap) => gap.fromMs - edge <= ms && gap.toMs + edge >= ms);
    const inGap = within(500);
    // Neither read as it was said nor saved, for a full disk: nothing is left to read, and under a
    // second of it beside a gap has no line of its own.
    if (unsaved(word) && (within(MIN_GAP_MS) || inShortLoss(word, ms))) continue;
    const cut =
      !wasRead.has(word.id) &&
      (engineEdges.some((at) => Math.abs(at - ms - 70) < 130) ||
        cues.some(
          (cue) =>
            sourceOf(cue) === word.source &&
            (Math.abs(cue.startMs - ms - 70) < 130 || Math.abs(cue.endMs - ms - 70) < 130),
        ));
    if (failedTwice.has(word.id) && inUnread(ms)) continue;
    const unread = kept.unread.includes(word);
    group(
      echo.has(word.id)
        ? "taken for an echo"
        : unread
          ? "couldn't be read"
          : cut
            ? "cut in two"
            : inGap
              ? "left in a gap"
              : "lost",
      word,
    );
  }
  for (const key of [...groups.keys()]) close(key);
  if (kept.plan.happenings.length === 0) {
    for (const gap of listedGaps(gaps)) {
      add("said to be missing, and it isn't", gap.fromMs, `${gap.reason} to ${gap.toMs} ms`);
    }
  }
  for (const gap of gaps) {
    if (gap.reason !== "unread" || gap.toMs - gap.fromMs < MIN_GAP_MS) continue;
    const inIt = (word: Word) => timeOf(word) >= gap.fromMs - 500 && timeOf(word) <= gap.toMs;
    if (!words.some((word) => failedTwice.has(word.id) && inIt(word)))
      add("said to be missing, and it isn't", gap.fromMs, `unread to ${gap.toMs} ms`);
  }
  const secret = new Set(
    words.filter(
      ({ source, at }) =>
        source === "microphone" &&
        muted.some(({ from, to }) => at >= from + EDGE && at + WORD_SOUND <= to - EDGE),
    ),
  );
  for (const id of kept.keptWhilePaused) {
    const word = words[id];
    if (word && secret.has(word)) add("recorded while paused", timeOf(word), word.text);
  }
  for (const word of readings.flat()) {
    if (secret.has(word)) add("read while paused", timeOf(word), word.text);
  }
  // A call nothing was said in has no Transcript to say it.
  if (meeting.transcript?.state !== "empty") missed(kept, add);
  return { found: found.toSorted((a, b) => a.atMs - b.atMs), said };
}

/** The words a line is made of, wherever they were read: a whole reading, or a part of one. */
function readAgain(readings: readonly Reading[]): (text: string) => Word[][] {
  const all = readings.map((words) => ({
    words,
    text: squeezed(words.map((word) => word.text).join("")),
  }));
  return (line) => {
    const text = squeezed(line);
    return all.flatMap(({ words, text: said }) => {
      const parts: Word[][] = [];
      for (let from = said.indexOf(text); from >= 0; from = said.indexOf(text, from + 1)) {
        let at = 0;
        const part = words.filter((word) => {
          const start = at;
          at += word.text.length;
          return start >= from && at <= from + text.length;
        });
        if (part.length > 0) parts.push(part);
      }
      return parts;
    });
  };
}

const squeezed = (text: string) => text.replace(/\s+/g, "");
const textOf = (words: readonly Word[]) => {
  const line = lineOf(words.map((word) => word.text));
  return line.length > 160 ? `${line.slice(0, 160)}… (${words.length} words)` : line;
};

/**
 * Stretches a source gave nothing in are in the Transcript, the computer's sound once it has come,
 * and no gap says so of a stretch both sides were heard in.
 */
function missed(kept: Kept, add: (fault: Fault, atMs: number, says: string) => void): void {
  const { heard, recorded, gaps } = kept;
  const sources: AudioSource[] = kept.plan.systemAudio ? ["microphone", "system"] : ["microphone"];
  const given = sources.map((source) => ({
    source,
    in: heard
      .filter((each) => each.source === source)
      .map(({ from, to }) => ({
        from: meetingMs(recorded, from) ?? Number.NaN,
        to: meetingMs(recorded, to) ?? Number.NaN,
      }))
      .filter(({ from, to }) => !Number.isNaN(from + to)),
  }));
  const last = recorded.reduce((sum, { from, to }) => sum + to - from, 0) / PER_MS;
  // Until someone speaks in it, a computer's sound may be a room's, which has none.
  const spoke = kept.words.find(
    ({ source, at }) =>
      source === "system" &&
      heard.some((each) => each.source === source && each.from <= at && each.to > at) &&
      meetingMs(recorded, at) !== null,
  );
  for (const each of given) {
    // One that couldn't be opened all through had nothing to miss: the screen says there is none.
    if (each.in.length === 0) continue;
    let at = each.source === "microphone" ? 0 : ((spoke && meetingMs(recorded, spoke.at)) ?? last);
    for (const { from, to } of [...each.in, { from: last, to: last }]) {
      if (from - at >= MISSED_MS && from - at - covered(gaps, at, from) > MISSED_MS)
        add("no line says it is missing", at, `${each.source}: ${at} to ${from} ms`);
      at = Math.max(at, to);
    }
  }
  for (const gap of gaps) {
    if (gap.reason === "muted" || gap.reason === "unread") continue;
    const inAll = given.reduce(
      (whole, { in: own }) =>
        whole.flatMap((each) =>
          own
            .map((stretch) => ({
              from: Math.max(each.from, stretch.from),
              to: Math.min(each.to, stretch.to),
            }))
            .filter(({ from, to }) => to > from),
        ),
      [{ from: gap.fromMs, to: gap.toMs }],
    );
    // While the disk was full, only what was read as it was said is left.
    const lost = gap.reason === "uncaptured" ? notSaved(kept) : [];
    const heardIn = inAll.reduce(
      (sum, { from, to }) => sum + to - from - covered(lost, from, to),
      0,
    );
    if (heardIn > MISSED_MS)
      add("said to be missing, and it isn't", gap.fromMs, `${gap.reason} to ${gap.toMs} ms`);
  }
}

/** How much of a stretch these cover. */
function covered(gaps: readonly Stretch[], from: number, to: number): number {
  let at = from;
  let sum = 0;
  for (const gap of gaps.toSorted((a, b) => a.fromMs - b.fromMs)) {
    const start = Math.max(at, gap.fromMs);
    const end = Math.min(to, gap.toMs);
    if (end > start) sum += end - start;
    at = Math.max(at, end);
  }
  return sum;
}
