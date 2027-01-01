/**
 * The app stopped at any moment, or refused a write, and opened again (#5195): the core runs in a
 * process of its own on a real data folder, follows a seeded day of work, and what the next start
 * finds is compared with what the first one said was kept. STOP_SEED=7 follows another day, and
 * STOP_DAYS=24 STOP_CASES=12 more of them, as the Nightly does.
 */
import { rmSync } from "node:fs";
import { afterAll, beforeAll, expect, test } from "vitest";
import { random } from "../helpers/random";
import { calendarDay } from "../helpers/stoppedApp/calendar";
import { planOf } from "../helpers/stoppedApp/plan";
import {
  type Built,
  buildStoppedApp,
  inTurns,
  newFolder,
  referenceOf,
  removeStoppedApp,
  start,
  stoppedOnce,
} from "../helpers/stoppedApp/run";
import type { TimedAction, TimedView } from "../helpers/stoppedApp/timed";

const SEED = Number(process.env.STOP_SEED ?? 5195);
const DAYS = Number(process.env.STOP_DAYS ?? 1);
const CASES = Number(process.env.STOP_CASES ?? 8);
const TOGETHER = Number(process.env.STOP_TOGETHER ?? 2);
const TIME_SEEDS = Number(process.env.STOP_TIME_SEEDS ?? 2);
const CALENDAR_DAYS = Number(process.env.STOP_CALENDAR_DAYS ?? 2);
const CALENDAR_FIRST = Number(process.env.STOP_CALENDAR_FIRST ?? SEED * 1_000);
const HOUR = 60 * 60 * 1_000;
const DAY = 24 * HOUR;

let built: Built;
beforeAll(async () => {
  built = await buildStoppedApp();
}, 120_000);
afterAll(() => removeStoppedApp(built));

// protects=however the app ends, or a write fails, it opens again by itself with everything it said was kept, nothing doubled, half done, still at work or left over, and a file of the User's whole; fails_when=a change is stored in more than one write, a write isn't cleared up after, or work a stop cut off is neither taken up again nor said; no_claim=what the window holds, a power cut, and moments other seeds reach.
test.each(Array.from({ length: DAYS }, (_, day) => SEED * 1_000 + day))(
  "keeps what it said it kept, wherever it is stopped: day %i",
  async (seed) => {
    const steps = 10 + (seed % 15);
    const day = await referenceOf(built, seed, steps);
    expect(day.problems).toEqual([]);
    const cases = await inTurns(
      Array.from({ length: CASES }, (_, at) => () => stoppedOnce(built, day, seed, steps, at)),
      TOGETHER,
    );
    expect(cases.filter(({ problems }) => problems.length > 0)).toEqual([]);
  },
  // Each case starts the app two or three times, and one that finds something waits for it.
  120_000 + CASES * 30_000,
);

test("day 1495015 checkFile ends promptly when the database is held for good", async () => {
  const folder = newFolder();
  try {
    const from = Date.now();
    const worked = await start(
      built,
      {
        mode: "work",
        folder,
        run: 0,
        seed: 1495015,
        steps: 20,
        fault: { kind: "held", at: 104, writes: Number.MAX_SAFE_INTEGER },
      },
      30_000,
    );
    expect(worked.said.some((each) => each.said === "stuck")).toBe(false);
    expect(worked.said.some((each) => each.said === "over")).toBe(true);
    expect(Date.now() - from).toBeLessThan(20_000);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}, 60_000);

test("day 1531013 checkNote keeps evidence-unkept marks reported by agents.ownCheck when retention is held", async () => {
  const seed = 1531013;
  const steps = 10 + (seed % 15);
  const day = await referenceOf(built, seed, steps);
  expect(day.problems).toEqual([]);
  const nightly = await stoppedOnce(built, day, seed, steps, 1);
  expect(nightly.problems).toEqual([]);
  const held = await stoppedOnce(built, day, seed, steps, 1, {
    kind: "heldAt",
    contains: "INSERT INTO retained_versions",
    writes: 2,
  });
  expect(held.met).toContain("INSERT INTO retained_versions");
  expect(held.step).toBe(JSON.stringify({ do: "checkNote", note: "Note 15" }));
  expect(held.refused).toBeNull();
  expect(held.problems).toEqual([]);
}, 180_000);

// protects=the last deletion date survives clock changes and interrupted cleanup, while a cited
// Document, Checkpoint, kept Meeting audio and the User's files remain whole; fails_when=one goes
// early, can't be restored, or an expired Note's words survive the next successful start.
test.each(Array.from({ length: TIME_SEEDS }, (_, day) => SEED * 1_000 + day))(
  "keeps the right things as time passes and cleanup is stopped: seed %i",
  async (seed) => {
    const folder = newFolder();
    const draw = random(seed);
    const base = Date.UTC(2026, 2, 1, Math.floor(draw.next() * 24));
    let run = 0;
    const step = async (at: number, timed: TimedAction, timeZone: string): Promise<TimedView> => {
      const result = await start(built, {
        mode: "timed",
        folder,
        run: run++,
        seed,
        steps: 0,
        clockAt: at,
        timeZone,
        timed,
      });
      const problems = result.said.filter((each) => each.said === "stuck");
      expect(problems, result.errors).toEqual([]);
      expect(result.stopped, result.errors).toBe(false);
      const got = result.said.find((each) => each.said === "timed");
      if (got?.said !== "timed") throw new Error(`No timed view: ${result.errors}`);
      return got.view;
    };
    const held = (view: TimedView) => {
      expect(view.witnessWords).toContain("The harbour opened in 1954.");
      expect(view.sourceFile).toBe("# Evidence\n\nThe harbour opened in 1954.\n");
      expect(view.linkedFile).toBe("# Kept\n\nThe User keeps this file in their Linked folder.\n");
      expect(view.sentWords).toContain("The harbour opened in 1954.");
      expect(view.recordExists).toBe(true);
      expect(view.sourceModified).toBe(view.ids.sourceModified);
      expect(view.linkedModified).toBe(view.ids.linkedModified);
      expect(view.audioKept).toBe(true);
      expect(view.audioParts).toBeGreaterThan(0);
    };
    try {
      const first = await step(base, { kind: "prepare" }, "Europe/London");
      held(first);
      const { ids } = first;
      const firstDeleted = first.deleted.find((each) => each.id === ids.note)?.deletedAt;
      if (!firstDeleted) throw new Error("The Note was not deleted.");
      const deletedAt = Date.parse(firstDeleted);
      const days = [2 + Math.floor(draw.next() * 26), 2 + Math.floor(draw.next() * 26)];
      const times: [number, string][] = [
        [deletedAt + HOUR, "Asia/Shanghai"],
        [deletedAt + DAY, "Europe/London"],
        ...days.map((day): [number, string] => [
          deletedAt + day * DAY,
          draw.pick(["Europe/London", "Asia/Shanghai", "America/New_York"]),
        ]),
        [deletedAt + 29 * DAY, "Europe/London"],
      ];
      times.sort(([a], [b]) => a - b);
      for (const [at, zone] of times) {
        const view = await step(at, { kind: "look", ids }, zone);
        held(view);
        expect(view.deleted.map((each) => each.id)).toEqual(
          expect.arrayContaining([ids.note, ids.document, ids.folder]),
        );
        expect(view.purged).toMatchObject({ note: false, document: false, folder: false });
        expect(view.checkpoint).toBe(true);
      }
      const restored = await step(
        deletedAt + 29 * DAY + HOUR,
        { kind: "restore-and-delete", ids },
        "Europe/London",
      );
      held(restored);
      expect(restored.restoredWords).toContain("The signed agreement stays in this Note.");
      const again = restored.deleted.find((each) => each.id === ids.note)?.deletedAt;
      if (!again) throw new Error("The Note was not deleted again.");
      const lastDeleted = Date.parse(again);
      expect(lastDeleted).toBeGreaterThan(deletedAt);

      for (const [at, zone] of [
        [lastDeleted - DAY, "Asia/Shanghai"],
        [lastDeleted + 30 * DAY, "Europe/London"],
      ] as const) {
        const view = await step(at, { kind: "look", ids }, zone);
        held(view);
        expect(view.deleted.map((each) => each.id)).toEqual(
          expect.arrayContaining([ids.note, ids.document, ids.folder]),
        );
        expect(view.purged).toMatchObject({ note: false, document: false, folder: false });
        expect(view.checkpoint).toBe(true);
      }

      const expiresAt = lastDeleted + 31 * DAY;
      const full = await start(built, {
        mode: "timed",
        folder,
        run: run++,
        seed,
        steps: 0,
        clockAt: expiresAt,
        timed: { kind: "look", ids },
        fault: { kind: "fullAt", contains: "sql DELETE FROM mind_updates" },
      });
      expect(full.stopped, full.errors).toBe(false);
      expect(
        full.said.some(
          (each) => each.said === "met" && each.what.includes("DELETE FROM mind_updates"),
        ),
      ).toBe(true);
      const fullView = full.said.find((each) => each.said === "timed");
      if (fullView?.said !== "timed") throw new Error(`No timed view: ${full.errors}`);
      held(fullView.view);
      expect(fullView.view.purged).toMatchObject({ note: false, document: false, folder: false });
      expect(fullView.view.checkpoint).toBe(true);

      const cut = await start(built, {
        mode: "timed",
        folder,
        run: run++,
        seed,
        steps: 0,
        clockAt: expiresAt,
        timed: { kind: "look", ids },
        fault: {
          kind: "stopAt",
          contains: "sql DELETE FROM mind_updates",
          when: seed % 2 ? "before" : "after",
        },
      });
      expect(cut.stopped).toBe(true);
      expect(
        cut.said.some(
          (each) => each.said === "met" && each.what.includes("DELETE FROM mind_updates"),
        ),
      ).toBe(true);
      const final = await step(expiresAt, { kind: "look", ids }, "Europe/London");
      held(final);
      for (const id of [ids.note, ids.document, ids.folder]) {
        expect(final.deleted.map((each) => each.id)).not.toContain(id);
      }
      expect(final.purged).toEqual({ note: true, document: true, folder: true, noteUpdates: 0 });
      expect(final.checkpoint).toBe(false);
      expect(final.retainedCitation).toBe("found");
      expect(final.restoreProblem).toContain("deleted permanently");
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  },
  180_000,
);

// A wall clock cannot distinguish a genuine long absence from a clock set far ahead.
test("a clock set far ahead is treated as a long absence", async () => {
  const folder = newFolder();
  const seed = SEED * 1_000;
  const base = Date.UTC(2026, 2, 1);
  try {
    const first = await start(built, {
      mode: "timed",
      folder,
      run: 0,
      seed,
      steps: 0,
      clockAt: base,
      timed: { kind: "prepare" },
    });
    const prepared = first.said.find((each) => each.said === "timed");
    if (prepared?.said !== "timed") throw new Error(`No timed view: ${first.errors}`);
    const later = await start(built, {
      mode: "timed",
      folder,
      run: 1,
      seed,
      steps: 0,
      clockAt: base + 90 * DAY,
      timed: { kind: "look", ids: prepared.view.ids },
    });
    const view = later.said.find((each) => each.said === "timed");
    if (view?.said !== "timed") throw new Error(`No timed view: ${later.errors}`);
    expect(view.view.purged.note).toBe(true);
    expect(view.view.restoreProblem).toContain("deleted permanently");
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}, 90_000);

test("a waiting Deck suggestion stays across a month and reopening", async () => {
  const folder = newFolder();
  const at = Date.UTC(2026, 2, 1);
  try {
    const worked = await start(built, {
      mode: "work",
      folder,
      run: 0,
      seed: 17005000,
      steps: 0,
      clockAt: at,
      watched: true,
      beforeWork: [
        { do: "note", title: "Harbour Note", folder: null },
        { do: "addDeck", deck: "Harbour Deck", text: "The harbour has 17 boats." },
        { do: "askForDeckChange", note: "Harbour Note", deck: "Harbour Deck", text: "19 boats" },
      ],
    });
    expect(worked.stopped, worked.errors).toBe(false);
    expect(worked.said.filter((each) => each.said === "refused" || each.said === "stuck")).toEqual(
      [],
    );
    const last = worked.said.filter((each) => each.said === "done").at(-1);
    if (last?.said !== "done" || !last.view) throw new Error("No view after the request");
    const waiting = last.view.decks["Harbour Deck"]?.suggestions;
    expect(waiting).toHaveLength(1);
    const opened = await start(built, {
      mode: "look",
      folder,
      run: 1,
      seed: 17005000,
      steps: 0,
      clockAt: at + 31 * DAY,
    });
    expect(opened.stopped, opened.errors).toBe(false);
    expect(opened.said.filter((each) => each.said === "refused" || each.said === "stuck")).toEqual(
      [],
    );
    const view = opened.said.find((each) => each.said === "looked");
    if (view?.said !== "looked") throw new Error("No view after reopening");
    expect(view.view.decks["Harbour Deck"]?.suggestions).toEqual(waiting);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}, 120_000);

test("a new version and both deleted Documents can each be restored", async () => {
  expect(planOf(170050022, 20, "Walk17005002D2 ")).toContainEqual({
    do: "newVersion",
    file: "Walk17005002D2 Log 2",
    added: "Walk17005002D2 Log 5",
  });
  expect(await calendarDay(built, 17005002)).toEqual([]);
}, 240_000);

test.each(Array.from({ length: CALENDAR_DAYS }, (_, day) => CALENDAR_FIRST + day))(
  "keeps random days of work across time and restarts: seed %i",
  async (seed) => {
    expect(await calendarDay(built, seed)).toEqual([]);
  },
  240_000,
);
