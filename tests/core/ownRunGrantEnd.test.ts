/**
 * A check the User pressed ends however its runs' grants end (#3961): a grant whose end fails is
 * logged, and the check's card still hears how the check ended instead of showing it running.
 */
import { describe, expect, it, vi } from "vitest";
import type { OwnAiRunner } from "../../src/core/adapters";
import type { RunCall } from "../../src/core/agents/askedChecks";
import { createOwnAiChecks } from "../../src/core/agents/ownRun";
import type { AgentPairing, OwnAiCheckEnd } from "../../src/core/api";

const PAIRING: AgentPairing = {
  id: "pairing-1",
  name: "Claude Code",
  folderIds: [],
  client: "claude-code",
  propose: false,
  lastUsedAt: null,
  createdAt: "2026-11-30T00:00:00.000Z",
};

/** A command line that reports one mark through the grant's calls, then finishes. */
const reportingRunner = (reported: () => void): OwnAiRunner => ({
  installed: async () => true,
  choosesModes: () => false,
  status: async () => ({ kind: "ready" }),
  run: async (request) => {
    request.started?.();
    reported();
    return { kind: "finished", reply: "Checked." };
  },
  purge: async () => true,
});

describe("A pressed check whose grant fails to end (#3961)", () => {
  it("ends the check with what landed, logs the failed end, and no longer lists it running", async () => {
    const ended: OwnAiCheckEnd[] = [];
    const warn = vi.fn();
    let called: ((call: RunCall) => void) | undefined;
    const checks = createOwnAiChecks({
      runner: reportingRunner(() =>
        called?.({
          tool: "report_check",
          summary: "Tides",
          outcome: "done",
          problem: null,
          count: 1,
          documentIds: [],
          effects: [],
        }),
      ),
      askable: () => [PAIRING],
      checkGrant: (_pairingId, _mindId, _stopped, _share, onCall) => {
        called = onCall;
        return {
          launch: { command: "incarnamind", args: [], env: {} },
          end: () => Promise.reject(new Error("The connection would not close.")),
        };
      },
      consented: async () => true,
      heldBack: () => null,
      stillReading: () => false,
      progress: () => ({ done: 1, total: 1 }),
      onReachChange: () => () => undefined,
      ended: (end) => ended.push(end),
      titleOf: () => "Tides",
      lifetime: new AbortController().signal,
      log: { info: vi.fn(), warn, error: vi.fn() },
    });

    expect(await checks.check("mind-1")).toEqual({ kind: "started", pairing: PAIRING });
    await vi.waitFor(() => expect(ended).toHaveLength(1));
    expect(ended[0]).toMatchObject({
      mindId: "mind-1",
      pairingId: PAIRING.id,
      outcome: "landed",
      problem: null,
    });
    expect(checks.runningChecks()).toEqual([]);
    expect(warn).toHaveBeenCalledWith("agents.ownCheckGrantEnd", { error: "Error" });
  });
});
