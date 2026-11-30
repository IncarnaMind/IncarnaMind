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

  it("tracks subagent and child_update lifecycle, waits in background, and settles after reply", () => {
    vi.useFakeTimers();
    const onSettle = vi.fn();
    let busy = false;
    const helpers = createOpenCodeHelpers({ settleMs: 200, canSettle: () => !busy, onSettle });
    helpers.markChildUpdatesSupported();

    expect(
      helpers.onToolCompleted({
        name: "subagent",
        rawOutput: { metadata: { status: "running", sessionID: "ses_c1" } },
      }),
    ).toBe("helper");
    expect(helpers.open()).toBe(1);
    expect(helpers.hasOpenHelper()).toBe(true);
    expect(helpers.startedThisRequest()).toBe(true);

    expect(helpers.onEndTurn()).toBe("background");
    expect(helpers.isLive()).toBe(true);
    expect(helpers.waitedOnBackground()).toBe(true);
    expect(helpers.repliedAfterBackground()).toBe(false);

    vi.advanceTimersByTime(500);
    expect(onSettle).not.toHaveBeenCalled();

    expect(helpers.onChildStatus("ses_c1", "completed")).toBe("closed");
    expect(helpers.open()).toBe(0);

    // Parent wakes, runs a tool (busy = true), then replies after all helpers closed.
    busy = true;
    expect(helpers.onParentEvent("msg_2")).toBe(true);
    vi.advanceTimersByTime(500);
    expect(onSettle).not.toHaveBeenCalled();

    busy = false;
    helpers.onParentReply();
    expect(helpers.repliedAfterBackground()).toBe(true);
    helpers.armSettle();
    vi.advanceTimersByTime(199);
    expect(onSettle).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onSettle).toHaveBeenCalledTimes(1);
  });

  it("tracks repliedAfterBackground as false when parent only replied while another helper was still open", () => {
    vi.useFakeTimers();
    const onSettle = vi.fn();
    const helpers = createOpenCodeHelpers({ settleMs: 100, canSettle: () => true, onSettle });
    helpers.markChildUpdatesSupported();

    helpers.onChildStatus("ses_c1", "running");
    helpers.onChildStatus("ses_c2", "running");
    expect(helpers.onEndTurn()).toBe("background");

    helpers.onChildStatus("ses_c1", "completed");
    expect(helpers.open()).toBe(1);
    helpers.onParentEvent("msg_wake_1");
    helpers.onParentReply();
    // Still one helper open, so this interim wake does not count as replying after background.
    expect(helpers.repliedAfterBackground()).toBe(false);

    helpers.onChildStatus("ses_c2", "completed");
    expect(helpers.open()).toBe(0);
    vi.advanceTimersByTime(100);
    expect(onSettle).toHaveBeenCalledTimes(1);
    expect(helpers.waitedOnBackground()).toBe(true);
    expect(helpers.repliedAfterBackground()).toBe(false);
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

    // Helper closes -> next parent wake is for the helper, so the shell stays open.
    helpers.onChildStatus("ses_c1", "completed");
    helpers.onParentEvent("msg_helper_wake");
    expect(helpers.hasOpenShell()).toBe(true);
    expect(helpers.open()).toBe(1);

    // Next distinct parent wake (new messageId, no helper closure in between) closes the shell.
    helpers.onParentEvent("msg_shell_wake");
    expect(helpers.hasOpenShell()).toBe(false);
    expect(helpers.open()).toBe(0);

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
