import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import type { Core } from "../../src/core";
import { readVtt } from "../../src/core/documents/formats/vtt";
import { listParts, meetingFolder } from "../../src/core/meetings/audioFiles";
import { createFakeSpeechEngine } from "../../src/core/transcription/fake";
import { createTempDataFolder } from "../helpers/core";
import { meetingNow, transcribingCore, until } from "../helpers/transcription";

const SECOND = 1000;

type Said = "fails" | "nothing" | undefined;
type OnRead = (read: { at: number; stream: string }) => Said | Promise<Said>;

/** The fake engine, asking `onRead` about each stretch it reads, counted from 1 in every process. */
function engineAsking(ask: { onRead: OnRead }) {
  let at = 0;
  return async () => {
    const engine = createFakeSpeechEngine();
    return {
      ...engine,
      recognizer: {
        async decode(...given: Parameters<typeof engine.recognizer.decode>) {
          const text = await engine.recognizer.decode(...given);
          const said = await ask.onRead({ at: ++at, stream: given[1] });
          if (said === "fails") throw new Error("The engine can't read this.");
          return said === "nothing" ? "" : text;
        },
      },
    };
  };
}

/** A Meeting with `seconds` of sound, every two a stretch, once live text read them all. */
async function recorded(
  ask: { onRead: OnRead },
  seconds: number,
  sources: ("microphone" | "system")[] = ["microphone"],
) {
  const dataDir = await createTempDataFolder();
  const recording = await transcribingCore(dataDir, { engineFactory: engineAsking(ask) });
  const meeting = await recording.core.createMeeting();
  await recording.core.startMeeting({ meetingId: meeting.id });
  recording.record(seconds * SECOND, sources);
  return { ...recording, dataDir, meetingId: meeting.id };
}

const savedState = (dataDir: string, meetingId: string) =>
  JSON.parse(readFileSync(join(dataDir, "Transcripts", `${meetingId}.json`), "utf8"));

async function finished(core: Core, dataDir: string, meetingId: string) {
  await until(core, meetingId, (transcript) => transcript.state === "saved");
  const file = readFileSync(join(dataDir, "Transcripts", `${meetingId}.vtt`), "utf8");
  const { health } = await meetingNow(core, meetingId);
  const missing = health.events.flatMap((event) =>
    event.kind === "notTranscribed" ? [[event.atMs, event.durationMs]] : [],
  );
  return { ...readVtt(file), missing };
}

// protects=speech the engine failed on during a call is read once more from its audio after Stop and is then a line in its place, with no gap and nothing in the recording's details; fails_when=the words stay lost, or the details still count them; no_claim=how often a real engine fails.
test("speech the engine failed on is read again after Stop", async () => {
  const { core, dataDir, meetingId } = await recorded(
    { onRead: ({ at }) => (at === 2 ? "fails" : undefined) },
    9,
  );
  await until(core, meetingId, (transcript) => transcript.lines >= 3);
  await core.stopMeeting(meetingId);
  const { cues, gaps, missing } = await finished(core, dataDir, meetingId);
  expect(cues.map((cue) => [cue.startMs, cue.endMs])).toEqual([
    [0, 2000],
    [1750, 3750],
    [3500, 4000],
    [3750, 6000],
    [5750, 8000],
    [7750, 9000],
  ]);
  expect(gaps).toEqual([]);
  expect(missing).toEqual([]);
  expect(savedState(dataDir, meetingId)).not.toHaveProperty("failed");
});

// protects=speech that fails twice is one gap that says so, for stretches next to each other on a side, while the lines around it and the other side's during it stay where they are, and the recording's details count that stretch only; fails_when=each stretch is a gap of its own, a gap covers speech that was read, or a line of the other side goes; no_claim=the gap's words on screen.
test("speech that fails twice is one gap, among the lines that were read", async () => {
  const failed = new Set<number>();
  const { core, dataDir, meetingId } = await recorded(
    {
      onRead: ({ at, stream }) => {
        if (stream.endsWith(":system")) return undefined;
        // The second and the third stretch, joined when they are read again, and each part of that.
        if (failed.size < 2 && at > 2) failed.add(at);
        return failed.has(at) || stream.includes("catch-up") ? "fails" : undefined;
      },
    },
    11,
    ["microphone", "system"],
  );
  await until(core, meetingId, (transcript) => transcript.lines >= 7);
  await core.stopMeeting(meetingId);
  const { cues, gaps, missing } = await finished(core, dataDir, meetingId);
  expect(gaps).toEqual([{ fromMs: 1750, toMs: 6000, reason: "unread" }]);
  expect(missing).toEqual([[1750, 4250]]);
  const linesOf = (speaker: string) =>
    cues.filter((cue) => cue.speaker === speaker).map((cue) => Math.floor(cue.startMs / 1000));
  expect(linesOf("Me")).toEqual([0, 5, 7, 9]);
  expect(linesOf("Them")).toEqual([0, 1, 3, 5, 7, 9]);
});

// protects=sound the engine read and found no words in (music, a cough, noise) gets no second try and no gap; fails_when=it is read again, or listed as not transcribed; no_claim=what a real engine takes for speech.
test("sound with no words in it is not read again and leaves no gap", async () => {
  const reads: string[] = [];
  const { core, dataDir, meetingId } = await recorded(
    {
      onRead: ({ at, stream }) => {
        reads.push(stream);
        return at === 2 ? "nothing" : undefined;
      },
    },
    9,
  );
  await until(core, meetingId, (transcript) => transcript.lines >= 3);
  await core.stopMeeting(meetingId);
  const { cues, gaps, missing } = await finished(core, dataDir, meetingId);
  expect(cues).toHaveLength(4);
  expect(gaps).toEqual([]);
  expect(missing).toEqual([]);
  expect(reads.filter((stream) => stream.includes("catch-up"))).toEqual([]);
});

// protects=when the engine can read none of a call's speech its Transcript is failed, with Try again and no line for each stretch, and Try again reads all of it once more; fails_when=it says nothing was said, lists gaps, or Try again does nothing; no_claim=the problem's words.
test("a call none of whose speech can be read is failed, and Try again reads it", async () => {
  const ask: { onRead: OnRead } = { onRead: () => "fails" };
  const { core, dataDir, meetingId } = await recorded(ask, 7);
  await core.stopMeeting(meetingId);
  const failed = await until(core, meetingId, (transcript) => transcript.state === "failed");
  expect(failed.problem?.kind).toBe("engine");
  expect(existsSync(join(dataDir, "Transcripts", `${meetingId}.vtt`))).toBe(false);

  ask.onRead = () => undefined;
  await core.retryTranscript(meetingId);
  const { cues, gaps } = await finished(core, dataDir, meetingId);
  expect(cues.length).toBeGreaterThanOrEqual(4);
  expect(gaps).toEqual([]);
});

// protects=speech that stops the engine's process on its second try is a gap at once, and the next failed stretch is still read; fails_when=the Transcript is failed or the later speech is lost for it; no_claim=a crash of the whole app, which the next test's saved state covers.
test("a second try that stops the engine is a gap, and the next stretch is still read", async () => {
  let crash = () => {};
  let again = 0;
  const recording = await recorded(
    {
      onRead: ({ at, stream }) => {
        if (stream.includes("catch-up") && ++again === 1) crash();
        return at === 2 || at === 4 ? "fails" : undefined;
      },
    },
    11,
  );
  const { core, dataDir, meetingId, engineHost } = recording;
  crash = engineHost.crash;
  await until(core, meetingId, (transcript) => transcript.lines >= 3);
  await core.stopMeeting(meetingId);
  const { cues, gaps } = await finished(core, dataDir, meetingId);
  expect(gaps).toEqual([{ fromMs: 1750, toMs: 4000, reason: "unread" }]);
  expect(cues.map((cue) => cue.startMs)).toEqual([0, 3750, 5750, 7500, 7750, 9750]);
});

// protects=a second try still being read when the User records on and stops again gives its line; fails_when=the second Stop calls the speech not transcribed and saves the Transcript before the line comes; no_claim=how long a real engine takes.
test("recording on and stopping during a second try keeps the line it gives", async () => {
  let answer = () => {};
  const held = new Promise<void>((resolve) => {
    answer = resolve;
  });
  let trying = false;
  const { core, dataDir, meetingId } = await recorded(
    {
      onRead: async ({ at, stream }) => {
        if (stream.includes("catch-up")) {
          trying = true;
          await held;
        }
        return at === 2 ? "fails" : undefined;
      },
    },
    9,
  );
  await until(core, meetingId, (transcript) => transcript.lines >= 3);
  await core.stopMeeting(meetingId);
  await until(core, meetingId, () => trying);
  await core.resumeMeeting(meetingId);
  await core.stopMeeting(meetingId);
  setTimeout(answer, 300);
  const { cues, gaps } = await finished(core, dataDir, meetingId);
  expect(gaps).toEqual([]);
  expect(cues.map((cue) => cue.startMs)).toContain(1750);
});

// protects=when the engine's process stops while a call's recording is still being handed to it, and another call has it started again, the reading fails as a whole and the next one gives every line at its time; fails_when=the reading goes on in the new process, its first words lost and its later lines too early; no_claim=when the app tries again by itself.
test("a reading whose engine stopped halfway is not carried on by the next engine", async () => {
  let crash = () => {};
  let crashedInReading = false;
  const { core, record, engineHost, dataDir, meetingId } = await recorded(
    {
      onRead: ({ stream }) => {
        if (!stream.includes("catch-up") || crashedInReading) return undefined;
        crashedInReading = true;
        crash();
        return undefined;
      },
    },
    4,
  );
  crash = engineHost.crash;
  await until(core, meetingId, (transcript) => transcript.lines >= 1);
  // Stopped too often, the engine is left alone until Stop: the rest of the call is read then.
  for (const state of ["live", "live", "live", "behind"]) {
    engineHost.crash();
    await until(core, meetingId, (transcript) => transcript.state === state);
  }
  record(196 * SECOND);
  await core.stopMeeting(meetingId);
  const next = await core.createMeeting();
  await core.startMeeting({ meetingId: next.id });
  record(4 * SECOND);

  await until(core, meetingId, ({ state }) => state === "failed" || state === "saved");
  expect(crashedInReading).toBe(true);
  await core.retryTranscript(meetingId);
  const { cues, gaps } = await finished(core, dataDir, meetingId);
  expect(gaps).toEqual([]);
  const holes = cues.slice(1).filter((cue, at) => cue.startMs - (cues[at]?.endMs ?? 0) > SECOND);
  expect(holes).toEqual([]);
  expect(cues.at(-1)?.endMs).toBe(200 * SECOND);
});

// protects=a failed stretch outlives a quit before or during its second try and is read at the next start; one whose second try had begun when the app died is a gap then and isn't read again; one whose audio is gone by then says its audio is gone; fails_when=the words are lost with no gap, a stretch that stops the app is read at every start, or the gap gives the wrong reason; no_claim=how the app's own crash looks to macOS.
test.each([
  { what: "a quit", tried: false, audio: true, reasons: [], reads: 2 },
  { what: "a crash", tried: true, audio: true, reasons: ["unread"], reads: 0 },
  { what: "its audio gone", tried: false, audio: false, reasons: ["uncaptured"], reads: 0 },
])("a failed stretch after $what is settled at the next start", async (after) => {
  const ask: { onRead: OnRead } = { onRead: ({ at }) => (at === 2 ? "fails" : undefined) };
  const { core, dataDir, meetingId, clock } = await recorded(ask, 9);
  await until(core, meetingId, (transcript) => transcript.lines >= 3);
  const reading = Promise.withResolvers<void>();
  ask.onRead = ({ stream }) => {
    if (!stream.includes("catch-up")) return undefined;
    reading.resolve();
    return new Promise(() => {});
  };
  await core.stopMeeting(meetingId);
  await reading.promise;
  const speech = { fromMs: 1750, toMs: 4000, source: "microphone" };
  expect(savedState(dataDir, meetingId).failed).toEqual([{ ...speech, tried: true }]);
  await core.close();
  const state = savedState(dataDir, meetingId);
  expect(state.failed).toEqual([speech]);
  if (after.tried) {
    const failed = [{ ...speech, tried: true }];
    const path = join(dataDir, "Transcripts", `${meetingId}.json`);
    writeFileSync(path, JSON.stringify({ ...state, failed }));
  }
  if (!after.audio) {
    for (const { path } of listParts(meetingFolder(dataDir, meetingId))) rmSync(path);
  }

  let reads = 0;
  ask.onRead = () => {
    reads++;
    return undefined;
  };
  const { core: next } = await transcribingCore(dataDir, {
    engineFactory: engineAsking(ask),
    clock,
  });
  const { gaps, cues } = await finished(next, dataDir, meetingId);
  expect(gaps.map((gap) => gap.reason)).toEqual(after.reasons);
  expect(gaps.every((gap) => gap.fromMs === 1750 && gap.toMs === 4000)).toBe(true);
  expect(reads).toBe(after.reads);
  expect(cues).toHaveLength(4 + after.reads);
});
