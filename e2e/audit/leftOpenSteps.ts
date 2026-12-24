import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { type ElectronApplication, expect, type Page } from "@playwright/test";
import type { CoreBridge } from "../../src/core/api";
import { deck, OPERATIONS, STATION_COSTS, SURVEY, workbook } from "../../tests/helpers/bikeShare";
import { buildPdf } from "../../tests/helpers/pdf";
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
import { writeScaleFolder } from "../stress/libraryFixtures";
import { type Counts, type Reading, watchIntervals } from "./leftOpenProbe";

export const OUT = resolve(__dirname, "..", "..", "test-results", "left-open");

export type Core = { incarnamind: CoreBridge };
export const say = (line: string) => {
  mkdirSync(OUT, { recursive: true });
  appendFileSync(join(OUT, "log.txt"), `${line}\n`);
  console.log(line);
};

export interface Folders {
  data: string;
  home: string;
  sources: string;
  linked: string;
  bin: string;
  ai: string;
}
export let folders: Folders;
export async function makeFolders() {
  mkdirSync(OUT, { recursive: true });
  folders = {
    data: await createDataFolder(),
    home: await createDataFolder(),
    sources: await createDataFolder(),
    linked: await createDataFolder(),
    bin: await createDataFolder(),
    ai: await createDataFolder(),
  };
}

export const words = (at: number) =>
  `Paragraph ${at}: the harbour survey counted ${100 + at} moorings on the north quay, and the tide tables agree with the record of ${2000 + (at % 26)}.`;

export interface Day {
  app: ElectronApplication;
  window: Page;
  notes: string[];
  documents: Record<"pdf" | "report" | "workbook" | "deck", string>;
  round: number;
  documentCount: number;
}

export async function start({ documents: scale = 0, longWords = 200 } = {}): Promise<Day> {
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
  const library = join(folders.linked, "Team library");
  if (scale > 0) writeScaleFolder(library, scale);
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
  if (scale > 0) await linkFolderFromSidebar(app, window, library);
  const documentCount = Object.keys(files).length + 20 + scale;
  const linkedAt = performance.now();
  await expect
    .poll(
      () =>
        window.evaluate(
          async () =>
            (await (globalThis as unknown as Core).incarnamind.listDocuments()).filter(
              (each) => each.status === "ready" || each.status === "failed",
            ).length,
        ),
      { timeout: 90 * 60_000, intervals: [1_000, 5_000] },
    )
    .toBeGreaterThanOrEqual(documentCount - (scale > 0 ? 5 : 0));
  say(
    `LIBRARY ${documentCount} Documents read in ${Math.round((performance.now() - linkedAt) / 1000)} s`,
  );
  const notes = [
    await writeNote(window, "Short note", [{ text: words(1) }, { text: words(2) }]),
    await writeNote(window, "Harbour plan", [
      { heading: "Harbour plan", level: 1 },
      ...Array.from({ length: 40 }, (_, at) => ({ text: words(at) })),
    ]),
    await writeNote(window, "Long study", [
      { heading: "Long study", level: 1 },
      ...Array.from({ length: longWords }, (_, at) =>
        at % 12 === 0
          ? { heading: `Part ${at / 12 + 1}`, level: 2 }
          : {
              text:
                scale > 0 ? [0, 1, 2, 3].map((part) => words(at * 4 + part)).join(" ") : words(at),
            },
      ),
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
  return { app, window, notes, documents, round: 0, documentCount };
}

export const settle = (window: Page) => window.waitForTimeout(150);

export async function closeFront({ window }: Day) {
  await window.keyboard.press("ControlOrMeta+w");
  await settle(window);
}

const names = new Map<string, string>();
/** Found by its name, as in a Library too long to look through. */
async function openByName(window: Page, kind: "mind" | "document", id: string) {
  const name =
    names.get(id) ??
    (await window.evaluate(async (wanted) => {
      const core = (globalThis as unknown as Core).incarnamind;
      return (
        (await core.listMinds()).find((each) => each.id === wanted)?.title ??
        (await core.listDocuments()).find((each) => each.id === wanted)?.name ??
        ""
      );
    }, id));
  names.set(id, name);
  await window.keyboard.press("ControlOrMeta+k");
  await expect(window.getByTestId("palette-search")).toBeFocused();
  await window.keyboard.insertText(name);
  const item = window
    .locator(`[data-testid="palette-item"][data-kind="${kind}"][data-key*="${id}"]`)
    .first();
  await item.click({ timeout: 20_000 });
  await expect(window.getByTestId("palette")).toBeHidden();
}

export async function openNote(day: Day, id: string) {
  await openByName(day.window, "mind", id);
  await expect(frontMind(day.window)).toHaveAttribute("data-mind-id", id);
  await expect(frontMind(day.window).getByTestId("mind-editor")).toBeVisible();
}

export async function openDocument(day: Day, id: string, shown: string) {
  await openByName(day.window, "document", id);
  await expect(day.window.locator(shown).first()).toBeVisible({ timeout: 20_000 });
  await settle(day.window);
}

export const VIEWER = {
  pdf: '[data-testid="file-check"]',
  workbook: '[data-testid="file-check"]',
  deck: '[data-testid="viewer-slide"]',
};

export const programs = () => {
  const path = join(folders.ai, "programs.jsonl");
  return existsSync(path) ? readFileSync(path, "utf8").split("\n").filter(Boolean).length : 0;
};

export const STEPS: Record<string, (day: Day) => Promise<void>> = {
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
    await openByName(second, "mind", day.notes[1] ?? "");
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

export const taken = new Map<string, { ms: number; times: number }>();
export let failed = 0;
export async function run(day: Day, name: string) {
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

export async function timings(day: Day): Promise<Counts> {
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

export const flat = (reading: Reading): Counts => {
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
