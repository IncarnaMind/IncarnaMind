import { readFileSync } from "node:fs";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { Core } from "../../src/core";
import { MEETING_AUDIO_KEPT_MS } from "../../src/core/api";
import { readVtt } from "../../src/core/documents/formats/vtt";
import { createFakeSpeechEngine } from "../../src/core/transcription/fake";
import { createTempDataFolder } from "../helpers/core";
import { transcribingCore, transcriptOf, until } from "../helpers/transcription";

const SECOND = 1000;
const MINUTE = 60 * SECOND;

afterEach(() => {
  vi.useRealTimers();
});

/** An engine that can be made to fail, or held while it loads, counting each one built. */
function breakableEngine() {
  const engine = { failing: false, built: 0, held: null as Promise<void> | null };
  const engineFactory = async () => {
    engine.built++;
    await engine.held;
    if (engine.failing) throw new Error("The speech engine stopped.");
    return createFakeSpeechEngine();
  };
  return { engine, engineFactory };
}

/** Moves the clock on by `ms`, then lets the minute's sweep run once. */
const laterOn = (clock: { advance(ms: number): void }) => (ms: number) => {
  clock.advance(ms);
  vi.advanceTimersByTime(MINUTE);
};

/**
 * A Meeting whose engine breaks mid-call and can't start again, so its Transcript fails at Stop,
 * with the clock and the minute's sweep in the test's hands. `holdFinish` holds the engine the
 * finish loads, the finish still running when this returns.
 */
async function failedAtStop({ holdFinish }: { holdFinish?: Promise<void> } = {}) {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  const dataDir = await createTempDataFolder();
  const { engine, engineFactory } = breakableEngine();
  const recording = await transcribingCore(dataDir, { engineFactory });
  const { core, record, engineHost, clock } = recording;
  const meeting = await core.createMeeting();
  await core.startMeeting({ meetingId: meeting.id });
  record(5 * SECOND);
  await until(core, meeting.id, (transcript) => transcript.lines >= 2);
  engine.failing = true;
  engineHost.crash();
  record(6 * SECOND);
  if (holdFinish) engine.held = holdFinish;
  const built = engine.built;
  await core.stopMeeting(meeting.id);
  if (holdFinish) await vi.waitFor(() => expect(engine.built).toBe(built + 1));
  else await until(core, meeting.id, (transcript) => transcript.state === "failed");
  return { ...recording, dataDir, meetingId: meeting.id, engine, later: laterOn(clock) };
}

const audioOf = async (core: Core, meetingId: string) =>
  (await core.listMeetings()).find((each) => each.id === meetingId)?.audio;

describe("A Transcript that stopped before the end is finished by the app itself (#687)", () => {
  // protects=a Transcript the engine couldn't finish at Stop is tried again by itself while the app is open, nobody clicking, and is whole while the audio is still kept; fails_when=it waits for Try again or the next start; no_claim=how long a real engine takes to start again.
  test("the engine works again a minute later: the Transcript is whole before its audio is deleted", async () => {
    const { core, meetingId, engine, later } = await failedAtStop();
    engine.failing = false;
    later(MINUTE);
    expect((await transcriptOf(core, meetingId)).state).toBe("failed");
    later(MINUTE);
    const saved = await until(core, meetingId, (transcript) => transcript.state === "saved");
    expect(saved.problem).toBeNull();
    expect(readVtt(readFileSync(saved.savedPath as string, "utf8")).gaps).toEqual([]);
    expect(await audioOf(core, meetingId)).toMatchObject({ kept: true, deletedAt: null });
  });

  // protects=an engine that keeps failing is tried a bounded number of times, spaced out, and once more in the last hour before the audio is due; the audio still goes at its time, and the Transcript is then saved with the stretch it lost marked as a gap whose audio was deleted, with nothing left to try again; fails_when=it is tried in a loop, never tried before the audio goes, the deletion waits, or the Transcript stays failed with a Try again that can do nothing; no_claim=the gap's words on screen, which tests/renderer cover.
  test("an engine that keeps failing is tried three times and once before the audio goes, then saved with the gap", async () => {
    const { core, meetingId, engine, later } = await failedAtStop();
    const afterStop = engine.built;
    const tries = async (count: number) => {
      await vi.waitFor(() => expect(engine.built - afterStop).toBe(count));
      await until(core, meetingId, (transcript) => transcript.state === "failed");
    };

    later(MINUTE);
    await tries(0);
    later(MINUTE);
    await tries(1);
    later(10 * MINUTE);
    await tries(2);
    later(60 * MINUTE);
    await tries(3);
    // Nothing more until the last hour before the audio is due, a day after Stop.
    later(MEETING_AUDIO_KEPT_MS - 133 * MINUTE);
    await tries(3);
    later(2 * MINUTE);
    await tries(4);
    later(30 * MINUTE);
    await tries(4);

    later(31 * MINUTE);
    const saved = await until(core, meetingId, (transcript) => transcript.state === "saved");
    expect(engine.built - afterStop).toBe(4);
    expect(saved.problem).toBeNull();
    expect(await audioOf(core, meetingId)).toMatchObject({ kept: false });
    const gaps = readVtt(readFileSync(saved.savedPath as string, "utf8")).gaps;
    expect(gaps.map((gap) => gap.reason)).toEqual(["lost"]);
  });

  // protects=the spaced tries come about 2, 12 and 72 minutes after Stop, none sooner, so a broken engine isn't built again each minute; fails_when=the waits shrink; no_claim=the last try, which the test above covers.
  test("the spaced tries come about 2, 12 and 72 minutes after Stop, none sooner", async () => {
    const { core, meetingId, engine, later } = await failedAtStop();
    await core.keepMeetingAudio({ meetingId, kept: true });
    const afterStop = engine.built;
    const triesAfter = async (ms: number, count: number) => {
      later(ms);
      await vi.waitFor(() => expect(engine.built - afterStop).toBe(count));
      await until(core, meetingId, (transcript) => transcript.state === "failed");
      expect(engine.built - afterStop).toBe(count);
    };

    await triesAfter(MINUTE, 0);
    await triesAfter(MINUTE, 1);
    await triesAfter(9 * MINUTE, 1);
    await triesAfter(MINUTE, 2);
    await triesAfter(59 * MINUTE, 2);
    await triesAfter(MINUTE, 3);
  });

  // protects=a Transcript finished after its tries is counted afresh when the Meeting is resumed and stops unfinished again, also when no minute's sweep came between the finish and the resume; fails_when=the old count is kept, so the new stretch gets fewer tries or none; no_claim=a real engine.
  test("a resumed Meeting that stops unfinished again gets its three tries afresh", async () => {
    const { core, meetingId, engine, engineHost, later, record } = await failedAtStop();
    await core.keepMeetingAudio({ meetingId, kept: true });
    const afterStop = engine.built;
    const triesAfter = async (ms: number, count: number) => {
      later(ms);
      await vi.waitFor(() => expect(engine.built - afterStop).toBe(count));
      await until(core, meetingId, (transcript) => transcript.state === "failed");
    };
    await triesAfter(MINUTE, 0);
    await triesAfter(MINUTE, 1);
    await triesAfter(10 * MINUTE, 2);
    await triesAfter(60 * MINUTE, 3);
    engine.failing = false;
    await core.retryTranscript(meetingId);
    await until(core, meetingId, (transcript) => transcript.state === "saved");

    await core.resumeMeeting(meetingId);
    record(5 * SECOND);
    await until(core, meetingId, (transcript) => transcript.state === "live");
    engine.failing = true;
    engineHost.crash();
    record(6 * SECOND);
    await core.stopMeeting(meetingId);
    await until(core, meetingId, (transcript) => transcript.state === "failed");
    const afterSecondStop = engine.built;
    later(MINUTE);
    later(MINUTE);
    await vi.waitFor(() => expect(engine.built - afterSecondStop).toBe(1));
  });

  // protects=Try again after the engine failed at Stop finishes the Transcript once the model is ready again; fails_when=it stays in finishing for good, the model's ready never starting the finish; no_claim=a real engine's restart.
  test("Try again after the engine failed finishes the Transcript", async () => {
    const { core, meetingId, engine } = await failedAtStop();
    engine.failing = false;
    await core.retryTranscript(meetingId);
    const saved = await until(core, meetingId, (transcript) => transcript.state === "saved");
    expect(readVtt(readFileSync(saved.savedPath as string, "utf8")).gaps).toEqual([]);
  });

  // protects=Delete now on a Transcript the engine couldn't finish saves it at once with the stretch it lost as a gap, with no engine and no Try again; fails_when=it stays failed, or Try again hangs waiting for an engine with no audio to read; no_claim=the confirmation before Delete now, which the e2e covers.
  test("Delete now saves an unfinished Transcript at once with its gap, with no engine", async () => {
    const { core, meetingId, engine } = await failedAtStop();
    const afterStop = engine.built;
    await core.deleteMeetingAudio(meetingId);
    const saved = await until(core, meetingId, (transcript) => transcript.state === "saved");
    expect(saved.problem).toBeNull();
    expect(engine.built).toBe(afterStop);
    const gaps = readVtt(readFileSync(saved.savedPath as string, "utf8")).gaps;
    expect(gaps.map((gap) => gap.reason)).toEqual(["lost"]);
  });

  // protects=a Transcript left unfinished when the app closed, started again after its audio's day with an engine that still fails, is saved with the stretch it lost as a gap at the next minute; fails_when=it stays failed with a Try again that can do nothing; no_claim=a real engine.
  test("a start after the audio's day with an engine that fails there saves it with the gap at the next minute", async () => {
    const { core, meetingId, dataDir, clock } = await failedAtStop();
    core.close();
    clock.advance(MEETING_AUDIO_KEPT_MS + MINUTE);
    const { engine, engineFactory } = breakableEngine();
    engine.failing = true;
    const restarted = await transcribingCore(dataDir, { engineFactory, clock });
    await vi.waitFor(() => expect(engine.built).toBe(1));
    await until(restarted.core, meetingId, (transcript) => transcript.state === "failed");
    expect(await audioOf(restarted.core, meetingId)).toMatchObject({ kept: false });

    laterOn(clock)(MINUTE);
    const saved = await until(
      restarted.core,
      meetingId,
      (transcript) => transcript.state === "saved",
    );
    expect(saved.problem).toBeNull();
    expect(engine.built).toBe(1);
    const gaps = readVtt(readFileSync(saved.savedPath as string, "utf8")).gaps;
    expect(gaps.map((gap) => gap.reason)).toEqual(["lost"]);
  });

  // protects=audio deleted while the finish is running, which then fails, is saved with the gap at the next minute; fails_when=it waits for a spaced try or stays failed; no_claim=the order on a real engine.
  test("audio deleted while the finish runs, which then fails, is saved with the gap at the next minute", async () => {
    const hold = Promise.withResolvers<void>();
    const { core, meetingId, engine, later } = await failedAtStop({ holdFinish: hold.promise });
    await core.deleteMeetingAudio(meetingId);
    expect((await transcriptOf(core, meetingId)).state).toBe("finishing");
    hold.resolve();
    await until(core, meetingId, (transcript) => transcript.state === "failed");
    const built = engine.built;

    later(MINUTE);
    const saved = await until(core, meetingId, (transcript) => transcript.state === "saved");
    expect(saved.problem).toBeNull();
    expect(engine.built).toBe(built);
    const gaps = readVtt(readFileSync(saved.savedPath as string, "utf8")).gaps;
    expect(gaps.map((gap) => gap.reason)).toEqual(["lost"]);
  });

  // protects=with Keep audio nothing is due, so an engine that keeps failing gets the three spaced tries and no last one; fails_when=it is tried more, or the audio goes; no_claim=the Keep audio line, which the renderer tests cover.
  test("with Keep audio, an engine that keeps failing gets exactly the three spaced tries", async () => {
    const { core, meetingId, engine, later } = await failedAtStop();
    await core.keepMeetingAudio({ meetingId, kept: true });
    const afterStop = engine.built;
    for (const ms of [MINUTE, MINUTE, 10 * MINUTE, 60 * MINUTE]) {
      later(ms);
      await vi.waitFor(() => expect(engine.built - afterStop).toBeLessThanOrEqual(3));
      await until(core, meetingId, (transcript) => transcript.state === "failed");
    }
    expect(engine.built - afterStop).toBe(3);
    for (const ms of [MEETING_AUDIO_KEPT_MS - 2 * 60 * MINUTE, 60 * MINUTE, 60 * MINUTE]) later(ms);
    await until(core, meetingId, (transcript) => transcript.state === "failed");
    expect(engine.built - afterStop).toBe(3);
    expect(await audioOf(core, meetingId)).toMatchObject({ kept: true, deletedAt: null });
  });

  // protects=a spaced try whose time comes while another Meeting records waits for that recording to stop, unused, so an old stretch never competes with the live text of the call under way; fails_when=the try runs during the recording, or the wait uses it up; no_claim=the last try before the audio is due, which runs during a recording by design.
  test("a spaced try waits while another Meeting records, and runs after its Stop without using up a try", async () => {
    const { core, meetingId, engine, later, record } = await failedAtStop();
    const afterStop = engine.built;
    later(MINUTE);
    const next = await core.createMeeting();
    await core.startMeeting({ meetingId: next.id });
    record(3 * SECOND);
    later(MINUTE);
    later(10 * MINUTE);
    expect(engine.built - afterStop).toBe(0);
    expect((await transcriptOf(core, meetingId)).state).toBe("failed");

    await core.stopMeeting(next.id);
    engine.failing = false;
    later(MINUTE);
    const saved = await until(core, meetingId, (transcript) => transcript.state === "saved");
    expect(saved.problem).toBeNull();
    expect(readVtt(readFileSync(saved.savedPath as string, "utf8")).gaps).toEqual([]);
  });
});
