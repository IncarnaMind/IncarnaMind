import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { readTranscriptFiles } from "../../src/core/meetings/transcriptFiles";
import { lineKey, speakerMark } from "../../src/shared/speakers";
import { createTempDataFolder, manualClock } from "../helpers/core";
import {
  audioPartsOf,
  fakeSeparator,
  savedCues,
  toldCues,
  transcribingCore,
  until,
} from "../helpers/transcription";

const SECOND = 1000;

function pushRoom(
  recording: Awaited<ReturnType<typeof transcribingCore>>,
  durationMs: number,
): void {
  for (let ms = 0; ms < durationMs; ms += 100) {
    recording.clock.advance(100);
    recording.capture.push("microphone", 100, false);
    recording.capture.push("system", 100, true);
  }
}

function pushCall(
  recording: Awaited<ReturnType<typeof transcribingCore>>,
  durationMs: number,
): void {
  for (let ms = 0; ms < durationMs; ms += 100) {
    recording.clock.advance(100);
    recording.capture.push("microphone", 100, false);
    recording.capture.push("system", 100, false);
  }
}

describe("earlier stopped lines keep their speakers when a room Meeting resumes with computer sound", {
  timeout: 60_000,
}, () => {
  // protects=stopping a room Meeting, setting User speaker names, and resuming with computer sound keeps earlier lines' speakers and User names intact while renaming pre-call lines in the resumed recording to Me; fails_when=heardCall rewrites earlier stopped cues to Me or drops User names
  test("a room Meeting stopped, named by the User, then resumed with computer sound keeps earlier lines and names", async () => {
    const dataDir = await createTempDataFolder();
    const recording = await transcribingCore(dataDir, { capture: { systemAudio: true } });
    try {
      const meeting = await recording.core.createMeeting();
      await recording.core.startMeeting({ meetingId: meeting.id });
      pushRoom(recording, 6 * SECOND);
      await until(recording.core, meeting.id, ({ lines }) => lines >= 2);
      await recording.core.stopMeeting(meeting.id);
      const stopped = await until(recording.core, meeting.id, ({ state }) => state === "saved");
      const firstCues = await savedCues(recording.core, meeting.id);
      expect(firstCues.length).toBeGreaterThanOrEqual(2);
      expect(firstCues.every((cue) => cue.speaker === "Speaker ?")).toBe(true);

      const firstLine = firstCues[0];
      expect(firstLine?.speaker).toBe("Speaker ?");
      await recording.core.setTranscriptSpeakers({
        documentId: stopped.documentId as string,
        speakers: {
          labels: { "Speaker ?": "Alice", "Speaker 1": "Bob" },
          lines: { [lineKey(Math.round(firstLine?.startMs ?? 0), "Speaker ?")]: "Speaker 1" },
        },
      });

      await recording.core.resumeMeeting(meeting.id);
      // Speak on the microphone first before computer sound arrives in the resumed recording.
      pushRoom(recording, 3 * SECOND);
      await until(recording.core, meeting.id, ({ lines }) => lines > firstCues.length);
      pushCall(recording, 6 * SECOND);
      await recording.core.stopMeeting(meeting.id);
      await until(recording.core, meeting.id, ({ state }) => state === "saved");

      const all = await savedCues(recording.core, meeting.id);
      const earlier = all.filter((cue) => cue.startMs < 6 * SECOND);
      const resumed = all.filter((cue) => cue.startMs >= 6 * SECOND);
      expect(earlier.map((cue) => cue.speaker)).toEqual(firstCues.map(() => "Speaker ?"));
      expect(resumed.some((cue) => cue.speaker === "Me" && cue.startMs < 9 * SECOND)).toBe(true);
      expect(resumed.some((cue) => cue.speaker === "Them")).toBe(true);
      expect(resumed.every((cue) => cue.speaker === "Me" || cue.speaker === "Them")).toBe(true);

      const doc = (await recording.core.listDocuments()).find(
        (each) => each.id === stopped.documentId,
      );
      const earlierShown = earlier.map((cue) =>
        speakerMark(doc?.speakers, cue.startMs, cue.speaker as string),
      );
      expect(earlierShown[0]).toBe("Bob");
      expect(earlierShown.slice(1).every((name) => name === "Alice")).toBe(true);

      const stateJson = JSON.parse(
        readFileSync(join(dataDir, "Transcripts", `${meeting.id}.json`), "utf8"),
      ) as { roomBeforeMs?: number };
      expect(stateJson.roomBeforeMs).toBe(6 * SECOND);
    } finally {
      await recording.core.close();
    }
  });

  // protects=when a stopped room Meeting without User names resumes with computer sound and a speaker pass runs, the call speaker pass leaves earlier room lines untouched while separating the call's speakers; fails_when=the call speaker pass relabels earlier room lines as Them or Speaker ?
  test("the call speaker pass after resume leaves earlier stopped room lines untouched", async () => {
    const dataDir = await createTempDataFolder();
    let passCalls = 0;
    const base = fakeSeparator().separator;
    const recording = await transcribingCore(dataDir, {
      capture: { systemAudio: true },
      speakerSeparator: {
        separate: async (input) => {
          passCalls++;
          // First pass (room) returns no turns so earlier room lines stay unnamed; second pass (call) separates system voices.
          if (passCalls === 1) return [];
          return base.separate(input);
        },
      },
    });
    try {
      const meeting = await recording.core.createMeeting();
      await recording.core.startMeeting({ meetingId: meeting.id });
      pushRoom(recording, 6 * SECOND);
      await until(recording.core, meeting.id, ({ lines }) => lines >= 2);
      await recording.core.stopMeeting(meeting.id);
      await until(
        recording.core,
        meeting.id,
        ({ state, separating }) => state === "saved" && !separating,
      );

      await recording.core.resumeMeeting(meeting.id);
      pushCall(recording, 6 * SECOND);
      await recording.core.stopMeeting(meeting.id);
      await until(
        recording.core,
        meeting.id,
        ({ state, separating }) => state === "saved" && !separating,
      );

      const told = await toldCues(recording.core, meeting.id);
      const earlier = told.filter((cue) => cue.startMs < 6 * SECOND);
      const resumed = told.filter((cue) => cue.startMs >= 6 * SECOND);
      expect(passCalls).toBe(2);
      expect(earlier.length).toBeGreaterThanOrEqual(2);
      expect(earlier.every((cue) => cue.speaker === "Speaker ?")).toBe(true);
      expect(resumed.some((cue) => cue.speaker === "Me")).toBe(true);
      expect(
        resumed.some(
          (cue) =>
            cue.speaker === "Speaker 1" || cue.speaker === "Speaker 2" || cue.speaker === "Them",
        ),
      ).toBe(true);
    } finally {
      await recording.core.close();
    }
  });

  // protects=two consecutive resumes advance the speaker boundary so lines from both earlier stopped stretches keep who said them when computer sound arrives in the third; fails_when=the second stretch is renamed to Me
  test("two resumes keep speakers from both earlier stopped stretches", async () => {
    const dataDir = await createTempDataFolder();
    const recording = await transcribingCore(dataDir, { capture: { systemAudio: true } });
    try {
      const meeting = await recording.core.createMeeting();
      await recording.core.startMeeting({ meetingId: meeting.id });
      pushRoom(recording, 6 * SECOND);
      await until(recording.core, meeting.id, ({ lines }) => lines >= 2);
      await recording.core.stopMeeting(meeting.id);
      await until(recording.core, meeting.id, ({ state }) => state === "saved");

      await recording.core.resumeMeeting(meeting.id);
      pushRoom(recording, 6 * SECOND);
      await until(recording.core, meeting.id, ({ lines }) => lines >= 4);
      await recording.core.stopMeeting(meeting.id);
      await until(recording.core, meeting.id, ({ state }) => state === "saved");

      await recording.core.resumeMeeting(meeting.id);
      pushRoom(recording, 3 * SECOND);
      pushCall(recording, 6 * SECOND);
      await recording.core.stopMeeting(meeting.id);
      await until(recording.core, meeting.id, ({ state }) => state === "saved");

      const all = await savedCues(recording.core, meeting.id);
      const beforeSecondResume = all.filter((cue) => cue.startMs < 12 * SECOND);
      const thirdStretch = all.filter((cue) => cue.startMs >= 12 * SECOND);
      expect(beforeSecondResume.some((cue) => cue.startMs < 6 * SECOND)).toBe(true);
      expect(beforeSecondResume.some((cue) => cue.startMs >= 6 * SECOND)).toBe(true);
      expect(beforeSecondResume.every((cue) => cue.speaker === "Speaker ?")).toBe(true);
      expect(thirdStretch.some((cue) => cue.speaker === "Me" && cue.startMs < 15 * SECOND)).toBe(
        true,
      );
      expect(thirdStretch.some((cue) => cue.speaker === "Them")).toBe(true);
    } finally {
      await recording.core.close();
    }
  });

  // protects=restarting in the middle of one recording (not stopped) still renames earlier microphone lines to Me when computer sound arrives (#2305), while a restart mid-resumed-recording still protects lines from before the earlier Stop; fails_when=a mid-recording restart sets a boundary or loses an earlier boundary
  test("a restart in the middle of one recording still renames earlier lines to Me", async () => {
    const dataDir = await createTempDataFolder();
    const clock = manualClock();
    const first = await transcribingCore(dataDir, { clock, capture: { systemAudio: true } });
    const meeting = await first.core.createMeeting();
    await first.core.startMeeting({ meetingId: meeting.id });
    first.record(6 * SECOND, ["microphone"]);
    await until(first.core, meeting.id, ({ lines }) => lines >= 2);
    // Restart mid-recording without Stop.
    await first.core.close();

    const second = await transcribingCore(dataDir, { clock, capture: { systemAudio: true } });
    try {
      await second.core.resumeMeeting(meeting.id);
      second.record(6 * SECOND);
      await until(second.core, meeting.id, ({ lines }) => lines >= 4);
      await second.core.stopMeeting(meeting.id);
      await until(second.core, meeting.id, ({ state }) => state === "saved");

      const all = await savedCues(second.core, meeting.id);
      const beforeRestart = all.filter((cue) => cue.startMs < 6 * SECOND);
      expect(beforeRestart.length).toBeGreaterThanOrEqual(2);
      expect(beforeRestart.map((cue) => cue.speaker)).toEqual(beforeRestart.map(() => "Me"));
      expect(all.some((cue) => cue.speaker === "Them")).toBe(true);
    } finally {
      await second.core.close();
    }
  });

  // protects=restarting mid-recording after a Stop and Resume keeps the earlier stopped recording's speakers while still renaming the resumed recording's pre-call lines to Me; fails_when=the restart clears roomBeforeMs or stops renaming the resumed recording's own pre-call lines
  test("a restart mid-resumed-recording keeps earlier stopped lines and renames the resumed recording's pre-call lines", async () => {
    const dataDir = await createTempDataFolder();
    const clock = manualClock();
    const first = await transcribingCore(dataDir, { clock, capture: { systemAudio: true } });
    const meeting = await first.core.createMeeting();
    await first.core.startMeeting({ meetingId: meeting.id });
    first.record(6 * SECOND, ["microphone"]);
    await until(first.core, meeting.id, ({ lines }) => lines >= 2);
    await first.core.stopMeeting(meeting.id);
    await until(first.core, meeting.id, ({ state }) => state === "saved");

    await first.core.resumeMeeting(meeting.id);
    first.record(4 * SECOND, ["microphone"]);
    await until(first.core, meeting.id, ({ lines }) => lines >= 3);
    // Restart mid-recording without stopping the resumed stretch.
    await first.core.close();

    const second = await transcribingCore(dataDir, { clock, capture: { systemAudio: true } });
    try {
      await second.core.resumeMeeting(meeting.id);
      second.record(6 * SECOND);
      await until(second.core, meeting.id, ({ lines }) => lines >= 5);
      await second.core.stopMeeting(meeting.id);
      await until(second.core, meeting.id, ({ state }) => state === "saved");

      const all = await savedCues(second.core, meeting.id);
      const stoppedBefore = all.filter((cue) => cue.startMs < 6 * SECOND);
      const resumedBeforeRestart = all.filter(
        (cue) => cue.startMs >= 6 * SECOND && cue.startMs < 10 * SECOND,
      );
      expect(stoppedBefore.length).toBeGreaterThanOrEqual(2);
      expect(stoppedBefore.every((cue) => cue.speaker === "Speaker ?")).toBe(true);
      expect(resumedBeforeRestart.length).toBeGreaterThanOrEqual(1);
      expect(resumedBeforeRestart.every((cue) => cue.speaker === "Me")).toBe(true);
      expect(all.some((cue) => cue.speaker === "Them")).toBe(true);
    } finally {
      await second.core.close();
    }
  });

  // protects=state files without roomBeforeMs behave as today and state files with roomBeforeMs or unknown fields load cleanly without migration; fails_when=missing or extra fields break reading or change existing behavior
  test("state files without roomBeforeMs and state files with extra fields read cleanly", async () => {
    const folder = await createTempDataFolder();
    writeFileSync(
      join(folder, "older.json"),
      JSON.stringify({ documentId: null, doneMs: 4000, pending: [], savedPath: null }),
    );
    const older = readTranscriptFiles(folder, "older");
    expect(older.saved.roomBeforeMs).toBeUndefined();
    expect(older.saved.doneMs).toBe(4000);

    // Simulating an older app reading a state file with roomBeforeMs (or an extra field):
    // readTranscriptFiles parses and spreads JSON without rejecting unknown fields.
    writeFileSync(
      join(folder, "newer.json"),
      JSON.stringify({
        documentId: null,
        doneMs: 8000,
        pending: [],
        savedPath: null,
        roomBeforeMs: 6000,
        futureField: { ignored: true },
      }),
    );
    const newer = readTranscriptFiles(folder, "newer");
    expect(newer.saved.doneMs).toBe(8000);
    expect(newer.saved.roomBeforeMs).toBe(6000);
  });

  // protects=when a merged pending catch-up range spans a Stop/Resume boundary (e.g. engine failed during both stretches), catch-up keeps room labels before roomBeforeMs and labels resumed microphone lines Me; fails_when=the whole catch-up stream takes the first audio timestamp's speaker
  test("merged catch-up spanning Stop and Resume keeps earlier room labels and labels resumed microphone Me", async () => {
    const dataDir = await createTempDataFolder();
    let failing = true;
    const { createFakeSpeechEngine } = await import("../../src/core/transcription/fake");
    const recording = await transcribingCore(dataDir, {
      capture: { systemAudio: true },
      engineFactory: async () => {
        if (failing) throw new Error("Engine unavailable.");
        return createFakeSpeechEngine();
      },
    });
    try {
      const meeting = await recording.core.createMeeting();
      await recording.core.startMeeting({ meetingId: meeting.id });
      pushRoom(recording, 6 * SECOND);
      await recording.core.stopMeeting(meeting.id);
      await until(recording.core, meeting.id, ({ problem }) => problem?.kind === "engine");

      await recording.core.resumeMeeting(meeting.id);
      pushCall(recording, 6 * SECOND);
      await recording.core.stopMeeting(meeting.id);
      await until(recording.core, meeting.id, ({ problem }) => problem?.kind === "engine");

      // Engine becomes available and Retry transcribes the merged [0, 12000] range.
      failing = false;
      await recording.core.retryTranscript(meeting.id);
      await until(recording.core, meeting.id, ({ state }) => state === "saved");

      const all = await savedCues(recording.core, meeting.id);
      const beforeBoundary = all.filter(
        (cue) => cue.startMs < 6 * SECOND && cue.speaker !== "Them",
      );
      const afterBoundary = all.filter((cue) => cue.startMs >= 6 * SECOND);
      expect(beforeBoundary.length).toBeGreaterThanOrEqual(2);
      expect(beforeBoundary.every((cue) => cue.speaker === "Speaker ?")).toBe(true);
      expect(afterBoundary.some((cue) => cue.speaker === "Me")).toBe(true);
      expect(all.some((cue) => cue.speaker === "Them" && cue.endMs > 6 * SECOND)).toBe(true);
      expect(afterBoundary.every((cue) => cue.speaker === "Me" || cue.speaker === "Them")).toBe(
        true,
      );
    } finally {
      await recording.core.close();
    }
  });

  test("catch-up keeps the call side after room audio ends before Stop", async () => {
    const dataDir = await createTempDataFolder();
    let failing = true;
    const { createFakeSpeechEngine } = await import("../../src/core/transcription/fake");
    const recording = await transcribingCore(dataDir, {
      capture: { systemAudio: true },
      engineFactory: async () => {
        if (failing) throw new Error("Engine unavailable.");
        return createFakeSpeechEngine();
      },
    });
    try {
      const meeting = await recording.core.createMeeting();
      await recording.core.startMeeting({ meetingId: meeting.id });
      pushRoom(recording, 5 * SECOND);
      recording.clock.advance(SECOND);
      await recording.core.stopMeeting(meeting.id);
      await until(recording.core, meeting.id, ({ problem }) => problem?.kind === "engine");
      await recording.core.resumeMeeting(meeting.id);
      pushCall(recording, 6 * SECOND);
      await recording.core.stopMeeting(meeting.id);
      await until(recording.core, meeting.id, ({ problem }) => problem?.kind === "engine");
      const audio = audioPartsOf(dataDir, meeting.id);
      failing = false;
      await recording.core.retryTranscript(meeting.id);
      await until(recording.core, meeting.id, ({ state }) => state === "saved");
      expect(audioPartsOf(dataDir, meeting.id)).toEqual(audio);
      const all = await savedCues(recording.core, meeting.id);
      const room = all.filter((cue) => cue.startMs < 5 * SECOND && cue.speaker !== "Them");
      const call = all.filter((cue) => cue.startMs >= 6 * SECOND);
      expect(room.length).toBeGreaterThan(0);
      expect(room.every((cue) => cue.speaker === "Speaker ?")).toBe(true);
      expect(all.some((cue) => cue.speaker === "Me" && cue.endMs > 6 * SECOND)).toBe(true);
      expect(call.some((cue) => cue.speaker === "Them")).toBe(true);
      expect(call.every((cue) => cue.speaker === "Me" || cue.speaker === "Them")).toBe(true);
    } finally {
      await recording.core.close();
    }
  });

  // protects=a call stopped and resumed before its speaker pass finishes tells apart all other-side lines from 0 s on after the second Stop; fails_when=a boundary set on the call's Stop leaves the first stretch's lines stuck as Them
  test("a call stopped and resumed before its voices are told apart still separates all other-side lines from 0 s on", async () => {
    const dataDir = await createTempDataFolder();
    const base = fakeSeparator().separator;
    let calls = 0;
    let release = () => {};
    const recording = await transcribingCore(dataDir, {
      capture: { systemAudio: true },
      speakerSeparator: {
        separate: async (input) => {
          calls++;
          if (calls === 1) {
            await new Promise<void>((resolve) => {
              release = resolve;
            });
            return [];
          }
          return base.separate(input);
        },
      },
    });
    try {
      const meeting = await recording.core.createMeeting();
      await recording.core.startMeeting({ meetingId: meeting.id });
      pushCall(recording, 8 * SECOND);
      await until(recording.core, meeting.id, ({ lines }) => lines >= 2);
      await recording.core.stopMeeting(meeting.id);
      await until(
        recording.core,
        meeting.id,
        ({ state, separating }) => state === "saved" && separating,
      );
      for (let i = 0; calls === 0 && i < 500; i++) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      await recording.core.resumeMeeting(meeting.id);
      release();
      pushCall(recording, 8 * SECOND);
      await recording.core.stopMeeting(meeting.id);
      await until(
        recording.core,
        meeting.id,
        ({ state, separating }) => state === "saved" && !separating,
      );

      const told = await toldCues(recording.core, meeting.id);
      const beforeStopTheirs = told.filter(
        (cue) => cue.startMs < 8 * SECOND && cue.speaker !== "Me",
      );
      const afterStopTheirs = told.filter(
        (cue) => cue.startMs >= 8 * SECOND && cue.speaker !== "Me",
      );
      expect(beforeStopTheirs.length).toBeGreaterThanOrEqual(2);
      expect(afterStopTheirs.length).toBeGreaterThanOrEqual(2);
      expect(
        beforeStopTheirs.every((cue) => cue.speaker === "Speaker 1" || cue.speaker === "Speaker 2"),
      ).toBe(true);
      expect(
        afterStopTheirs.every((cue) => cue.speaker === "Speaker 1" || cue.speaker === "Speaker 2"),
      ).toBe(true);
      const stateJson = JSON.parse(
        readFileSync(join(dataDir, "Transcripts", `${meeting.id}.json`), "utf8"),
      ) as { roomBeforeMs?: number };
      expect(stateJson.roomBeforeMs).toBeUndefined();
    } finally {
      await recording.core.close();
    }
  });

  // protects=a call whose engine failed across Stop and Resume labels all microphone lines Me on Retry; fails_when=a boundary set on the call's Stop labels the first stretch's microphone lines as Speaker ?
  test("a call whose engine failed across Stop and Resume labels all microphone lines Me on Retry", async () => {
    const dataDir = await createTempDataFolder();
    let failing = true;
    const { createFakeSpeechEngine } = await import("../../src/core/transcription/fake");
    const recording = await transcribingCore(dataDir, {
      capture: { systemAudio: true },
      engineFactory: async () => {
        if (failing) throw new Error("Engine unavailable.");
        return createFakeSpeechEngine();
      },
    });
    try {
      const meeting = await recording.core.createMeeting();
      await recording.core.startMeeting({ meetingId: meeting.id });
      pushCall(recording, 6 * SECOND);
      await recording.core.stopMeeting(meeting.id);
      await until(recording.core, meeting.id, ({ problem }) => problem?.kind === "engine");
      await recording.core.resumeMeeting(meeting.id);
      pushCall(recording, 6 * SECOND);
      await recording.core.stopMeeting(meeting.id);
      await until(recording.core, meeting.id, ({ problem }) => problem?.kind === "engine");

      failing = false;
      await recording.core.retryTranscript(meeting.id);
      await until(recording.core, meeting.id, ({ state }) => state === "saved");

      const all = await savedCues(recording.core, meeting.id);
      const firstStretch = all.filter((cue) => cue.startMs < 6 * SECOND);
      expect(firstStretch.some((cue) => cue.speaker === "Me")).toBe(true);
      expect(firstStretch.some((cue) => cue.speaker === "Them")).toBe(true);
      expect(all.every((cue) => cue.speaker === "Me" || cue.speaker === "Them")).toBe(true);
      const stateJson = JSON.parse(
        readFileSync(join(dataDir, "Transcripts", `${meeting.id}.json`), "utf8"),
      ) as { roomBeforeMs?: number };
      expect(stateJson.roomBeforeMs).toBeUndefined();
    } finally {
      await recording.core.close();
    }
  });

  // protects=room, Stop, call, Stop, call keeps the room boundary at the first Stop instead of advancing it over the first call stretch; fails_when=the second Resume advances the boundary past the first call stretch and prevents its voices from being told apart
  test("room, Stop, call, Stop, call keeps the first room boundary and separates both call stretches", async () => {
    const dataDir = await createTempDataFolder();
    const base = fakeSeparator().separator;
    let calls = 0;
    let release = () => {};
    const recording = await transcribingCore(dataDir, {
      capture: { systemAudio: true },
      speakerSeparator: {
        separate: async (input) => {
          calls++;
          if (calls === 1) return [];
          if (calls === 2) {
            await new Promise<void>((resolve) => {
              release = resolve;
            });
            return [];
          }
          return base.separate(input);
        },
      },
    });
    try {
      const meeting = await recording.core.createMeeting();
      await recording.core.startMeeting({ meetingId: meeting.id });
      pushRoom(recording, 6 * SECOND);
      await until(recording.core, meeting.id, ({ lines }) => lines >= 2);
      await recording.core.stopMeeting(meeting.id);
      await until(
        recording.core,
        meeting.id,
        ({ state, separating }) => state === "saved" && !separating,
      );

      await recording.core.resumeMeeting(meeting.id);
      pushCall(recording, 8 * SECOND);
      await recording.core.stopMeeting(meeting.id);
      await until(
        recording.core,
        meeting.id,
        ({ state, separating }) => state === "saved" && separating,
      );
      for (let i = 0; calls < 2 && i < 500; i++) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      await recording.core.resumeMeeting(meeting.id);
      release();
      pushCall(recording, 8 * SECOND);
      await recording.core.stopMeeting(meeting.id);
      await until(
        recording.core,
        meeting.id,
        ({ state, separating }) => state === "saved" && !separating,
      );

      const told = await toldCues(recording.core, meeting.id);
      const roomPart = told.filter((cue) => cue.startMs < 6 * SECOND);
      const firstCallTheirs = told.filter(
        (cue) => cue.startMs >= 6 * SECOND && cue.startMs < 14 * SECOND && cue.speaker !== "Me",
      );
      const secondCallTheirs = told.filter(
        (cue) => cue.startMs >= 14 * SECOND && cue.speaker !== "Me",
      );
      expect(roomPart.length).toBeGreaterThanOrEqual(2);
      expect(roomPart.every((cue) => cue.speaker === "Speaker ?")).toBe(true);
      expect(firstCallTheirs.length).toBeGreaterThanOrEqual(2);
      expect(secondCallTheirs.length).toBeGreaterThanOrEqual(2);
      expect(
        firstCallTheirs.every((cue) => cue.speaker === "Speaker 1" || cue.speaker === "Speaker 2"),
      ).toBe(true);
      expect(
        secondCallTheirs.every((cue) => cue.speaker === "Speaker 1" || cue.speaker === "Speaker 2"),
      ).toBe(true);
      const stateJson = JSON.parse(
        readFileSync(join(dataDir, "Transcripts", `${meeting.id}.json`), "utf8"),
      ) as { roomBeforeMs?: number };
      expect(stateJson.roomBeforeMs).toBe(6 * SECOND);
    } finally {
      await recording.core.close();
    }
  });
});
