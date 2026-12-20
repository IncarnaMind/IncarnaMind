/**
 * Model-based test of the conversation-files rule (#4392), with the switch on: long random
 * sequences of Library, Note, sharing, consent, Local mode, connection and restart changes, with
 * the folder on disk compared to what the core's public reads say the program may read, at the
 * start of every request and after every change settles. A failure prints its seed and the
 * shortest sequence that still fails.
 *
 * Short fixed run here; the hunt sets CONVERSATION_FILES_MODEL_SEQUENCES (and _LENGTH, _SEED).
 */
import { describe, expect, it } from "vitest";
import { buildAgentShim } from "../helpers/agents";
import { generate, type Op, runSequence, shrink } from "../helpers/conversationFilesModel";

/** Every step that takes text away, idle and during a running request, and every way of quitting. */
const TAKING_AWAY: Op[] = [
  { k: "addDoc", folder: 0, name: 0 },
  { k: "addDoc", folder: 1, name: 1 },
  { k: "addDoc", folder: 2, name: 2 },
  { k: "addDoc", folder: 3, name: 4 },
  { k: "addDoc", folder: 0, name: 5 },
  { k: "addDoc", folder: 2, name: 3 },
  { k: "ask", note: 0, prog: 0, fresh: false },
  { k: "ask", note: 1, prog: 1, fresh: false },
  { k: "deleteDoc", doc: 0 },
  { k: "purgeDoc", doc: 0 },
  { k: "wall", on: true },
  { k: "moveDoc", doc: 2, folder: 1 },
  { k: "share", how: 2 },
  { k: "share", how: 0 },
  { k: "wall", on: false },
  { k: "ask", note: 0, prog: 0, fresh: false },
  { k: "ask", note: 1, prog: 1, fresh: false },
  { k: "during", what: 0, pick: 0, note: 0, prog: 0 },
  { k: "during", what: 1, pick: 1, note: 0, prog: 0 },
  { k: "during", what: 4, pick: 0, note: 0, prog: 0 },
  { k: "during", what: 3, pick: 0, note: 1, prog: 1 },
  { k: "during", what: 2, pick: 2, note: 1, prog: 1 },
  { k: "writeNote", note: 1 },
  { k: "writeNote", note: 2 },
  { k: "ask", note: 0, prog: 0, fresh: false },
  { k: "during", what: 5, pick: 0, note: 0, prog: 0 },
  { k: "wall", on: false },
  { k: "addDoc", folder: 2, name: 1 },
  { k: "ask", note: 0, prog: 0, fresh: false },
  { k: "quitSoon", doc: 0 },
  { k: "quitLayout", note: 0, prog: 0 },
  { k: "ask", note: 0, prog: 0, fresh: false },
  { k: "ask", note: 2, prog: 0, fresh: false },
  { k: "removeOverLayout", pick: 0, note: 0, prog: 0, clear: false },
  { k: "removeOverLayout", pick: 1, note: 0, prog: 0, clear: true },
  { k: "local", on: false },
  { k: "ask", note: 0, prog: 0, fresh: false },
  { k: "quitClear", what: 1, note: 2, prog: 0 },
  { k: "quitClear", what: 0, note: 0, prog: 0 },
];

/** Enough Documents for the index to be split by Folder, then changes to them (#4392). */
const SPLIT: Op[] = [
  { k: "bulk", folder: 0 },
  { k: "ask", note: 0, prog: 0, fresh: false },
  { k: "addDoc", folder: 0, name: 6 },
  { k: "share", how: 1 },
  { k: "bulk", folder: 1 },
  { k: "ask", note: 0, prog: 0, fresh: false },
  { k: "deleteDoc", doc: 3 },
  { k: "moveDoc", doc: 5, folder: 2 },
  { k: "rename", doc: 7, name: 6 },
  { k: "ask", note: 0, prog: 0, fresh: false },
  { k: "restart" },
  { k: "ask", note: 1, prog: 0, fresh: true },
];

/** A request sent while a layout begun on typing still writes, both of one conversation (#4392). */
const OVERLAP: Op[] = [
  { k: "addDoc", folder: 0, name: 0 },
  { k: "addDoc", folder: 1, name: 4 },
  { k: "ask", note: 0, prog: 0, fresh: false },
  { k: "overlapLayouts", note: 0, prog: 0, doc: 0 },
  { k: "overlapLayouts", note: 0, prog: 0, doc: 1 },
];

/**
 * The person's own files in a conversation's folder (#4553): beside the copies they stay; in the
 * library the app's record names they go at the next layout, as its index says; in a library only
 * a manifest names, after a restore, they stay through every layout, clear and quit.
 */
const FOREIGN: Op[] = [
  { k: "addDoc", folder: 0, name: 0 },
  { k: "ask", note: 0, prog: 0, fresh: false },
  { k: "foreign", conv: 0, where: 0 },
  { k: "foreign", conv: 0, where: 1 },
  { k: "foreign", conv: 0, where: 2 },
  { k: "ask", note: 0, prog: 0, fresh: false },
  { k: "foreign", conv: 0, where: 2 },
  { k: "foreign", conv: 0, where: 3 },
  { k: "lostRecord" },
  { k: "ask", note: 0, prog: 0, fresh: false },
  { k: "foreign", conv: 0, where: 3 },
  { k: "lostRecord" },
  { k: "local", on: true },
  { k: "local", on: false },
  { k: "ask", note: 0, prog: 0, fresh: false },
  { k: "foreign", conv: 0, where: 2 },
  { k: "lostRecord" },
  { k: "quitLayout", note: 0, prog: 0 },
  { k: "ask", note: 0, prog: 0, fresh: false },
  { k: "foreign", conv: 0, where: 3 },
  { k: "local", on: true },
];

const count = Number(process.env.CONVERSATION_FILES_MODEL_SEQUENCES ?? 2);
const length = Number(process.env.CONVERSATION_FILES_MODEL_LENGTH ?? 24);
const firstSeed = Number(process.env.CONVERSATION_FILES_MODEL_SEED ?? 4338);
const hunting = process.env.CONVERSATION_FILES_MODEL_SEQUENCES !== undefined;

describe("conversation files keep exactly what the program may read (#4392)", () => {
  it("takes away text the User took away, while a request runs and across a quit", async () => {
    await buildAgentShim();
    const result = await runSequence(TAKING_AWAY);
    expect(result.error).toBeNull();
    expect(result.violations).toEqual([]);
    expect([...result.outcomes.keys()].filter((what) => what.startsWith("during "))).toHaveLength(
      6,
    );
    expect(result.outcomes.get("quit during a clear")).toBe(2);
    expect(result.outcomes.get("removal over a layout")).toBe(1);
    expect(result.outcomes.get("removal over a layout and a clear")).toBe(1);
  }, 120_000);

  it("keeps each Folder's own INDEX.txt true once the index is split", async () => {
    await buildAgentShim();
    const result = await runSequence(SPLIT);
    expect(result.error).toBeNull();
    expect(result.violations).toEqual([]);
    expect(result.outcomes.get("split index")).toBe(4);
  }, 120_000);

  it("keeps each path with its Document when two layouts of a conversation overlap", async () => {
    await buildAgentShim();
    const result = await runSequence(OVERLAP);
    expect(result.error).toBeNull();
    expect(result.violations).toEqual([]);
    expect(result.outcomes.get("overlapping layouts")).toBe(2);
  }, 120_000);

  it("keeps the person's own files, and takes one added to the live library at the next layout", async () => {
    await buildAgentShim();
    const result = await runSequence(FOREIGN);
    expect(result.error).toBeNull();
    expect(result.violations).toEqual([]);
    expect(result.outcomes.get("foreign beside the copies")).toBe(2);
    expect(result.outcomes.get("foreign in the live library")).toBe(5);
    expect(result.outcomes.get("foreign kept once the record was lost")).toBe(4);
  }, 120_000);

  it(
    `holds over ${count} seeded sequences of ${length} steps`,
    async () => {
      await buildAgentShim();
      const started = Date.now();
      let runs = 0;
      let steps = 0;
      const lagged = new Set<string>();
      const outcomes = new Map<string, number>();
      for (let n = 0; n < count; n += 1) {
        const seed = firstSeed + n;
        const ops = generate(seed, length);
        const result = await runSequence(ops);
        runs += result.runsChecked;
        steps += ops.length;
        for (const lag of result.lags) lagged.add(`${seed}:${lag.what}`);
        for (const [what, n] of result.outcomes) outcomes.set(what, (outcomes.get(what) ?? 0) + n);
        if (result.violations.length > 0 || result.error !== null) {
          const shortest = await shrink(ops);
          const again = await runSequence(shortest);
          const lines = [
            `seed ${seed} failed: ${result.error ?? result.violations.map((v) => `step ${v.step}: ${v.what}`).join("; ")}`,
            `shortest sequence (${shortest.length} steps):`,
            ...shortest.map((op, i) => `  ${i}: ${JSON.stringify(op)}`),
            `it fails with: ${again.error ?? again.violations.map((v) => `step ${v.step}: ${v.what}`).join("; ")}`,
          ];
          expect.fail(lines.join("\n"));
        }
      }
      if (hunting) {
        console.info(
          `conversation files model: ${count} sequences, ${steps} steps, ${runs} requests checked, ${lagged.size} copies kept until the next request, ${Math.round((Date.now() - started) / 1000)} s`,
          Object.fromEntries(outcomes),
        );
      }
      expect(runs).toBeGreaterThan(0);
      if (!hunting && process.env.CONVERSATION_FILES_MODEL_SEED === undefined && length >= 24) {
        expect(outcomes.get("split index") ?? 0).toBeGreaterThan(0);
      }
    },
    hunting ? 6 * 60 * 60 * 1000 : 120_000,
  );
});
