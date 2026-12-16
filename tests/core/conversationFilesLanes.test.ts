/**
 * Model test of conversation files' lanes (#4392): typing, Sends, clears of one, many and all,
 * consent, Local mode, Notes and conversations deleted, the program disconnected, idle sweeps and
 * restarts, each able to land while another waits at the store. Once a sequence settles, no
 * folder holds laid-out text for a conversation that may not have it, and every Send told to read
 * library/ found library/INDEX.txt there when it started.
 *
 * The four races below are fixed sequences of it. The hunt sets CONVERSATION_FILES_LANES_SEQUENCES
 * (and _LENGTH, _SEED).
 */

import { describe, expect, it } from "vitest";
import { generate, type LaneWorld, NOTES, startLaneWorld } from "../helpers/conversationFilesLanes";

const count = Number(process.env.CONVERSATION_FILES_LANES_SEQUENCES ?? 3);
const length = Number(process.env.CONVERSATION_FILES_LANES_LENGTH ?? 30);
const firstSeed = Number(process.env.CONVERSATION_FILES_LANES_SEED ?? 4467);
const hunting = process.env.CONVERSATION_FILES_LANES_SEQUENCES !== undefined;

async function holds(world: LaneWorld) {
  await world.settle();
  expect(world.violations).toEqual([]);
  expect(await world.leftovers()).toEqual([]);
}

const settled = (world: LaneWorld) => world.settle();
const ticks = (n: number) =>
  Array.from({ length: n }).reduce<Promise<void>>(
    (chain) => chain.then(() => new Promise<void>((resolve) => setImmediate(resolve))),
    Promise.resolve(),
  );

describe("every operation on a conversation's files runs in its lane (#4392)", () => {
  it("a conversation typed into again while a clear of many still runs keeps its owner", async () => {
    const world = await startLaneWorld();
    await world.run({ kind: "type", note: 0 });
    await world.run({ kind: "type", note: 1 });
    await settled(world);
    const second = world.reached("clear");
    await world.run({ kind: "consentOff" });
    await second;
    await world.run({ kind: "consentOn" });
    await world.run({ kind: "type", note: 0 });
    await ticks(50);
    await world.run({ kind: "release" });
    await settled(world);
    await world.run({ kind: "deleteNote", note: 0 });
    await world.run({ kind: "disconnect" });
    await holds(world);
    await world.close();
  }, 120_000);

  it("a conversation typed into right after a restart keeps its files", async () => {
    const world = await startLaneWorld();
    for (let note = 0; note < 3; note += 1) await world.run({ kind: "type", note });
    await settled(world);
    const listing = world.reached("recorded");
    await world.run({ kind: "restart" });
    await listing;
    await world.run({ kind: "send", note: 3 });
    await world.run({ kind: "type", note: 4 });
    await ticks(200);
    await world.run({ kind: "release" });
    await settled(world);
    await world.run({ kind: "send", note: 4 });
    await holds(world);
    await world.close();
  }, 120_000);

  it("the ninth conversation of a clear of many is cleared before a newer layout, not after", async () => {
    const world = await startLaneWorld();
    await world.run({ kind: "typeAll" });
    await settled(world);
    for (let n = 0; n < 8; n += 1) await world.run({ kind: "hold", at: "clear" });
    await world.run({ kind: "consentOff" });
    await ticks(50);
    await world.run({ kind: "consentOn" });
    await ticks(10);
    for (let note = 0; note < NOTES; note += 1) await world.run({ kind: "type", note });
    await ticks(200);
    await world.run({ kind: "release" });
    await settled(world);
    for (let note = 0; note < NOTES; note += 1) await world.run({ kind: "send", note });
    await holds(world);
    await world.close();
  }, 120_000);

  it("a Send that reuses a layout looks again after marking it used", async () => {
    const world = await startLaneWorld({ idleMs: 300, sweepMs: 50 });
    await world.run({ kind: "type", note: 0 });
    await settled(world);
    const touching = world.reached("touch");
    await world.run({ kind: "send", note: 0 });
    await touching;
    await world.run({ kind: "idle" });
    await world.run({ kind: "release" });
    await holds(world);
    await world.close();
  }, 120_000);

  it(
    `holds over ${count} seeded sequences of ${length} steps`,
    async () => {
      const started = Date.now();
      let steps = 0;
      let sends = 0;
      const outcomes = new Map<string, number>();
      for (let n = 0; n < count; n += 1) {
        const seed = firstSeed + n;
        const world = await startLaneWorld({ idleMs: 400, sweepMs: 100 });
        const plan = generate(seed, length);
        for (const { step, waitTicks } of plan) {
          await world.run(step);
          await ticks(waitTicks);
        }
        await world.settle();
        const left = await world.leftovers();
        steps += plan.length;
        sends += world.sendsChecked;
        for (const [what, times] of world.outcomes) {
          outcomes.set(what, (outcomes.get(what) ?? 0) + times);
        }
        await world.close();
        if (world.violations.length > 0 || left.length > 0) {
          expect.fail(
            [
              `seed ${seed} failed:`,
              ...world.violations,
              ...left.map((each) => `left on disk: ${each}`),
              "steps:",
              ...plan.map(({ step }, i) => `  ${i}: ${JSON.stringify(step)}`),
            ].join("\n"),
          );
        }
      }
      if (hunting) {
        console.info(
          `conversation files lanes: ${count} sequences from seed ${firstSeed}, ${steps} steps, ${sends} Sends checked, ${Math.round((Date.now() - started) / 1000)} s`,
          Object.fromEntries(outcomes),
        );
      }
      expect(steps).toBe(count * length);
    },
    hunting ? 6 * 60 * 60 * 1000 : 240_000,
  );
});
