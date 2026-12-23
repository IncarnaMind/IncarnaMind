import { beforeEach, describe, expect, it, vi } from "vitest";

let agentsChanged: () => void = () => undefined;
let checkers: { id: string }[] = [];

vi.mock("../../src/renderer/src/core", () => ({
  core: {
    on: (_event: string, listener: () => void) => {
      agentsChanged = listener;
      return () => undefined;
    },
    listItemCheckers: async () => checkers,
  },
}));
vi.mock("../../src/renderer/src/store", () => ({
  useAppStore: { getState: () => ({ reportError: () => undefined }) },
}));

const NOTE = { kind: "note", mindId: "mind-1" } as const;

/** The agents changed, and what follows from it has settled. */
const connected = async (list: { id: string }[]) => {
  checkers = list;
  agentsChanged();
  await new Promise((done) => setImmediate(done));
};

// protects=a Check that said it needs an AI goes on by itself, once, when an AI that can run it here is connected (#5055); fails_when=it starts with no AI that can run it, runs twice, runs after the User checked something themselves, or starts long after it was asked for
describe("a check that waits for the User's AI", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers({ toFake: ["Date"] });
  });

  it("goes on once, when an AI that can run it is connected", async () => {
    const { checkOnceConnected } = await import("../../src/renderer/src/checkOnceConnected");
    const run = vi.fn();
    checkOnceConnected(NOTE, run);
    await connected([]);
    expect(run).not.toHaveBeenCalled();
    await connected([{ id: "claude" }]);
    await connected([{ id: "claude" }]);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("doesn't go on after another check, or long after", async () => {
    const { checkOnceConnected, forgetWaitingCheck } = await import(
      "../../src/renderer/src/checkOnceConnected"
    );
    const run = vi.fn();
    checkOnceConnected(NOTE, run);
    forgetWaitingCheck();
    await connected([{ id: "claude" }]);
    vi.setSystemTime("2026-12-23T10:00:00Z");
    checkOnceConnected(NOTE, run);
    vi.setSystemTime("2026-12-23T10:31:00Z");
    await connected([{ id: "claude" }]);
    expect(run).not.toHaveBeenCalled();
  });
});
