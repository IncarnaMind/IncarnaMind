import type { Editor } from "@tiptap/core";
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import type * as Y from "yjs";
import {
  DEFAULT_ASSISTANT,
  type Meeting,
  type Settings,
  type WindowLayout,
} from "../../src/core/api";
import { keysLabel, keysOn } from "../../src/renderer/src/commands/keys";
import {
  type CommandContext,
  commands,
  isEnabled,
  labelOf,
  offered,
} from "../../src/renderer/src/commands/registry";
import { useRequests } from "../../src/renderer/src/requests";
import type { CommandId } from "../../src/shared/commands";
import { type MessageKey, type MessageParams, translate } from "../../src/shared/i18n";

/*
 * Recording a Meeting from the command registry (#135, #222): its commands'
 * labels in both languages, ⌘⇧P, and when each can run.
 */

const IN_MIND: CommandContext = { selection: [], focus: null, surface: "mind" };
const en = (key: MessageKey, params?: MessageParams) => translate("en", key, params);
const zh = (key: MessageKey, params?: MessageParams) => translate("zh-CN", key, params);

type Stores = typeof import("../../src/renderer/src/store") &
  typeof import("../../src/renderer/src/meetings");
let stores: Stores;
const recordMemo = vi.fn();

beforeAll(async () => {
  // The commands reach the stores, which read the bridge the preload exposes.
  const bridge = new Proxy(
    {},
    {
      get: (_target, key) => (key === "recordMemo" ? recordMemo : () => () => undefined),
    },
  );
  (globalThis as unknown as { window: unknown }).window = {
    incarnamind: bridge,
    incarnamindFiles: bridge,
  };
  await import("../../src/renderer/src/commands/app");
  stores = {
    ...(await import("../../src/renderer/src/store")),
    ...(await import("../../src/renderer/src/meetings")),
  };
});

afterEach(() => {
  stores.useMeetings.setState({ meetings: [] });
  stores.useAppStore.setState({ settings: null, layout: null });
  recordMemo.mockReset();
});

const canRecord = (can = true) =>
  stores.useAppStore.setState({
    settings: { device: {}, meetingAudio: can ? "both" : "none" } as unknown as Settings,
  });

const meeting = (id: string, mindId: string, status: Meeting["status"]): Meeting =>
  ({ id, mindId, status }) as Meeting;

/** A window showing this Mind's tab. */
const showing = (mindId: string) =>
  stores.useAppStore.setState({
    layout: {
      groups: [
        {
          id: "group",
          tabs: [
            {
              id: "tab",
              item: { kind: "mind", mindId },
              preview: false,
              pinned: false,
              place: null,
              opened: 0,
            },
          ],
          activeTabId: "tab",
          width: 1,
        },
      ],
      focusedGroupId: "group",
      reopenable: 0,
      conversationId: null,
      assistant: DEFAULT_ASSISTANT,
    } satisfies WindowLayout,
  });

const command = (id: CommandId) => {
  const found = commands.get(id);
  if (!found) throw new Error(`No command ${id}.`);
  return found;
};

test.each([
  ["ready", false],
  ["recording", true],
  ["paused", true],
  ["stopped", false],
] as const)("a %s Meeting keeps its identity when checking whether it is live", (status, live) => {
  const current = meeting("meeting", "note", status);
  expect(stores.isLive(current)).toBe(live);
  if (!stores.isLive(current)) expect(current.mindId).toBe("note");
});

test("a missing Meeting is not live", () => {
  expect(stores.isLive(undefined)).toBe(false);
});

describe("the meeting commands", () => {
  test("opening a meeting template keeps a second draft from starting on the same Note", async () => {
    const notes = await import("../../src/renderer/src/editor/meetingNotes");
    const mindId = "template-note";
    const ctx = { ...IN_MIND, focus: { kind: "mind" as const, id: mindId } };
    stores.useAppStore.setState({ settings: { language: "en" } as Settings });
    stores.useMeetings.setState({
      meetings: [{ ...meeting("stopped-call", mindId, "stopped"), kind: "meeting" }],
    });
    showing(mindId);
    const pending = Promise.withResolvers<null>();
    const note = vi.spyOn(notes, "noteOf").mockReturnValueOnce(pending.promise);
    const open = vi.spyOn(stores.useAppStore.getState(), "openMind").mockImplementation(() => {});
    try {
      const first = commands.run("meeting.saveTemplate", ctx);
      const offeredWhileOpening = offered(command("meeting.saveTemplate"), ctx);
      pending.resolve(null);
      await expect(first).rejects.toThrow(en("meetings.mark.noNote"));
      expect(offeredWhileOpening).toBe(false);
      expect(offered(command("meeting.saveTemplate"), ctx)).toBe(true);
      expect(open).toHaveBeenCalledTimes(1);
      expect(note).toHaveBeenCalledTimes(1);
    } finally {
      note.mockRestore();
      open.mockRestore();
    }
  });

  test("are named in English and Chinese, and Pause/Resume says which it will do", () => {
    canRecord();
    expect(labelOf(command("meeting.record"), IN_MIND, en)).toBe("Record a meeting");
    expect(labelOf(command("meeting.record"), IN_MIND, zh)).toBe("录制会议");
    expect(labelOf(command("meeting.stop"), IN_MIND, en)).toBe("Stop recording");
    expect(labelOf(command("meeting.stop"), IN_MIND, zh)).toBe("停止录制");

    stores.useMeetings.setState({ meetings: [meeting("m1", "mind-1", "recording")] });
    expect(labelOf(command("meeting.pauseResume"), IN_MIND, en)).toBe("Pause recording");
    expect(labelOf(command("meeting.pauseResume"), IN_MIND, zh)).toBe("暂停录制");
    stores.useMeetings.setState({ meetings: [meeting("m1", "mind-1", "paused")] });
    showing("mind-1");
    expect(labelOf(command("meeting.pauseResume"), IN_MIND, en)).toBe("Resume recording");
    expect(labelOf(command("meeting.pauseResume"), IN_MIND, zh)).toBe("继续录制");
  });

  test("Pause/Resume is ⌘⇧P on macOS and Ctrl+Shift+P elsewhere, a window-wide key", () => {
    const shortcut = command("meeting.pauseResume").shortcut;
    expect(shortcut?.list).toBeUndefined();
    expect(keysLabel(keysOn(shortcut?.keys ?? "", true), true)).toBe("⇧⌘P");
    expect(keysLabel(keysOn(shortcut?.keys ?? "", false), false)).toBe("Ctrl+Shift+P");
  });

  test("Stop can't be taken back, so it says so; the others can", () => {
    expect(command("meeting.record").reversible).toBe(true);
    expect(command("meeting.pauseResume").reversible).toBe(true);
    expect(command("meeting.stop").reversible).toEqual({
      confirm: "meetings.command.stopConfirm",
    });
  });

  test("Record is always offered, and Pause/Resume and Stop only where this copy can record and a meeting is live", () => {
    canRecord(false);
    expect(offered(command("meeting.record"), IN_MIND)).toBe(true);
    for (const id of ["meeting.pauseResume", "meeting.stop"] as const) {
      expect(offered(command(id), IN_MIND), id).toBe(false);
    }

    canRecord();
    expect(isEnabled(command("meeting.record"), IN_MIND)).toBe(true);
    for (const id of ["meeting.pauseResume", "meeting.stop"] as const) {
      expect(offered(command(id), IN_MIND), id).toBe(true);
      expect(command(id).enabled?.(IN_MIND), id).toEqual({
        reason: "meetings.command.noneLive",
      });
    }
    // A meeting that hasn't started, or has stopped, isn't live.
    stores.useMeetings.setState({
      meetings: [meeting("m1", "mind-1", "ready"), meeting("m2", "mind-2", "stopped")],
    });
    showing("mind-1");
    expect(isEnabled(command("meeting.pauseResume"), IN_MIND)).toBe(false);

    stores.useMeetings.setState({ meetings: [meeting("m1", "mind-1", "recording")] });
    expect(isEnabled(command("meeting.pauseResume"), IN_MIND)).toBe(true);
    expect(isEnabled(command("meeting.stop"), IN_MIND)).toBe(true);
  });

  test("act on the meeting in view, else on the one recording, from any Mind", async () => {
    canRecord();
    const pause = vi.fn(async () => {});
    const resume = vi.fn(async () => {});
    const stop = vi.fn(async () => {});
    stores.useMeetings.setState({
      pause,
      resume,
      stop,
      meetings: [meeting("m1", "mind-1", "recording"), meeting("m2", "mind-2", "paused")],
    });

    // In another Mind, ⌘⇧P pauses the meeting that records.
    showing("mind-3");
    await commands.run("meeting.pauseResume", IN_MIND);
    expect(pause).toHaveBeenCalledWith("m1");

    // In a paused meeting's Mind, it resumes that one.
    showing("mind-2");
    await commands.run("meeting.pauseResume", IN_MIND);
    expect(resume).toHaveBeenCalledWith("m2");
    await commands.run("meeting.stop", IN_MIND);
    expect(stop).toHaveBeenCalledWith("m2");
  });
});

describe("Pause my mic", () => {
  const micOf = (status: Meeting["status"], microphonePausedAtMs: number | null) =>
    ({ id: "m1", mindId: "mind-1", status, microphonePausedAtMs }) as Meeting;

  test("is named in English and Chinese, says which it will do, and is undone by itself", () => {
    canRecord();
    const mic = command("meeting.microphone");
    stores.useMeetings.setState({ meetings: [micOf("recording", null)] });
    expect(labelOf(mic, IN_MIND, en)).toBe("Pause my mic");
    expect(labelOf(mic, IN_MIND, zh)).toBe("暂停我的麦克风");
    stores.useMeetings.setState({ meetings: [micOf("recording", 12_000)] });
    expect(labelOf(mic, IN_MIND, en)).toBe("Resume my mic");
    expect(labelOf(mic, IN_MIND, zh)).toBe("恢复我的麦克风");
    expect(mic.reversible).toBe(true);
  });

  test("shows the global shortcut the meeting holds for it: ⌃⌥M by default on macOS, none elsewhere until one is set", () => {
    const settings = {
      device: { meetingHelpKeys: {} },
      meetingAudio: "both",
    } as unknown as Settings;
    stores.useAppStore.setState({ settings });
    expect(command("meeting.microphone").globalKeys?.()).toBe(
      process.platform === "darwin" ? "⌃⌥M" : null,
    );
    stores.useAppStore.setState({
      settings: {
        ...settings,
        device: { ...settings.device, meetingHelpKeys: { mic: "Ctrl+Alt+F8" } },
      } as Settings,
    });
    expect(command("meeting.microphone").globalKeys?.()).toMatch(/F8/);
    stores.useAppStore.setState({
      settings: {
        ...settings,
        device: { ...settings.device, meetingHelpKeys: { mic: "" } },
      } as Settings,
    });
    expect(command("meeting.microphone").globalKeys?.()).toBeNull();
  });

  test("shows no key the window binds itself, which works only over another app", () => {
    const window = process.platform === "darwin" ? "Cmd+Alt+L" : "Ctrl+Alt+L";
    stores.useAppStore.setState({
      settings: {
        device: { meetingHelpKeys: { mic: window, panel: "Ctrl+Alt+F8" } },
        meetingAudio: "both",
      } as unknown as Settings,
    });
    expect(command("meeting.microphone").globalKeys?.()).toBeNull();
    expect(command("meeting.panel").globalKeys?.()).toMatch(/F8/);
  });

  test("is offered where this copy can record, and works while a meeting records or is paused", () => {
    const mic = command("meeting.microphone");
    canRecord(false);
    expect(offered(mic, IN_MIND)).toBe(false);

    canRecord();
    expect(offered(mic, IN_MIND)).toBe(true);
    expect(mic.enabled?.(IN_MIND)).toEqual({ reason: "meetings.command.noneLive" });
    stores.useMeetings.setState({ meetings: [micOf("ready", null)] });
    showing("mind-1");
    expect(isEnabled(mic, IN_MIND)).toBe(false);
    stores.useMeetings.setState({ meetings: [micOf("recording", null)] });
    expect(isEnabled(mic, IN_MIND)).toBe(true);
    stores.useMeetings.setState({ meetings: [micOf("paused", null)] });
    expect(isEnabled(mic, IN_MIND)).toBe(true);
  });

  test("pauses the microphone of the meeting in view, or resumes it when it is paused", async () => {
    canRecord();
    const setMicrophonePaused = vi.fn(async () => {});
    stores.useMeetings.setState({ setMicrophonePaused, meetings: [micOf("recording", null)] });
    showing("mind-1");
    await commands.run("meeting.microphone", IN_MIND);
    expect(setMicrophonePaused).toHaveBeenLastCalledWith("m1", true);

    stores.useMeetings.setState({ meetings: [micOf("recording", 4000)] });
    await commands.run("meeting.microphone", IN_MIND);
    expect(setMicrophonePaused).toHaveBeenLastCalledWith("m1", false);
  });
});

describe("Mark (#139)", () => {
  test("is ⌘D on macOS and Ctrl+D elsewhere, a window-wide key, named in both languages", () => {
    const mark = command("meeting.mark");
    expect(mark.shortcut?.list).toBeUndefined();
    expect(keysLabel(keysOn(mark.shortcut?.keys ?? "", true), true)).toBe("⌘D");
    expect(keysLabel(keysOn(mark.shortcut?.keys ?? "", false), false)).toBe("Ctrl+D");
    expect(labelOf(mark, IN_MIND, en)).toBe("Mark this moment");
    expect(labelOf(mark, IN_MIND, zh)).toBe("标记此刻");
    expect(mark.reversible).toBe(true);
  });

  test("is offered where this copy can record, and works only while audio is recorded", () => {
    const mark = command("meeting.mark");
    canRecord(false);
    expect(offered(mark, IN_MIND)).toBe(false);

    canRecord();
    expect(offered(mark, IN_MIND)).toBe(true);
    expect(mark.enabled?.(IN_MIND)).toEqual({ reason: "meetings.command.noneLive" });

    stores.useMeetings.setState({ meetings: [meeting("m1", "mind-1", "paused")] });
    showing("mind-1");
    expect(mark.enabled?.(IN_MIND)).toEqual({ reason: "meetings.command.markPaused" });

    stores.useMeetings.setState({ meetings: [meeting("m1", "mind-1", "recording")] });
    expect(isEnabled(mark, IN_MIND)).toBe(true);
  });
});

describe("Recording details (#161)", () => {
  test("show and hide the details of the meeting in view once it has started, named in both languages", async () => {
    canRecord();
    const details = command("meeting.details");
    expect(details.reversible).toBe(true);
    expect(details.enabled?.(IN_MIND)).toEqual({ reason: "meetings.health.none" });
    stores.useMeetings.setState({ meetings: [meeting("m1", "mind-1", "ready")] });
    showing("mind-1");
    expect(isEnabled(details, IN_MIND)).toBe(false);

    stores.useMeetings.setState({
      meetings: [meeting("m1", "mind-1", "stopped")],
      detailsShown: {},
    });
    expect(isEnabled(details, IN_MIND)).toBe(true);
    expect(labelOf(details, IN_MIND, en)).toBe("Show recording details");
    expect(labelOf(details, IN_MIND, zh)).toBe("显示录制详情");
    await commands.run("meeting.details", IN_MIND);
    expect(stores.useMeetings.getState().detailsShown).toEqual({ m1: true });
    expect(labelOf(details, IN_MIND, en)).toBe("Hide recording details");
    expect(labelOf(details, IN_MIND, zh)).toBe("隐藏录制详情");
    await commands.run("meeting.details", IN_MIND);
    expect(stores.useMeetings.getState().detailsShown).toEqual({ m1: false });
  });

  test("are offered in a meeting's Mind even where this copy can't record", () => {
    const details = command("meeting.details");
    canRecord(false);
    expect(offered(details, IN_MIND)).toBe(false);
    stores.useMeetings.setState({ meetings: [meeting("m1", "mind-1", "stopped")] });
    showing("mind-1");
    expect(offered(details, IN_MIND)).toBe(true);
  });
});

describe("Delete audio (#609)", () => {
  const withAudio = (
    id: string,
    mindId: string,
    status: Meeting["status"],
    audio: Partial<Meeting["audio"]> = {},
  ): Meeting =>
    ({
      id,
      mindId,
      status,
      audio: { kept: true, expiresAt: null, deletedAt: null, keptUntilDeleted: false, ...audio },
    }) as Meeting;
  const deleteAudio = () => command("meeting.deleteAudio");
  const asked = () => useRequests.getState().deleteAudio;

  afterEach(() => useRequests.setState({ deleteAudio: null }));

  test("is named in both languages, and asks first with the question on the Meeting's line", () => {
    expect(labelOf(deleteAudio(), IN_MIND, en)).toBe("Delete audio");
    expect(labelOf(deleteAudio(), IN_MIND, zh)).toBe("删除音频");
    expect(deleteAudio().reversible).toEqual({ confirm: "meetings.audio.confirm" });
    expect(en("meetings.audio.confirm")).toContain("for good");
    expect(zh("meetings.audio.confirm")).toContain("永久删除");
  });

  test("is offered where this copy can record, or in a Meeting's Mind where it can't", () => {
    canRecord(false);
    expect(offered(deleteAudio(), IN_MIND)).toBe(false);
    stores.useMeetings.setState({ meetings: [withAudio("m1", "mind-1", "stopped")] });
    showing("mind-1");
    expect(offered(deleteAudio(), IN_MIND)).toBe(true);
    canRecord();
    stores.useMeetings.setState({ meetings: [] });
    expect(offered(deleteAudio(), IN_MIND)).toBe(true);
  });

  test("says why it can't run: no Meeting in view, a recording, or audio that is already gone", () => {
    canRecord();
    expect(deleteAudio().enabled?.(IN_MIND)).toEqual({
      reason: "meetings.command.noMeetingInView",
    });
    stores.useMeetings.setState({ meetings: [withAudio("m1", "mind-1", "ready")] });
    showing("mind-1");
    expect(deleteAudio().enabled?.(IN_MIND)).toEqual({
      reason: "meetings.command.noMeetingInView",
    });

    stores.useMeetings.setState({ meetings: [withAudio("m1", "mind-1", "recording")] });
    expect(deleteAudio().enabled?.(IN_MIND)).toEqual({
      reason: "meetings.command.audioWhileRecording",
    });

    stores.useMeetings.setState({
      meetings: [withAudio("m1", "mind-1", "stopped", { kept: false, deletedAt: "2026-10-13" })],
    });
    expect(deleteAudio().enabled?.(IN_MIND)).toEqual({ reason: "meetings.audio.deleted" });
    stores.useMeetings.setState({
      meetings: [withAudio("m1", "mind-1", "stopped", { kept: false })],
    });
    expect(deleteAudio().enabled?.(IN_MIND)).toEqual({ reason: "meetings.audio.none" });

    for (const status of ["paused", "stopped"] as const) {
      stores.useMeetings.setState({ meetings: [withAudio("m1", "mind-1", status)] });
      expect(isEnabled(deleteAudio(), IN_MIND), status).toBe(true);
    }
  });

  test("asks about the Meeting in view, or the Mind it is aimed at, and deletes nothing itself", async () => {
    canRecord();
    const deleteMeetingAudio = vi.fn(async () => {});
    stores.useMeetings.setState({
      deleteAudio: deleteMeetingAudio,
      meetings: [withAudio("m1", "mind-1", "stopped"), withAudio("m2", "mind-2", "paused")],
    });
    showing("mind-1");
    await commands.run("meeting.deleteAudio", IN_MIND);
    expect(asked()).toEqual({ meetingId: "m1" });

    // A line's own button is for its Meeting, whichever group has the focus.
    await commands.run("meeting.deleteAudio", {
      ...IN_MIND,
      focus: { kind: "mind", id: "mind-2" },
    });
    expect(asked()).toEqual({ meetingId: "m2" });
    expect(deleteMeetingAudio).not.toHaveBeenCalled();
  });

  test("asks nothing where it can't run", async () => {
    canRecord();
    stores.useMeetings.setState({
      meetings: [withAudio("m1", "mind-1", "stopped", { kept: false })],
    });
    showing("mind-1");
    await commands.run("meeting.deleteAudio", IN_MIND);
    expect(asked()).toBeNull();
  });
});

describe("Keep audio and Save recording… (#687)", () => {
  const withAudio = (status: Meeting["status"], audio: Partial<Meeting["audio"]> = {}): Meeting =>
    ({
      id: "m1",
      mindId: "mind-1",
      status,
      audio: { kept: true, expiresAt: null, deletedAt: null, keptUntilDeleted: false, ...audio },
    }) as Meeting;

  // protects=Keep audio is named in both languages and runs for the Meeting in view, with its own Undo; it says why it can't run once the audio is kept, deleted or never recorded; fails_when=a Meeting already kept, or one with no audio, offers it, or it runs for another Meeting; no_claim=the core's keeping, which the core test covers.
  test("Keep audio is for the Meeting in view, and says why not once its audio is kept or gone", async () => {
    canRecord();
    const keep = command("meeting.keepAudio");
    expect(labelOf(keep, IN_MIND, en)).toBe("Keep audio");
    expect(labelOf(keep, IN_MIND, zh)).toBe("保留音频");
    const keepAudio = vi.fn(async () => {});
    stores.useMeetings.setState({ keepAudio, meetings: [withAudio("stopped")] });
    showing("mind-1");
    expect(isEnabled(keep, IN_MIND)).toBe(true);
    await commands.run("meeting.keepAudio", IN_MIND);
    expect(keepAudio).toHaveBeenCalledWith("m1");
    for (const [audio, reason] of [
      [{ keptUntilDeleted: true }, "meetings.command.audioKeptAlready"],
      [{ kept: false, deletedAt: "2026-10-13T09:00:00.000Z" }, "meetings.command.noAudio"],
      [{ kept: false }, "meetings.audio.none"],
    ] as const) {
      stores.useMeetings.setState({ meetings: [withAudio("stopped", audio)] });
      expect(keep.enabled?.(IN_MIND)).toEqual({ reason });
    }
    expect(en("meetings.command.noAudio")).toBe("This meeting’s audio was deleted");
    expect(zh("meetings.command.audioKeptAlready")).toBe("这场会议的音频已保留");
  });

  // protects=Save recording… is in the Note's menu and ⌘K for a Note whose Meeting started, in both languages, and says why it can't run while recording or with the audio deleted or never recorded; fails_when=it is offered for a plain Note, or runs where there is no audio; no_claim=the file written, which the core test covers.
  test("Save recording… is the Note's, and says why not while recording or with no audio", () => {
    const save = command("meeting.saveRecording");
    expect(labelOf(save, IN_MIND, en)).toBe("Save recording…");
    expect(labelOf(save, IN_MIND, zh)).toBe("另存录音…");
    const onNote = { ...IN_MIND, focus: { kind: "mind" as const, id: "mind-1" } };
    stores.useMeetings.setState({ meetings: [] });
    expect(offered(save, onNote)).toBe(false);
    stores.useMeetings.setState({ meetings: [withAudio("stopped")] });
    expect(isEnabled(save, onNote)).toBe(true);
    for (const [meeting, reason] of [
      [withAudio("recording"), "meetings.command.saveWhileRecording"],
      [withAudio("stopped", { kept: false, deletedAt: "2026-10-13" }), "meetings.command.noAudio"],
      [withAudio("stopped", { kept: false }), "meetings.audio.none"],
    ] as const) {
      stores.useMeetings.setState({ meetings: [meeting] });
      expect(save.enabled?.(onNote)).toEqual({ reason });
    }
    expect(zh("meetings.command.saveWhileRecording")).toBe("停止录制后才能另存录音");
  });
});

describe("Record a voice memo (#1568)", () => {
  const memo = (status: Meeting["status"]) =>
    ({ id: "v1", mindId: "mind-1", kind: "memo", status }) as Meeting;

  // protects=the command is named in English and Chinese as the issue words it, is in ⌘K wherever this copy runs, and takes no default key; fails_when=a label is missing or a key is bound; no_claim=the + menu's shorter name, which the e2e checks.
  test("is named in English and Chinese, offered always, with no key", () => {
    canRecord(false);
    const record = command("memo.record");
    expect(labelOf(record, IN_MIND, en)).toBe("Record a voice memo");
    expect(labelOf(record, IN_MIND, zh)).toBe("录一段语音备忘");
    expect(offered(record, IN_MIND)).toBe(true);
    expect(record.shortcut).toBeUndefined();
    expect(record.reversible).toBe(true);
  });

  // protects=the first memo records at once, with no notice first (#3762), and a copy that can't record says so in the sidebar, making nothing; fails_when=the first memo waits for anything, or a memo is made where nothing can record; no_claim=the memo's own flow, which the e2e covers.
  test("records at once the first time too, and says so where this copy can't record", async () => {
    stores.useAppStore.setState({
      settings: { device: { meetingNoticeAccepted: false }, meetingAudio: "both" } as Settings,
      minds: [],
    });
    showing("mind-1");
    recordMemo.mockClear();
    await commands.run("memo.record", IN_MIND);
    expect(recordMemo).toHaveBeenCalledTimes(1);
    stores.useMeetings.setState({ meetings: [] });

    canRecord(false);
    await commands.run("memo.record", IN_MIND);
    expect(stores.useMeetings.getState().cantRecord).toBe(true);
    expect(recordMemo).toHaveBeenCalledTimes(1);
    stores.useMeetings.setState({ cantRecord: false });
  });

  // protects=asking for a memo twice while the first is being made records one; fails_when=two memos start from the double press; no_claim=the window's own flow, which the e2e covers.
  test("asked for twice quickly, it makes one memo", async () => {
    stores.useAppStore.setState({
      settings: { device: { meetingNoticeAccepted: true }, meetingAudio: "both" } as Settings,
      minds: [],
    });
    showing("mind-1");
    let release: (memo: Meeting) => void = () => {};
    recordMemo.mockImplementationOnce(
      () =>
        new Promise<Meeting>((resolve) => {
          release = resolve;
        }),
    );
    const first = stores.useMeetings.getState().recordMemo();
    const second = stores.useMeetings.getState().recordMemo();
    expect(recordMemo).toHaveBeenCalledTimes(1);

    release({ id: "v1", mindId: "mind-2", kind: "memo", status: "recording" } as Meeting);
    await Promise.all([first, second]);
    expect(recordMemo).toHaveBeenCalledTimes(1);
  });

  // protects=while a voice memo records, the call's help isn't offered as live: there is no call; Pause and Stop still act on it; fails_when=a help button's command runs during a memo, or the memo can't be paused or stopped from ⌘K; no_claim=a meeting's help, which the tests above cover.
  test("leaves call help with nothing to act on while a memo records", () => {
    canRecord();
    showing("mind-1");
    const help = command("meeting.help.say");
    stores.useMeetings.setState({ meetings: [memo("recording")] });
    expect(help.enabled?.(IN_MIND)).toEqual({ reason: "meetings.command.noneLive" });
    expect(isEnabled(command("meeting.pauseResume"), IN_MIND)).toBe(true);
    expect(isEnabled(command("meeting.stop"), IN_MIND)).toBe(true);

    stores.useMeetings.setState({
      meetings: [{ ...memo("recording"), kind: "meeting" }],
    });
    expect(isEnabled(help, IN_MIND)).toBe(true);
  });

  test("offers call-only commands for a Meeting but not a voice memo", () => {
    canRecord();
    showing("mind-1");
    for (const status of ["recording", "paused"] as const) {
      stores.useMeetings.setState({ meetings: [memo(status)] });
      expect(offered(command("meeting.microphone"), IN_MIND)).toBe(false);
      expect(offered(command("meeting.mark"), IN_MIND)).toBe(false);
      stores.useMeetings.setState({ meetings: [{ ...memo(status), kind: "meeting" }] });
      expect(offered(command("meeting.microphone"), IN_MIND)).toBe(true);
      expect(offered(command("meeting.mark"), IN_MIND)).toBe(true);
    }
  });
});

test("a Note shown in two groups is still found for a Mark once one of them closes (#5175)", async () => {
  const { noteOf, registerMeetingNote } = await import(
    "../../src/renderer/src/editor/meetingNotes"
  );
  const [first, second] = [{ isDestroyed: false }, { isDestroyed: false }] as unknown as Editor[];
  if (!first || !second) throw new Error("two editors");
  const doc = {} as Y.Doc;
  const closeFirst = registerMeetingNote("note", first, doc);
  const closeSecond = registerMeetingNote("note", second, doc);
  expect((await noteOf("note"))?.editor).toBe(second);
  closeSecond();
  expect((await noteOf("note"))?.editor).toBe(first);
  closeFirst();
});
