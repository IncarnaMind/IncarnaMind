import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { readVtt } from "../../src/core/documents/formats/vtt";
import { createTempDataFolder, manualClock } from "../helpers/core";
import { transcribingCore, until } from "../helpers/transcription";

const SECOND = 1000;
const FRAME = 100;
const SONIOX_KEY = "soniox-test-key-0123456789";

function pushAudio(
  capture: { push(source: "microphone" | "system", ms: number, quiet?: boolean): void },
  clock: { advance(ms: number): void },
  durationMs: number,
  options: { mic?: "speech" | "quiet" | "none"; system?: "speech" | "quiet" | "none" },
) {
  for (let ms = 0; ms < durationMs; ms += FRAME) {
    clock.advance(FRAME);
    if (options.mic && options.mic !== "none") {
      capture.push("microphone", FRAME, options.mic === "quiet");
    }
    if (options.system && options.system !== "none") {
      capture.push("system", FRAME, options.system === "quiet");
    }
  }
}

describe("Microphone paused across long quiet stretches", { timeout: 60_000 }, () => {
  test("a quiet minute while paused keeps live transcription running, and resuming the microphone places its words at the right time labelled Me", async () => {
    const dataDir = await createTempDataFolder();
    const clock = manualClock();
    const made = await transcribingCore(dataDir, {
      clock,
      capture: { systemAudio: true },
    });
    try {
      const { id } = await made.core.createMeeting();
      await made.core.startMeeting({ meetingId: id });
      pushAudio(made.capture, clock, 2 * SECOND, { mic: "speech", system: "speech" });
      pushAudio(made.capture, clock, SECOND, { mic: "quiet", system: "quiet" });
      const before = await until(made.core, id, (t) => t.state === "live" && t.lines >= 1);

      // Pause mic at 3s, then computer sound is quiet (no frames) for 90s before returning at 93s.
      await made.core.setMeetingMicrophone({ meetingId: id, paused: true });
      clock.advance(90 * SECOND);
      pushAudio(made.capture, clock, 2 * SECOND, { system: "speech" });
      pushAudio(made.capture, clock, SECOND, { system: "quiet" });

      await until(made.core, id, (t) => t.state === "live" && t.lines > before.lines);
      const afterQuiet = (await made.core.listMeetings()).find((each) => each.id === id);
      expect(afterQuiet?.health.events.some((event) => event.kind === "behind")).toBe(false);

      // Resume mic at 96s and speak; words must land at >= 96s and be labelled Me.
      await made.core.setMeetingMicrophone({ meetingId: id, paused: false });
      pushAudio(made.capture, clock, 2 * SECOND, { mic: "speech", system: "quiet" });
      pushAudio(made.capture, clock, SECOND, { mic: "quiet", system: "quiet" });
      await until(made.core, id, (t) => t.state === "live");

      await made.core.stopMeeting(id);
      const saved = await until(made.core, id, (t) => t.state === "saved");
      const { cues, gaps } = readVtt(readFileSync(saved.savedPath as string, "utf8"));
      const resumedMe = cues.filter((cue) => cue.speaker === "Me" && cue.startMs >= 95 * SECOND);
      const resumedThem = cues.filter(
        (cue) => cue.speaker === "Them" && cue.startMs >= 92 * SECOND && cue.startMs < 96 * SECOND,
      );
      expect(resumedThem.length).toBeGreaterThanOrEqual(1);
      expect(resumedMe.length).toBeGreaterThanOrEqual(1);
      expect(gaps).toContainEqual({ fromMs: 3 * SECOND, toMs: 96 * SECOND, reason: "muted" });
    } finally {
      await made.core.close();
    }
  });

  test("two quiet stretches over a minute in one microphone pause stay live", async () => {
    const dataDir = await createTempDataFolder();
    const clock = manualClock();
    const made = await transcribingCore(dataDir, {
      clock,
      capture: { systemAudio: true },
    });
    try {
      const { id } = await made.core.createMeeting();
      await made.core.startMeeting({ meetingId: id });
      pushAudio(made.capture, clock, 2 * SECOND, { mic: "speech", system: "speech" });
      pushAudio(made.capture, clock, SECOND, { mic: "quiet", system: "quiet" });
      const initial = await until(made.core, id, (t) => t.state === "live" && t.lines >= 1);

      await made.core.setMeetingMicrophone({ meetingId: id, paused: true });

      // First quiet stretch (90s), then Them speaks.
      clock.advance(90 * SECOND);
      pushAudio(made.capture, clock, 2 * SECOND, { system: "speech" });
      pushAudio(made.capture, clock, SECOND, { system: "quiet" });
      const first = await until(
        made.core,
        id,
        (t) => t.state === "live" && t.lines > initial.lines,
      );

      // Second quiet stretch (90s) in the same pause, then Them speaks again.
      clock.advance(90 * SECOND);
      pushAudio(made.capture, clock, 2 * SECOND, { system: "speech" });
      pushAudio(made.capture, clock, SECOND, { system: "quiet" });
      await until(made.core, id, (t) => t.state === "live" && t.lines > first.lines);

      const meeting = (await made.core.listMeetings()).find((each) => each.id === id);
      expect(meeting?.health.events.some((event) => event.kind === "behind")).toBe(false);

      await made.core.stopMeeting(id);
      const saved = await until(made.core, id, (t) => t.state === "saved");
      const { cues } = readVtt(readFileSync(saved.savedPath as string, "utf8"));
      expect(cues.some((cue) => cue.speaker === "Them" && cue.startMs >= 92 * SECOND)).toBe(true);
      expect(cues.some((cue) => cue.speaker === "Them" && cue.startMs >= 185 * SECOND)).toBe(true);
    } finally {
      await made.core.close();
    }
  });

  test("a long microphone pause with no computer sound at all stays live when resumed", async () => {
    const dataDir = await createTempDataFolder();
    const clock = manualClock();
    const made = await transcribingCore(dataDir, {
      clock,
      capture: { systemAudio: false },
    });
    try {
      const { id } = await made.core.createMeeting();
      await made.core.startMeeting({ meetingId: id, systemAudio: false });
      pushAudio(made.capture, clock, 2 * SECOND, { mic: "speech" });
      pushAudio(made.capture, clock, SECOND, { mic: "quiet" });
      const initial = await until(made.core, id, (t) => t.state === "live" && t.lines >= 1);

      // Pause for 90s (> NOTHING_CAME_MS) with no computer sound, then resume.
      await made.core.setMeetingMicrophone({ meetingId: id, paused: true });
      clock.advance(90 * SECOND);
      await made.core.setMeetingMicrophone({ meetingId: id, paused: false });
      pushAudio(made.capture, clock, 2 * SECOND, { mic: "speech" });
      pushAudio(made.capture, clock, SECOND, { mic: "quiet" });
      const afterFirst = await until(
        made.core,
        id,
        (t) => t.state === "live" && t.lines > initial.lines,
      );

      // Pause for 45s (> BEHIND_MS, < NOTHING_CAME_MS) with no computer sound, then resume.
      await made.core.setMeetingMicrophone({ meetingId: id, paused: true });
      clock.advance(45 * SECOND);
      await made.core.setMeetingMicrophone({ meetingId: id, paused: false });
      pushAudio(made.capture, clock, 2 * SECOND, { mic: "speech" });
      pushAudio(made.capture, clock, SECOND, { mic: "quiet" });
      await until(made.core, id, (t) => t.state === "live" && t.lines > afterFirst.lines);

      const meeting = (await made.core.listMeetings()).find((each) => each.id === id);
      expect(meeting?.health.events.some((event) => event.kind === "behind")).toBe(false);

      await made.core.stopMeeting(id);
      const saved = await until(made.core, id, (t) => t.state === "saved");
      const { cues } = readVtt(readFileSync(saved.savedPath as string, "utf8"));
      expect(cues.some((cue) => cue.startMs >= 92 * SECOND && cue.startMs < 100 * SECOND)).toBe(
        true,
      );
      expect(cues.some((cue) => cue.startMs >= 140 * SECOND)).toBe(true);
    } finally {
      await made.core.close();
    }
  });

  test("stopping while still paused after a quiet minute saves without losing the other side's lines", async () => {
    const dataDir = await createTempDataFolder();
    const clock = manualClock();
    const made = await transcribingCore(dataDir, {
      clock,
      capture: { systemAudio: true },
    });
    try {
      const { id } = await made.core.createMeeting();
      await made.core.startMeeting({ meetingId: id });
      pushAudio(made.capture, clock, 2 * SECOND, { mic: "speech", system: "speech" });
      pushAudio(made.capture, clock, SECOND, { mic: "quiet", system: "quiet" });
      const initial = await until(made.core, id, (t) => t.state === "live" && t.lines >= 1);

      await made.core.setMeetingMicrophone({ meetingId: id, paused: true });
      clock.advance(90 * SECOND);
      pushAudio(made.capture, clock, 2 * SECOND, { system: "speech" });
      pushAudio(made.capture, clock, SECOND, { system: "quiet" });
      await until(made.core, id, (t) => t.state === "live" && t.lines > initial.lines);

      const meeting = (await made.core.listMeetings()).find((each) => each.id === id);
      expect(meeting?.health.events.some((event) => event.kind === "behind")).toBe(false);

      await made.core.stopMeeting(id);
      const saved = await until(made.core, id, (t) => t.state === "saved");
      const { cues, gaps } = readVtt(readFileSync(saved.savedPath as string, "utf8"));
      expect(cues.some((cue) => cue.speaker === "Them" && cue.startMs >= 92 * SECOND)).toBe(true);
      expect(cues.some((cue) => cue.speaker === "Me" && cue.startMs >= 3 * SECOND)).toBe(false);
      expect(gaps).toContainEqual({ fromMs: 3 * SECOND, toMs: 96 * SECOND, reason: "muted" });
    } finally {
      await made.core.close();
    }
  });

  test("on a cloud route, a long quiet stretch while paused is not counted against the monthly cap", async () => {
    const dataDir = await createTempDataFolder();
    const clock = manualClock();
    const made = await transcribingCore(dataDir, {
      clock,
      capture: { systemAudio: true },
    });
    try {
      await made.core.setTranscriptionKey({ route: "soniox", apiKey: SONIOX_KEY });
      await made.core.updateSettings({
        device: { transcriptionRoute: "soniox" },
        // Enough for ~2 minutes of real audio, far below a 20-minute quiet stretch.
        user: { monthlyCap: { currency: "USD", amount: 0.005 } },
      });

      const { id } = await made.core.createMeeting();
      await made.core.startMeeting({ meetingId: id });
      await until(made.core, id, (t) => t.cloud === "soniox");

      pushAudio(made.capture, clock, 5 * SECOND, { mic: "speech", system: "speech" });
      const initial = await until(made.core, id, (t) => t.lines >= 1);

      await made.core.setMeetingMicrophone({ meetingId: id, paused: true });
      // 20 minutes of silence on system audio would blow past $0.005 cap if billed.
      clock.advance(20 * 60 * SECOND);
      pushAudio(made.capture, clock, 5 * SECOND, { system: "speech" });

      const after = await until(
        made.core,
        id,
        (t) => t.state === "live" && t.cloud === "soniox" && t.lines > initial.lines,
      );
      expect(after.fellBack).toBeNull();
      const summary = await made.core.getCostSummary();
      expect(summary.spentTowardCap?.amount ?? 0).toBeLessThan(0.005);
    } finally {
      await made.core.close();
    }
  });
});
