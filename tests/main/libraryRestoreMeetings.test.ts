import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { DATABASE_FILE } from "../../src/core";
import { listParts, meetingFolder } from "../../src/core/meetings/audioFiles";
import { createFakeCapture } from "../../src/core/meetings/fakeCapture";
import { restoreLibraryCopy } from "../../src/main/libraryAside";
import { libraryCopiesIn, makeLibraryCopy } from "../../src/main/libraryCopyFiles";
import { createTempDataFolder, manualClock, startCore } from "../helpers/core";
import { transcribingCore, until } from "../helpers/transcription";

test.each(["kept", "unreadable"])(
  "audio gets the right time when the later Library is %s",
  async (later) => {
    const dataDir = await createTempDataFolder();
    const clock = manualClock();
    const capture = createFakeCapture({ now: () => clock.now().getTime() });
    const core = startCore(dataDir, { now: clock.now, audioCapture: capture });
    await core.updateSettings({ device: { meetingNoticeAccepted: true } });
    const meeting = await core.createMeeting();
    await core.startMeeting({ meetingId: meeting.id, systemAudio: false });
    for (let tick = 0; tick < 20; tick++) {
      clock.advance(500);
      capture.push("microphone", 500);
    }
    await core.stopMeeting(meeting.id);
    expect(listParts(meetingFolder(dataDir, meeting.id))).not.toHaveLength(0);
    expect(makeLibraryCopy(dataDir).outcome).toBe("made");
    const [copy] = libraryCopiesIn(dataDir);
    if (!copy) throw new Error("No copy");
    await core.keepMeetingAudio({ meetingId: meeting.id, kept: true });
    await core.close();
    if (later === "unreadable") writeFileSync(join(dataDir, DATABASE_FILE), "damaged");
    clock.advance(2 * 24 * 60 * 60 * 1000);

    const aside = restoreLibraryCopy(dataDir, copy, clock.now());
    expect(listParts(meetingFolder(dataDir, meeting.id))).not.toHaveLength(0);
    expect(existsSync(meetingFolder(aside, meeting.id))).toBe(false);
    const restored = startCore(dataDir, { now: clock.now });
    try {
      expect(listParts(meetingFolder(dataDir, meeting.id))).not.toHaveLength(0);
      const current = (await restored.listMeetings()).find((item) => item.id === meeting.id);
      expect(current?.audio.expiresAt).toBe(
        later === "kept" ? null : new Date(clock.now().getTime() + 86_400_000).toISOString(),
      );
    } finally {
      await restored.close();
    }
    clock.advance(25 * 60 * 60 * 1000);
    const next = startCore(dataDir, { now: clock.now });
    try {
      expect(listParts(meetingFolder(dataDir, meeting.id)).length > 0).toBe(later === "kept");
    } finally {
      await next.close();
    }
  },
);

test("Old data can play a Meeting made and kept after the Library copy", async () => {
  const dataDir = await createTempDataFolder();
  const { core, record, clock } = await transcribingCore(dataDir);
  const shared = await core.createMeeting();
  await core.startMeeting({ meetingId: shared.id, systemAudio: false });
  record(12_000, ["microphone"]);
  await core.stopMeeting(shared.id);
  const sharedTranscript = await until(
    core,
    shared.id,
    (transcript) => transcript.state === "saved",
  );
  await core.keepMeetingAudio({ meetingId: shared.id, kept: true });
  expect(makeLibraryCopy(dataDir).outcome).toBe("made");
  const [copy] = libraryCopiesIn(dataDir);
  if (!copy) throw new Error("No copy");
  const meeting = await core.createMeeting();
  await core.startMeeting({ meetingId: meeting.id, systemAudio: false });
  record(12_000, ["microphone"]);
  await core.stopMeeting(meeting.id);
  const saved = await until(core, meeting.id, (transcript) => transcript.state === "saved");
  if (!saved.savedPath) throw new Error("No Transcript");
  await core.keepMeetingAudio({ meetingId: meeting.id, kept: true });
  await core.close();
  const sharedHealth = join(dataDir, "meetings", `${shared.id}.health.json`);
  const laterHealth = join(dataDir, "meetings", `${meeting.id}.health.json`);
  writeFileSync(sharedHealth, "shared");
  writeFileSync(laterHealth, "later");
  const statePath = join(dataDir, "Transcripts", `${meeting.id}.json`);
  const savedState = JSON.parse(readFileSync(statePath, "utf8"));
  writeFileSync(statePath, JSON.stringify({ ...savedState, savedPath: saved.savedPath }));
  const aside = restoreLibraryCopy(dataDir, copy);
  expect(existsSync(sharedHealth)).toBe(true);
  expect(existsSync(laterHealth.replace(dataDir, aside))).toBe(true);
  const restored = startCore(dataDir, { now: clock.now });
  try {
    expect((await restored.listMeetings()).map((item) => item.id)).toEqual([shared.id]);
    expect(listParts(meetingFolder(dataDir, shared.id))).not.toHaveLength(0);
    expect(existsSync(meetingFolder(aside, shared.id))).toBe(false);
    expect(sharedTranscript.savedPath && existsSync(sharedTranscript.savedPath)).toBe(true);
    expect(listParts(meetingFolder(aside, meeting.id))).not.toHaveLength(0);
    expect(existsSync(saved.savedPath.replace(dataDir, aside))).toBe(true);
    expect(existsSync(meetingFolder(dataDir, meeting.id))).toBe(false);
    expect(existsSync(saved.savedPath)).toBe(false);
    const state = JSON.parse(
      readFileSync(join(aside, "Transcripts", `${meeting.id}.json`), "utf8"),
    );
    expect(state.savedPath).toBe(saved.savedPath.replace(dataDir, aside));
  } finally {
    await restored.close();
  }
  const old = startCore(aside, { now: clock.now });
  try {
    expect((await old.listMeetings()).map((item) => item.id)).toContain(meeting.id);
    const audio = await old
      .readMeetingAudio({ meetingId: meeting.id, fromMs: 0, toMs: 1000 })
      .catch(() => null);
    expect(audio?.samples.some((sample) => sample !== 0)).toBe(true);
  } finally {
    await old.close();
  }
});

test("Undo of Keep after the copy does not keep audio forever", async () => {
  const dataDir = await createTempDataFolder();
  const clock = manualClock();
  const capture = createFakeCapture({ now: () => clock.now().getTime() });
  const core = startCore(dataDir, { now: clock.now, audioCapture: capture });
  await core.updateSettings({ device: { meetingNoticeAccepted: true } });
  const meeting = await core.createMeeting();
  await core.startMeeting({ meetingId: meeting.id, systemAudio: false });
  for (let tick = 0; tick < 20; tick++) {
    clock.advance(500);
    capture.push("microphone", 500);
  }
  await core.stopMeeting(meeting.id);
  await core.keepMeetingAudio({ meetingId: meeting.id, kept: true });
  expect(makeLibraryCopy(dataDir).outcome).toBe("made");
  const [copy] = libraryCopiesIn(dataDir);
  if (!copy) throw new Error("No copy");
  await core.keepMeetingAudio({ meetingId: meeting.id, kept: false });
  await core.close();
  clock.advance(2 * 24 * 60 * 60 * 1000);
  restoreLibraryCopy(dataDir, copy, clock.now());
  const restored = startCore(dataDir, { now: clock.now });
  try {
    const current = (await restored.listMeetings()).find((item) => item.id === meeting.id);
    expect(current?.audio.expiresAt).toBe(
      new Date(clock.now().getTime() + 86_400_000).toISOString(),
    );
  } finally {
    await restored.close();
  }
});

test.each(["before", "after"])("keeps whether audio was deleted %s its Note", async (when) => {
  const dataDir = await createTempDataFolder();
  const { core, record, clock } = await transcribingCore(dataDir);
  const meeting = await core.createMeeting();
  await core.startMeeting({ meetingId: meeting.id, systemAudio: false });
  record(12_000, ["microphone"]);
  await core.stopMeeting(meeting.id);
  await until(core, meeting.id, (transcript) => transcript.state === "saved");
  if (when === "before") {
    await core.deleteMeetingAudio(meeting.id);
    clock.advance(1_000);
  }
  await core.deleteMind(meeting.mindId);
  await core.close();
  if (when === "after") clock.advance(25 * 60 * 60 * 1000);
  const beforeCopy = startCore(dataDir, { now: clock.now });
  await beforeCopy.close();
  expect(makeLibraryCopy(dataDir).outcome).toBe("made");
  const [copy] = libraryCopiesIn(dataDir);
  if (!copy) throw new Error("No copy.");
  clock.advance(31 * 24 * 60 * 60 * 1000);
  restoreLibraryCopy(dataDir, copy, clock.now());
  const restored = await transcribingCore(dataDir, { clock });
  try {
    const result = await restored.core.restore([{ kind: "mind", id: meeting.mindId }]);
    expect(result.audioExpired).toEqual(
      when === "after" ? [{ mindId: meeting.mindId, memo: false, transcript: true }] : [],
    );
  } finally {
    await restored.core.close();
  }
});

test("a copy of an interrupted recording keeps its audio for a day after restore", async () => {
  const dataDir = await createTempDataFolder();
  const clock = manualClock();
  const capture = createFakeCapture({ now: () => clock.now().getTime() });
  const core = startCore(dataDir, { now: clock.now, audioCapture: capture });
  await core.updateSettings({ device: { meetingNoticeAccepted: true } });
  const meeting = await core.createMeeting();
  await core.startMeeting({ meetingId: meeting.id, systemAudio: false });
  for (let tick = 0; tick < 20; tick++) {
    clock.advance(500);
    capture.push("microphone", 500);
  }
  expect(listParts(meetingFolder(dataDir, meeting.id))).not.toHaveLength(0);
  expect(makeLibraryCopy(dataDir, { beforeUpdate: true }).outcome).toBe("made");
  const [copy] = libraryCopiesIn(dataDir);
  if (!copy) throw new Error("No copy.");
  await core.close();
  clock.advance(2 * 24 * 60 * 60 * 1000);
  restoreLibraryCopy(dataDir, copy, clock.now());
  const restored = startCore(dataDir, { now: clock.now });
  try {
    expect(listParts(meetingFolder(dataDir, meeting.id))).not.toHaveLength(0);
  } finally {
    await restored.close();
  }
});
