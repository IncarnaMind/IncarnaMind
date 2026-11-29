import { beforeEach, expect, test, vi } from "vitest";

/*
 * Stop on a Note's Check that waits for its Documents to be read (#3906): it has sent nothing,
 * so it ends at once, and the steps after its wait find it gone. A Check that runs keeps its
 * running state until the run itself ends.
 */

const cancelled = vi.hoisted(() => [] as string[]);
vi.mock("../../src/renderer/src/core", () => ({
  core: {
    on: () => () => undefined,
    cancelCheck: async (requestId: string) => {
      cancelled.push(requestId);
    },
  },
}));

const { stopCheck, useChecks } = await import("../../src/renderer/src/checks");

beforeEach(() => {
  cancelled.length = 0;
  useChecks.setState({ running: {}, background: {} });
});

// protects=#3906 Stop on a Check waiting for its Documents stops its request and ends its running state at once, while Stop on a running check leaves that to the run's end; fails_when=the waiting Check stays shown as running after Stop, or a running check loses its state before it unwinds
test("Stop ends a waiting Check at once, and leaves a running one to end itself", () => {
  useChecks.setState({ running: { note: { requestId: "waiting", action: "reading" } } });
  stopCheck("note");
  expect(cancelled).toEqual(["waiting"]);
  expect(useChecks.getState().running.note).toBeUndefined();

  useChecks.setState({ running: { note: { requestId: "run", action: "whole-mind" } } });
  stopCheck("note");
  expect(cancelled).toEqual(["waiting", "run"]);
  expect(useChecks.getState().running.note).toEqual({ requestId: "run", action: "whole-mind" });
});
