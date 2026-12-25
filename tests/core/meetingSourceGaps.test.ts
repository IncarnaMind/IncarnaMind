/**
 * What a Meeting keeps when one of its sources skips, goes, or runs on a clock of its own (#5203).
 * Calls by seed, with all of it at once, are in keptCalls.test.ts.
 */
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import type { AudioSink } from "../../src/core/adapters";
import type { AudioSource } from "../../src/core/api";
import type { Cue } from "../../src/core/documents/formats/vtt";
import { readVtt } from "../../src/core/documents/formats/vtt";
import { listParts, meetingFolder } from "../../src/core/meetings/audioFiles";
import { createFakeCapture } from "../../src/core/meetings/fakeCapture";
import { withoutAudio } from "../../src/core/meetings/gaps";
import { alreadySaid, piecesOf, sentAlready } from "../../src/core/meetings/saidAlready";
import { createTracks, type TrackedAudio } from "../../src/core/meetings/tracks";
import { createTempDataFolder, manualClock } from "../helpers/core";
import { random } from "../helpers/random";
import { audioPartsOf, meetingNow, transcribingCore, until } from "../helpers/transcription";

const SECOND = 1000;
const HOUR = 3600 * SECOND;
const DAY = 24 * HOUR;
const BOTH: ("microphone" | "system")[] = ["microphone", "system"];

async function recordingCall() {
  const dataDir = await createTempDataFolder();
  const made = await transcribingCore(dataDir);
  const { id } = await made.core.createMeeting();
  await made.core.startMeeting({ meetingId: id });
  made.record(6 * SECOND);
  await until(made.core, id, (transcript) => transcript.lines >= 2);
  const gaps = async () => {
    await made.core.stopMeeting(id);
    const { savedPath } = await until(made.core, id, ({ state }) => state === "saved");
    return readVtt(readFileSync(savedPath as string, "utf8")).gaps;
  };
  return { ...made, dataDir, id, gaps };
}

const tone = (length: number) => new Int16Array(length).fill(5000);
const heard = (blocks: (TrackedAudio | null)[], source: "microphone" | "system") =>
  blocks.reduce(
    (sum, block) => sum + (block?.[source]?.filter((sample) => sample !== 0).length ?? 0),
    0,
  );

// protects=both sides of a long call are transcribed when their devices' clocks part; fails_when=the slower device's samples come after its block went out, and its words are lost
test("a source further behind than the blocks wait still joins them while it gives audio", () => {
  const tracks = createTracks(0);
  const silence = new Int16Array(1600);
  const out: (TrackedAudio | null)[] = [];
  // The microphone gives 99 ms of sound for each 100 ms of the other's: 600 ms behind in the end.
  for (let each = 0; each < 600; each++) {
    out.push(tracks.add("system", silence, each * 100));
    out.push(tracks.add("microphone", tone(1584), each * 99));
  }
  out.push(tracks.flush());
  expect(heard(out, "microphone")).toBe(600 * 1584);
});

// protects=the other side goes on being transcribed when a device stops; fails_when=blocks wait for a source that gives nothing any more
test("a source that stops holds the other back for a moment only", () => {
  const tracks = createTracks(0);
  tracks.add("microphone", tone(1600), 0);
  const out = Array.from({ length: 10 }, (_, each) => tracks.add("system", tone(1600), each * 100));
  expect(heard(out, "system")).toBeGreaterThanOrEqual(1600 * 6);
});

// protects=a microphone switched off during a call on speakers stays silent on the User's track; fails_when=the echo it no longer hears is taken out of nothing, and the others' voices are read as the User's
test("a microphone that hears nothing any more gives nothing, whatever the others say", () => {
  const tracks = createTracks(0);
  const { next } = random(5203);
  const voice = Int16Array.from({ length: 16_000 * 8 }, () => (next() - 0.5) * 8000);
  const out: (TrackedAudio | null)[] = [];
  for (let at = 0; at < voice.length; at += 1600) {
    const said = voice.subarray(at, at + 1600);
    out.push(tracks.add("system", said, at / 16));
    const echo = said.map((sample) => (at < voice.length / 2 ? sample / 2 : 0));
    out.push(tracks.add("microphone", echo, at / 16));
  }
  const after = out.filter((block) => block !== null && block.atMs >= 4000 + 16);
  expect(heard(after, "system")).toBeGreaterThan(16_000 * 3);
  expect(heard(after, "microphone")).toBe(0);
});

// protects=the others' words stay at their times when their sound stops around the User's pause; fails_when=the pause is left out of their track, and their lines are early and play something else
test.each([true, false])(
  "a pause nothing came in is in the others' track (heard: %s)",
  (called) => {
    const tracks = createTracks(0);
    if (called) tracks.add("system", tone(1600), 0);
    tracks.add("microphone", tone(1600), 0);
    tracks.pauseMicrophone(1000);
    const pause = tracks.resumeMicrophone(31_000);
    expect(pause && [pause.atMs + pause.lengthMs, pause.microphone]).toEqual(
      called ? [31_000, null] : null,
    );
    expect(tracks.add("microphone", tone(16_000), 31_000)).toMatchObject({ atMs: 31_000 });
  },
);

// protects=the others are heard all through the User's pause, its end too; fails_when=their sound still on its way when the microphone is back is skipped
test("what the others say as the microphone comes back is all in their track", () => {
  const tracks = createTracks(0);
  const out = [tracks.add("system", tone(1600), 0), tracks.pauseMicrophone(100)];
  out.push(tracks.add("system", tone(1600), 100), tracks.resumeMicrophone(290));
  out.push(tracks.add("system", tone(1600), 200), tracks.add("microphone", tone(1600), 290));
  out.push(tracks.flush());
  expect(heard(out, "system")).toBe(4800);
});

// protects=no line of the User's touches the time their microphone was paused; fails_when=their track starts before the resume, where the other side's sound had got to
test("the microphone's track starts at the resume, however far the others' sound had come", () => {
  const tracks = createTracks(0);
  tracks.add("system", tone(1600), 0);
  tracks.pauseMicrophone(100);
  const out = [tracks.add("system", tone(1600), 100), tracks.resumeMicrophone(290)];
  out.push(tracks.add("microphone", tone(2720), 290), tracks.add("system", tone(1600), 200));
  out.push(tracks.pauseMicrophone(460), tracks.flush());
  const heardIn = out.filter((block) => block?.microphone);
  expect(heardIn[0]?.microphoneAtMs).toBe(290);
  expect(heardIn[0]?.microphone?.every((sample) => sample !== 0)).toBe(true);
  expect(heard(out, "microphone")).toBe(2720);
  expect(heard(out, "system")).toBe(3200);
});

// protects=the Transcript never shows a line of the User's inside a stretch it marks as paused; fails_when=the first line after a resume starts where the other side's sound had got to
test.each([50, 170, 290])(
  "a line said at once after a resume is outside the pause (the others' sound %i ms behind)",
  async (behind) => {
    const { core, clock, record, id } = await recordingCall();
    await core.setMeetingMicrophone({ meetingId: id, paused: true });
    record(2 * SECOND, ["system"]);
    clock.advance(behind);
    await core.setMeetingMicrophone({ meetingId: id, paused: false });
    record(4 * SECOND);
    await core.stopMeeting(id);
    const { savedPath } = await until(core, id, ({ state }) => state === "saved");
    const { cues, gaps } = readVtt(readFileSync(savedPath as string, "utf8"));
    const resumedAt = 8 * SECOND + behind;
    expect(gaps).toContainEqual({ fromMs: 6 * SECOND, toMs: resumedAt, reason: "muted" });
    const mine = cues.filter((cue) => cue.speaker === "Me" && cue.endMs > 6 * SECOND);
    expect(mine.length).toBeGreaterThan(0);
    expect(mine.filter((cue) => cue.startMs < resumedAt)).toEqual([]);
  },
);

// protects=the microphone's words stay at their times and in the Transcript after a short gap in its sound; fails_when=a gap under a second moves everything the microphone hears after it
test("a gap of 600 ms in the microphone's sound is a gap in its audio", async () => {
  const { core, clock, record, dataDir, id } = await recordingCall();
  clock.advance(600);
  record(4 * SECOND);
  await core.stopMeeting(id);
  expect(audioPartsOf(dataDir, id).filter((part) => part.startsWith("microphone"))).toEqual([
    "microphone@0+6",
    "microphone@6.6+4",
  ]);
});

// protects=the Transcript says from when to when a source was gone, whichever it is and whether or not it comes back; fails_when=words said meanwhile are missing and nothing says so
test.each([
  ["microphone", true],
  ["microphone", false],
  ["system", true],
  ["system", false],
] as const)("the %s gone for five seconds is a gap (comes back: %s)", async (source, back) => {
  const { capture, record, gaps } = await recordingCall();
  capture.report(source, "ended");
  record(
    5 * SECOND,
    BOTH.filter((each) => each !== source),
  );
  if (back) {
    capture.report(source, "recording");
    record(4 * SECOND);
  }
  expect(await gaps()).toEqual([{ fromMs: 6000, toMs: 11_000, reason: "stalled" }]);
});

// protects=the whole time without the User's words is a gap, also when the microphone was open and silent before it went; fails_when=only the part it was open for is listed
test("a microphone that gave nothing, went and came back is one gap", async () => {
  const dataDir = await createTempDataFolder();
  const { core, capture, record } = await transcribingCore(dataDir);
  const { id } = await core.createMeeting();
  await core.startMeeting({ meetingId: id });
  record(3 * SECOND, ["system"]);
  capture.report("microphone", "ended");
  record(4 * SECOND, ["system"]);
  capture.report("microphone", "recording");
  record(6 * SECOND);
  await core.stopMeeting(id);
  const { savedPath } = await until(core, id, ({ state }) => state === "saved");
  expect(readVtt(readFileSync(savedPath as string, "utf8")).gaps).toEqual([
    { fromMs: 0, toMs: 7000, reason: "stalled" },
  ]);
});

// protects=a microphone plugged in again after hours is transcribed on, at its time; fails_when=the hours are read as silence, a gigabyte of it, or the lines after them are put before them
test("what is said after two hours without any sound is at its time", async () => {
  const dataDir = await createTempDataFolder();
  const { core, clock, capture, record } = await transcribingCore(dataDir);
  const { id } = await core.createMeeting();
  await core.startMeeting({ meetingId: id, systemAudio: false });
  record(6 * SECOND, ["microphone"]);
  await until(core, id, (transcript) => transcript.lines >= 2);
  capture.report("microphone", "ended");
  clock.advance(2 * HOUR);
  capture.report("microphone", "recording");
  record(6 * SECOND, ["microphone"]);
  await core.stopMeeting(id);
  const { savedPath } = await until(core, id, ({ state }) => state === "saved");
  const { cues, gaps } = readVtt(readFileSync(savedPath as string, "utf8"));
  const back = 6 * SECOND + 2 * HOUR;
  expect(gaps).toEqual([{ fromMs: 6 * SECOND, toMs: back, reason: "stalled" }]);
  expect(cues.map(({ startMs }) => startMs >= back)).toEqual([
    false,
    false,
    false,
    true,
    true,
    true,
  ]);
});

// protects=a Meeting is as long as it lasted, and its audio is kept for the day that was promised, whatever the computer's clock is set to; fails_when=a clock set a day on during a call adds a day of silence to it, or its audio goes at once
test.each([1, -1])("the clock set a day off (%i) during a call changes nothing", async (sign) => {
  const dataDir = await createTempDataFolder();
  const clock = manualClock();
  let elapsedMs = 0;
  const capture = createFakeCapture({ now: () => clock.now().getTime() });
  const { core } = await transcribingCore(dataDir, {
    clock,
    audioCapture: Object.assign(capture, { elapsed: () => elapsedMs }),
  });
  const { id } = await core.createMeeting();
  await core.startMeeting({ meetingId: id });
  const goOn = (seconds: number) => {
    for (let each = 0; each < seconds; each++) {
      clock.advance(SECOND);
      elapsedMs += SECOND;
      for (const source of BOTH) capture.push(source, SECOND);
    }
  };
  goOn(10);
  clock.advance(sign * DAY);
  goOn(10);
  await core.stopMeeting(id);
  expect(audioPartsOf(dataDir, id)).toEqual([
    "microphone@0+10",
    "system@0+10",
    "microphone@10+10",
    "system@10+10",
  ]);
  const { audio, recordedMs } = await meetingNow(core, id);
  expect(recordedMs).toBe(20 * SECOND);
  expect(Date.parse(audio.expiresAt as string)).toBe(clock.now().getTime() + DAY);
});

// protects=a call on a device whose clock runs slow says nothing is missing, and its sound is put right between words; fails_when=the second it is behind after hours is listed as one the capture stalled in, or its sound starts again in the middle of speech; no_claim=a device that skips
test.each(BOTH)("a slow clock of the %s isn't a gap in the call", async (slow) => {
  const dataDir = await createTempDataFolder();
  const clock = manualClock();
  let hear: AudioSink["audio"] = () => {};
  const { core } = await transcribingCore(dataDir, {
    clock,
    audioCapture: {
      systemAudio: true,
      start(_request, given) {
        hear = given.audio;
        for (const source of BOTH) given.state(source, "recording");
        return { setMicrophone() {}, async stop() {} };
      },
      async openSettings() {},
    },
  });
  const { id } = await core.createMeeting();
  await core.startMeeting({ meetingId: id });
  // It is behind after seconds as it is after hours.
  for (let second = 0; second < 25; second++) {
    clock.advance(SECOND);
    for (const source of BOTH) {
      const samples = source === slow ? 15_200 : 16_000;
      const quiet = source === slow && second === 11;
      hear(source, quiet ? new Int16Array(samples) : tone(samples), clock.now().getTime());
    }
  }
  await core.stopMeeting(id);
  const { savedPath } = await until(core, id, ({ state }) => state === "saved");
  expect(readVtt(readFileSync(savedPath as string, "utf8")).gaps).toEqual([]);
  const parts = listParts(meetingFolder(dataDir, id)).filter(({ source }) => source === slow);
  expect(parts.map(({ offsetMs }) => offsetMs)).toEqual([50, 10_050, 11_050, 21_050]);
});

// protects=hours on two devices whose clocks part end with no gap, and one side's last part that wasn't saved is still one; fails_when=the seconds between the two sides' ends are listed; no_claim=clocks further apart than 300 ppm
test("after three hours one side's sound may end two seconds before the other's", () => {
  const end = 3 * HOUR;
  const ended = (source: AudioSource, durationMs: number) => ({ source, offsetMs: 0, durationMs });
  const missing = (systemMs: number) =>
    withoutAudio(
      { fromMs: end - 60 * SECOND, toMs: end },
      [ended("microphone", end), ended("system", systemMs)],
      [],
      BOTH,
    );
  expect(missing(end - 2 * SECOND)).toEqual([]);
  expect(missing(end - 10 * SECOND)).toEqual([{ fromMs: end - 10 * SECOND, toMs: end }]);
});

const line = (startMs: number, endMs: number, text: string, speaker = "Them"): Cue => ({
  startMs,
  endMs,
  text,
  speaker,
});

// protects=a part of one side that couldn't be saved while the other side's was is said in the Transcript; fails_when=that side's words are gone with nothing to say so, as the other side has audio there
test("one side's lost part is a gap, though the other side has audio", async () => {
  const loads = Promise.withResolvers<void>();
  const dataDir = await createTempDataFolder();
  const { core, record } = await transcribingCore(dataDir, { loads: loads.promise });
  const { id } = await core.createMeeting();
  await core.startMeeting({ meetingId: id });
  record(90 * SECOND);
  await core.stopMeeting(id);
  rmSync(join(meetingFolder(dataDir, id), "microphone-0000010000.wav"));
  loads.resolve();
  const { savedPath } = await until(core, id, ({ state }) => state === "saved");
  const { gaps } = readVtt(readFileSync(savedPath as string, "utf8"));
  expect(gaps).toEqual([{ fromMs: 10_000, toMs: 20_000, reason: "uncaptured" }]);
});

// protects=a side with no audio before it was first recorded, or in a stretch a gap explains already, is no loss; fails_when=a computer's sound that starts late is listed as missing from the start
test("only a hole in a side's own recording is a loss", () => {
  const part = (source: "microphone" | "system", offsetMs: number) => ({
    source,
    offsetMs,
    durationMs: 10_000,
  });
  const microphone = [0, 10_000, 20_000, 30_000].map((at) => part("microphone", at));
  const whole = { fromMs: 0, toMs: 40_000 };
  const late = [...microphone, part("system", 20_000), part("system", 30_000)];
  expect(withoutAudio(whole, late, [], BOTH)).toEqual([]);
  const holed = [...microphone, part("system", 0), part("system", 20_000), part("system", 30_000)];
  const hole = { fromMs: 10_000, toMs: 20_000 };
  expect(withoutAudio(whole, holed, [], BOTH)).toEqual([hole]);
  expect(withoutAudio(whole, holed, [], ["microphone"])).toEqual([]);
  const ended = [...microphone, part("system", 0)];
  expect(withoutAudio(whole, ended, [], BOTH)).toEqual([{ fromMs: 10_000, toMs: 40_000 }]);
  expect(withoutAudio(whole, holed, [{ ...hole, reason: "stalled" }], BOTH)).toEqual([]);
});

// protects=a line read again after the call is there once, and two people who say the same are both there; fails_when=a one-word line is doubled when its second reading starts a little earlier, the end of a line is there twice after a crash, one line's words are there again as the two they first came in, its end stays beside the whole of it, a word said after it is dropped, the User's word goes with an echo that is left out, or a service's second copy of a line is kept
test("a line said already is known by its words and its time", () => {
  const said = [line(5000, 5200, "Exactly.")];
  expect(alreadySaid(said, line(4750, 5200, "Exactly."))).toBe(true);
  expect(alreadySaid(said, line(7000, 7200, "Exactly."))).toBe(false);
  expect(alreadySaid(said, line(5000, 5200, "Exactly.", "Me"))).toBe(false);
  const long = [line(5000, 9200, "They still wait for order 12. Go on.")];
  expect(alreadySaid(long, line(8800, 9200, "Go on."))).toBe(true);
  expect(alreadySaid(long, line(8800, 9200, "On order."))).toBe(false);
  const chinese = [line(11_088, 12_768, "收到第1515号工单，六月第一周开始。")];
  expect(alreadySaid(chinese, line(11_792, 12_772, "号工单，六月第一周开始。"))).toBe(true);
  const two = [line(1500, 4040, "They paid for draft 17."), line(4450, 5800, "The office asked")];
  const whole = "They paid for draft 17. The office asked";
  expect(alreadySaid(two, line(1500, 6000, whole))).toBe(true);
  expect(alreadySaid(two, line(1500, 7500, `${whole} twice about room 18.`))).toBe(false);
  const short = [line(5000, 6000, "We need to send the final report.")];
  const longer = line(5000, 9000, "We need to send the final report tomorrow.");
  expect(alreadySaid(short, longer)).toBe(false);
  expect(piecesOf(longer, short)).toEqual(short);
  const pieces = [
    line(1800, 2000, "agree."),
    line(2600, 2800, "agree."),
    line(1800, 2000, "agree.", "Me"),
  ];
  expect(piecesOf(line(1500, 2000, "I agree."), pieces)).toEqual(pieces.slice(0, 1));
  expect(piecesOf(line(1500, 2000, "I see."), pieces)).toEqual([]);
  const plan = "we should approve this plan and ship the release today";
  const both = [line(0, 1000, "Yes.", "Me"), line(0, 10_000, `${plan}.`)];
  expect(piecesOf(line(0, 10_000, `Yes, ${plan}.`, "Me"), both)).toEqual([]);
  expect(sentAlready(said, line(5000, 5200, "Exactly."))).toBe(true);
  expect(sentAlready(said, line(5000, 5200, "Exactly.", "Speaker 2"))).toBe(false);
  expect(sentAlready(said, line(5100, 5300, "Exactly."))).toBe(false);
});
