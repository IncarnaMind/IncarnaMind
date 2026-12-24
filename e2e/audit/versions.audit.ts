/**
 * An earlier version beside this one, as a User meets them (versions.yml): both test builds on one
 * machine, in turns, on copies of one Library the earlier version made. The same code times both.
 */
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { type ElectronApplication, expect, type Locator, type Page, test } from "@playwright/test";
import type { Citation } from "../../src/core/api";
import { allItemByKey } from "../all";
import {
  connectOwnAiStandIn,
  installOwnAiDriverShim,
  writeOwnAiCheckConfig,
} from "../ownAiStandIn";
import {
  build30SlidePptx,
  build300PagePdf,
  buildWideXlsx,
  writeMixedBatch,
} from "../stress/libraryFixtures";
import { citationsOf, documentsSettled } from "../upgrade/cited";
import { sentence, writeCorpus } from "../upgrade/corpus";
import { viaCore } from "../upgrade/layout";
import { type CheckState, noteUpdate, type PlannedBlock } from "../upgrade/notes";
import { copyTree, restore } from "../upgrade/restore";
import {
  AUDIT_OUT,
  allItemNamed,
  armUntil,
  busy,
  cdp,
  cdpMetrics,
  click,
  close,
  documentsReady,
  ensureDir,
  installKeyLatency,
  type Launched,
  launch,
  median,
  sealShell,
  setWindowSize,
  showAllDocuments,
  startFrames,
  takeKeyLatency,
  typeFor,
} from "./harness";
import { type Samples, tableOf } from "./versionsTable";

const EARLIER = process.env.INCARNAMIND_EARLIER_APP;
const ROUNDS = Number(process.env.INCARNAMIND_VERSIONS_ROUNDS ?? 5);
const IDLE_MINUTES = Number(process.env.INCARNAMIND_VERSIONS_IDLE_MINUTES ?? 10);
const DOCUMENTS = Number(process.env.INCARNAMIND_VERSIONS_DOCUMENTS ?? 1_000);
const NOTES = Number(process.env.INCARNAMIND_VERSIONS_NOTES ?? 200);
const LONG = 500;
const CHECKED = 200;
const STARTS = 3;

const SIDES = {
  earlier: resolve(EARLIER ?? "."),
  now: resolve(__dirname, "..", ".."),
} as const;
type Side = keyof typeof SIDES;
const IN_TURN: readonly Side[] = ["earlier", "now"];

/** The app's data folder is always here, for either version: its database names files by path. */
const ROOT = join(tmpdir(), "incarnamind-versions");
const LIVE = join(ROOT, "live");
const FILES = join(ROOT, "files");
const BIN = join(ROOT, "bin");
const SCENARIO = join(ROOT, "scenario");
const IDS = join(ROOT, "ids.json");
const kept = (side: Side, profile: "empty" | "library") => join(ROOT, "kept", side, profile);

const NAMES = {
  pdf: "Annual survey (300 pages)",
  deck: "Board deck (60 slides)",
  sheet: "Station readings (150 columns)",
};
const OPENS: readonly [keyof typeof NAMES, string][] = [
  ["pdf", "pdfPainted"],
  ["deck", "deckShown"],
  ["sheet", "gridShown"],
];

interface Ids {
  long: string;
  toCheck: string;
  elsewhere: string;
}
const ids = () => JSON.parse(readFileSync(IDS, "utf8")) as Ids;

const RESULTS = join(ensureDir(AUDIT_OUT), "versions.json");
function add(side: Side, row: string, value: number | null): void {
  if (value === null) return;
  const all: Samples = existsSync(RESULTS) ? JSON.parse(readFileSync(RESULTS, "utf8")) : {};
  const of = all[row] ?? { earlier: [], now: [] };
  of[side].push(Math.round(value * 10) / 10);
  all[row] = of;
  writeFileSync(RESULTS, JSON.stringify(all, null, 1));
  writeFileSync(join(AUDIT_OUT, "versions.md"), tableOf(all));
}
const keep = (name: string, value: unknown) => {
  const dir = ensureDir(join(AUDIT_OUT, "detail"));
  writeFileSync(join(dir, `${name}.json`), JSON.stringify(value, null, 1));
};

const open = (side: Side, options: Parameters<typeof launch>[1] = {}) =>
  launch(LIVE, {
    checkout: SIDES[side],
    ownAi: join(BIN, process.platform === "win32" ? "claude.cmd" : "claude"),
    ...options,
    extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: SCENARIO, ...options.extraEnv },
  });

interface Usage {
  totalMB: number;
  /** Shared pages counted once, where the system says (Linux). */
  proportionalMB: number | null;
  cpuSeconds: number;
  of: Record<string, { mb: number; cpuSeconds: number }>;
}

/** Every process of the app: its memory now, and the processor time it has used since it began. */
async function usage(app: ElectronApplication): Promise<Usage> {
  const metrics = await app.evaluate(({ app: electronApp }) =>
    electronApp.getAppMetrics().map((each) => ({
      pid: each.pid,
      name: each.type === "Utility" && each.name ? each.name : each.type,
      mb: each.memory.workingSetSize / 1024,
      cpuSeconds: each.cpu.cumulativeCPUUsage ?? 0,
    })),
  );
  const of: Usage["of"] = {};
  let proportional = process.platform === "linux" ? 0 : null;
  for (const each of metrics) {
    const { mb, cpuSeconds } = of[each.name] ?? { mb: 0, cpuSeconds: 0 };
    of[each.name] = { mb: mb + each.mb, cpuSeconds: cpuSeconds + each.cpuSeconds };
    if (proportional === null) continue;
    try {
      const pss = readFileSync(`/proc/${each.pid}/smaps_rollup`, "utf8").match(/^Pss:\s+(\d+)/m);
      proportional += Number(pss?.[1] ?? 0) / 1024;
    } catch {
      // A sandboxed process's memory map is only root's to read.
      proportional = null;
    }
  }
  const sum = (pick: (each: { mb: number; cpuSeconds: number }) => number) =>
    metrics.reduce((total, each) => total + pick(each), 0);
  return {
    totalMB: sum((each) => each.mb),
    proportionalMB: proportional,
    cpuSeconds: sum((each) => each.cpuSeconds),
    of,
  };
}

/** Waits until the app has done nothing much for 15 s, and says how long after `from` its work ended. */
async function quietAfter(app: ElectronApplication, from: number, minutes: number) {
  let last = (await usage(app)).cpuSeconds;
  let quietSince = Date.now();
  while (Date.now() - from < minutes * 60_000) {
    await new Promise((done) => setTimeout(done, 1_000));
    const { cpuSeconds } = await usage(app);
    if (cpuSeconds - last > 0.1) quietSince = Date.now();
    last = cpuSeconds;
    if (Date.now() - quietSince >= 15_000) return quietSince - from;
  }
  return null;
}

interface Followed {
  versionsCoreHeld: ReturnType<typeof import("node:perf_hooks").monitorEventLoopDelay>;
}

/** Follows how long the main process, where the core runs, leaves everything else waiting. */
const followCore = (app: ElectronApplication) =>
  app.evaluate(() => {
    const held = process
      .getBuiltinModule("node:perf_hooks")
      .monitorEventLoopDelay({ resolution: 10 });
    held.enable();
    Object.assign(globalThis, { versionsCoreHeld: held });
  });

/** The longest wait (ms) since the last call. */
const coreHeld = (app: ElectronApplication) =>
  app.evaluate(() => {
    const { versionsCoreHeld: held } = globalThis as unknown as Followed;
    const longest = held.max / 1e6;
    held.reset();
    return longest;
  });

const stopFollowing = (app: ElectronApplication) =>
  app.evaluate(() => {
    (globalThis as unknown as Followed).versionsCoreHeld.disable();
  });

/** Puts a kept profile in the app's data folder; Windows holds a closed app's files a moment longer. */
async function put(side: Side, profile: "empty" | "library"): Promise<void> {
  for (let tries = 1; ; tries++) {
    try {
      return await restore(kept(side, profile), LIVE);
    } catch (error) {
      if (tries === 20) throw error;
      await new Promise((done) => setTimeout(done, 500));
    }
  }
}

async function show(window: Page, mindId: string): Promise<void> {
  await viaCore(
    window,
    async (core, id) => {
      await core.changeLayout("main", {
        type: "open",
        item: { kind: "mind", mindId: id },
        where: { in: "place" },
      });
    },
    mindId,
  );
  await expect(paneOf(window, mindId)).toBeVisible();
}
const paneOf = (window: Page, mindId: string): Locator =>
  window.locator(`article[data-mind-id="${mindId}"]`);
const marksOf = (mindId: string) =>
  `article[data-mind-id="${mindId}"] [data-testid="claim-mark"]:not([data-check="checking"])`;

const STATES = (at: number): CheckState =>
  at % 25 === 12 ? "contradicted" : at % 9 === 5 ? "unsupported" : "supported";

/** Five checked sentences to a paragraph, each its Document's own line and its Citation. */
function longNote(citations: readonly Citation[]): PlannedBlock[] {
  const blocks: PlannedBlock[] = [];
  for (let at = 0; at < LONG; at += 5) {
    if (at % 50 === 0) blocks.push({ heading: `Part ${at / 50 + 1}` });
    blocks.push({
      runs: Array.from({ length: 5 }, (_, n) => at + n).flatMap((each) => {
        const citation = citations[each % citations.length];
        if (!citation) throw new Error("No Citation to give.");
        const check = {
          id: `check-${each}`,
          state: STATES(each),
          text: citation.quote,
          evidence: citation,
        };
        return [{ check }, { citation }, { text: " " }];
      }),
    });
  }
  return blocks;
}

const claimOf = (index: number, line: number) => {
  const said = sentence(index, line).match(/the (.+) at (.+) logged (\d+) visits in week (\d+)/);
  return `In week ${said?.[4]} the ${said?.[1]} at ${said?.[2]} had ${said?.[3]} visits (record ${index}-${line}).`;
};

test("the earlier version makes the Library", async () => {
  test.setTimeout(120 * 60_000);
  if (!EARLIER) throw new Error("INCARNAMIND_EARLIER_APP names the earlier version's checkout.");
  for (const left of [ROOT, RESULTS]) await rm(left, { recursive: true, force: true });
  for (const dir of [LIVE, FILES, BIN, SCENARIO]) mkdirSync(dir, { recursive: true });
  await installOwnAiDriverShim(BIN);
  writeMixedBatch(join(FILES, "batch"), 50);
  await writeFile(join(FILES, `${NAMES.pdf}.pdf`), build300PagePdf());
  await writeFile(join(FILES, `${NAMES.deck}.pptx`), build30SlidePptx(60));
  await writeFile(join(FILES, `${NAMES.sheet}.xlsx`), buildWideXlsx());

  let app = await open("earlier");
  await quietAfter(app.app, Date.now(), 5);
  await close(app);
  await copyTree(LIVE, kept("earlier", "empty"));

  app = await open("earlier");
  const { window } = app;
  const corpus = join(ROOT, "corpus");
  await mkdir(corpus, { recursive: true });
  const files = await writeCorpus(corpus, { first: 1, count: DOCUMENTS, lines: 12 });
  await viaCore(
    window,
    async (core, paths) => {
      await core.addDocuments(paths);
    },
    files.map((file) => join(corpus, file.path)),
  );
  const documents = await documentsSettled(window, DOCUMENTS, 60);
  const quotable = files.filter((file) => file.lines.length > 0);
  const citations = await citationsOf(window, quotable, documents, LONG);
  const make = async (title: string, blocks: PlannedBlock[]) =>
    viaCore(
      window,
      async (core, [name, change]) => {
        const mind = await core.createMind({ title: name });
        await core.applyMindUpdate(mind.id, new Uint8Array(change));
        await core.saveCheckpoint(mind.id, "idle");
        await core.closeMind(mind.id);
        return mind.id;
      },
      [title, Array.from(noteUpdate(blocks))] as const,
    );
  let elsewhere = "";
  for (let at = 0; at < NOTES - 2; at++) {
    const blocks: PlannedBlock[] = [{ heading: `Week ${at + 1}` }];
    for (let p = 0; p < 6 + (at % 5) * 3; p++) {
      const citation = citations[(at * 11 + p) % citations.length];
      blocks.push({
        runs: [
          { text: "The harbour board went over this again and asked for fuller figures. " },
          ...(citation && p % 3 === 0 ? [{ text: `${citation.quote} ` }, { citation }] : []),
        ],
      });
    }
    elsewhere = await make(`Visitor log ${at + 1}`, blocks);
  }
  const long = await make("Harbour plan, checked", longNote(citations));

  const cited = quotable.slice(0, CHECKED / 2);
  const truth = cited.flatMap((file) =>
    [0, 1].map((line) => ({
      match: `(record ${file.index}-${line})`,
      verdict: "supported",
      sourceQuote: file.lines[line] ?? "",
      explanation: "The Document gives this figure.",
    })),
  );
  const [firsts, seconds] = [0, 1].map((line) =>
    cited.map((file) => ({ ...file, lines: file.lines.slice(line, line + 1) })),
  );
  const sources = [
    ...(await citationsOf(window, firsts ?? [], documents, CHECKED)),
    ...(await citationsOf(window, seconds ?? [], documents, CHECKED)),
  ];
  const claims = cited.flatMap((file) =>
    [0, 1].map((line) => {
      const said = file.lines[line] ?? "";
      const citation = sources.find((each) => each.quote.includes(said));
      return {
        runs: [{ text: `${claimOf(file.index, line)} ` }, ...(citation ? [{ citation }] : [])],
      };
    }),
  );
  const toCheck = await make("Harbour plan, to check", claims);
  await writeOwnAiCheckConfig(SCENARIO, { truth });
  await connectOwnAiStandIn(window);
  await show(window, elsewhere);
  writeFileSync(IDS, JSON.stringify({ long, toCheck, elsewhere } satisfies Ids));
  await quietAfter(app.app, Date.now(), 20);
  await close(app);
  await copyTree(LIVE, kept("earlier", "library"));
});

test("this version takes the Library over", async () => {
  test.setTimeout(60 * 60_000);
  for (const profile of ["empty", "library"] as const) {
    await put("earlier", profile);
    const app = await open("now");
    const took = await quietAfter(app.app, app.timing.launchMs, 40);
    add(
      "now",
      `update.${profile}: first window (ms)`,
      app.timing.interactiveMs - app.timing.launchMs,
    );
    add("now", `update.${profile}: all work done (ms)`, took);
    add("now", `update.${profile}: processor (s)`, (await usage(app.app)).cpuSeconds);
    await close(app);
    await copyTree(LIVE, kept("now", profile));
  }
  for (const side of IN_TURN)
    for (const profile of ["empty", "library"] as const) {
      const sizes = await sizesOf(kept(side, profile));
      keep(`size-${side}-${profile}`, sizes);
      add(side, `size: data folder, ${profile} (MB)`, sizes.total ?? 0);
    }
});

/** What each entry of a data folder takes, in MB. */
async function sizesOf(folder: string): Promise<Record<string, number>> {
  const sizes: Record<string, number> = { total: 0 };
  for (const entry of await readdir(folder, { recursive: true })) {
    const info = statSync(join(folder, entry));
    if (!info.isFile()) continue;
    const mb = info.size / 1048576;
    const top = entry.split(/[\\/]/)[0] ?? entry;
    sizes[top] = (sizes[top] ?? 0) + mb;
    sizes.total = (sizes.total ?? 0) + mb;
  }
  return sizes;
}

/** From the press that starts the app to a letter typed in its window. */
async function start(side: Side, profile: "empty" | "library"): Promise<Launched> {
  const app = await open(side);
  const { window, timing } = app;
  const typed = window.evaluate(
    () =>
      new Promise<number>((done) => {
        const editorOf = (target: EventTarget | null) =>
          target instanceof Element ? target.closest('[data-testid="mind-editor"]') : null;
        let over = false;
        document.addEventListener(
          "input",
          (event) => {
            if (over || !editorOf(event.target)) return;
            over = true;
            requestAnimationFrame(() => done(Date.now()));
          },
          { capture: true },
        );
        const focus = () => {
          if (over) return;
          if (!editorOf(document.activeElement))
            [...document.querySelectorAll<HTMLElement>('[data-testid="mind-editor"]')]
              .find((each) => each.isContentEditable && each.checkVisibility())
              ?.focus();
          requestAnimationFrame(focus);
        };
        focus();
      }),
  );
  // An empty Library's window has nothing to type in until the User makes a Note.
  if (profile === "empty") await window.keyboard.press("ControlOrMeta+n");
  let landed = 0;
  typed.then((at) => {
    landed = at;
  });
  for (let tries = 0; landed === 0; tries++) {
    if (tries > 1_500) throw new Error("No letter reached the Note.");
    await window.keyboard.type("x");
    await window.waitForTimeout(20);
  }
  const painted = timing.firstPaintMs === null ? null : timing.firstPaintMs - timing.launchMs;
  add(side, `1 start, ${profile}: first paint (ms)`, painted);
  add(side, `1 start, ${profile}: window ready (ms)`, timing.interactiveMs - timing.launchMs);
  add(side, `1 start, ${profile}: a letter typed (ms)`, landed - timing.launchMs);
  return app;
}

async function longNoteScene(side: Side, window: Page): Promise<unknown> {
  const { long, elsewhere } = ids();
  const session = await cdp(window);
  const opened: number[] = [];
  const openTasks: unknown[] = [];
  for (let n = 0; n < 3; n++) {
    await show(window, elsewhere);
    await showAllDocuments(window);
    await window.waitForTimeout(500);
    const item = allItemByKey(window, `mind:${long}`);
    const done = await armUntil(
      window,
      "countShown",
      JSON.stringify({ selector: marksOf(long), count: LONG }),
    );
    const before = await cdpMetrics(session);
    await click(window, item.getByTestId("all-open"));
    opened.push(await done());
    openTasks.push(busy(before, await cdpMetrics(session)));
    await window.waitForTimeout(1_000);
  }
  add(side, "2 long Note: open, first time (ms)", opened[0] ?? 0);
  add(side, "2 long Note: open again (ms)", median(opened.slice(1)));

  await installKeyLatency(window);
  const middle = paneOf(window, long)
    .locator(".ProseMirror > p")
    .nth(LONG / 10);
  await middle.scrollIntoViewIfNeeded();
  await click(window, middle, { x: 20, y: 12 });
  await window.keyboard.press("End");
  await takeKeyLatency(window);
  const beforeKeys = await cdpMetrics(session);
  await typeFor(window, 80);
  const keys = await takeKeyLatency(window, { keys: 80 });
  const typing = busy(beforeKeys, await cdpMetrics(session));
  add(side, "2 long Note: a typed letter, middle (ms)", keys.median);
  add(side, "2 long Note: a typed letter, slow one in 20 (ms)", keys.p95);
  add(side, "2 long Note: window's work for a letter (ms)", typing.taskMs / 80);

  const scroller = window.getByTestId("mind-scroller").locator("visible=true").first();
  await scroller.evaluate((element) => {
    element.scrollTop = 0;
  });
  const box = await scroller.boundingBox();
  if (!box) throw new Error("The Note's scroller isn't drawn.");
  await window.mouse.move(box.x + 24, box.y + box.height / 2, { steps: 4 });
  const beforeScroll = await cdpMetrics(session);
  const stop = await startFrames(window);
  for (let n = 0; n < 120; n++) {
    await window.mouse.wheel(0, 240);
    await window.waitForTimeout(16);
  }
  await window.waitForTimeout(300);
  const frames = await stop();
  if ((await scroller.evaluate((element) => element.scrollTop)) < 2_000)
    throw new Error("The Note didn't scroll.");
  const scrolling = busy(beforeScroll, await cdpMetrics(session));
  add(side, "2 long Note: scroll, slow frame in 20 (ms)", frames.p95);
  add(side, "2 long Note: window's work for the scroll (ms)", scrolling.taskMs);

  const cards: number[] = [];
  for (let n = 0; n < 5; n++) {
    // A Supported sentence's mark shows only when the User is on it.
    const mark = window.locator(`${marksOf(long)}:not([data-quiet="true"])`).nth(2 + n * 12);
    await mark.scrollIntoViewIfNeeded();
    await window.waitForTimeout(400);
    const done = await armUntil(window, "selectorShown", '[data-testid="claim-card"]');
    // Pressed as the pointer arrives: resting on a mark opens its card too.
    const at = await mark.boundingBox();
    if (!at) throw new Error("The mark isn't drawn.");
    await window.mouse.move(at.x + at.width / 2, at.y + at.height / 2);
    await window.mouse.down();
    await window.mouse.up();
    cards.push(await done());
    await window.keyboard.press("Escape");
    await expect(window.getByTestId("claim-card")).toHaveCount(0);
  }
  add(side, "2 long Note: a check's card (ms)", median(cards));
  await session?.detach();
  return { opened, openTasks, keys, typing, frames, scrolling, cards };
}

async function filesScene(side: Side, window: Page): Promise<unknown> {
  const inLibrary = async () =>
    viaCore(window, async (core) => (await core.listDocuments()).length, null);
  const addAll = async (paths: string[]) => {
    const before = await inLibrary();
    const from = Date.now();
    await viaCore(
      window,
      async (core, given) => {
        await core.addDocuments(given);
      },
      paths,
    );
    const added = Date.now() - from;
    await documentsReady(window, before + paths.length, 10 * 60_000, 100);
    return { added, ready: Date.now() - from };
  };
  const batch = (await readdir(join(FILES, "batch"))).map((name) => join(FILES, "batch", name));
  const detail: Record<string, unknown> = {};
  await showAllDocuments(window);
  const fifty = await addAll(batch);
  detail.fifty = fifty;
  add(side, "3 files: 50 mixed files, text ready (ms)", fifty.ready);
  for (const [kind, extension] of [
    ["pdf", "pdf"],
    ["deck", "pptx"],
    ["sheet", "xlsx"],
  ] as const) {
    const one = await addAll([join(FILES, `${NAMES[kind]}.${extension}`)]);
    detail[`add ${kind}`] = one;
    add(side, `3 files: ${NAMES[kind]}, text ready (ms)`, one.ready);
  }
  for (const [kind, condition] of OPENS) {
    const shown: number[] = [];
    for (let n = 0; n < 3; n++) {
      const row = (await allItemNamed(window, NAMES[kind])).getByTestId("all-open");
      await expect(row).toBeVisible();
      await window.waitForTimeout(500);
      const done = await armUntil(window, condition, NAMES[kind]);
      await click(window, row);
      shown.push(await done());
      await window.waitForTimeout(800);
    }
    detail[`open ${kind}`] = shown;
    add(side, `3 files: ${NAMES[kind]}, first page, first time (ms)`, shown[0] ?? 0);
    add(side, `3 files: ${NAMES[kind]}, first page again (ms)`, median(shown.slice(1)));
  }
  return detail;
}

async function checkScene(side: Side, window: Page): Promise<unknown> {
  const { toCheck } = ids();
  const calls = join(SCENARIO, "calls.jsonl");
  writeFileSync(calls, "");
  await show(window, toCheck);
  const button = window.getByTestId("note-check-place").getByTestId("note-check").first();
  await expect(button).toHaveAttribute("data-state", "check", { timeout: 30_000 });
  await window.waitForTimeout(1_000);
  const done = await armUntil(
    window,
    "countShown",
    JSON.stringify({
      selector: marksOf(toCheck),
      count: CHECKED,
      without: '[data-testid="note-check-stop"]',
    }),
  );
  await click(window, button);
  const whole = await done();
  const log = readFileSync(calls, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as { pid: number; tool: string; from: number; to: number });
  // The program thinks between its calls: what the app does is the rest of the time.
  let thinking = 0;
  for (const pid of new Set(log.map((each) => each.pid))) {
    const own = log.filter((each) => each.pid === pid).sort((a, b) => a.from - b.from);
    for (let at = 1; at < own.length; at++)
      thinking += Math.max(0, (own[at]?.from ?? 0) - (own[at - 1]?.to ?? 0));
  }
  const programs = new Set(log.map((each) => each.pid)).size;
  add(side, "4 check: press to last mark, whole (ms)", whole);
  add(side, "4 check: the app's own time (ms)", whole - thinking / Math.max(1, programs));
  return { whole, thinking, programs, log };
}

/** A minute at a time, so work that comes back at an interval shows as such. */
async function idle(side: Side, app: ElectronApplication): Promise<unknown> {
  const minutes = [await usage(app)];
  for (let n = 0; n < IDLE_MINUTES; n++) {
    await new Promise((done) => setTimeout(done, 60_000));
    minutes.push(await usage(app));
  }
  const [first, last] = [minutes[0], minutes.at(-1)];
  if (!first || !last) throw new Error("No usage read.");
  add(side, "5 idle: processor over the idle minutes (s)", last.cpuSeconds - first.cpuSeconds);
  const settled = minutes[Math.floor(minutes.length / 2)];
  if (settled)
    add(side, "5 idle: processor over its last half (s)", last.cpuSeconds - settled.cpuSeconds);
  remember(side, "after idle", last);
  return minutes;
}

function remember(side: Side, when: string, at: Usage): void {
  add(side, `5 memory ${when}: all processes (MB)`, at.totalMB);
  if (at.proportionalMB !== null)
    add(side, `5 memory ${when}: shared parts once (MB)`, at.proportionalMB);
}

for (let round = 1; round <= ROUNDS; round++) {
  test(`round ${round}: starts`, async () => {
    test.setTimeout(20 * 60_000);
    for (const profile of ["empty", "library"] as const)
      for (let n = 0; n < STARTS; n++)
        for (const side of IN_TURN) {
          await put(side, profile);
          const app = await start(side, profile);
          if (round === 1 && n === 0)
            await app.window.screenshot({ path: join(AUDIT_OUT, `start-${side}-${profile}.png`) });
          await close(app);
        }
  });
  for (const side of IN_TURN)
    test(`round ${round}: a day's work, ${side}`, async () => {
      test.setTimeout((30 + IDLE_MINUTES) * 60_000);
      await put(side, "library");
      const app = await open(side);
      const { window } = app;
      const shot = async (name: string) => {
        if (round === 1) await window.screenshot({ path: join(AUDIT_OUT, `${name}-${side}.png`) });
      };
      const detail: Record<string, unknown> = {};
      try {
        await sealShell(app.app);
        await setWindowSize(app.app, 1440, 900);
        detail.quietAfterStart = await quietAfter(app.app, app.timing.launchMs, 5);
        const started = await usage(app.app);
        remember(side, "after the start", started);
        add(side, "5 after the start: processor until quiet (s)", started.cpuSeconds);
        await followCore(app.app);
        detail.note = await longNoteScene(side, window);
        await shot("note");
        add(side, "2 long Note: longest the core didn't answer (ms)", await coreHeld(app.app));
        const noted = await usage(app.app);
        add(side, "2 long Note: processor (s)", noted.cpuSeconds - started.cpuSeconds);
        const filesFrom = Date.now();
        detail.files = await filesScene(side, window);
        await shot("files");
        // A file is ready before its search index is: that work goes on behind the window.
        const filed = await quietAfter(app.app, filesFrom, 15);
        const indexed = await usage(app.app);
        add(side, "3 files: longest the core didn't answer (ms)", await coreHeld(app.app));
        add(side, "3 files: all their work done (ms)", filed);
        add(side, "3 files: processor (s)", indexed.cpuSeconds - noted.cpuSeconds);
        detail.check = await checkScene(side, window);
        add(side, "4 check: longest the core didn't answer (ms)", await coreHeld(app.app));
        await shot("check");
        const worked = await usage(app.app);
        add(side, "4 check: processor (s)", worked.cpuSeconds - indexed.cpuSeconds);
        detail.usage = { started, noted, indexed, worked };
        remember(side, "after the work", worked);
        await stopFollowing(app.app);
        await window.mouse.move(5, 5);
        detail.idle = await idle(side, app.app);
      } finally {
        keep(`round-${round}-${side}`, detail);
        await shot("last").catch(() => undefined);
        await close(app);
      }
    });
}
