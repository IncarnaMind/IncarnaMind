/**
 * The User's own AI program misbehaves (#5179): a stand-in for each one breaks at a seeded point of
 * its talk with IncarnaMind, in each of the four things a User waits for from it, and what must
 * hold is asked of the core after each one. A failure names what went wrong; the seed runs it again.
 */
import { describe, expect, it, vi } from "vitest";
import { REPLY, type Work } from "../helpers/aiProgram/acts";
import { faultsIn, someOf } from "../helpers/aiProgram/cases";
import {
  CHANGES,
  type Change,
  PROGRAMS,
  type Program,
  startWorld,
  worksOf,
} from "../helpers/aiProgram/harness";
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
vi.mock("../../src/main/processControl", async (original) =>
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

/** What befalls the message a label names, or the call by its number. */
type Befalls = [on: string | number, what: Fault["what"], pick?: number];

describe("what broke it once, or may never", () => {
  // protects=an answer whose result Claude Code sent damaged is the words that came before it; one whose whole message Codex sent damaged, or without its words, is the words that came as it wrote them once Codex says the turn is complete, and those of a request that failed where it never does; a program that closes its output while it runs on ends its request at once; a check whose file is deleted before the program's first word gives the press its answer; a check's result cut on its way is never taken; and words the User rewrote after the program read them stay theirs; fails_when=an answer the User watched come turns empty, or half of one reads as finished, a request waits out the minutes of a silent program, a press of Check never ends, half a report marks a sentence, or a change replaces words its program never read
  it.each<[Program, Work, Befalls[], string, string | null, string?]>([
    ["codex", "question", [["says", "leaves a field out", 0]], "landed", null, REPLY],
    ["codex", "question", [["says", "leaves a field out", 6]], "landed", null, REPLY],
    [
      "codex",
      "question",
      [
        ["says", "leaves a field out", 6],
        ["result", "dies"],
      ],
      "failed",
      "failed",
      REPLY,
    ],
    ["claude-code", "question", [["result", "leaves a field out", 4]], "landed", null, REPLY],
    [
      "claude-code",
      "writing",
      [["result", "sends a field of another type", 4]],
      "landed",
      null,
      REPLY,
    ],
    ["claude-code", "question", [["init", "closes its output"]], "failed", "failed", ""],
    ["codex", "file check", [["thread", "has its Note deleted"]], "failed", "access"],
    ["codex", "file check", [[1, "dies with a call half sent"]], "failed", "failed"],
    ["claude-code", "note check", [[1, "dies with a call half sent"]], "failed", "failed"],
    ["codex", "writing", [[1, "calls for a changed Note"]], "landed", null, REPLY],
  ])("%s, %s: %j ends as %s, %s", async (program, work, befalls, state, problem, reply) => {
    await expect(broken(program, work, befalls)).resolves.toMatchObject({
      state,
      problem,
      broken: [],
      ...(reply !== undefined && { reply }),
    });
  });

  // protects=a plan at its limit or a sign-in that ended reads as that where the program says so before its first message, as in the middle of its work (#5179); fails_when=the User is told to try again, and gets the same; no_claim=a program that only prints it or exits
  it.each<[Program, Work, string]>([
    ["claude-code", "question", "init"],
    ["claude-code", "file check", "init"],
    ["codex", "question", "answers turn/start"],
    ["codex", "file check", "turn"],
    ["opencode", "question", "answers initialize"],
    ["opencode", "file check", "answers initialize"],
    ["qwen-code", "note check", "answers session/new"],
    ["goose", "question", "answers initialize"],
  ])('%s, %s: says why it ends at "%s"', async (program, work, label) => {
    for (const [what, problem] of [
      ["reaches its limit", "plan-limit"],
      ["is signed out", "signed-out"],
    ] as const)
      await expect(broken(program, work, [[label, what]])).resolves.toMatchObject({
        state: "failed",
        problem,
        broken: [],
      });
  });

  // protects=with no network the User reads that the program can't reach its service while it tries, and then a lost connection where the program types it as one, or that it stopped answering, never its longest limit (#5179); fails_when=a program's own tries count as progress, and the User waits a quarter of an hour under a working line
  it.each<[Program, Work, string, string]>([
    ["claude-code", "question", "thinks", "offline"],
    ["claude-code", "file check", "init", "offline"],
    ["codex", "question", "thinks", "offline"],
    ["codex", "file check", "says", "stalled"],
    ["opencode", "question", "words", "offline"],
    ["opencode", "note check", "words", "offline"],
    ["qwen-code", "question", "words", "stalled"],
    ["qwen-code", "file check", "words", "stalled"],
    ["goose", "question", "words", "service"],
  ])('%s, %s: loses the network at "%s" and ends as %s', async (program, work, label, problem) => {
    await expect(broken(program, work, [[label, "loses the network"]])).resolves.toMatchObject({
      state: "failed",
      problem,
      broken: [],
    });
  });
});

async function broken(program: Program, work: Work, befalls: readonly Befalls[]) {
  const world = await startWorld(program);
  const { labels } = await wellSent(world, work);
  const got = await world.ask(
    work,
    befalls.map(
      ([on, what, pick = 0]) =>
        (typeof on === "number"
          ? { on: "call", at: on, what, pick }
          : { on: "message", at: labels.indexOf(on), what, pick }) as Fault,
    ),
  );
  await world.close();
  return got;
}
