import { expect, test } from "vitest";
import { ExpectedFailHalfwayTracker } from "../../e2e/stress/expectedFailures";

const ENDED = "2026-01-01 WARN agents.ownAiConversation.ended problem=failed";
const WARN =
  '2026-01-01 WARN console.warn message="A request of the User\'s own Claude Code failed: status none, code none"';

test("matches a fail-halfway ask's error lines even when they arrive many steps later", () => {
  const tracker = new ExpectedFailHalfwayTracker();
  tracker.start();

  // Consumed 1-to-1 regardless of elapsed steps.
  expect(tracker.consumeLogLine(WARN)).toBe(true);
  expect(tracker.consumeLogLine(ENDED)).toBe(true);

  // Any further failure without another started fail-halfway ask is still reported.
  expect(tracker.consumeLogLine(WARN)).toBe(false);
  expect(tracker.consumeLogLine(ENDED)).toBe(false);
});

test("clears pending expected failures on restart so post-restart failures are never masked", () => {
  const tracker = new ExpectedFailHalfwayTracker();
  tracker.start();
  tracker.reset();

  expect(tracker.consumeLogLine(WARN)).toBe(false);
  expect(tracker.consumeLogLine(ENDED)).toBe(false);
});
