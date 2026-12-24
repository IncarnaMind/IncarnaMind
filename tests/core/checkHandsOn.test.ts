/**
 * A long check goes from session to session (#4036): each request of a session sends its earlier
 * pages again, so a session that judged a few pages leaves the rest to a new one.
 */
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it, onTestFinished } from "vitest";
import type { Logger } from "../../src/core/adapters";
import { createRelay, type RelayTurn } from "../../src/core/agents/ownRunRelay";
import { buildAgentShim } from "../helpers/agents";
import type { TestAdapters } from "../helpers/core";
import { editMind, heading, note } from "../helpers/minds";
import {
  type Agent,
  called,
  type Given,
  gate,
  mindIdOf,
  type RunEnd,
  type RunRequest,
  runner,
  supportedFrom,
  written,
} from "../helpers/ownRunShared";

const LONG = Array.from(
  { length: 180 },
  (_, at) => `Station ${at + 1} logged ${at + 11} high tides in March.`,
);

/** Checks `LONG` with an AI that judges page by page, and keeps what each run was given. */
async function checked(
  overrides: TestAdapters = {},
  onRun?: (agent: Agent, request: RunRequest, run: number) => Promise<RunEnd | undefined>,
  onPage?: (run: number) => void,
  before?: (setup: Awaited<ReturnType<typeof written>>, alive: () => number) => void,
) {
  const pages: Given[][] = [];
  let alive = 0;
  let mostAlive = 0;
  const run = runner(
    async (agent, request) => {
      const at = run.runs.indexOf(request);
      const own: Given[] = [];
      pages[at] = own;
      const other = await onRun?.(agent, request, at);
      if (other) return other;
      const mindId = mindIdOf(request);
      let given = (await called(agent, "check_mind_yourself", { mindId })).given;
      while ((given.sentences ?? []).length > 0) {
        own.push(given);
        onPage?.(at);
        given = (
          await called(agent, "report_check", {
            mindId,
            task: given.task,
            results: supportedFrom(given),
          })
        ).given;
      }
      return { kind: "finished", reply: "Done." };
    },
    { endsWhileWaiting: true },
  );
  const inner = run.adapter.run;
  run.adapter.run = async (request) => {
    alive += 1;
    mostAlive = Math.max(mostAlive, alive);
    try {
      return await inner(request);
    } finally {
      alive -= 1;
    }
  };
  const logged: string[] = [];
  const log: Logger = {
    info: () => undefined,
    warn: (event) => logged.push(event),
    error: (event) => logged.push(event),
  };
  const setup = await written(run.adapter, LONG, { log: LONG, overrides: { log, ...overrides } });
  onTestFinished(() => setup.core.close());
  before?.(setup, () => alive);
  await setup.client.settled();
  await setup.core.checkWithOwnAi(setup.mindId);
  return { ...setup, run, pages, logged, alive: () => alive, mostAlive: () => mostAlive };
}

const supported = (marks: unknown[][]) => marks.filter(([, state]) => state === "supported").length;
const sizes = (pages: readonly Given[]) => pages.map(({ sentences = [] }) => sentences.length);

const sentencesOf = (pages: readonly Given[][]) =>
  pages.flat().flatMap(({ sentences = [] }) => sentences.map(({ text }) => text));

/** The two tables a check cuts over its pages: the same stations, told apart by their heading. */
const cell = (type: "tableHeader" | "tableCell", text: string) => ({
  type,
  attrs: { colspan: 1, rowspan: 1 },
  content: [note(text)],
});
const row = (type: "tableHeader" | "tableCell", ...values: string[]) => ({
  type: "tableRow",
  content: values.map((value) => cell(type, value)),
});
const tides = (month: string, more: number) => [
  heading(2, `High tides in ${month}`),
  {
    type: "table",
    attrs: { id: randomUUID() },
    content: [
      row("tableHeader", "Station", `High tides in ${month}`),
      ...Array.from({ length: 8 }, (_, at) =>
        row("tableCell", `Station ${at + 1}`, String(at + 11 + more)),
      ),
    ],
  },
];

describe("a session's turn", () => {
  // protects=a session that still owes results of an earlier page keeps its check, so left-over table rows stay where their table was read; fails_when=it hands on with rows unanswered, or never does once they are in
  it("isn't over while it owes a result", () => {
    let started = 0;
    const newTurn: () => RelayTurn = createRelay(() => {
      started += 1;
      return newTurn();
    });
    const turn = newTurn();
    for (let page = 1; page < 4; page += 1) turn.drew(100, false);
    turn.drew(90, true);
    expect([turn.handedOn(), started]).toEqual([false, 0]);
    turn.drew(80, false);
    turn.drew(70, false);
    expect([turn.handedOn(), started]).toEqual([true, 1]);
  });
});

describe("a long check", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 120_000);

  // protects=a session of a long check leaves the rest to a new one after a few pages, with at most two programs beside the usual four, and each sentence is given once; fails_when=the first sessions judge the whole Note, a new one begins with a small page, or a sentence is paid for twice
  it("goes from session to session, each judging a few pages", async () => {
    const { ended, marks, pages, logged, mostAlive } = await checked();

    expect(await ended()).toEqual([expect.objectContaining({ outcome: "landed", problem: null })]);
    expect(supported(await marks())).toBe(LONG.length);
    expect(sentencesOf(pages).toSorted()).toEqual(LONG.toSorted());
    expect(pages.length).toBeGreaterThan(5);
    expect(sizes(pages.map(([first]) => first ?? {}))).toEqual(
      pages.map((_, at) => (at < 4 ? 3 : expect.toSatisfy((size: number) => size !== 3))),
    );
    expect(pages.filter((own) => own.length > 4).length).toBeLessThan(4);
    expect(mostAlive()).toBeLessThanOrEqual(6);
    expect(logged).toEqual([]);
  }, 60_000);

  // protects=a computer that holds four programs never runs a fifth for a long check, which goes on as before; fails_when=a session hands on where there is no room for the next one, or the rest of the Note waits
  it("stays with its sessions where the computer has no room for another", async () => {
    const { ended, marks, pages, mostAlive } = await checked({ checkProgramsAtOnce: 4 });

    expect(await ended()).toEqual([expect.objectContaining({ outcome: "landed", problem: null })]);
    expect(supported(await marks())).toBe(LONG.length);
    expect(pages).toHaveLength(4);
    expect(mostAlive()).toBe(4);
  }, 60_000);

  // protects=when each session that was to go on fails as it starts, those that handed on judge the rest, and try once each; fails_when=the rest stays without a result, the User is told the check failed, or a program is started and lost at every page
  it("is judged to its end when no session can go on", async () => {
    const { ended, marks, pages } = await checked({}, async (_agent, _request, run) =>
      run >= 4 ? { kind: "failed", reason: "other" } : undefined,
    );

    expect(await ended()).toEqual([expect.objectContaining({ outcome: "landed", problem: null })]);
    expect(supported(await marks())).toBe(LONG.length);
    expect(pages.length).toBeGreaterThan(4);
    expect(pages.length).toBeLessThanOrEqual(8);
  }, 60_000);

  // protects=when the sessions that went on fail after those before them have ended, a new one judges the rest; when that fails too the User is told; fails_when=the rest is left unjudged with nobody to take it, or the check never ends
  it.each([
    ["is judged to its end by a new session when those that went on fail", 6, "landed"],
    ["ends as failed when every later session fails", 99, "failed"],
  ])(
    "%s",
    async (_what, works, outcome) => {
      let alive = () => 0;
      const { ended, marks } = await checked(
        {},
        async (_agent, _request, run) => {
          if (run < 4 || run >= works) return undefined;
          await expect.poll(() => alive(), { timeout: 20_000 }).toBeLessThanOrEqual(2);
          return { kind: "failed", reason: "other" };
        },
        undefined,
        (_setup, running) => {
          alive = running;
        },
      );
      const ends = await ended();
      expect(ends).toEqual([expect.objectContaining({ outcome })]);
      if (outcome === "landed") expect(supported(await marks())).toBe(LONG.length);
    },
    60_000,
  );

  // protects=Stop ends the sessions that had just taken over, and starts none after them, with the marks made so far kept; carried on, the check judges only the rest, and after ten edits only those ten; fails_when=a program still runs, or another starts, after Stop, or a sentence with a result is judged again
  it("stops, carries on, and is checked again after ten edits as a short one is", async () => {
    let stop = () => {};
    const check = await checked(
      {},
      undefined,
      (run) => {
        if (run >= 4) stop();
      },
      (setup) => {
        stop = () => setup.core.stopOwnAiCheck(setup.mindId);
      },
    );

    const ends = await check.ended();
    expect(ends).toEqual([expect.objectContaining({ outcome: "stopped" })]);
    const started = check.run.runs.length;
    await expect.poll(check.alive).toBe(0);
    expect(check.run.runs).toHaveLength(started);
    const kept = supported(await check.marks());
    expect(kept).toBeGreaterThan(0);
    expect(kept).toBeLessThan(LONG.length);

    const pressed = async (press: number) => {
      const before = check.run.runs.length;
      await check.core.checkWithOwnAi(check.mindId);
      await expect.poll(() => ends.length, { timeout: 30_000 }).toBe(press);
      expect(ends.at(-1)).toMatchObject({ outcome: "landed", problem: null });
      return sentencesOf(check.pages.slice(before));
    };
    stop = () => {};
    expect(await pressed(2)).toHaveLength(LONG.length - kept);
    expect(supported(await check.marks())).toBe(LONG.length);

    editMind(check.client, (blocks) =>
      blocks.map((block, at) => (at >= 60 && at < 70 ? note(`Berth ${at} is closed.`) : block)),
    );
    await check.client.settled();
    expect((await pressed(3)).toSorted()).toEqual(
      Array.from({ length: 10 }, (_, at) => `Berth ${at + 60} is closed.`),
    );
  }, 90_000);

  // protects=table rows a session left without a result reach the next one under their own table's heading, with their row, their column and the Passages of their page; fails_when=a new session reads one table's rows with nothing that says which table they are of (#5121)
  it("gives left-over table rows with their table's heading and Passages", async () => {
    const drew = gate();
    const left: Given[] = [];
    const { ended, pages } = await checked(
      {},
      async (agent, request, run) => {
        if (run !== 1) {
          await drew.shut;
          return undefined;
        }
        const mindId = mindIdOf(request);
        const first = (await called(agent, "check_mind_yourself", { mindId })).given;
        const { given } = await called(agent, "report_check", {
          mindId,
          task: first.task,
          results: supportedFrom(first),
        });
        left.push(given);
        drew.open();
        return { kind: "failed", reason: "other" };
      },
      undefined,
      (setup) => {
        editMind(setup.client, (blocks) => [
          ...tides("March", 0),
          ...tides("April", 100),
          ...blocks.slice(0, 20),
        ]);
      },
    );
    await ended();

    const figures = (page: Given) =>
      (page.sentences ?? []).filter(({ text }) => /^\d+$/.test(text)).map((each) => each.text);
    const again = pages.flat();
    expect(left.flatMap(figures)).not.toEqual([]);
    expect(again.flatMap(figures)).toEqual(expect.arrayContaining(left.flatMap(figures)));
    for (const page of again) {
      for (const sentence of page.sentences ?? []) {
        if (!/^\d+$/.test(sentence.text)) continue;
        const month = sentence.text.length === 3 ? "April" : "March";
        const station = `Station ${Number(sentence.text.slice(-2)) - 10}`;
        expect(sentence).toMatchObject({ row: station, column: `High tides in ${month}` });
        expect(page.frames?.find(({ id }) => id === sentence.frame)).toMatchObject({
          heading: `High tides in ${month}`,
          rowLine: `| ${station} | ${sentence.text} |`,
        });
        const texts = (page.passages ?? [])
          .filter(({ ref }) => sentence.passages?.includes(ref))
          .map(({ text }) => text);
        expect(texts.join("\n")).toContain(`${station} logged`);
      }
    }
  }, 60_000);
});
