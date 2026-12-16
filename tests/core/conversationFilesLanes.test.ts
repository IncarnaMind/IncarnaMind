/**
 * Model test of conversation files' lanes (#4392): typing, Sends, clears of one, many and all,
 * consent, Local mode, Notes and conversations deleted, the program disconnected, idle sweeps and
 * restarts, each able to land while another waits at the store. Once a sequence settles, no
 * folder holds laid-out text for a conversation that may not have it, and every Send told to read
 * library/ found library/INDEX.txt there when it started and while it ran. Every layout written
 * keeps each path saved for its conversation since its files were last removed, bound to the same
 * Document, so a later layout never commits bindings it read before an earlier one committed.
 *
 * The races below are fixed sequences of it. The hunt sets CONVERSATION_FILES_LANES_SEQUENCES
 * (and _LENGTH, _SEED).
 */

import { appendFile, writeFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { generate, type LaneWorld, NOTES, startLaneWorld } from "../helpers/conversationFilesLanes";

const count = Number(process.env.CONVERSATION_FILES_LANES_SEQUENCES ?? 3);
const length = Number(process.env.CONVERSATION_FILES_LANES_LENGTH ?? 30);
const firstSeed = Number(process.env.CONVERSATION_FILES_LANES_SEED ?? 4467);
/** Where a hunt writes its counts: the test runner keeps a passing test's console to itself. */
const report = process.env.CONVERSATION_FILES_LANES_OUT;
const hunting = process.env.CONVERSATION_FILES_LANES_SEQUENCES !== undefined;

async function holds(world: LaneWorld) {
  await world.settle();
  expect(world.violations).toEqual([]);
  expect(await world.leftovers()).toEqual([]);
}

const settled = (world: LaneWorld) => world.settle();
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const ticks = (n: number) =>
  Array.from({ length: n }).reduce<Promise<void>>(
    (chain) => chain.then(() => new Promise<void>((resolve) => setImmediate(resolve))),
    Promise.resolve(),
  );

describe("every operation on a conversation's files runs in its lane (#4392)", () => {
  it("a conversation typed into again while a clear of many still runs keeps its owner", async () => {
    const world = await startLaneWorld();
    const typed = world.laidOut([0, 1]);
    await world.run({ kind: "type", note: 0 });
    await world.run({ kind: "type", note: 1 });
    await typed;
    await settled(world);
    const second = world.hold("clear", 1);
    await world.run({ kind: "consentOff" });
    await second;
    await sleep(100);
    await world.run({ kind: "consentOn" }, true);
    const again = world.laidOut([0], 2_000);
    await world.run({ kind: "type", note: 0 }, true);
    await again;
    world.release("clear");
    await settled(world);
    await world.run({ kind: "deleteNote", note: 0 }, true);
    await world.run({ kind: "disconnect" }, true);
    await holds(world);
    await world.close();
  }, 120_000);

  it("the removal at start leaves a conversation typed into, and then sent, after start", async () => {
    const world = await startLaneWorld();
    const orphans = [0, 1, 2, 3, 4, 5, 6, 7];
    const typed = world.laidOut(orphans);
    for (const note of orphans) await world.run({ kind: "type", note });
    await typed;
    await settled(world);
    const listing = world.hold("recorded");
    await world.run({ kind: "restart" });
    await listing;
    const fresh = world.laidOut([8]);
    await world.run({ kind: "type", note: 8 }, true);
    await fresh;
    for (const _ of orphans) await world.run({ kind: "hold", at: "clear" });
    world.release("recorded");
    await sleep(200);
    const running = world.hold("run", 8);
    await world.run({ kind: "send", note: 8 });
    await Promise.race([running, sleep(2_000)]);
    world.release("clear");
    await running;
    await sleep(200);
    world.release("run");
    await holds(world);
    await world.close();
  }, 120_000);

  it("a clear of many clears each conversation before a newer layout, not after", async () => {
    const world = await startLaneWorld();
    const all = Array.from({ length: NOTES }, (_, note) => note);
    const typed = world.laidOut(all);
    await world.run({ kind: "typeAll" });
    await typed;
    await settled(world);
    for (let n = 0; n < 8; n += 1) await world.run({ kind: "hold", at: "clear" });
    await world.run({ kind: "consentOff" });
    await sleep(100);
    await world.run({ kind: "consentOn" }, true);
    const again = world.laidOut(all, 2_000);
    for (const note of all) await world.run({ kind: "type", note });
    await again;
    world.release("clear");
    await settled(world);
    for (const note of all) await world.run({ kind: "send", note });
    await holds(world);
    await world.close();
  }, 120_000);

  it("a Send that reuses a layout looks again after marking it used", async () => {
    const world = await startLaneWorld();
    const all = Array.from({ length: NOTES }, (_, note) => note);
    const typed = world.laidOut(all);
    await world.run({ kind: "typeAll" });
    await typed;
    await settled(world);
    for (let n = 0; n < 8; n += 1) await world.run({ kind: "hold", at: "clear" });
    await world.run({ kind: "consentOff" });
    await sleep(100);
    await world.run({ kind: "consentOn" }, true);
    const again = world.laidOut(all, 2_000);
    for (const note of all) await world.run({ kind: "type", note });
    await again;
    for (const _ of all) await world.run({ kind: "hold", at: "touch" });
    for (const note of all) await world.run({ kind: "send", note });
    await sleep(300);
    world.release("clear");
    await sleep(300);
    world.release("touch");
    await holds(world);
    await world.close();
  }, 120_000);

  it("overlapping layouts of one conversation keep each saved path bound to its own Document", async () => {
    const world = await startLaneWorld();
    const layOut = async () => {
      const done = world.laidOut([0]);
      await world.run({ kind: "type", note: 0 });
      await done;
    };
    await layOut();
    await world.run({ kind: "renameDocument", doc: 0, name: 0 }, true);
    await layOut();
    await world.run({ kind: "renameDocument", doc: 0, name: 1 }, true);
    await world.run({ kind: "moveDocument", doc: 2, folder: 0 }, true);
    await world.run({ kind: "renameDocument", doc: 2, name: 0 }, true);
    const writing = world.hold("layout", 0);
    await world.run({ kind: "type", note: 0 });
    await writing;
    await world.run({ kind: "send", note: 0 });
    await sleep(1_500);
    await world.run({ kind: "renameDocument", doc: 2, name: 2 }, true);
    await world.run({ kind: "send", note: 0 });
    await sleep(1_500);
    world.release("layout");
    await holds(world);
    await world.close();
  }, 120_000);

  it("a slow layout that read a Document before it was deleted never writes it back after a newer one", async () => {
    const world = await startLaneWorld();
    const slow = world.hold("write", 0);
    await world.run({ kind: "type", note: 0 });
    await slow;
    await world.run({ kind: "deleteDocument", doc: 0 }, true);
    await world.run({ kind: "send", note: 0 });
    await sleep(1_500);
    world.release("write");
    await world.settle();
    expect(await world.copiesOf(0)).toEqual([]);
    await holds(world);
    await world.close();
  }, 120_000);

  it("a conversation that starts while Clear all waits keeps its files while its program reads them", async () => {
    const world = await startLaneWorld();
    const slow = world.hold("layout", 0);
    await world.run({ kind: "type", note: 0 });
    await slow;
    await world.run({ kind: "localOn" });
    await sleep(100);
    await world.run({ kind: "localOff" });
    await sleep(100);
    const running = world.hold("run", 1);
    await world.run({ kind: "send", note: 1 });
    await running;
    world.release("layout");
    await sleep(1_000);
    world.release("run");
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
        const begun = Date.now();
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
        const failed = world.violations.length > 0 || left.length > 0;
        if (report) {
          const seconds = Math.round((Date.now() - begun) / 1000);
          await appendFile(
            `${report}.progress`,
            `seed ${seed}: ${failed ? "FAILED" : "held"}, ${seconds} s\n`,
          );
        }
        if (failed) {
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
      if (report) {
        const seconds = Math.round((Date.now() - started) / 1000);
        const summary = `${count} sequences of ${length} steps from seed ${firstSeed}: ${steps} steps, ${sends} Sends checked, ${seconds} s`;
        await writeFile(
          report,
          `${summary}\n${JSON.stringify(Object.fromEntries(outcomes), null, 1)}\n`,
        );
      }
      expect(steps).toBe(count * length);
    },
    hunting ? 6 * 60 * 60 * 1000 : 240_000,
  );
});
