/**
 * Every failure path inside `createOwnAiChecks` settles the check and emits `ended` when begun,
 * rather than leaving callers and windows waiting forever.
 */
import { describe, expect, it } from "vitest";
import type { OwnAiRunner } from "../../src/core/adapters";
import { createOwnAiChecks, type OwnAiChecksOptions } from "../../src/core/agents/ownRun";
import type { AgentPairing, OwnAiCheckEnd } from "../../src/core/api";

const PAIRING: AgentPairing = {
  id: "pairing-1",
  name: "Claude Code",
  client: "claude-code",
  folderIds: [],
  propose: false,
  createdAt: "2027-01-01T00:00:00.000Z",
  lastUsedAt: null,
};

const LOG: OwnAiChecksOptions["log"] = {
  info() {},
  warn() {},
  error() {},
};

function makeOptions(
  runner: OwnAiRunner,
  ended: OwnAiCheckEnd[],
  overrides: Partial<OwnAiChecksOptions> = {},
): OwnAiChecksOptions {
  return {
    lifetime: new AbortController().signal,
    runner,
    askable: () => [PAIRING],
    consented: async () => true,
    heldBack: () => null,
    emptyScope: () => null,
    onReachChange: () => () => {},
    checkGrant: () => ({
      launch: { command: "node", args: [], env: {} },
      end: async () => {},
    }),
    progress: () => ({ done: 0, total: 1 }),
    titleOf: () => "Note",
    ended: (end) => ended.push(end),
    log: LOG,
    ...overrides,
  };
}

describe("ownRun always settles and emits ended on unexpected errors", () => {
  // protects=if finish() throws after a check has begun, options.ended still fires so windows clear the working sign; fails_when=finish().catch only settles observation and skips options.ended
  it("emits ended when finish throws after the check has begun", async () => {
    const ended: OwnAiCheckEnd[] = [];
    const runner: OwnAiRunner = {
      installed: async () => true,
      status: async () => ({ kind: "ready" }),
      choosesModes: () => false,
      purge: async () => false,
      run: async ({ started }) => {
        started?.();
        return { kind: "finished", reply: "" };
      },
    };
    const checks = createOwnAiChecks(
      makeOptions(runner, ended, {
        onReachChange: () => () => {
          throw new Error("reach cleanup failed");
        },
      }),
    );

    const start = await checks.check("mind-1");
    expect(start.kind).toBe("started");
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(ended).toEqual([
      {
        mindId: "mind-1",
        pairingId: PAIRING.id,
        outcome: "failed",
        problem: "failed",
      },
    ]);
    expect(checks.isRunning("mind-1")).toBe(false);
  });

  // protects=a synchronous throw inside runOne (e.g. checkGrant) still settles the start promise and releases the running entry; fails_when=live stays > 0 and check() rejects or hangs while isRunning stays true
  it("settles as failed when checkGrant throws synchronously in runOne", async () => {
    const ended: OwnAiCheckEnd[] = [];
    const runner: OwnAiRunner = {
      installed: async () => true,
      status: async () => ({ kind: "ready" }),
      choosesModes: () => false,
      purge: async () => false,
      run: async () => ({ kind: "finished", reply: "" }),
    };
    const checks = createOwnAiChecks(
      makeOptions(runner, ended, {
        checkGrant: () => {
          throw new Error("sync grant error");
        },
      }),
    );

    const start = await checks.check("mind-2");
    expect(start).toMatchObject({ kind: "problem", pairing: PAIRING, problem: "failed" });
    expect(checks.isRunning("mind-2")).toBe(false);
  });

  // protects=a secondary worker's setup failure leaves places instead of letting places.fill() recurse infinitely on the same check; fails_when=checkGrant is called unboundedly and blows the stack
  it("stops refilling the same check when a secondary worker's checkGrant throws synchronously", async () => {
    const ended: OwnAiCheckEnd[] = [];
    let grantCalls = 0;
    const firstDone = Promise.withResolvers<void>();
    const runner: OwnAiRunner = {
      installed: async () => true,
      status: async () => ({ kind: "ready" }),
      choosesModes: () => false,
      purge: async () => false,
      run: async ({ started }) => {
        started?.();
        await firstDone.promise;
        return { kind: "finished", reply: "" };
      },
    };
    const checks = createOwnAiChecks(
      makeOptions(runner, ended, {
        toJudge: () => 60,
        progress: () => ({ done: 0, total: 60 }),
        checkGrant: () => {
          grantCalls += 1;
          if (grantCalls > 1) throw new Error("secondary grant error");
          return {
            launch: { command: "node", args: [], env: {} },
            end: async () => {},
          };
        },
      }),
    );

    const start = await checks.check("mind-3");
    expect(start.kind).toBe("started");
    expect(grantCalls).toBe(2);
    firstDone.resolve();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(checks.isRunning("mind-3")).toBe(false);
    expect(ended).toHaveLength(1);
  });
});
