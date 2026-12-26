import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { readVtt } from "../../src/core/documents/formats/vtt";
import { createTempDataFolder } from "../helpers/core";
import { audioPartsOf, transcribingCore, until } from "../helpers/transcription";

const refusal = vi.hoisted(() => ({ path: "" }));
vi.mock("node:fs", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:fs")>();
  return {
    ...real,
    readFileSync: (...args: Parameters<typeof real.readFileSync>) => {
      if (String(args[0]) === refusal.path) {
        throw Object.assign(new Error("The disk refused the read."), { code: "EACCES" });
      }
      return real.readFileSync(...args);
    },
  };
});
afterEach(() => {
  refusal.path = "";
});

describe("a Transcript the disk could not read", { timeout: 60_000 }, () => {
  // protects=Resume after a pause refuses an unreadable Transcript without changing either file or recording, then reads it again on the next press and keeps both stretches and their audio; fails_when=either file is replaced or the next press is refused after the disk is readable.
  test.each(["vtt", "json"])(
    "a refused %s is left alone and the next Resume keeps its lines",
    async (extension) => {
      const dataDir = await createTempDataFolder();
      const first = await transcribingCore(dataDir);
      const meeting = await first.core.createMeeting();
      await first.core.startMeeting({ meetingId: meeting.id });
      first.record(6000);
      await until(first.core, meeting.id, (transcript) => transcript.lines >= 2);
      await first.core.pauseMeeting(meeting.id);
      await until(first.core, meeting.id, (transcript) => transcript.lines >= 6);
      first.core.close();
      const file = (ext: string) => join(dataDir, "Transcripts", `${meeting.id}.${ext}`);
      const vtt = readFileSync(file("vtt"), "utf8");
      const json = readFileSync(file("json"), "utf8");
      refusal.path = file(extension);
      const second = await transcribingCore(dataDir);
      await expect(second.core.resumeMeeting(meeting.id)).rejects.toMatchObject({
        wording: { key: "error.meeting.resumeTranscriptUnreadable" },
      });
      expect(second.capture.running).toBe(false);
      refusal.path = "";
      expect(readFileSync(file("vtt"), "utf8")).toBe(vtt);
      expect(readFileSync(file("json"), "utf8")).toBe(json);
      await second.core.resumeMeeting(meeting.id);
      second.record(6000);
      await until(second.core, meeting.id, (transcript) => transcript.lines >= 8);
      await second.core.stopMeeting(meeting.id);
      const saved = await until(second.core, meeting.id, ({ state }) => state === "saved");
      const lines = readVtt(readFileSync(saved.savedPath as string, "utf8")).cues;
      expect(lines.slice(0, readVtt(vtt).cues.length)).toEqual(readVtt(vtt).cues);
      expect(lines.some(({ startMs }) => startMs >= 6000)).toBe(true);
      expect(audioPartsOf(dataDir, meeting.id)).toEqual([
        "microphone@0+6",
        "system@0+6",
        "microphone@6+6",
        "system@6+6",
      ]);
      second.core.close();
    },
  );

  // protects=Resume checks even a Transcript already loaded in this app, and the next press keeps its lines once the file can be read; fails_when=the cached state bypasses a new refusal or loses the existing lines.
  test("a cached Transcript is read again on each Resume", async () => {
    const dataDir = await createTempDataFolder();
    const recording = await transcribingCore(dataDir);
    const meeting = await recording.core.createMeeting();
    await recording.core.startMeeting({ meetingId: meeting.id });
    recording.record(6000);
    await until(recording.core, meeting.id, (transcript) => transcript.lines >= 2);
    await recording.core.pauseMeeting(meeting.id);
    await until(recording.core, meeting.id, (transcript) => transcript.lines >= 6);
    const file = join(dataDir, "Transcripts", `${meeting.id}.vtt`);
    const earlier = readVtt(readFileSync(file, "utf8")).cues;
    refusal.path = file;
    await expect(recording.core.resumeMeeting(meeting.id)).rejects.toMatchObject({
      wording: { key: "error.meeting.resumeTranscriptUnreadable" },
    });
    refusal.path = "";
    await recording.core.resumeMeeting(meeting.id);
    recording.record(6000);
    await until(recording.core, meeting.id, (transcript) => transcript.lines > earlier.length);
    const lines = readVtt(readFileSync(file, "utf8")).cues;
    expect(lines.slice(0, earlier.length)).toEqual(earlier);
    recording.core.close();
  });

  // protects=an interrupted recording whose Transcript cannot be read at startup keeps its files and audio through recovery and Stop; fails_when=recovery or Stop rewrites a file, or a retry cannot restore the earlier lines.
  test("recovery and Stop leave unreadable files alone and retry from the audio", async () => {
    const dataDir = await createTempDataFolder();
    const first = await transcribingCore(dataDir);
    const meeting = await first.core.createMeeting();
    await first.core.startMeeting({ meetingId: meeting.id });
    first.record(6000);
    await until(first.core, meeting.id, (transcript) => transcript.lines >= 2);
    first.core.close();
    const path = (ext: string) => join(dataDir, "Transcripts", `${meeting.id}.${ext}`);
    const vtt = readFileSync(path("vtt"), "utf8");
    const json = readFileSync(path("json"), "utf8");
    refusal.path = path("vtt");
    const second = await transcribingCore(dataDir);
    await second.core.stopMeeting(meeting.id);
    refusal.path = "";
    expect(readFileSync(path("vtt"), "utf8")).toBe(vtt);
    expect(readFileSync(path("json"), "utf8")).toBe(json);
    await second.core.retryTranscript(meeting.id);
    const saved = await until(second.core, meeting.id, ({ state }) => state === "saved");
    const cues = readVtt(readFileSync(saved.savedPath as string, "utf8")).cues;
    expect(cues.slice(0, readVtt(vtt).cues.length)).toEqual(readVtt(vtt).cues);
    expect(audioPartsOf(dataDir, meeting.id)).not.toHaveLength(0);
    second.core.close();
  });
});
