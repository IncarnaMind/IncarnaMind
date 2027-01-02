import { afterEach, describe, expect, test, vi } from "vitest";
import { ASKED_CHECK_MS, createAskedChecks } from "../../src/core/agents/askedChecks";
import { createStartLimit } from "../../src/core/agents/startLimit";
import { heldTime } from "../../src/core/answers/checks/heldTime";
import { ALL_SHARED_ID } from "../../src/core/api";
import type { LibraryCopiesAdapter, LibraryCopy } from "../../src/core/libraryCopies";
import { createSleepTracker } from "../../src/core/sleepTracker";
import { realTimers } from "../../src/core/sources/pace";
import { agentsAdapter, connectLegacyAgent } from "../helpers/agents";
import { checkGenerate, checkReply } from "../helpers/checks";
import { createTempDataFolder, manualClock, startCore } from "../helpers/core";
import { addAndProcess, writeSourceFile } from "../helpers/documents";
import { heldClock } from "../helpers/heldClock";
import { connectToMind } from "../helpers/mindClient";
import { writeMind } from "../helpers/minds";
import { scriptedModel } from "../helpers/models";

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

afterEach(() => {
  vi.useRealTimers();
});

describe("sleep and clock safeguards in core", () => {
  test("createStartLimit does not end a turn that was only asleep past its limit", async () => {
    const controller = new AbortController();
    const sleep = createSleepTracker();
    let silentCalls = 0;
    const realPerf = performance.now.bind(performance);
    let offset = 0;
    performance.now = () => realPerf() + offset;
    try {
      const limit = createStartLimit(
        60,
        controller.signal,
        () => {
          silentCalls += 1;
        },
        sleep,
      );
      limit.begin();
      await new Promise((r) => setTimeout(r, 20));
      sleep.sleep();
      // Sleep longer than the 60ms limit AND jump performance.now() by 10 minutes
      offset += 10 * 60_000;
      await new Promise((r) => setTimeout(r, 90));
      sleep.wake();
      expect(silentCalls).toBe(0);
      limit.alive();
      await new Promise((r) => setTimeout(r, 80));
      expect(silentCalls).toBe(0);
      limit.end();
    } finally {
      performance.now = realPerf;
    }
  });

  test("askedChecks does not expire an outside-AI check while the computer slept 9 hours", async () => {
    const clock = manualClock("2026-10-12T22:00:00Z");
    const dataDir = await createTempDataFolder();
    const sources = await createTempDataFolder();
    const core = startCore(dataDir, {
      now: clock.now,
      agents: { ...(await agentsAdapter(dataDir)), openLink: async () => {} },
    });
    const client = await (async () => {
      await addAndProcess(core, [
        await writeSourceFile(sources, "Revenue.md", "Revenue reached £400 million in 2026.\n"),
      ]);
      const mind = await core.createMind({ title: "Sleep check note" });
      const c = await connectToMind(core, mind.id);
      writeMind(c, [
        { type: "paragraph", content: [{ type: "text", text: "Revenue reached £400 million." }] },
      ]);
      return { mind, c };
    })();
    let agent: Awaited<ReturnType<typeof connectLegacyAgent>> | null = null;
    try {
      await core.setAgentsEnabled(true);
      const { pairing, launch } = await core.connectAgent({
        name: "SleepAgent",
        client: "cursor",
        folderIds: [ALL_SHARED_ID],
        propose: false,
      });
      const ended: unknown[] = [];
      core.on("agents.askedCheckEnded", (ev) => ended.push(ev));

      const ask = await core.askAgent({
        pairingId: pairing.id,
        mindId: client.mind.id,
        ask: { kind: "check" },
      });
      expect(ask).toBeDefined();

      core.systemSleeping();
      clock.advance(9 * HOUR);
      core.systemAwake();

      // Must NOT have timed out during the 9-hour sleep, and the MCP agent can still draw the check!
      expect(ended).toEqual([]);
      agent = await connectLegacyAgent(launch);
      const res = (await agent.callTool({
        name: "check_mind_yourself",
        arguments: { mindId: client.mind.id },
      })) as { isError?: boolean; content?: { text?: string }[] };
      expect(res.isError, JSON.stringify(res)).not.toBe(true);
      expect(ended).toEqual([]);
    } finally {
      await agent?.close().catch(() => {});
      await core.close();
    }
  });

  test("built-in claim check does not time out while the computer sleeps past claimTimeLimitMs", async () => {
    let release = () => {};
    let markEntered = () => {};
    let hold = Promise.resolve();
    const claim = "Revenue was £400 million in 2026.";
    const plans = { [claim]: { verdict: "supported" as const, quote: claim } };
    const model = scriptedModel(
      (call) => {
        const reply = checkReply(call, plans);
        if (typeof reply === "object" && "text" in reply) {
          markEntered();
          return { ...reply, pause: { after: 0, until: hold } };
        }
        return reply;
      },
      { generate: checkGenerate(plans) },
    );
    const dataDir = await createTempDataFolder();
    const sources = await createTempDataFolder();
    const clock = heldClock();
    const core = startCore(dataDir, {
      createChatModel: () => model,
      paceTimers: clock.timers,
      contradictionWatch: { delayMs: 60_000, claimTimeLimitMs: 300 },
    });
    const runPausedCheck = () => {
      const entered = new Promise<void>((resolve) => {
        markEntered = resolve;
      });
      hold = new Promise<void>((resolve) => {
        release = resolve;
      });
      return { entered, pending: core.checkClaim({ claim }) };
    };
    try {
      await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });
      await addAndProcess(core, [
        await writeSourceFile(sources, "Facts.md", "Revenue was £400 million in 2026.\n"),
      ]);

      // Drive the check's timer on heldClock so a slow runner cannot exhaust 300ms before sleep.
      const sleeping = runPausedCheck();
      await sleeping.entered;
      core.systemSleeping();
      clock.advance(1_000);
      await Promise.resolve();
      core.systemAwake();
      release();
      expect((await sleeping.pending).verdict).toBe("supported");

      // Without sleep, the same 1,000ms advance past 300ms still times out.
      const awake = runPausedCheck();
      await awake.entered;
      clock.advance(1_000);
      const awakeResult = await awake.pending;
      release();
      expect(awakeResult).toMatchObject({ verdict: "not-checked", reason: "timed-out" });
    } finally {
      await core.close();
    }
  });

  test("libraryCopies retries cleanly after a failure when the clock is set back by a day", async () => {
    const clock = manualClock("2026-10-12T10:00:00Z");
    const copies: LibraryCopy[] = [];
    let outcome: "made" | "failed" = "failed";
    let tried = 0;
    const adapter: LibraryCopiesAdapter = {
      quietMs: 15,
      store: {
        list: async () => [...copies],
        async make() {
          tried += 1;
          if (outcome === "made") {
            const madeAt = clock.now().toISOString();
            copies.unshift({ id: `copy-${madeAt}`, madeAt, bytes: 1000, beforeUpdate: false });
          }
          return outcome;
        },
        remove: async (ids) => {
          for (let i = copies.length - 1; i >= 0; i--) {
            const copy = copies[i];
            if (copy && ids.includes(copy.id)) copies.splice(i, 1);
          }
        },
        newestGood: async () => copies[0] ?? null,
        changedAt: async () => "2000-01-01T00:00:00.000Z",
      },
    };
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir, { now: clock.now, libraryCopies: adapter });
    try {
      await expect.poll(() => tried).toBeGreaterThanOrEqual(1);
      const afterFail = tried;
      // Set clock BACK by 1 day, let a quiet tick clamp the future rest, then recover outcome and advance 2 hours
      clock.advance(-DAY);
      await new Promise((r) => setTimeout(r, 40));
      outcome = "made";
      clock.advance(2 * HOUR);
      await expect.poll(() => tried, { timeout: 2_000 }).toBeGreaterThan(afterFail);
      expect(copies.length).toBe(1);
    } finally {
      await core.close();
    }
  });

  test("createAskedChecks still expires after ASKED_CHECK_MS of awake time", () => {
    const clock = manualClock("2026-10-12T10:00:00Z");
    const ended: (string | undefined)[] = [];
    const asked = createAskedChecks(
      () => clock.now().toISOString(),
      (e) => ended.push(e.reason),
    );
    asked.asked("p1", "m1");
    expect(asked.holds("p1", "m1")).toBe(true);
    clock.advance(ASKED_CHECK_MS + 1);
    expect(asked.holds("p1", "m1")).toBe(false);
    expect(ended).toEqual(["timeout"]);
    asked.close();
  });

  test("heldTime aborts after awake time without sleep", async () => {
    const held = heldTime(realTimers);
    const abort = new AbortController();
    const sig = held.timeout(50, abort.signal);
    await expect.poll(() => sig.aborted, { timeout: 1_000 }).toBe(true);
  });

  test("sleepTracker ends a missed sleep after 12 on-time beats and ignores a late wake", async () => {
    vi.useFakeTimers();
    let missed = 0;
    let wakes = 0;
    const sleep = createSleepTracker({
      onMissedWake: () => {
        missed += 1;
      },
    });
    sleep.onWake(() => {
      wakes += 1;
    });
    try {
      sleep.sleep();
      await vi.advanceTimersByTimeAsync(11 * 5_000);
      expect(sleep.sleeping()).toBe(true);
      expect(missed).toBe(0);
      expect(wakes).toBe(0);

      await vi.advanceTimersByTimeAsync(5_000);
      expect(sleep.sleeping()).toBe(false);
      expect(missed).toBe(1);
      expect(wakes).toBe(1);

      // A late OS resume after self-wake is a harmless no-op.
      sleep.wake();
      expect(missed).toBe(1);
      expect(wakes).toBe(1);
    } finally {
      sleep.close();
    }
  });

  test("sleepTracker resets its missed-wake count after a real sleep gap between beats", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout"] });
    const realPerf = performance.now.bind(performance);
    let nowMs = 1_000;
    performance.now = () => nowMs;
    let missed = 0;
    let wakes = 0;
    const sleep = createSleepTracker({
      onMissedWake: () => {
        missed += 1;
      },
    });
    sleep.onWake(() => {
      wakes += 1;
    });
    try {
      sleep.sleep();
      for (let i = 0; i < 6; i++) {
        nowMs += 5_000;
        await vi.advanceTimersByTimeAsync(5_000);
      }
      expect(sleep.sleeping()).toBe(true);

      // Simulate an OS sleep gap (> 2 * beatMs) before the next beat fires.
      nowMs += 30_000;
      await vi.advanceTimersByTimeAsync(5_000);
      expect(sleep.sleeping()).toBe(true);
      expect(missed).toBe(0);

      // Count restarted at 0: 11 fresh on-time beats are still not enough.
      for (let i = 0; i < 11; i++) {
        nowMs += 5_000;
        await vi.advanceTimersByTimeAsync(5_000);
      }
      expect(sleep.sleeping()).toBe(true);
      expect(missed).toBe(0);

      // The 12th consecutive on-time beat ends the missed sleep.
      nowMs += 5_000;
      await vi.advanceTimersByTimeAsync(5_000);
      expect(sleep.sleeping()).toBe(false);
      expect(missed).toBe(1);
      expect(wakes).toBe(1);
    } finally {
      sleep.close();
      performance.now = realPerf;
    }
  });

  test("heldTime spends only the remaining awake budget after sleep past the limit", async () => {
    vi.useFakeTimers();
    const sleep = createSleepTracker();
    const base = {
      now: () => performance.now(),
      sleep: (ms: number, signal: AbortSignal) =>
        new Promise<void>((resolve, reject) => {
          if (signal.aborted) return reject(signal.reason);
          const timer = setTimeout(() => {
            signal.removeEventListener("abort", onAbort);
            resolve();
          }, ms);
          const onAbort = () => {
            clearTimeout(timer);
            reject(signal.reason);
          };
          signal.addEventListener("abort", onAbort, { once: true });
        }),
    };
    const held = heldTime(base, sleep);
    const stop = new AbortController();
    try {
      let sleepDone = false;
      const sleeping = held.timers.sleep(100, stop.signal).then(() => {
        sleepDone = true;
      });
      const timedOut = held.timeout(100, stop.signal);

      // 20 ms awake, then asleep from 20 ms to 250 ms (past the 100 ms limit).
      await vi.advanceTimersByTimeAsync(20);
      sleep.sleep();
      await vi.advanceTimersByTimeAsync(230);
      expect(sleepDone).toBe(false);
      expect(timedOut.aborted).toBe(false);
      sleep.wake();

      // Only ~80 ms of awake budget remains (not a second full 100 ms).
      await vi.advanceTimersByTimeAsync(79);
      expect(sleepDone).toBe(false);
      expect(timedOut.aborted).toBe(false);

      await vi.advanceTimersByTimeAsync(1);
      await sleeping;
      expect(sleepDone).toBe(true);
      expect(timedOut.aborted).toBe(true);
    } finally {
      stop.abort();
      sleep.close();
    }
  });
});
