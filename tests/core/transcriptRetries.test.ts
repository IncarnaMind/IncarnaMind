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

/**
 * A Meeting whose engine breaks mid-call and can't start again, so its Transcript fails at Stop,
 * with the clock and the minute's sweep in the test's hands.
 */
async function failedAtStop() {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  const engine = { failing: false, built: 0 };
  const recording = await transcribingCore(await createTempDataFolder(), {
    engineFactory: async () => {
      engine.built++;
      if (engine.failing) throw new Error("The speech engine stopped.");
      return createFakeSpeechEngine();
    },
  });
  const { core, record, engineHost, clock } = recording;
  const meeting = await core.createMeeting();
  await core.startMeeting({ meetingId: meeting.id });
  record(5 * SECOND);
  await until(core, meeting.id, (transcript) => transcript.lines >= 2);
  engine.failing = true;
  engineHost.crash();
  record(6 * SECOND);
  await core.stopMeeting(meeting.id);
  await until(core, meeting.id, (transcript) => transcript.state === "failed");
  /** Moves the clock on by `ms`, then lets the minute's sweep run once. */
  const later = (ms: number) => {
    clock.advance(ms);
    vi.advanceTimersByTime(MINUTE);
  };
  return { core, meetingId: meeting.id, engine, later };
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
});
