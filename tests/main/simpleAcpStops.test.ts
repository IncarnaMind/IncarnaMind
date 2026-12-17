/**
 * A Note's conversation on an ACP program run through the simple runner, as Antigravity's, tells
 * the program the User's Stop apart from any other stop (#4144).
 */
import { describe, expect, it } from "vitest";
import type { AcpConversationRun } from "../../src/main/acpAdapter";
import { executeSimpleAcpOwn, type SimpleAcpRuntime } from "../../src/main/ownAiSimpleAcp";

const runtime: SimpleAcpRuntime = {
  runMs: 60_000,
  maxRunBytes: 1_000_000,
  stallMs: 60_000,
  settleMs: 0,
  folderReady: async () => ({ kind: "ready", folder: "/conversation" }),
  readSessions: async () => [],
  keepSession: async () => undefined,
  keepOpenCodeSession: async () => undefined,
};

async function runWith(stops?: { stopSignal: AbortSignal; hardStop: AbortSignal }) {
  let given: AcpConversationRun | undefined;
  const signal = new AbortController().signal;
  await executeSimpleAcpOwn(
    runtime,
    "Antigravity",
    "antigravity",
    "Antigravity",
    async (run) => {
      given = run;
      return { kind: "finished", reply: "Done." };
    },
    {
      client: "antigravity",
      server: { command: "agent", args: [], env: {} },
      tools: "all",
      instructions: "Help.",
      prompt: "Sum up the ferry plan",
      signal,
      ...(stops && { stops }),
    },
    "/bin/agy",
    "1.0.0",
    { key: "conv-ferry", sessionId: "11111111-1111-4111-8111-111111111111", resume: false },
    { ask: async () => "deny" },
  );
  return { given, signal };
}

describe("the simple ACP runner's stops (#4144)", () => {
  // protects=the run is given the User's Stop and the hard stop as the core gave them, so a Note leaving reach stops the program at once rather than after the graceful cancel's wait; fails_when=the runner passes the run's whole signal as the User's Stop, and every stop waits out the grace period
  it("passes the User's Stop and the hard stop on as given", async () => {
    const stops = {
      stopSignal: new AbortController().signal,
      hardStop: new AbortController().signal,
    };
    const { given } = await runWith(stops);
    expect(given?.stopSignal).toBe(stops.stopSignal);
    expect(given?.hardStop).toBe(stops.hardStop);
  });

  // protects=a run started without the core's stops keeps reading its own signal as the User's Stop, as before (#4144); fails_when=such a run loses its Stop signal and any stop, a time limit too, takes the graceful path
  it("keeps the run's signal as the User's Stop when no stops are given", async () => {
    const { given, signal } = await runWith();
    expect(given?.stopSignal).toBe(signal);
    expect(given?.hardStop).toBeUndefined();
  });
});
