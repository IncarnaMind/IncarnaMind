import { afterEach, describe, expect, it, vi } from "vitest";
import { createOpenCodeHelpers } from "../../src/main/opencodeHelpers";

afterEach(() => {
  vi.useRealTimers();
});

describe("opencodeHelpers", () => {
  it("ends immediately at end_turn when no helper or background shell started", () => {
    const onSettle = vi.fn();
    const helpers = createOpenCodeHelpers({ settleMs: 50, canSettle: () => true, onSettle });
    expect(helpers.onEndTurn()).toBe("done");
    expect(helpers.isLive()).toBe(false);
    expect(helpers.waitedOnBackground()).toBe(false);
    expect(onSettle).not.toHaveBeenCalled();
  });

  it("does not fire settle during 45s gaps after helper close, tool result, or streaming tool input", () => {
    vi.useFakeTimers();
    const onSettle = vi.fn();
    let busy = false;
    const helpers = createOpenCodeHelpers({ settleMs: 10_000, canSettle: () => !busy, onSettle });
    helpers.markChildUpdatesSupported();

    expect(
      helpers.onToolCompleted({
        name: "subagent",
        rawOutput: { metadata: { status: "running", sessionID: "ses_c1" } },
      }),
    ).toBe("helper");
    expect(helpers.onEndTurn()).toBe("background");

    // 1. Helper closes -> 45s gap before parent wakes: settle must NOT fire.
    expect(helpers.onChildStatus("ses_c1", "completed")).toBe("closed");
    expect(helpers.open()).toBe(0);
    vi.advanceTimersByTime(45_000);
    expect(onSettle).not.toHaveBeenCalled();

    // 2. Parent wakes, runs a tool, tool completes -> 45s gap before next step: settle must NOT fire.
    busy = true;
    expect(helpers.onParentEvent("msg_2")).toBe(true);
    busy = false;
    helpers.onParentToolCompleted();
    vi.advanceTimersByTime(45_000);
    expect(onSettle).not.toHaveBeenCalled();

    // 3. Parent says interim words, then immediately starts a long tool_call (tool-input-start -> busy = true)
    //    for 45s, completes it, and emits final words -> settles 10s after final words.
    helpers.onParentReply();
    vi.advanceTimersByTime(5_000);
    expect(onSettle).not.toHaveBeenCalled();
    busy = true;
    helpers.onParentEvent("msg_2");
    vi.advanceTimersByTime(45_000);
    expect(onSettle).not.toHaveBeenCalled();

    busy = false;
    helpers.onParentToolCompleted();
    vi.advanceTimersByTime(45_000);
    expect(onSettle).not.toHaveBeenCalled();

    helpers.onParentReply();
    expect(helpers.repliedAfterBackground()).toBe(true);
    vi.advanceTimersByTime(9_999);
    expect(onSettle).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onSettle).toHaveBeenCalledTimes(1);
  });

  it("settles promptly when a helper is interrupted (denied ask) without waking the parent", () => {
    vi.useFakeTimers();
    const onSettle = vi.fn();
    const helpers = createOpenCodeHelpers({ settleMs: 100, canSettle: () => true, onSettle });
    helpers.markChildUpdatesSupported();

    helpers.onChildStatus("ses_c1", "running");
    helpers.onChildStatus("ses_c2", "running");
    expect(helpers.onEndTurn()).toBe("background");

    helpers.onChildStatus("ses_c1", "completed");
    helpers.onParentEvent("msg_wake_1");
    helpers.onParentReply();
    expect(helpers.repliedAfterBackground()).toBe(false);

    helpers.onChildStatus("ses_c2", "interrupted");
    expect(helpers.open()).toBe(0);
    vi.advanceTimersByTime(100);
    expect(onSettle).toHaveBeenCalledTimes(1);
    expect(helpers.waitedOnBackground()).toBe(true);
    expect(helpers.repliedAfterBackground()).toBe(false);
  });

  it("keeps awaitingModel when a second helper is interrupted after an earlier helper completed without a wake yet", () => {
    vi.useFakeTimers();
    const onSettle = vi.fn();
    const helpers = createOpenCodeHelpers({ settleMs: 100, canSettle: () => true, onSettle });
    helpers.markChildUpdatesSupported();

    helpers.onChildStatus("ses_c1", "running");
    helpers.onChildStatus("ses_c2", "running");
    expect(helpers.onEndTurn()).toBe("background");

    helpers.onChildStatus("ses_c1", "completed");
    helpers.onChildStatus("ses_c2", "interrupted");
    expect(helpers.open()).toBe(0);
    vi.advanceTimersByTime(500);
    expect(onSettle).not.toHaveBeenCalled();

    helpers.onParentEvent("msg_wake_c1");
    helpers.onParentReply();
    vi.advanceTimersByTime(100);
    expect(onSettle).toHaveBeenCalledTimes(1);
  });

  it("settles when helpers started and already closed before end_turn", () => {
    vi.useFakeTimers();
    const onSettle = vi.fn();
    const helpers = createOpenCodeHelpers({ settleMs: 100, canSettle: () => true, onSettle });
    helpers.onChildStatus("ses_c1", "running");
    helpers.onChildStatus("ses_c1", "completed");

    expect(helpers.onEndTurn()).toBe("settle");
    expect(helpers.isLive()).toBe(true);
    expect(helpers.waitedOnBackground()).toBe(false);

    vi.advanceTimersByTime(100);
    expect(onSettle).toHaveBeenCalledTimes(1);
  });

  it("closes a background shell on parent wake only when no helper closed in between", () => {
    vi.useFakeTimers();
    const onSettle = vi.fn();
    const helpers = createOpenCodeHelpers({ settleMs: 100, canSettle: () => true, onSettle });
    helpers.markChildUpdatesSupported();

    helpers.onChildStatus("ses_c1", "running");
    expect(
      helpers.onToolCompleted({
        name: "shell",
        rawOutput: { metadata: { status: "running", shellID: "sh_1" } },
      }),
    ).toBe("shell");
    expect(helpers.hasOpenShell()).toBe(true);
    expect(helpers.open()).toBe(2);
    expect(helpers.onEndTurn()).toBe("background");

    helpers.onChildStatus("ses_c1", "completed");
    helpers.onParentEvent("msg_helper_wake");
    expect(helpers.hasOpenShell()).toBe(true);
    expect(helpers.open()).toBe(1);

    helpers.onParentEvent("msg_shell_wake");
    expect(helpers.hasOpenShell()).toBe(false);
    expect(helpers.open()).toBe(0);
    helpers.onParentReply();

    vi.advanceTimersByTime(100);
    expect(onSettle).toHaveBeenCalledTimes(1);
  });

  it("keeps open helpers tracked across prompts when startRequest is called", () => {
    const onSettle = vi.fn();
    const helpers = createOpenCodeHelpers({ settleMs: 100, canSettle: () => true, onSettle });
    helpers.onChildStatus("ses_c1", "running");
    helpers.startRequest();
    expect(helpers.open()).toBe(1);
    expect(helpers.isLive()).toBe(false);
    expect(helpers.onEndTurn()).toBe("background");
  });

  it("closes open helpers on parent wake in cap-off degraded mode", () => {
    vi.useFakeTimers();
    const onSettle = vi.fn();
    const helpers = createOpenCodeHelpers({ settleMs: 100, canSettle: () => true, onSettle });
    helpers.onToolCompleted({
      name: "subagent",
      rawOutput: { metadata: { status: "running", sessionID: "ses_c1" } },
    });
    expect(helpers.onEndTurn()).toBe("background");
    helpers.onParentEvent("msg_wake");
    expect(helpers.open()).toBe(0);
    helpers.onParentReply();
    vi.advanceTimersByTime(100);
    expect(onSettle).toHaveBeenCalledTimes(1);
    expect(helpers.repliedAfterBackground()).toBe(true);
  });
});
