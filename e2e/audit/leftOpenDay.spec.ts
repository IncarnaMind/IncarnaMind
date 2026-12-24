import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { type ElectronApplication, expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../../src/core/api";
import { deck, OPERATIONS, STATION_COSTS, SURVEY, workbook } from "../../tests/helpers/bikeShare";
import { buildPdf } from "../../tests/helpers/pdf";
import { openFromAllByKey } from "../all";
import {
  addDocuments,
  createDataFolder,
  dismissChatSetup,
  firstTranscriptLine,
  frontMind,
  installKeyLatency,
  launchApp,
  linkFolderFromSidebar,
  msToOpen,
  noteAskBox,
  pointAndClick,
  recordMeeting,
  removeDataFolder,
  runCommand,
  setWindowSize,
  stopMeeting,
  takeKeyLatency,
  writeNote,
} from "../app";
import {
  askNoteOwnAi,
  connectOwnAiStandIn,
  installOwnAiDriverShim,
  writeOwnAiScenario,
} from "../ownAiStandIn";
import { grown, type Heap } from "./leftOpenHeap";
import { allocators, memoryMap, runShort } from "./leftOpenHolds";
import {
  type Counts,
  mainHeap,
  openTimerBook,
  type Reading,
  read,
  tables,
  timerBook,
  watchIntervals,
  windowHeap,
} from "./leftOpenProbe";

test.use({ trace: "off", video: "off", screenshot: "off" });

const OUT = resolve(__dirname, "..", "..", "test-results", "left-open");
const BLOCKS = Number(process.env.LEFT_OPEN_BLOCKS ?? 15);
const ROUNDS = Number(process.env.LEFT_OPEN_ROUNDS ?? 20);
const REPEATS = Number(process.env.LEFT_OPEN_REPEATS ?? 30);

type Core = { incarnamind: CoreBridge };
const say = (line: string) => {
  mkdirSync(OUT, { recursive: true });
  appendFileSync(join(OUT, "log.txt"), `${line}\n`);
  console.log(line);
};

let folders: {
  data: string;
  home: string;
  sources: string;
  linked: string;
  bin: string;
  ai: string;
};
test.beforeEach(async () => {
  mkdirSync(OUT, { recursive: true });
  folders = {
    data: await createDataFolder(),
    home: await createDataFolder(),
    sources: await createDataFolder(),
    linked: await createDataFolder(),
    bin: await createDataFolder(),
    ai: await createDataFolder(),
  };
});
test.afterEach(async () => {
  for (const folder of Object.values(folders)) await removeDataFolder(folder);
});

const words = (at: number) =>
  `Paragraph ${at}: the harbour survey counted ${100 + at} moorings on the north quay, and the tide tables agree with the record of ${2000 + (at % 26)}.`;

interface Day {
  app: ElectronApplication;
  window: Page;
  notes: string[];
  documents: Record<"pdf" | "report" | "workbook" | "deck", string>;
  round: number;
}

async function start(): Promise<Day> {
  const files: Record<string, Uint8Array> = {
    "Operations report 2025.pdf": OPERATIONS,
    "Rider survey 2025.pdf": SURVEY,
    "Station costs.xlsx": STATION_COSTS,
    "Bike share budget.xlsx": workbook(),
    "Bike share first year.pptx": deck(),
    "Harbour handbook.pdf": buildPdf(
      Array.from({ length: 30 }, (_, page) => ({
        lines: Array.from({ length: 12 }, (_, line) => words(page * 12 + line).slice(0, 90)),
      })),
    ),
  };
  for (const [name, bytes] of Object.entries(files))
    writeFileSync(join(folders.sources, name), bytes);
  const team = join(folders.linked, "Team files");
  mkdirSync(team, { recursive: true });
  for (let at = 0; at < 20; at++)
    writeFileSync(join(team, `Team note ${at}.md`), `# Team note ${at}\n\n${words(at)}\n`);
  await writeOwnAiScenario(folders.ai, { mode: "plain-reply" });
  const { app, window } = await launchApp(folders.data, {
    home: folders.home,
    ownAi: await installOwnAiDriverShim(folders.bin),
    extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: folders.ai },
    transcriber: { theirLines: ["The ramp works start on the third of March."] },
  });
  app.context().setDefaultTimeout(30_000);
  await app.evaluate(() => {
    const kept = globalThis as { leftOpenWarnings?: string[] };
    kept.leftOpenWarnings = [];
    process.on("warning", (warning) =>
      kept.leftOpenWarnings?.push(`${warning.name}: ${warning.message}`.slice(0, 300)),
    );
  });
  await watchIntervals(window);
  await dismissChatSetup(window);
  await setWindowSize(app, window, 1440, 900);
  await connectOwnAiStandIn(window);
  await addDocuments(
    window,
    Object.keys(files).map((name) => join(folders.sources, name)),
  );
  await linkFolderFromSidebar(app, window, team);
  await expect
    .poll(
      () =>
        window.evaluate(
          async () =>
            (await (globalThis as unknown as Core).incarnamind.listDocuments()).filter(
              (each) => each.status === "ready",
            ).length,
        ),
      { timeout: 120_000 },
    )
    .toBe(Object.keys(files).length + 20);
  const notes = [
    await writeNote(window, "Short note", [{ text: words(1) }, { text: words(2) }]),
    await writeNote(window, "Harbour plan", [
      { heading: "Harbour plan", level: 1 },
      ...Array.from({ length: 40 }, (_, at) => ({ text: words(at) })),
    ]),
    await writeNote(window, "Long study", [
      { heading: "Long study", level: 1 },
      ...Array.from({ length: 200 }, (_, at) => ({ text: words(at) })),
    ]),
  ];
  const documents = await window.evaluate(async () => {
    const all = await (globalThis as unknown as Core).incarnamind.listDocuments();
    const id = (name: string) => all.find((each) => each.name === name)?.id ?? "";
    return {
      pdf: id("Harbour handbook"),
      report: id("Rider survey 2025"),
      workbook: id("Bike share budget"),
      deck: id("Bike share first year"),
    };
  });
  await installKeyLatency(window);
  return { app, window, notes, documents, round: 0 };
}

const settle = (window: Page) => window.waitForTimeout(150);

async function closeFront({ window }: Day) {
  await window.keyboard.press("ControlOrMeta+w");
  await settle(window);
}

async function openNote(day: Day, id: string) {
  await openFromAllByKey(day.window, `mind:${id}`);
  await expect(frontMind(day.window)).toHaveAttribute("data-mind-id", id);
  await expect(frontMind(day.window).getByTestId("mind-editor")).toBeVisible();
}

async function openDocument(day: Day, id: string, shown: string) {
  await openFromAllByKey(day.window, `document:${id}`);
  await expect(day.window.locator(shown).first()).toBeVisible({ timeout: 20_000 });
  await settle(day.window);
}

const VIEWER = {
  pdf: '[data-testid="file-check"]',
  workbook: '[data-testid="file-check"]',
  deck: '[data-testid="viewer-slide"]',
};

const programs = () => {
  const path = join(folders.ai, "programs.jsonl");
  return existsSync(path) ? readFileSync(path, "utf8").split("\n").filter(Boolean).length : 0;
};

const STEPS: Record<string, (day: Day) => Promise<void>> = {
  async "open and close a Note"(day) {
    await openNote(day, day.notes[day.round % 3] ?? "");
    await closeFront(day);
  },
  async "open and close a PDF"(day) {
    await openDocument(day, day.documents.pdf, VIEWER.pdf);
    await day.window.mouse.move(720, 500);
    await day.window.mouse.wheel(0, 2500);
    await settle(day.window);
    await closeFront(day);
  },
  async "open and close a workbook"(day) {
    await openDocument(day, day.documents.workbook, VIEWER.workbook);
    await closeFront(day);
  },
  async "open and close a deck"(day) {
    await openDocument(day, day.documents.deck, VIEWER.deck);
    await closeFront(day);
  },
  async "type in a Note"(day) {
    await openNote(day, day.notes[1] ?? "");
    const { window } = day;
    await pointAndClick(window, frontMind(window).locator(".ProseMirror p").first());
    await window.keyboard.press("End");
    await window.keyboard.type(" The survey went on.", { delay: 15 });
    for (let at = 0; at < 20; at++) await window.keyboard.press("Backspace");
    await closeFront(day);
  },
  async "ask in a Note"(day) {
    await writeOwnAiScenario(folders.ai, { mode: "plain-reply" });
    await openNote(day, day.notes[0] ?? "");
    await askNoteOwnAi(day.window, "What does the survey say?", { forceConversation: true });
    await closeFront(day);
  },
  async "ask and stop"(day) {
    await writeOwnAiScenario(folders.ai, { mode: "plain-reply", gated: true, key: "stopped" });
    await openNote(day, day.notes[0] ?? "");
    const box = noteAskBox(day.window);
    await pointAndClick(day.window, box.getByTestId("note-ask-input"));
    await day.window.keyboard.type("Say more about the tide.");
    await day.window.keyboard.press("Enter");
    const stop = day.window.getByTestId("note-ask-stop").first();
    await expect(stop).toBeVisible({ timeout: 20_000 });
    await day.window.waitForTimeout(600);
    await pointAndClick(day.window, stop);
    await expect(stop).toHaveCount(0, { timeout: 20_000 });
    await writeOwnAiScenario(folders.ai, { mode: "plain-reply" });
    await closeFront(day);
  },
  async "check a file and close its card"(day) {
    const { window } = day;
    await openDocument(day, day.documents.report, VIEWER.pdf);
    const button = window.getByTestId("file-check").getByTestId("note-check");
    const card = window.getByTestId("file-check-card");
    const before = programs();
    const state = await button.getAttribute("data-state");
    await pointAndClick(window, button);
    if (state !== "check") {
      await expect(card).toBeVisible();
      await pointAndClick(window, card.getByTestId("file-check-again"));
      await expect
        .poll(programs, { timeout: 10_000 })
        .toBeGreaterThan(before)
        .catch(() => undefined);
    }
    await expect(button).not.toHaveAttribute("data-state", /check|running|checking/, {
      timeout: 40_000,
    });
    await settle(window);
    if (await card.isVisible()) await window.keyboard.press("Escape");
    await expect(card).toBeHidden();
    await closeFront(day);
  },
  async search(day) {
    const { window } = day;
    await window.keyboard.press("ControlOrMeta+k");
    await expect(window.getByTestId("palette-search")).toBeFocused();
    await window.keyboard.type("moorings", { delay: 15 });
    await expect(window.getByTestId("palette-item").locator("b").first()).toBeVisible();
    await window.keyboard.press("Escape");
    await expect(window.getByTestId("palette")).toBeHidden();
  },
  async "a file in a Linked folder changed from outside"(day) {
    const at = day.round % 20;
    const name = `Team note ${at}`;
    const hashOf = () =>
      day.window.evaluate(async (wanted) => {
        const found = (await (globalThis as unknown as Core).incarnamind.listDocuments()).find(
          (each) => each.name === wanted,
        );
        return found?.status === "ready" ? found.contentHash : null;
      }, name);
    const before = await hashOf();
    writeFileSync(
      join(folders.linked, "Team files", `${name}.md`),
      `# ${name}\n\n${words(at)}\n\nRevised in round ${day.round}, ${Date.now()}.\n`,
    );
    await expect
      .poll(
        async () => {
          const now = await hashOf();
          return now !== null && now !== before;
        },
        { timeout: 40_000 },
      )
      .toBe(true);
  },
  async "a short meeting"(day) {
    await recordMeeting(day.window);
    await firstTranscriptLine(day.window);
    await stopMeeting(day.window);
    await expect
      .poll(
        () =>
          day.window.evaluate(async () =>
            (await (globalThis as unknown as Core).incarnamind.listMeetings()).every(
              (each) => each.status === "stopped" && each.transcript?.state === "saved",
            ),
          ),
        { timeout: 40_000 },
      )
      .toBe(true);
    await closeFront(day);
  },
  async "a second window"(day) {
    const created = day.app.waitForEvent("window");
    await runCommand(day.window, "window.new", "New Window");
    const second = await created;
    await expect(second.getByTestId("sidebar")).toBeVisible({ timeout: 20_000 });
    await openFromAllByKey(second, `mind:${day.notes[1]}`);
    await expect(frontMind(second)).toBeVisible();
    const id = new URL(second.url()).searchParams.get("window");
    const closed = second.waitForEvent("close");
    await day.app.evaluate(({ BrowserWindow }, wanted) => {
      BrowserWindow.getAllWindows()
        .find((each) => each.webContents.getURL().includes(`window=${wanted}`))
        ?.close();
    }, id);
    await closed;
  },
};

const taken = new Map<string, { ms: number; times: number }>();
let failed = 0;
async function run(day: Day, name: string) {
  day.round++;
  const from = performance.now();
  try {
    await STEPS[name]?.(day);
    const each = taken.get(name) ?? { ms: 0, times: 0 };
    taken.set(name, { ms: each.ms + performance.now() - from, times: each.times + 1 });
  } catch (error) {
    failed++;
    say(`FAILED ${name}, round ${day.round}: ${String(error).slice(0, 600)}`);
    await day.window.screenshot({ path: join(OUT, `failed-${failed}.png`) }).catch(() => undefined);
    if (failed > 12) throw error;
    await day.window.keyboard.press("Escape");
  }
}

async function median(times: () => Promise<number>, repeat = 5) {
  const taken: number[] = [];
  for (let at = 0; at < repeat; at++) taken.push(await times());
  return taken.sort((a, b) => a - b)[Math.floor(repeat / 2)] ?? 0;
}

async function timings(day: Day): Promise<Counts> {
  const { window, notes } = day;
  const [short = "", , long = ""] = notes;
  await openNote(day, short);
  const openMs = await median(async () => {
    const ms = await msToOpen(window, long, ".ProseMirror p", 200);
    await msToOpen(window, short, ".ProseMirror p", 2);
    return ms;
  });
  await pointAndClick(window, frontMind(window).locator(".ProseMirror p").first());
  await window.keyboard.press("End");
  await takeKeyLatency(window);
  await window.keyboard.type("The survey counted boats at noon today. ", { delay: 40 });
  const keys = await takeKeyLatency(window, { keys: 40 });
  for (let at = 0; at < 40; at++) await window.keyboard.press("Backspace");
  await takeKeyLatency(window);
  await closeFront(day);
  const searchMs = await median(async () => {
    await window.keyboard.press("ControlOrMeta+k");
    await expect(window.getByTestId("palette-search")).toBeFocused();
    const shown = window.evaluate(
      () =>
        new Promise<number>((done) => {
          document.addEventListener(
            "input",
            () => {
              const from = performance.now();
              const look = () =>
                document.querySelector('[data-testid="palette-item"] b')
                  ? done(performance.now() - from)
                  : requestAnimationFrame(look);
              look();
            },
            { once: true, capture: true },
          );
        }),
    );
    await window.waitForTimeout(100);
    await window.keyboard.insertText("moorings");
    const ms = await shown;
    await window.keyboard.press("Escape");
    await expect(window.getByTestId("palette")).toBeHidden();
    return Math.round(ms);
  });
  return { openMs, keyMedianMs: keys.median, keyP95Ms: keys.p95, searchMs };
}

const flat = (reading: Reading): Counts => {
  const out: Counts = {};
  const put = (name: string, counts: Counts) => {
    for (const [key, value] of Object.entries(counts)) out[`${name}: ${key}`] = value;
  };
  put("main", reading.main);
  put("main live", reading.mainKinds);
  put("main listeners", reading.mainListeners);
  put("handles", reading.handles);
  put("children", reading.children);
  for (const [name, counts] of Object.entries(reading.windows)) put(`window ${name}`, counts);
  put("process MB", reading.processMb);
  for (const [name, { files, bytes }] of Object.entries(reading.data)) {
    out[`data ${name}: files`] = files;
    out[`data ${name}: KB`] = Math.round(bytes / 1024);
  }
  for (const [name, { files, bytes }] of Object.entries(reading.home)) {
    out[`home ${name}: files`] = files;
    out[`home ${name}: KB`] = Math.round(bytes / 1024);
  }
  out.threads = reading.threads;
  out["temporary folder entries"] = reading.temporary;
  return out;
};

const heaps = async (day: Day) => ({
  main: await mainHeap(day.app, OUT),
  window: await windowHeap(day.app, day.window, OUT),
});
type Heaps = { main: Heap; window: Heap };

function tellGrown(title: string, before: Heaps, after: Heaps, least: number) {
  for (const where of ["main", "window"] as const) {
    const [was, now] = [before[where], after[where]];
    say(
      `HEAP ${title} | ${where}: ${Math.round(was.totalBytes / 1024)} KB -> ${Math.round(now.totalBytes / 1024)} KB`,
    );
    const rows = grown(was, now, least);
    for (const row of rows) say(`  +${row.more}  ${Math.round(row.bytes / 1024)} KB  ${row.name}`);
    for (const row of rows
      .filter((each) => /^(object|closure|native):/.test(each.name))
      .slice(0, 6))
      for (const path of now.paths(row.name, was.maxId, 1)) say(`  kept ${row.name} < ${path}`);
  }
}

const warnings = (app: ElectronApplication) =>
  app.evaluate(() => (globalThis as { leftOpenWarnings?: string[] }).leftOpenWarnings ?? []);

test("the working day, briefly", async () => {
  test.setTimeout(20 * 60_000);
  const day = await start();
  try {
    for (const name of Object.keys(STEPS)) await run(day, name);
    say(`TIMES ${JSON.stringify(await timings(day))}`);
    say(`ROWS ${JSON.stringify(tables(folders.data))}`);
  } finally {
    await day.app.close();
  }
  expect(failed).toBe(0);
});

test("the working day, repeated", async () => {
  test.setTimeout(330 * 60_000);
  const day = await start();
  const readings: Counts[] = [];
  let early: Heaps | undefined;
  const occasional = new Set(["a short meeting", "a second window"]);
  try {
    for (let block = 0; block < BLOCKS; block++) {
      const began = Date.now();
      for (let round = 0; round < ROUNDS; round++) {
        for (const name of Object.keys(STEPS))
          if (!occasional.has(name) || round % 5 === 0) await run(day, name);
        await day.window.waitForTimeout(1_000);
      }
      const minutes = Math.round((Date.now() - began) / 6_000) / 10;
      const times = await timings(day);
      await day.window.waitForTimeout(5_000);
      const reading = {
        ...flat(await read(day.app, day.window, { data: folders.data, home: folders.home })),
        ...Object.fromEntries(Object.entries(times).map(([key, value]) => [`time: ${key}`, value])),
        ...Object.fromEntries(
          [...taken].map(([key, { ms, times: count }]) => [
            `step ms: ${key}`,
            Math.round(ms / count),
          ]),
        ),
        ...Object.fromEntries(
          Object.entries(tables(folders.data)).map(([key, value]) => [`rows: ${key}`, value]),
        ),
      };
      readings.push(reading);
      taken.clear();
      writeFileSync(join(OUT, "day.json"), JSON.stringify(readings, null, 1));
      say(
        `BLOCK ${block + 1} (${minutes} min) main ${reading["main: heap"]}/${reading["main: rss"]} MB, window ${reading["window main: heapMb"]} MB, nodes ${reading["window main: nodes"]}, listeners ${reading["window main: listeners"]}, handles ${reading["handles: all"]}, children ${reading["children: all"]}, times ${JSON.stringify(times)}`,
      );
      if (block === Math.min(3, BLOCKS - 2)) early = await heaps(day);
    }
    say(
      `CONFIG ${readdirSync(join(folders.home, ".config"), { recursive: true }).slice(-20).join(" | ")}`,
    );
    if (early) tellGrown("the day", early, await heaps(day), ROUNDS);
    say(`WARNINGS ${JSON.stringify(await warnings(day.app))}`);
  } finally {
    const names = [...new Set(readings.flatMap((each) => Object.keys(each)))].sort();
    const middle = Math.floor(readings.length / 2);
    for (const name of names) {
      const values = readings.map((each) => each[name] ?? 0);
      const last = values.at(-1) ?? 0;
      if (last !== values[0] || last !== values[middle]) say(`SERIES ${name}: ${values.join(" ")}`);
    }
    await day.app.close();
  }
  expect(failed).toBe(0);
});

for (const [part, names] of Object.entries({
  A: Object.keys(STEPS).slice(0, 5),
  B: Object.keys(STEPS).slice(5, 9),
  C: Object.keys(STEPS).slice(9),
}))
  test(`each step alone, part ${part}`, async () => {
    test.setTimeout(330 * 60_000);
    const day = await start();
    try {
      for (const name of names) {
        const began = Date.now();
        for (let at = 0; at < 6; at++) await run(day, name);
        await day.window.waitForTimeout(3_000);
        const first = await heaps(day);
        const before = flat(
          await read(day.app, day.window, { data: folders.data, home: folders.home }),
        );
        const repeats = name === "a short meeting" ? Math.ceil(REPEATS / 3) : REPEATS;
        for (let at = 0; at < repeats; at++) await run(day, name);
        await day.window.waitForTimeout(3_000);
        const after = flat(
          await read(day.app, day.window, { data: folders.data, home: folders.home }),
        );
        say(`STEP ${name} x ${repeats} (${Math.round((Date.now() - began) / 1000)} s)`);
        for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
          const change = (after[key] ?? 0) - (before[key] ?? 0);
          if (change !== 0) say(`  ${key}: ${before[key] ?? 0} -> ${after[key] ?? 0}`);
        }
        tellGrown(name, first, await heaps(day), Math.ceil(repeats * 0.9));
      }
      say(`WARNINGS ${JSON.stringify(await warnings(day.app))}`);
    } finally {
      await day.app.close();
    }
    expect(failed).toBe(0);
  });

test("what stays after a quiet spell", async () => {
  test.setTimeout(330 * 60_000);
  const day = await start();
  await openTimerBook(day.app);
  try {
    for (const name of [
      "ask in a Note",
      "ask and stop",
      "check a file and close its card",
      "a short meeting",
    ]) {
      for (let at = 0; at < 3; at++) await run(day, name);
      await day.window.waitForTimeout(150_000);
      const first = await heaps(day);
      const before = flat(
        await read(day.app, day.window, { data: folders.data, home: folders.home }),
      );
      const booked = await timerBook(day.app);
      for (let at = 0; at < 20; at++) await run(day, name);
      say(`AT ONCE ${name}`);
      for (const [place, count] of Object.entries(await timerBook(day.app)))
        if (count - (booked[place] ?? 0) > 2)
          say(`  timers +${count - (booked[place] ?? 0)} ${place}`);
      await day.window.waitForTimeout(150_000);
      const after = flat(
        await read(day.app, day.window, { data: folders.data, home: folders.home }),
      );
      say(`QUIET ${name} x 20`);
      for (const key of new Set([...Object.keys(before), ...Object.keys(after)]))
        if ((after[key] ?? 0) !== (before[key] ?? 0))
          say(`  ${key}: ${before[key] ?? 0} -> ${after[key] ?? 0}`);
      for (const [place, count] of Object.entries(await timerBook(day.app)))
        if (count !== (booked[place] ?? 0))
          say(`  timers ${booked[place] ?? 0} -> ${count} ${place}`);
      tellGrown(name, first, await heaps(day), 18);
    }
  } finally {
    await day.app.close();
  }
  expect(failed).toBe(0);
});

for (const [name, times] of [
  ["ask in a Note", 200],
  ["ask and stop", 120],
  ["check a file and close its card", 120],
  ["a file in a Linked folder changed from outside", 200],
  ["a short meeting", 60],
  ["a second window", 100],
] as const)
  test(`does it slow down: ${name}`, async () => {
    test.setTimeout(120 * 60_000);
    const day = await start();
    try {
      const parts: number[] = [];
      for (let part = 0; part < 10; part++) {
        const from = performance.now();
        for (let at = 0; at < times / 10; at++) await run(day, name);
        parts.push(Math.round((performance.now() - from) / (times / 10)));
      }
      say(`SLOWER ${name} x ${times}: ${parts.join(" ")} ms each`);
    } finally {
      await day.app.close();
    }
    expect(failed).toBe(0);
  });

const DAY = Object.keys(STEPS).filter((name) => !/meeting|second window/.test(name));
for (const [arm, names] of Object.entries({
  "the whole day": Object.keys(STEPS),
  "no questions": Object.keys(STEPS).filter((name) => !name.startsWith("ask")),
  "no meetings": DAY,
  "only questions": ["ask in a Note", "ask and stop", "open and close a PDF"],
  "only files": ["open and close a PDF", "open and close a workbook", "open and close a deck"],
}))
  for (const [length, blocks, rounds] of [
    ["briefly", 2, 2],
    ["whole", 12, 20],
  ] as const)
    test(`what the window holds, ${length}: ${arm}`, async () => {
      test.setTimeout(200 * 60_000);
      const day = await start();
      const held: Counts[] = [];
      const steps: Counts[] = [];
      const hold = async () =>
        held.push({
          ...(await memoryMap(day.app)),
          ...(await allocators(day.app, day.window, "detailed")),
        });
      try {
        await hold();
        for (let block = 0; block < blocks; block++) {
          for (let round = 0; round < rounds; round++)
            for (const name of names)
              if (!/meeting|second window/.test(name) || round % 5 === 0) await run(day, name);
          await day.window.waitForTimeout(3_000);
          await read(day.app, day.window, { data: folders.data, home: folders.home });
          await hold();
          steps.push(
            Object.fromEntries(
              [...taken].map(([name, { ms, times }]) => [name, Math.round(ms / times)]),
            ),
          );
          taken.clear();
          say(`HOLDS ${block + 1}: ${held.at(-1)?.["= private"]} MB`);
        }
        await runShort(day.app, day.window);
        await hold();
      } finally {
        const series = (title: string, of: Counts[], least: number) => {
          for (const name of [...new Set(of.flatMap((each) => Object.keys(each)))].sort()) {
            const values = of.map((each) => each[name] ?? 0);
            if (Math.max(...values) - Math.min(...values) >= least)
              say(`${title} ${name}: ${values.join(" ")}`);
          }
        };
        series("HELD", held, 1);
        series("STEP", steps, 0);
        await day.app.close();
      }
      expect(failed).toBe(0);
    });

for (const ask of ["none", "light", "detailed"] as const)
  test(`can the window tell what it holds: ${ask}`, async () => {
    const day = await start();
    say(`MAP ${JSON.stringify(await memoryMap(day.app))}`);
    if (ask !== "none") say(`ASKED ${JSON.stringify(await allocators(day.app, day.window, ask))}`);
    await day.app.close();
  });

for (const [length, rounds] of [
  ["briefly", 5],
  ["whole", 240],
] as const)
  test(`what makes the steps slower, ${length}`, async () => {
    test.setTimeout(200 * 60_000);
    let day = await start();
    const QUICK = [
      "open and close a Note",
      "open and close a PDF",
      "open and close a workbook",
      "type in a Note",
      "search",
    ];
    const measure = async (title: string) => {
      for (let round = 0; round < 3; round++) for (const name of QUICK) await run(day, name);
      taken.clear();
      for (let round = 0; round < 15; round++) for (const name of QUICK) await run(day, name);
      const ms = Object.fromEntries(
        [...taken].map(([name, each]) => [name, Math.round(each.ms / each.times)]),
      );
      taken.clear();
      say(`SPEED ${title}: ${JSON.stringify(ms)}`);
    };
    try {
      await measure("at first");
      const names = Object.keys(STEPS).filter((name) => !name.startsWith("ask"));
      for (let round = 0; round < rounds; round++)
        for (const name of names)
          if (!/meeting|second window/.test(name) || round % 5 === 0) await run(day, name);
      await measure("after the day");
      await day.window.reload();
      await expect(day.window.getByTestId("sidebar")).toBeVisible({ timeout: 20_000 });
      await measure("the window loaded again");
      await day.app.close();
      const { app, window } = await launchApp(folders.data, {
        home: folders.home,
        ownAi: await installOwnAiDriverShim(folders.bin),
        extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: folders.ai },
        transcriber: { theirLines: ["The ramp works start on the third of March."] },
      });
      app.context().setDefaultTimeout(30_000);
      await setWindowSize(app, window, 1440, 900);
      day = { ...day, app, window };
      await measure("the app started again");
      const meetings = await window.evaluate(async () => {
        const core = (globalThis as unknown as Core).incarnamind;
        const all = await core.listMeetings();
        return all.length;
      });
      say(`MEETINGS ${meetings}`);
    } finally {
      await day.app.close();
    }
    expect(failed).toBe(0);
  });
