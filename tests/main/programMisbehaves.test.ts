/**
 * The User's own AI program misbehaves (#5179): a stand-in for each one breaks at a seeded point of
 * its talk with IncarnaMind, in each of the four things a User waits for from it, and what must
 * hold is asked of the core after each one. A failure names what went wrong; the seed runs it again.
 */
import { describe, expect, it, vi } from "vitest";
import { REPLY, type Work } from "../helpers/aiProgram/acts";
import { faultsIn, someOf } from "../helpers/aiProgram/cases";
import { CHANGES, type Change, PROGRAMS, startWorld, worksOf } from "../helpers/aiProgram/harness";
import type { Fault } from "../helpers/aiProgram/process";
import { random } from "../helpers/random";

vi.mock("../../src/main/processes", async (original) =>
  (await import("../helpers/aiProgram/mocks")).processes(original as never),
);
vi.mock("../../src/main/stallWatch", async () =>
  (await import("../helpers/aiProgram/mocks")).stallWatch(),
);
vi.mock("../../src/main/ownAiWorkingTime", async (original) =>
  (await import("../helpers/aiProgram/mocks")).workingTime(original as never),
);
vi.mock("../../src/core/agents/ownCheckClock", async () =>
  (await import("../helpers/aiProgram/mocks")).checkClock(),
);
vi.mock("../../src/core/execution", async (original) =>
  (await import("../helpers/aiProgram/mocks")).execution(original as never),
);

/** How many cases of one fault, and of two together, for each program and work: STRAY_CASES=200. */
const CASES = Number(process.env.STRAY_CASES ?? 4);
/** STRAY_SEED=7 picks other ones. */
const SEED = Number(process.env.STRAY_SEED ?? 5179);
/** The app is started anew after so many, as a Library of hundreds of Notes only slows it. */
const PER_WORLD = 40;

interface Case {
  faults: Fault[];
  change: Change | null;
}

/** What a request that goes well sends: the second one, as the first also starts a conversation. */
async function wellSent(world: Awaited<ReturnType<typeof startWorld>>, work: Work) {
  let clean = await world.ask(work);
  expect({ state: clean.state, broken: clean.broken }).toEqual({ state: "landed", broken: [] });
  clean = await world.ask(work);
  expect({ state: clean.state, broken: clean.broken }).toEqual({ state: "landed", broken: [] });
  return clean.request;
}

const told = ({ faults, change }: Case) =>
  change ??
  faults.map(({ on, at, what, pick }) => `${what} (${on} ${at}, pick ${pick})`).join(", and ");

describe.each(PROGRAMS)("%s", (program) => {
  // protects=however the program breaks, or whatever becomes of it between two requests, the User's words stay whole, the waiting ends and says why, results that landed stay, nothing reads as Supported unsaid, asking again works at once, no program is left running and the log holds none of the User's words; fails_when=a crash, a hang or a garbled line leaves a spinner, half a change, a false Supported or a stray program; no_claim=what the window draws, and what a real program does.
  it.each(worksOf(program))(
    "leaves the User's work whole however it breaks: %s",
    async (work) => {
      let world = await startWorld(program);
      const faults = faultsIn(await wellSent(world, work));
      const from = random(SEED);
      const cases: Case[] = [
        ...CHANGES.map((change) => ({ faults: [], change })),
        ...[...someOf(faults, from, CASES, 1), ...someOf(faults, from, CASES, 2)].map((some) => ({
          faults: some,
          change: null,
        })),
      ];
      const broken: string[] = [];
      for (const [at, each] of cases.entries()) {
        if (at > 0 && at % PER_WORLD === 0) {
          await world.close();
          world = await startWorld(program);
        }
        const got = await world.ask(work, each.faults, each.change);
        broken.push(...got.broken.map((what) => `${told(each)}: ${what}`));
      }
      await world.close();
      expect(broken, `seed ${SEED}`).toEqual([]);
    },
    30_000 + CASES * 5_000,
  );
});

describe("what broke it once", () => {
  // protects=an answer whose whole message Codex sent damaged, or without its words, is the words that came as it wrote them; a program that closes its output while it runs on ends its request at once; and a check whose file is deleted before the program's first word gives the press its answer; fails_when=an answer the User watched come turns empty, a request waits out the minutes of a silent program, or a press of Check never ends
  it.each([
    ["codex", "question", "says", "leaves a field out", 0, "landed", null, REPLY],
    ["codex", "question", "says", "leaves a field out", 6, "landed", null, REPLY],
    ["claude-code", "question", "init", "closes its output", 0, "failed", "failed", ""],
    ["codex", "file check", "thread", "has its Note deleted", 0, "failed", "access", undefined],
  ] as const)(
    '%s, %s: at "%s" it %s (%i)',
    async (program, work, label, what, pick, state, problem, reply) => {
      const world = await startWorld(program);
      const at = (await wellSent(world, work)).labels.indexOf(label);
      const got = await world.ask(work, [{ on: "message", at, what, pick }]);
      await world.close();
      expect(got).toMatchObject({ state, problem, broken: [] });
      expect(got.reply).toBe(reply);
    },
  );
});
