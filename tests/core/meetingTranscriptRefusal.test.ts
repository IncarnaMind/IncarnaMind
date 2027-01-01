import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { readVtt } from "../../src/core/documents/formats/vtt";
import { readForResume, readTranscriptFiles } from "../../src/core/meetings/transcriptFiles";
import { createFakeSpeechEngine } from "../../src/core/transcription/fake";
import { createTempDataFolder, manualClock } from "../helpers/core";
import { audioPartsOf, transcribingCore, transcriptOf, until } from "../helpers/transcription";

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
  // protects=Retry while recording retains the live Transcript owner and its audio, with the earlier files untouched until Stop; fails_when=retry replaces the live state or drops the speech recorded afterwards.
  test("retry while recording leaves the unreadable Transcript in place", async () => {
    const dataDir = await createTempDataFolder();
    let failing = true;
    const recording = await transcribingCore(dataDir, {
      engineFactory: async () => {
        if (failing) throw new Error("The engine could not start.");
        return createFakeSpeechEngine();
      },
    });
    const meeting = await recording.core.createMeeting();
    const folder = join(dataDir, "Transcripts");
    mkdirSync(folder, { recursive: true });
    const json = join(folder, `${meeting.id}.json`);
    const vtt = join(folder, `${meeting.id}.vtt`);
    const original = "WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nEarlier words.\n\n";
    writeFileSync(
      json,
      JSON.stringify({ documentId: null, doneMs: 1000, pending: [], savedPath: null }),
    );
    writeFileSync(vtt, original);
    refusal.path = json;
    await recording.core.startMeeting({ meetingId: meeting.id });
    recording.record(4000);
    await until(recording.core, meeting.id, ({ problem }) => problem?.kind === "engine");
    refusal.path = "";
    failing = false;
    const retried = await recording.core.retryTranscript(meeting.id);
    expect(retried.transcript?.state).not.toBe("waiting");
    await until(recording.core, meeting.id, ({ state }) => state === "live");
    recording.record(6000);
    await until(recording.core, meeting.id, ({ lines }) => lines >= 2);
    expect(readFileSync(vtt, "utf8")).toBe(original);
    await recording.core.stopMeeting(meeting.id);
    await recording.core.retryTranscript(meeting.id);
    const saved = await until(recording.core, meeting.id, ({ state }) => state === "saved");
    const cues = readVtt(readFileSync(saved.savedPath as string, "utf8")).cues;
    expect(cues[0]?.text).toBe("Earlier words.");
    expect(cues.some(({ startMs }) => startMs >= 4000)).toBe(true);
    expect(audioPartsOf(dataDir, meeting.id)).not.toHaveLength(0);
    recording.core.close();
  });

  // protects=the restored progress trims provisional recovery audio while its own pending stretches stay; fails_when=finished audio is transcribed again or saved pending work disappears.
  test("recovery waits only past restored progress and keeps saved pending work", async () => {
    const folder = await createTempDataFolder();
    writeFileSync(
      join(folder, "meeting.json"),
      JSON.stringify({
        documentId: null,
        doneMs: 4000,
        pending: [{ fromMs: 1000, toMs: 2000 }],
        savedPath: null,
      }),
    );
    const old = { unreadable: true, pending: [{ fromMs: 0, toMs: 6000 }], doneMs: 0 };
    const states = new Map([["meeting", old]]);
    const load = (
      id: string,
      files?: ReturnType<
        typeof import("../../src/core/meetings/transcriptFiles").readTranscriptFiles
      >,
    ) => {
      const state = states.get(id);
      if (state) return state;
      if (!files) throw new Error("No files.");
      const loaded = {
        unreadable: false,
        pending: files.saved.pending,
        doneMs: files.saved.doneMs,
      };
      states.set(id, loaded);
      return loaded;
    };
    const loaded = readForResume("meeting", states, load, folder, () => {});
    expect(loaded.pending).toEqual([
      { fromMs: 1000, toMs: 2000 },
      { fromMs: 4000, toMs: 6000 },
    ]);
  });

  // protects=a stopped Transcript unreadable at startup shows a problem and finishes by ordinary Retry once readable; fails_when=it looks as though it is waiting or Retry leaves it unfinished.
  test("an unreadable stopped Transcript shows a problem and finishes on retry", async () => {
    const dataDir = await createTempDataFolder();
    const first = await transcribingCore(dataDir);
    const meeting = await first.core.createMeeting();
    await first.core.startMeeting({ meetingId: meeting.id });
    first.record(6000);
    await until(first.core, meeting.id, ({ lines }) => lines >= 2);
    await first.core.stopMeeting(meeting.id);
    await until(first.core, meeting.id, ({ state }) => state === "saved");
    first.core.close();
    const json = join(dataDir, "Transcripts", `${meeting.id}.json`);
    const saved = JSON.parse(readFileSync(json, "utf8"));
    writeFileSync(
      json,
      JSON.stringify({ ...saved, savedPath: null, pending: [{ fromMs: 4000, toMs: 6000 }] }),
    );
    refusal.path = json;
    const second = await transcribingCore(dataDir);
    expect(await transcriptOf(second.core, meeting.id)).toMatchObject({
      state: "failed",
      problem: { kind: "save" },
    });
    refusal.path = "";
    await second.core.retryTranscript(meeting.id);
    await until(second.core, meeting.id, ({ state }) => state === "saved");
    second.core.close();
  });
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

  // protects=Resume uses a Transcript already loaded in this app even while the disk refuses a read, keeping its earlier and later lines; fails_when=the refusal stops recording or a line goes.
  test("a cached Transcript resumes while its file cannot be read", async () => {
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
    refusal.path = join(dataDir, "Transcripts", `${meeting.id}.json`);
    await expect(recording.core.resumeMeeting(meeting.id)).resolves.toMatchObject({
      status: "recording",
    });
    recording.record(6000);
    await until(recording.core, meeting.id, (transcript) => transcript.lines > earlier.length);
    refusal.path = "";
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

  // protects=Retry on an unreadable Transcript with no saved state file keeps the full queued range so the other side's speech before the last written line is transcribed without duplicating lines already written; fails_when=readForResume trims the queued range by the guessed last-line endMs
  test("retry on an unreadable Transcript with no state file transcribes both sides without duplicating written lines", async () => {
    const dataDir = await createTempDataFolder();
    const crashedDir = await createTempDataFolder();
    const clock = manualClock();

    const first = await transcribingCore(dataDir, {
      clock,
      engine: { maxSpeechMs: 15_000 },
      capture: { systemAudio: true },
    });
    const meeting = await first.core.createMeeting();
    await first.core.startMeeting({ meetingId: meeting.id });
    for (let ms = 0; ms < 11_000; ms += 100) {
      clock.advance(100);
      const micQuiet = !((ms >= 0 && ms < 2000) || (ms >= 8000 && ms < 10_000));
      first.capture.push("microphone", 100, micQuiet);
      first.capture.push("system", 100, false);
    }
    await until(first.core, meeting.id, ({ lines }) => lines >= 2);
    cpSync(dataDir, crashedDir, { recursive: true });
    await first.core.close();

    const path = (ext: string) => join(crashedDir, "Transcripts", `${meeting.id}.${ext}`);
    const writtenBefore = readVtt(readFileSync(path("vtt"), "utf8")).cues;
    expect(writtenBefore.filter((cue) => cue.speaker === "Me").length).toBeGreaterThanOrEqual(2);
    expect(writtenBefore.filter((cue) => cue.speaker === "Them")).toEqual([]);
    // No state file: ordinary recovery keeps the last-line endMs guess.
    rmSync(path("json"), { force: true });
    expect(readTranscriptFiles(join(crashedDir, "Transcripts"), meeting.id).saved.doneMs).toBe(
      writtenBefore.at(-1)?.endMs ?? 0,
    );

    // Transcript can't be read during crash recovery and Stop, then becomes readable before Retry.
    refusal.path = path("vtt");
    const second = await transcribingCore(crashedDir, {
      clock,
      engine: { maxSpeechMs: 15_000 },
    });
    try {
      await second.core.stopMeeting(meeting.id);
      refusal.path = "";
      await second.core.retryTranscript(meeting.id);
      const saved = await until(second.core, meeting.id, ({ state }) => state === "saved");
      const cues = readVtt(readFileSync(saved.savedPath as string, "utf8")).cues;
      const mine = cues.filter((cue) => cue.speaker === "Me");
      const theirs = cues.filter((cue) => cue.speaker === "Them");
      const lastWrittenEndMs = writtenBefore.at(-1)?.endMs ?? 0;
      expect(lastWrittenEndMs).toBeGreaterThan(0);
      expect(theirs.length).toBeGreaterThan(0);
      expect(theirs[0]?.startMs).toBeLessThan(lastWrittenEndMs);
      expect(mine.map((cue) => cue.text)).toEqual(writtenBefore.map((cue) => cue.text));
    } finally {
      await second.core.close();
    }
  });
});
