import { describe, expect, test, vi } from "vitest";
import { createSharedCheckFeedback } from "../../src/core/agents/ownCheckFeedback";
import { newCheckShare } from "../../src/core/answers/checks/judgedOutside";
import { NotFoundError } from "../../src/core/errors";

describe("createSharedCheckFeedback deleted-Note handling", () => {
  // protects=deleting a Note while its own-AI check is stopping never logs spurious NotFoundError warnings from syncEarly or progressOf; fails_when=NotFoundError is logged as a warning or other errors are swallowed
  test("treats NotFoundError as a quiet no-op and still logs unexpected errors", () => {
    const warn = vi.fn();
    const log = {
      debug: vi.fn(),
      info: vi.fn(),
      warn,
      error: vi.fn(),
    };
    const checkingEarly = vi.fn();
    const share = newCheckShare();

    let earlyError: Error = new NotFoundError("Note deleted");
    let progressError: Error = new NotFoundError("Note deleted");

    const { progressOf, feedback } = createSharedCheckFeedback(
      {
        progress: () => {
          throw progressError;
        },
        heldEarly: () => {
          throw earlyError;
        },
        checkingEarly,
        log,
      },
      {
        mindId: "mind-deleted",
        pairingId: "pairing-1",
        requestId: "req-1",
        share,
        wholeNote: true,
        publishObservation: vi.fn(),
      },
    );

    expect(progressOf()).toBeNull();
    feedback?.syncEarly();
    expect(warn).not.toHaveBeenCalled();
    expect(checkingEarly).not.toHaveBeenCalled();

    earlyError = new TypeError("unexpected early failure");
    progressError = new RangeError("unexpected progress failure");
    expect(progressOf()).toBeNull();
    feedback?.syncEarly();
    expect(warn).toHaveBeenCalledWith("agents.ownCheckProgress", { error: "RangeError" });
    expect(warn).toHaveBeenCalledWith("agents.ownCheckEarly", { error: "TypeError" });
  });
});
