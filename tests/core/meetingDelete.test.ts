import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { CitationAttributes, Core, Meeting } from "../../src/core";
import { listParts, meetingFolder } from "../../src/core/meetings/audioFiles";
import { createFakeCapture } from "../../src/core/meetings/fakeCapture";
import { FAKE_LINES } from "../../src/core/transcription/fake";
import { lostSentences } from "../../src/renderer/src/deletedItems";
import { citationState } from "../../src/shared/citations";
import { translate } from "../../src/shared/i18n";
import { createTempDataFolder, manualClock, queryDatabase, startCore } from "../helpers/core";
import {
  recordedMeeting,
  stoppedMeeting,
  transcribingCore,
  transcriptRead,
  until,
} from "../helpers/transcription";

/*
 * Deleting a Meeting's Note (#1253): Delete never erases the Meeting. The Note, its Transcript
 * Document and its audio wait in Recently deleted together, and Undo or Restore brings back the
 * whole Meeting: its bar's lines, its Transcript, which Citations point into, and its audio.
 */

const SECOND = 1000;
const HOUR = 60 * 60 * SECOND;

const NAMES = {
  en: { note: "Meeting, 6 October", transcript: "Transcript · Meeting, 6 October" },
  "zh-CN": { note: "会议，10月6日", transcript: "转写稿 · 会议，10月6日" },
} as const;

const QUESTIONS = {
  en: {
    meeting: [
      "This deletes your text in “Meeting, 6 October” for good.",
      "Its recording and Transcript are deleted too.",
    ],
    plain: ["This deletes your text in “Tide tables” for good."],
    both: [
      "This deletes your text in 2 notes for good.",
      "Their meetings’ recordings and Transcripts are deleted too.",
    ],
  },
  "zh-CN": {
    meeting: ["这会彻底删除“会议，10月6日”中你写的内容。", "会议的录音和转写稿也将彻底删除。"],
    plain: ["这会彻底删除“Tide tables”中你写的内容。"],
    both: ["这会彻底删除 2 篇笔记中你写的内容。", "其中会议的录音和转写稿也将彻底删除。"],
  },
} as const;

afterEach(() => {
  vi.useRealTimers();
});

const meetingOf = async (core: Core, meetingId: string): Promise<Meeting | undefined> =>
  (await core.listMeetings()).find((each) => each.id === meetingId);

/** The parts on disk, as "source@offset" in seconds. */
const partsOf = (dataDir: string, meetingId: string) =>
  listParts(meetingFolder(dataDir, meetingId)).map(
    (part) => `${part.source}@${part.offsetMs / SECOND}`,
  );

/** Every part is a WAV a player opens: 16-bit mono PCM at 16 kHz, its samples all there. */
function expectPlayable(dataDir: string, meetingId: string): void {
  const parts = listParts(meetingFolder(dataDir, meetingId));
  expect(parts.length).toBeGreaterThan(0);
  for (const part of parts) {
    const wav = readFileSync(part.path);
    expect(wav.subarray(0, 4).toString()).toBe("RIFF");
    expect(wav.subarray(8, 12).toString()).toBe("WAVE");
    expect(wav.readUInt16LE(22)).toBe(1);
    expect(wav.readUInt32LE(24)).toBe(16_000);
    expect(wav.length).toBe(44 + (part.durationMs / SECOND) * 16_000 * 2);
  }
}

/** A Citation of the Transcript's second line, as an Answer leaves it in another Note. */
function citationOf(documentId: string, contentHash: string): Partial<CitationAttributes> {
  return {
    documentId,
    contentHash,
    location: { kind: "time", from: 1750, to: 4000, speaker: "Me" },
    quote: FAKE_LINES[1] as string,
    check: "found",
    checkReason: null,
  };
}

/** Delete Permanently's question about these items, as the window says it, in `language`. */
async function questionOf(core: Core, language: keyof typeof NAMES, ids: readonly string[]) {
  const items = (await core.listDeleted()).filter((item) => ids.includes(item.id));
  return lostSentences(items, (item) => item.name).map(({ key, params }) =>
    translate(language, key, params),
  );
}

/** What the Library shows of the Transcript, if it is there. */
const transcriptIn = async (core: Core, documentId: string) =>
  (await core.listDocuments()).find((each) => each.id === documentId);

for (const language of ["en", "zh-CN"] as const) {
  describe(`Deleting a Meeting's Note (${language})`, { timeout: 60_000 }, () => {
    test("a stopped Meeting comes back whole with Undo: its lines, its Transcript, Citations into it, and its audio", async () => {
      const { core, dataDir, meeting } = await recordedMeeting(language);
      const { meeting: before, document } = await stoppedMeeting(core, dataDir, meeting.id);
      const documentId = document.id;
      expect(document.name).toBe(NAMES[language].transcript);
      const citation = citationOf(documentId, document.contentHash);
      const parts = partsOf(dataDir, meeting.id);
      expect(parts).toContain("microphone@0");

      await core.deleteMind(meeting.mindId);

      // One thing waits in Recently deleted, the Note; the Transcript and the audio wait with it.
      expect(await core.listMeetings()).toEqual([]);
      expect((await core.listDeleted()).map((item) => [item.kind, item.name])).toEqual([
        ["mind", NAMES[language].note],
      ]);
      expect(await transcriptIn(core, documentId)).toBeUndefined();
      expect(citationState(citation, await core.listDocuments()).check).toBe("cant-check");
      expect(partsOf(dataDir, meeting.id)).toEqual(parts);

      // Undo, as the Undo line and ⌘Z do.
      const restored = await core.restore([{ kind: "mind", id: meeting.mindId }], { reopen: true });

      expect(restored).toEqual({ audioLost: [], audioExpired: [] });
      expect(await meetingOf(core, meeting.id)).toMatchObject({
        mindId: meeting.mindId,
        status: "stopped",
        recordedMs: before.recordedMs,
        audio: {
          kept: true,
          expiresAt: before.audio.expiresAt,
          deletedAt: null,
          keptUntilDeleted: false,
        },
        transcript: { state: "saved", documentId, lines: before.transcript?.lines },
        fill: { state: "off" },
      });
      expect(await core.listDeleted()).toEqual([]);
      expect(await transcriptIn(core, documentId)).toMatchObject({
        name: NAMES[language].transcript,
        path: join(dataDir, "Transcripts", `${meeting.id}.vtt`),
      });
      expect(citationState(citation, await core.listDocuments())).toMatchObject({
        check: "found",
        documentId,
        changedAfterCited: false,
      });
      const found = await core.searchPassages("eighteenth of November", { mode: "keyword" });
      expect(found.map((passage) => passage.documentId)).toContain(documentId);
      expect(partsOf(dataDir, meeting.id)).toEqual(parts);
      expectPlayable(dataDir, meeting.id);

      // Redo deletes it again, and Undo again brings it all back again.
      await core.deleteMind(meeting.mindId);
      expect(await core.listMeetings()).toEqual([]);
      expect(await core.listDeleted()).toHaveLength(1);
      await core.restore([{ kind: "mind", id: meeting.mindId }], { reopen: true });
      expect(await meetingOf(core, meeting.id)).toMatchObject({
        audio: { kept: true, deletedAt: null },
        transcript: { state: "saved", documentId },
      });
      expect(await transcriptIn(core, documentId)).toBeDefined();
      expect(partsOf(dataDir, meeting.id)).toEqual(parts);
    });

    test("a Meeting recording stops at Delete, and Restore from Recently deleted brings it back stopped, its Transcript finished", async () => {
      const { core, capture, dataDir, meeting } = await recordedMeeting(language);
      const live = (await meetingOf(core, meeting.id)) as Meeting;
      expect(live.status).toBe("recording");
      const documentId = live.transcript?.documentId as string;
      expect(await transcriptIn(core, documentId)).toBeDefined();

      await core.deleteMind(meeting.mindId);

      expect(capture.running).toBe(false);
      expect(await core.listMeetings()).toEqual([]);
      const [item] = await core.listDeleted();
      expect(item).toMatchObject({ kind: "mind", id: meeting.mindId, name: NAMES[language].note });
      expect(await core.listDeleted()).toHaveLength(1);
      expect(partsOf(dataDir, meeting.id)).toEqual(["microphone@0", "system@0"]);

      // Restore, as Recently deleted's own button does: the window stays as it is.
      expect(await core.restore([{ kind: "mind", id: meeting.mindId }])).toEqual({
        audioLost: [],
        audioExpired: [],
      });

      const saved = await until(core, meeting.id, (transcript) => transcript.state === "saved");
      expect(saved).toMatchObject({ documentId, lines: expect.any(Number) });
      expect(await meetingOf(core, meeting.id)).toMatchObject({
        status: "stopped",
        recordedMs: 9 * SECOND,
        audio: {
          kept: true,
          expiresAt: "2026-10-07T09:00:09.000Z",
          deletedAt: null,
          keptUntilDeleted: false,
        },
      });
      // Its notes are filled in once its Transcript is saved, as after Stop; here no model is set.
      await vi.waitFor(async () =>
        expect((await meetingOf(core, meeting.id))?.fill).toMatchObject({
          state: "off",
          problem: { kind: "no-model" },
        }),
      );
      // Its Document is the finished file, every line said up to Delete in it.
      const document = await transcriptRead(core, dataDir, meeting.id, documentId);
      expect(document.name).toBe(NAMES[language].transcript);
      expect(saved.lines).toBeGreaterThanOrEqual(live.transcript?.lines ?? 0);
      expect(partsOf(dataDir, meeting.id)).toEqual(["microphone@0", "system@0"]);
      expectPlayable(dataDir, meeting.id);
    });

    test("Delete Permanently's question says a Meeting's note takes its recording and Transcript with it, and a plain note only its text", async () => {
      const { core, dataDir, meeting } = await recordedMeeting(language);
      await stoppedMeeting(core, dataDir, meeting.id);
      const plain = await core.createMind({ title: "Tide tables" });
      await core.deleteMind(meeting.mindId);
      await core.deleteMind(plain.id);

      expect(await questionOf(core, language, [meeting.mindId])).toEqual(
        QUESTIONS[language].meeting,
      );
      expect(await questionOf(core, language, [plain.id])).toEqual(QUESTIONS[language].plain);
      expect(await questionOf(core, language, [meeting.mindId, plain.id])).toEqual(
        QUESTIONS[language].both,
      );
    });
  });
}

describe("A deleted Meeting's audio", { timeout: 60_000 }, () => {
  test("is kept for its day in Recently deleted, then deleted as it would be, and Restore says why it is gone", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    // A line the engine couldn't read gives the Meeting a health record, its recording details.
    const { core, clock, dataDir, meeting } = await recordedMeeting("en", { failing: [1] });
    await stoppedMeeting(core, dataDir, meeting.id);
    const details = join(dataDir, "meetings", `${meeting.id}.health.json`);
    expect(existsSync(details)).toBe(true);
    await core.deleteMind(meeting.mindId);

    clock.advance(23 * HOUR);
    vi.advanceTimersByTime(60 * SECOND);
    expect(partsOf(dataDir, meeting.id)).toContain("microphone@0");
    clock.advance(2 * HOUR);
    vi.advanceTimersByTime(60 * SECOND);
    expect(existsSync(meetingFolder(dataDir, meeting.id))).toBe(false);
    // Delete Permanently would take its Transcript now, its recording being gone already.
    expect(await questionOf(core, "en", [meeting.mindId])).toEqual([
      "This deletes your text in “Meeting, 6 October” for good.",
      "Its Transcript is deleted too.",
    ]);

    // Its day ended while it waited: not a failure, but said, not as audio that was lost.
    expect(await core.restore([{ kind: "mind", id: meeting.mindId }])).toEqual({
      audioLost: [],
      audioExpired: [{ mindId: meeting.mindId, memo: false, transcript: true }],
    });
    expect((await meetingOf(core, meeting.id))?.audio).toEqual({
      kept: false,
      expiresAt: null,
      deletedAt: "2026-10-07T10:00:09.000Z",
      keptUntilDeleted: false,
    });
    expect((await meetingOf(core, meeting.id))?.transcript?.state).toBe("saved");
    // Deleted again with its audio already gone, Undo has nothing more to say.
    clock.advance(SECOND);
    await core.deleteMind(meeting.mindId);
    expect(await core.restore([{ kind: "mind", id: meeting.mindId }])).toEqual({
      audioLost: [],
      audioExpired: [],
    });
    expect((await meetingOf(core, meeting.id))?.transcript?.state).toBe("saved");

    // Deleted for good after its audio's day, its recording details go too.
    expect(existsSync(details)).toBe(true);
    await core.deleteMind(meeting.mindId);
    await core.deletePermanently([{ kind: "mind", id: meeting.mindId }]);
    expect(existsSync(details)).toBe(false);
    expect(await core.listDeleted()).toEqual([]);
  });

  test("past its day in Recently deleted says whether it was a voice memo and whether its Transcript came back", async () => {
    // A voice memo, transcribed: its Transcript comes back with it.
    const memoData = await createTempDataFolder();
    const memoCore = await transcribingCore(memoData);
    const memo = await memoCore.core.recordMemo();
    memoCore.record(9 * SECOND);
    await memoCore.core.stopMeeting(memo.id);
    await until(memoCore.core, memo.id, (transcript) => transcript.state === "saved");
    await memoCore.core.deleteMind(memo.mindId);
    memoCore.core.close();
    // A Meeting where nothing could transcribe it: no Transcript to come back.
    const callData = await createTempDataFolder();
    const clock = manualClock();
    const capture = createFakeCapture({ now: () => clock.now().getTime() });
    const callCore = startCore(callData, { audioCapture: capture, now: clock.now });
    await callCore.updateSettings({ device: { meetingNoticeAccepted: true } });
    const call = await callCore.startMeeting({ meetingId: (await callCore.createMeeting()).id });
    clock.advance(9 * SECOND);
    capture.push("microphone", 9 * SECOND);
    await callCore.stopMeeting(call.id);
    await callCore.deleteMind(call.mindId);
    callCore.close();

    const later = manualClock("2026-10-08T09:00:00.000Z");
    for (const [dataDir, mindId, memoKind, transcript] of [
      [memoData, memo.mindId, true, true],
      [callData, call.mindId, false, false],
    ] as const) {
      const again = startCore(dataDir, { now: later.now });
      expect(await again.restore([{ kind: "mind", id: mindId }])).toEqual({
        audioLost: [],
        audioExpired: [{ mindId, memo: memoKind, transcript }],
      });
      expect(
        (await again.listDocuments()).filter((each) => each.kind === "transcript"),
      ).toHaveLength(transcript ? 1 : 0);
      again.close();
    }
  });

  test("goes when the Note is deleted permanently, with its Transcript", async () => {
    const { core, dataDir, meeting } = await recordedMeeting("en");
    const { document } = await stoppedMeeting(core, dataDir, meeting.id);
    const vtt = join(dataDir, "Transcripts", `${meeting.id}.vtt`);
    await core.deleteMind(meeting.mindId);
    expect(existsSync(meetingFolder(dataDir, meeting.id))).toBe(true);
    expect(existsSync(vtt)).toBe(true);

    await core.deletePermanently([{ kind: "mind", id: meeting.mindId }]);

    expect(existsSync(meetingFolder(dataDir, meeting.id))).toBe(false);
    expect(existsSync(vtt)).toBe(false);
    expect(await core.listDeleted()).toEqual([]);
    await expect(core.restore([{ kind: "document", id: document.id }])).rejects.toMatchObject({
      wording: { key: "error.restore.deletedPermanently" },
    });
  });

  test("no longer on this computer when the Note comes back is said, and the Meeting says it is gone", async () => {
    const { core, clock, dataDir, meeting } = await recordedMeeting("en");
    await stoppedMeeting(core, dataDir, meeting.id);
    await core.deleteMind(meeting.mindId);
    // Something outside IncarnaMind removed it while the Note waited.
    rmSync(meetingFolder(dataDir, meeting.id), { recursive: true });
    clock.advance(HOUR);

    expect(await core.restore([{ kind: "mind", id: meeting.mindId }])).toEqual({
      audioLost: [meeting.mindId],
      audioExpired: [],
    });
    expect(await meetingOf(core, meeting.id)).toMatchObject({
      status: "stopped",
      audio: {
        kept: false,
        expiresAt: null,
        deletedAt: "2026-10-06T10:00:09.000Z",
        keptUntilDeleted: false,
      },
      transcript: { state: "saved" },
    });
  });
});

describe("A deleted Meeting's Transcript", { timeout: 60_000 }, () => {
  const transcriptsIn = async (core: Core) =>
    (await core.listDocuments()).filter((document) => document.kind === "transcript");

  test("made after its note was deleted waits with the note, comes back named for it, and goes with it for good", async () => {
    let release = () => {};
    const loads = new Promise<void>((resolve) => {
      release = resolve;
    });
    const dataDir = await createTempDataFolder();
    const { core, record } = await transcribingCore(dataDir, { loads });
    const folder = await core.createLibraryGroup({ name: "Clients", description: "" });
    const meeting = await core.createMeeting({ folderId: folder.id });
    await core.startMeeting({ meetingId: meeting.id });
    // The engine is still starting: no line, so no Transcript Document, before Delete.
    record(9 * SECOND);
    await core.deleteMind(meeting.mindId);
    release();
    const working = join(dataDir, "Transcripts", `${meeting.id}.json`);
    await vi.waitFor(
      () =>
        expect(JSON.parse(readFileSync(working, "utf8"))).toMatchObject({
          documentId: expect.any(String),
          savedPath: expect.any(String),
        }),
      { timeout: 20_000, interval: 50 },
    );

    // Its words are in no live Document: the Transcript waits with the note, which is all that
    // Recently deleted lists, and Delete Permanently's question says it goes.
    expect(await transcriptsIn(core)).toEqual([]);
    expect((await core.listDeleted()).map((item) => item.kind)).toEqual(["mind"]);
    expect(await questionOf(core, "en", [meeting.mindId])).toEqual([
      "This deletes your text in “Meeting, 6 October” for good.",
      "Its recording and Transcript are deleted too.",
    ]);

    await core.restore([{ kind: "mind", id: meeting.mindId }]);
    const back = await vi.waitFor(
      async () => {
        const [only, ...more] = await transcriptsIn(core);
        expect(more).toEqual([]);
        expect(only).toMatchObject({ name: "Transcript · Meeting, 6 October", status: "ready" });
        return only as NonNullable<typeof only>;
      },
      { timeout: 20_000, interval: 50 },
    );
    expect((await meetingOf(core, meeting.id))?.transcript?.documentId).toBe(back.id);
    // It is in the note's Folder through its note, with no Folder of its own (#2528).
    expect(back.meetingMindId).toBe(meeting.mindId);
    expect((await core.getLibrary()).assignments.map((each) => each.documentId)).not.toContain(
      back.id,
    );
    expect(
      await core.countScopeDocuments({ folderIds: [folder.id], tagIds: [], documentIds: [] }),
    ).toBe(1);

    await core.deleteMind(meeting.mindId);
    await core.deletePermanently([{ kind: "mind", id: meeting.mindId }]);
    expect(await transcriptsIn(core)).toEqual([]);
    expect(await core.listDeleted()).toEqual([]);
    expect(existsSync(join(dataDir, "Transcripts", `${meeting.id}.vtt`))).toBe(false);
  });

  test("goes and comes back with its note even when its working file is missing", async () => {
    const { core, dataDir, meeting } = await recordedMeeting("en");
    const { document } = await stoppedMeeting(core, dataDir, meeting.id);
    core.close();
    rmSync(join(dataDir, "Transcripts", `${meeting.id}.json`));
    const { core: again } = await transcribingCore(dataDir);

    await again.deleteMind(meeting.mindId);
    expect(await transcriptsIn(again)).toEqual([]);
    expect((await again.listDeleted()).map((item) => item.kind)).toEqual(["mind"]);
    await again.restore([{ kind: "mind", id: meeting.mindId }]);
    expect((await transcriptsIn(again)).map((each) => each.id)).toEqual([document.id]);

    await again.deleteMind(meeting.mindId);
    await again.deletePermanently([{ kind: "mind", id: meeting.mindId }]);
    expect(await transcriptsIn(again)).toEqual([]);
    expect(existsSync(join(dataDir, "Transcripts", `${meeting.id}.vtt`))).toBe(false);
    again.close();
  });
});

describe("A deleted Meeting's files that can't be removed", { timeout: 60_000 }, () => {
  test("are said in plain words at Delete permanently, never stop IncarnaMind from opening, and go once they can, once", async () => {
    const { core, dataDir, meeting } = await recordedMeeting("en");
    await stoppedMeeting(core, dataDir, meeting.id);
    const parts = partsOf(dataDir, meeting.id);
    await core.deleteMind(meeting.mindId);
    const audio = meetingFolder(dataDir, meeting.id);
    chmodSync(audio, 0o555);
    try {
      await expect(
        core.deletePermanently([{ kind: "mind", id: meeting.mindId }]),
      ).rejects.toMatchObject({
        message:
          "Deleted, but a meeting’s recording is still on this computer. IncarnaMind tries again next start.",
        wording: { key: "error.meeting.purgeFailed" },
      });
      expect(translate("zh-CN", "error.meeting.purgeFailed")).toBe(
        "已彻底删除，但会议录音暂时还在这台电脑上，IncarnaMind 会在下次启动时重试。",
      );
      expect(await core.listDeleted()).toEqual([]);
      expect(partsOf(dataDir, meeting.id)).toEqual(parts);
      // Deleting something else for good says nothing of it: it is retried quietly, as at start.
      const plain = await core.createMind({ title: "Tide tables" });
      await core.deleteMind(plain.id);
      await expect(
        core.deletePermanently([{ kind: "mind", id: plain.id }]),
      ).resolves.toBeUndefined();
      expect(partsOf(dataDir, meeting.id)).toEqual(parts);
      core.close();

      // The next start opens all the same, and leaves the audio for a start that can remove it.
      const opened = startCore(dataDir);
      expect(await opened.listMinds()).toEqual([]);
      expect(partsOf(dataDir, meeting.id)).toEqual(parts);
      opened.close();
    } finally {
      chmodSync(audio, 0o755);
    }

    const cleaned = startCore(dataDir);
    expect(existsSync(audio)).toBe(false);
    expect(
      queryDatabase<{ purged: number }>(
        dataDir,
        "SELECT purged_at IS NOT NULL AS purged FROM meetings WHERE id = ?",
        [meeting.id],
      ),
    ).toEqual([{ purged: 1 }]);
    cleaned.close();
  });

  // protects=a part that can't be read while a deleted Meeting's audio is looked for, as one that vanishes between listing and reading it, is a recording that couldn't be removed yet: said in plain words at Delete permanently, never stopping IncarnaMind from opening, and gone at a start that can remove it (#3762); fails_when=the system's error escapes the purge, or a start throws on it
  test("a part that can't be read never stops a purge or a start, and goes once it can", async () => {
    const dataDir = await createTempDataFolder();
    const { core, record } = await transcribingCore(dataDir);
    const meeting = await core.createMeeting();
    await core.startMeeting({ meetingId: meeting.id });
    record(9 * SECOND);
    await core.stopMeeting(meeting.id);
    await core.deleteMeetingAudio(meeting.id);
    await core.deleteMind(meeting.mindId);
    core.close();
    const audio = meetingFolder(dataDir, meeting.id);
    mkdirSync(audio, { recursive: true });
    const vanished = join(audio, "microphone-0000009000.wav");
    symlinkSync(join(audio, "gone.wav"), vanished);
    const second = startCore(dataDir);
    await expect(
      second.deletePermanently([{ kind: "mind", id: meeting.mindId }]),
    ).rejects.toMatchObject({ wording: { key: "error.meeting.purgeFailed" } });
    second.close();
    const opened = startCore(dataDir);
    expect(await opened.listMinds()).toEqual([]);
    opened.close();

    rmSync(vanished);
    const cleaned = startCore(dataDir);
    expect(
      queryDatabase<{ purged: number }>(
        dataDir,
        "SELECT purged_at IS NOT NULL AS purged FROM meetings WHERE id = ?",
        [meeting.id],
      ),
    ).toEqual([{ purged: 1 }]);
    cleaned.close();
  });

  test("past their day never stop IncarnaMind from opening, and go at a start that can remove them", async () => {
    const dataDir = await createTempDataFolder();
    const { core, record } = await transcribingCore(dataDir);
    const meeting = await core.createMeeting();
    await core.startMeeting({ meetingId: meeting.id });
    record(9 * SECOND);
    await core.stopMeeting(meeting.id);
    const parts = partsOf(dataDir, meeting.id);
    core.close();
    const audio = meetingFolder(dataDir, meeting.id);
    const clock = manualClock("2026-10-08T09:00:00.000Z");
    chmodSync(audio, 0o555);
    try {
      const opened = startCore(dataDir, { now: clock.now });
      expect((await opened.listMeetings()).map((each) => each.audio.deletedAt)).toEqual([null]);
      expect(partsOf(dataDir, meeting.id)).toEqual(parts);
      opened.close();
    } finally {
      chmodSync(audio, 0o755);
    }
    const again = startCore(dataDir, { now: clock.now });
    expect((await again.listMeetings()).map((each) => each.audio.deletedAt)).toEqual([
      "2026-10-08T09:00:00.000Z",
    ]);
    expect(existsSync(audio)).toBe(false);
    again.close();
  });
});
