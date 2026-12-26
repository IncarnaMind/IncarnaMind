import { describe, expect, it } from "vitest";
import type { Core } from "../../src/core";
import type {
  LibraryCopiesAdapter,
  LibraryCopy,
  LibraryCopyOutcome,
} from "../../src/core/libraryCopies";
import { createFakeCapture } from "../../src/core/meetings/fakeCapture";
import { createTempDataFolder, manualClock, nextEvent, startCore } from "../helpers/core";

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const GB = 1024 ** 3;
const QUIET_MS = 15;

/** Copies held in memory, made at the test's clock. */
function shelf(clock: ReturnType<typeof manualClock>, bytes = 1000) {
  const shelf = {
    copies: [] as LibraryCopy[],
    outcome: "made" as LibraryCopyOutcome,
    tried: 0,
    onMake: undefined as (() => Promise<void> | void) | undefined,
    put(daysAgo: number, options: Partial<LibraryCopy> = {}) {
      const madeAt = new Date(clock.now().getTime() - daysAgo * DAY).toISOString();
      shelf.copies.push({ id: `copy ${madeAt}`, madeAt, bytes, beforeUpdate: false, ...options });
      shelf.copies.sort((a, b) => b.madeAt.localeCompare(a.madeAt));
    },
    ages: () =>
      shelf.copies.map((copy) =>
        Math.round((clock.now().getTime() - Date.parse(copy.madeAt)) / DAY),
      ),
  };
  const adapter: LibraryCopiesAdapter = {
    quietMs: QUIET_MS,
    store: {
      list: async () => [...shelf.copies],
      async make() {
        shelf.tried += 1;
        await shelf.onMake?.();
        if (shelf.outcome === "made") shelf.put(0);
        return shelf.outcome;
      },
      remove: async (ids) => {
        shelf.copies = shelf.copies.filter((copy) => !ids.includes(copy.id));
      },
      newestGood: async () => shelf.copies[0] ?? null,
      changedAt: async () => "2000-01-01T00:00:00.000Z",
    },
  };
  return { shelf, adapter };
}

async function start(bytes?: number) {
  const clock = manualClock();
  const { shelf: copies, adapter } = shelf(clock, bytes);
  const dataDir = await createTempDataFolder();
  const open = (
    overrides: Partial<LibraryCopiesAdapter> = {},
    adapters: Parameters<typeof startCore>[1] = {},
  ) =>
    startCore(dataDir, {
      now: clock.now,
      libraryCopies: { ...adapter, ...overrides },
      ...adapters,
    });
  return { clock, copies, store: adapter.store, open };
}

const quietFor = (minutes: number) =>
  new Promise((resolve) => setTimeout(resolve, minutes * QUIET_MS * 3));
const until = (condition: () => boolean) => expect.poll(condition).toBe(true);

async function deleteForGood(core: Core, title = "Harbour"): Promise<void> {
  const mind = await core.createMind({ title });
  await core.deleteMind(mind.id);
  await core.deletePermanently([{ kind: "mind", id: mind.id }]);
}

describe("the copies of the Library", () => {
  it("one is made a day, once something was written, and three days of them stay", async () => {
    const { clock, copies, open } = await start();
    const core = open();
    await until(() => copies.copies.length === 1);
    await quietFor(3);
    expect(copies.tried).toBe(1);

    clock.advance(25 * HOUR);
    await quietFor(3);
    expect(copies.tried).toBe(1);

    for (let day = 0; day < 4; day += 1) {
      const made = copies.tried;
      await core.createMind({ title: `Day ${day}` });
      await until(() => copies.tried > made);
      clock.advance(25 * HOUR);
    }
    await until(() => copies.copies.length === 3);
    expect(copies.ages()).toEqual([1, 2, 3]);
  });

  it("does not keep making copies when the clock goes back", async () => {
    const { clock, copies, open } = await start();
    copies.put(0);
    copies.put(1);
    copies.put(2);
    clock.advance(-DAY);
    const core = open();
    await quietFor(5);
    expect(copies.tried).toBe(0);
    expect(copies.copies).toHaveLength(3);
    await core.close();
  });

  it("keeps one new copy and the later-dated copies after the clock goes back ten days", async () => {
    const { clock, copies, open } = await start();
    for (const age of [0, 1, 2]) copies.put(age);
    const before = copies.copies.map((copy) => copy.id);
    clock.advance(-10 * DAY);
    const core = open();
    try {
      await until(() => copies.tried >= 1);
      await quietFor(8);
      expect(copies.tried).toBe(1);
      expect(copies.copies).toHaveLength(4);
      expect(copies.copies.map((copy) => copy.id)).toEqual(expect.arrayContaining(before));
      expect(copies.ages()).toContain(0);
    } finally {
      await core.close();
    }
  });

  it("a deletion for good replaces future-dated copies too", async () => {
    const { clock, copies, open } = await start();
    for (const age of [0, 1, 2]) copies.put(age);
    clock.advance(-10 * DAY);
    const core = open();
    try {
      await until(() => copies.tried === 1 && copies.copies.length === 4);
      clock.advance(1_000);
      await deleteForGood(core);
      await until(() => copies.copies.length === 1);
      expect(copies.ages()).toEqual([0]);
    } finally {
      await core.close();
    }
  });

  it("the one from before the update stays too, for seven days", async () => {
    const { clock, copies, open } = await start();
    copies.put(6, { beforeUpdate: true });
    for (const age of [5, 4, 3, 2]) copies.put(age);
    const core = open();
    await core.createMind({ title: "Harbour" });
    await until(() => copies.copies.length === 4);
    expect(copies.ages()).toEqual([0, 2, 3, 6]);

    clock.advance(1.5 * DAY);
    await core.createMind({ title: "Bridge" });
    await until(() => copies.copies.length === 3);
    expect(copies.copies.some((copy) => copy.beforeUpdate)).toBe(false);
  });

  it("only the newest and the one from before the update stay where all would pass 1 GB", async () => {
    const { copies, open } = await start(0.3 * GB);
    copies.put(4, { beforeUpdate: true });
    for (const age of [3, 2, 1.5]) copies.put(age);
    await open().createMind({ title: "Harbour" });
    await until(() => copies.tried === 1 && copies.copies.length === 2);
    expect(copies.copies.map((copy) => copy.beforeUpdate)).toEqual([false, true]);
  });

  it("a deletion for good makes a new one within the day, and every older one goes; two make one", async () => {
    const { copies, open } = await start();
    copies.put(3, { beforeUpdate: true });
    copies.put(0.2);
    const core = open();
    await quietFor(3);
    expect(copies.tried).toBe(0);

    await deleteForGood(core);
    await deleteForGood(core, "Bridge");
    await until(() => copies.copies.length === 1);
    expect(copies.ages()).toEqual([0]);
    await quietFor(3);
    expect(copies.tried).toBe(1);
  });

  it("a deletion for good just before the app closes is made up for at the next start", async () => {
    const { copies, open } = await start();
    copies.put(0.2);
    const first = open({ quietMs: 60_000 });
    await deleteForGood(first);
    await first.close();
    expect(copies.tried).toBe(0);
    open();
    await until(() => copies.tried === 1 && copies.copies.length === 1);
  });

  it("a deletion for good while a copy is being made has another one made", async () => {
    const { copies, open } = await start();
    const core = open({ quietMs: 5 });
    await until(() => copies.copies.length === 1);
    copies.onMake = async () => {
      copies.onMake = undefined;
      await deleteForGood(core, "Bridge");
    };
    await deleteForGood(core);
    await until(() => copies.tried === 3);
    await until(() => copies.copies.length === 1);
  });

  it("what goes by itself after its 30 days makes no copy", async () => {
    const { clock, copies, open } = await start();
    const first = open({ quietMs: 60_000 });
    const mind = await first.createMind({ title: "Harbour" });
    await first.deleteMind(mind.id);
    await first.close();
    clock.advance(31 * DAY);
    copies.put(0.2);
    copies.put(3);
    const core = open();
    await expect.poll(async () => (await core.listDeleted()).length).toBe(0);
    await quietFor(3);
    expect(copies.tried).toBe(0);
    expect(copies.copies).toHaveLength(2);
  });

  it.each(["no-room", "failed"] as const)(
    "no older one goes while a new one can't be made (%s), and it is tried again an hour later",
    async (outcome) => {
      const { clock, copies, open } = await start();
      copies.put(20, { beforeUpdate: true });
      copies.put(9);
      copies.outcome = outcome;
      const core = open();
      await deleteForGood(core);
      await until(() => copies.tried === 1);
      await quietFor(3);
      expect(copies.tried).toBe(1);
      expect(copies.copies).toHaveLength(2);
      expect(await core.libraryDamage()).toBeNull();

      copies.outcome = "made";
      clock.advance(2 * HOUR);
      await until(() => copies.copies.length === 1);
      expect(copies.ages()).toEqual([0]);
    },
  );

  it("a damaged database is told once, with the copy a restart can put back, and none goes", async () => {
    const { clock, copies, open } = await start();
    copies.put(9);
    copies.outcome = "damaged";
    const core = open();
    const told = nextEvent(core, "library.damaged");
    await core.createMind({ title: "Harbour" });
    const [copy] = copies.copies;
    expect(await told).toEqual({ copyMadeAt: copy?.madeAt });
    expect(await core.libraryDamage()).toEqual({ copyMadeAt: copy?.madeAt });
    clock.advance(3 * DAY);
    await deleteForGood(core);
    await quietFor(4);
    expect(copies.tried).toBe(1);
    expect(copies.copies).toHaveLength(1);
  });

  it("damage a call ran into stops the copies: none is made or goes until a restart", async () => {
    const { clock, copies, open } = await start();
    for (const age of [6, 3, 2, 1.5]) copies.put(age);
    copies.onMake = async () => {
      await core.libraryDamageFound();
    };
    const core = open();
    await core.createMind({ title: "Harbour" });
    await until(() => copies.copies.length === 5);
    const kept = [...copies.copies];

    clock.advance(3 * DAY);
    await core.createMind({ title: "Bridge" });
    await deleteForGood(core);
    await quietFor(4);
    expect(copies.tried).toBe(1);
    expect(copies.copies).toEqual(kept);
  });

  it("says when there is no copy to put back", async () => {
    const { copies, open } = await start();
    copies.outcome = "damaged";
    const core = open();
    expect(await nextEvent(core, "library.damaged")).toEqual({ copyMadeAt: null });
  });

  it("tells of the damage when the copies can't be read", async () => {
    const { copies, store, open } = await start();
    copies.outcome = "damaged";
    const core = open({
      store: {
        ...store,
        newestGood: () => Promise.reject(new Error("EACCES: permission denied")),
      },
    });
    expect(await nextEvent(core, "library.damaged")).toEqual({ copyMadeAt: null });
    // A window opened from now on asks for it.
    expect(await core.libraryDamage()).toEqual({ copyMadeAt: null });
  });

  it("a damaged Library opened anyway makes none and loses none", async () => {
    const { clock, copies, open } = await start();
    copies.put(9);
    const core = open({ paused: true });
    await deleteForGood(core);
    clock.advance(8 * DAY);
    await quietFor(4);
    expect(copies.tried).toBe(0);
    expect(copies.copies).toHaveLength(1);
    expect(await core.libraryDamageFound()).toEqual({ copyMadeAt: copies.copies[0]?.madeAt });
  });

  it("none is made while a Meeting records", async () => {
    const { clock, copies, open } = await start();
    const core = open({}, { audioCapture: createFakeCapture() });
    const meeting = await core.createMeeting({});
    await core.startMeeting({ meetingId: meeting.id, systemAudio: false });
    const before = copies.tried;
    clock.advance(2 * DAY);
    await quietFor(4);
    expect(copies.tried).toBe(before);
    await core.stopMeeting(meeting.id);
    await until(() => copies.tried === before + 1);
  });
});
