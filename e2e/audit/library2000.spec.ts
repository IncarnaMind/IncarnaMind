/**
 * #231: the Library at 2,000 Documents and about 300 Notes, measured as a User meets it. For each
 * input, the time from the input to the next paint, and for an action the core answers, to the
 * frame its result shows in; every frame of the window over 50 ms, with the scripts that ran in it.
 * Written to test-results/library2000/ and the log. Run it by name on the specs workflow.
 */
import { mkdir, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../../src/core/api";
import { buildPdf } from "../../tests/helpers/pdf";
import { allPage, documentsInAll, openAll, showAllAs } from "../all";
import {
  coreOf,
  createDataFolder,
  dismissChatSetup,
  launchApp,
  mindWrittenBefore,
  removeDataFolder,
  setWindowSize,
} from "../app";
import { writeFixtures } from "./fixtures";

const NOTES = 300;
const ARRIVING = 200;
const SINGLE = 12;
const FIFTY = 50;
const FIFTY_TIMES = 4;
const OUT = join(__dirname, "..", "..", "test-results", "library2000");

interface Input {
  type: string;
  at: number;
  phase: string;
  paint?: number;
}
interface Frame {
  at: number;
  duration: number;
  blocking: number;
  phase: string;
  scripts: { invoker: string; fn: string; src: string; ms: number }[];
}
interface Recorder {
  phase: string;
  mark: number;
  doneAt: number;
  inputs: Input[];
  frames: Frame[];
  ticks: { at: number; phase: string }[];
  ticking: boolean;
}

const rec = (window: Page) =>
  window.evaluate(() => (globalThis as unknown as { lib2000: Recorder }).lib2000);

async function record(window: Page): Promise<void> {
  await window.evaluate(() => {
    const holder = globalThis as unknown as { lib2000?: Recorder };
    if (holder.lib2000) return;
    const state: Recorder = {
      phase: "setup",
      mark: 0,
      doneAt: 0,
      inputs: [],
      frames: [],
      ticks: [],
      ticking: false,
    };
    holder.lib2000 = state;
    for (const type of ["keydown", "pointerdown", "input", "compositionupdate", "compositionend"]) {
      globalThis.addEventListener(
        type,
        (event) => {
          const input: Input = { type, at: event.timeStamp, phase: state.phase };
          state.inputs.push(input);
          requestAnimationFrame(() => {
            const channel = new MessageChannel();
            channel.port1.onmessage = () => {
              input.paint = performance.now() - input.at;
            };
            channel.port2.postMessage(0);
          });
        },
        { capture: true, passive: true },
      );
    }
    type Script = {
      invoker?: string;
      sourceFunctionName?: string;
      sourceURL?: string;
      duration: number;
    };
    type LongFrame = PerformanceEntry & { blockingDuration: number; scripts: Script[] };
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries() as LongFrame[]) {
        if (entry.duration <= 50) continue;
        state.frames.push({
          at: entry.startTime,
          duration: entry.duration,
          blocking: entry.blockingDuration,
          phase: state.phase,
          scripts: entry.scripts.map((script) => ({
            invoker: script.invoker ?? "",
            fn: script.sourceFunctionName ?? "",
            src: (script.sourceURL ?? "").split("/").pop() ?? "",
            ms: Math.round(script.duration),
          })),
        });
      }
    }).observe({ type: "long-animation-frame", buffered: false });
  });
}

/** Starts a phase: what is recorded from now carries its name. */
const phase = (window: Page, name: string, ticking = false) =>
  window.evaluate(
    ({ name, ticking }) => {
      const state = (globalThis as unknown as { lib2000: Recorder }).lib2000;
      state.phase = name;
      state.ticking = ticking;
      if (!ticking) return;
      const tick = () => {
        if (!state.ticking || state.phase !== name) return;
        state.ticks.push({ at: performance.now(), phase: name });
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    },
    { name, ticking },
  );

/** One measured action: its input, then the frame where `shown` first holds. */
interface Timed {
  phase: string;
  paint: number | null;
  result: number;
}
const results: Timed[] = [];

async function timed(
  window: Page,
  name: string,
  act: () => Promise<void>,
  shown: () => Promise<void>,
): Promise<void> {
  await phase(window, name);
  await window.evaluate(() => {
    const state = (globalThis as unknown as { lib2000: Recorder }).lib2000;
    state.mark = performance.now();
    state.doneAt = 0;
  });
  await act();
  await shown();
  const { inputs, mark, doneAt } = await rec(window);
  const first = inputs.find(
    (input) => input.phase === name && input.at >= mark && input.type !== "input",
  );
  if (!first) throw new Error(`No input was seen for ${name}.`);
  const paintOf = async () =>
    (await rec(window)).inputs.find((input) => input.at === first.at && input.type === first.type)
      ?.paint;
  await expect.poll(paintOf, { timeout: 10_000 }).toBeDefined();
  results.push({
    phase: name,
    paint: (await paintOf()) ?? null,
    result: Math.max(0, (doneAt || performance.now()) - first.at),
  });
}

/** Waits, frame by frame, until `selector` matches `count` elements whose text has `text`. */
const until = (window: Page, selector: string, count: number | "some", text = "") =>
  window.waitForFunction(
    ({ selector, count, text }) => {
      const found = [...document.querySelectorAll(selector)].filter((each) =>
        (each.textContent ?? "").includes(text),
      ).length;
      const ok = count === "some" ? found > 0 : found === count;
      if (ok) {
        const state = (globalThis as unknown as { lib2000: Recorder }).lib2000;
        if (!state.doneAt) state.doneAt = performance.now();
      }
      return ok;
    },
    { selector, count, text },
    { polling: "raf", timeout: 60_000 },
  );

const bridge = (window: Page) =>
  window.evaluateHandle(() => (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind);

async function filesUnder(dir: string): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) found.push(...(await filesUnder(path)));
    else found.push(path);
  }
  return found;
}

async function readAll(window: Page, total: number, timeout: number): Promise<void> {
  await expect
    .poll(
      async () =>
        (await bridge(window)).evaluate(async (core) => {
          const documents = await core.listDocuments();
          return documents.filter((each) => ["ready", "failed", "no-text"].includes(each.status))
            .length;
        }),
      { timeout, intervals: [2000] },
    )
    .toBeGreaterThanOrEqual(total);
}

const rowKey = async (row: Locator) => (await row.getAttribute("data-item")) ?? "";
const byKey = (window: Page, key: string) => allPage(window).locator(`[data-item="${key}"]`);
const rowSelector = (key: string) => `[data-testid="all-page"] [data-item="${key}"]`;

async function documentRow(window: Page, index: number): Promise<{ key: string; row: Locator }> {
  const row = documentsInAll(window).nth(index);
  await expect(row).toBeVisible();
  const key = await rowKey(row);
  return { key, row: byKey(window, key) };
}

async function singles(window: Page, label: string, times: number, folders: readonly string[]) {
  for (let turn = 0; turn < times; turn++) {
    const { key, row } = await documentRow(window, turn + 2);
    await timed(
      window,
      `${label}open`,
      () => row.getByTestId("all-open").click(),
      async () => {
        await until(window, '[data-testid="viewer"]', "some");
      },
    );
    await window.keyboard.press("ControlOrMeta+w");
    await expect(allPage(window)).toBeVisible();

    const name = `Renamed ${label}${turn} ${Date.now() % 100000}`;
    await row.locator("[data-row-main]").focus();
    await window.keyboard.press("F2");
    const field = window.getByTestId("all-rename");
    await expect(field).toBeFocused();
    await field.fill(name);
    await timed(
      window,
      `${label}rename`,
      () => window.keyboard.press("Enter"),
      async () => {
        await until(window, `${rowSelector(key)} [data-testid="all-open"]`, 1, name);
      },
    );

    const folder = folders[turn % folders.length] as string;
    await row.hover();
    await row.locator('[data-testid$="-menu"]').first().click();
    await window
      .locator('[role="menu"][data-testid$="-actions"]:visible')
      .getByTestId("document.moveTo")
      .click();
    const picker = window.getByTestId("move-to-picker");
    await expect(picker).toBeVisible();
    await timed(
      window,
      `${label}move`,
      () => picker.getByTestId("move-to-option").filter({ hasText: folder }).first().click(),
      async () => {
        await until(window, `${rowSelector(key)} [data-testid="all-folder"]`, 1, folder);
      },
    );

    await row.locator("[data-row-main]").focus();
    await window.keyboard.press("Space");
    const peek = window.getByTestId("peek");
    await expect(peek).toBeVisible();
    await peek.getByTestId("peek-tags").getByTestId("document-tags-menu").click();
    const input = peek.getByTestId("tag-picker-input");
    await expect(input).toBeFocused();
    const tag = `Seen ${label}${turn}`;
    await input.fill(tag);
    await timed(
      window,
      `${label}tag`,
      () => window.keyboard.press("Enter"),
      async () => {
        await until(window, '[data-testid="peek"] [data-testid="tag-chip"]', "some", tag);
      },
    );
    await window.keyboard.press("Escape");
    await window.keyboard.press("Escape");
    await expect(peek).toHaveCount(0);

    await row.locator("[data-row-main]").focus();
    await timed(
      window,
      `${label}delete`,
      () => window.keyboard.press("ControlOrMeta+Backspace"),
      async () => {
        await until(window, rowSelector(key), 0);
      },
    );
    await timed(
      window,
      `${label}undo`,
      () => window.keyboard.press("ControlOrMeta+z"),
      async () => {
        await until(window, rowSelector(key), 1);
      },
    );
  }
}

async function selectFifty(window: Page, from: number): Promise<string> {
  const bar = window.getByTestId("all-selection");
  if (await bar.isVisible()) await bar.getByTestId("all-selection-clear").click();
  await expect(bar).toHaveCount(0);
  const { row } = await documentRow(window, from);
  await row.locator("[data-row-main]").focus();
  for (let step = 1; step < FIFTY; step++) await window.keyboard.press("Shift+ArrowDown");
  await expect(bar).toContainText(String(FIFTY));
  // The last one chosen has the focus, so it is in view: the one whose change shows.
  return window.evaluate(
    () => document.activeElement?.closest("[data-item]")?.getAttribute("data-item") ?? "",
  );
}

async function fifties(window: Page, folders: readonly string[]) {
  for (let turn = 0; turn < FIFTY_TIMES; turn++) {
    const seen = await selectFifty(window, turn * 3);
    const folder = folders[(turn + 1) % folders.length] as string;
    await window.getByTestId("all-selection-move").click();
    const picker = window.getByTestId("move-to-picker");
    await expect(picker).toBeVisible();
    await timed(
      window,
      "fifty move",
      () => picker.getByTestId("move-to-option").filter({ hasText: folder }).first().click(),
      async () => {
        await until(window, `${rowSelector(seen)} [data-testid="all-folder"]`, 1, folder);
      },
    );
    const gone = await selectFifty(window, turn * 3);
    await timed(
      window,
      "fifty delete",
      () => window.getByTestId("all-selection-delete").click(),
      async () => {
        await until(window, rowSelector(gone), 0);
      },
    );
    await timed(
      window,
      "fifty undo",
      () => window.keyboard.press("ControlOrMeta+z"),
      async () => {
        await until(window, rowSelector(gone), 1);
      },
    );
    await window.keyboard.press("Escape");
    await window.mouse.wheel(0, -100_000);
  }
}

async function searches(window: Page, label: string) {
  const field = window.getByTestId("all-search");
  const open = async () => {
    if (!(await field.isVisible())) await window.getByTestId("all-search-button").click();
    await expect(field).toBeFocused();
  };
  const clear = async (name: string) => {
    await phase(window, name);
    await window.keyboard.press("ControlOrMeta+a");
    await window.keyboard.press("Backspace");
    await expect(field).toHaveValue("");
  };
  for (const word of ["estuary", "tea"]) {
    await open();
    await phase(window, `${label}search key (English)`);
    for (const key of word) await window.keyboard.press(key);
    await clear(`${label}search clear`);
  }
  await open();
  await phase(window, `${label}search key (Chinese)`);
  for (const char of "研究笔记") await window.keyboard.insertText(char);
  await clear(`${label}search clear`);

  await open();
  const session = await window.context().newCDPSession(window);
  try {
    await phase(window, `${label}search pinyin composing`);
    let composing = "";
    for (const letter of "yanjiu") {
      composing += letter;
      await session.send("Input.imeSetComposition", {
        text: composing,
        selectionStart: composing.length,
        selectionEnd: composing.length,
      });
    }
    await phase(window, `${label}search pinyin committed`);
    await session.send("Input.insertText", { text: "研究" });
  } finally {
    await session.detach();
  }
  await expect(field).toHaveValue("研究");
  await clear(`${label}search clear`);
  await window.keyboard.press("Escape");
}

async function scrolls(window: Page, label: string) {
  const list = allPage(window);
  const box = await list.boundingBox();
  if (!box) throw new Error("All isn't showing.");
  await window.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await phase(window, `${label}scroll All`, true);
  for (let turn = 0; turn < 30; turn++) await window.mouse.wheel(0, 1200);
  for (let turn = 0; turn < 30; turn++) await window.mouse.wheel(0, -1200);
  await window.waitForTimeout(300);
  const sidebar = await window.getByTestId("sidebar-panel").boundingBox();
  if (sidebar) {
    await window.mouse.move(sidebar.x + sidebar.width / 2, sidebar.y + sidebar.height / 2);
    await phase(window, `${label}scroll sidebar`, true);
    for (let turn = 0; turn < 20; turn++) await window.mouse.wheel(0, 800);
    for (let turn = 0; turn < 20; turn++) await window.mouse.wheel(0, -800);
    await window.waitForTimeout(300);
  }
  await phase(window, `${label}idle`);
}

async function filters(window: Page, label: string, tag: string, folder: string) {
  for (let turn = 0; turn < 3; turn++) {
    await window.getByTestId("all-filter-button").click();
    const menu = window.getByTestId("all-filter-menu");
    await expect(menu).toBeVisible();
    await phase(window, `${label}filter by Tag`);
    await menu.getByTestId("all-filter-tag").filter({ hasText: tag }).first().click();
    await window.keyboard.press("Escape");
    await window.getByTestId("all-filter-button").click();
    await phase(window, `${label}filter cleared`);
    await menu.getByTestId("all-filter-tag").filter({ hasText: tag }).first().click();
    await window.keyboard.press("Escape");

    const row = window.getByTestId("sidebar-folder").filter({
      has: window.getByTestId("sidebar-folder-open").getByText(folder, { exact: true }),
    });
    await phase(window, `${label}filter by Folder`);
    await row.getByTestId("sidebar-folder-open").click();
    await expect(window.getByTestId("all-folder-line")).toContainText(folder);
    await phase(window, `${label}filter cleared`);
    await window.getByTestId("all-folder-clear").click();
    await expect(window.getByTestId("all-folder-line")).toHaveCount(0);
  }
  for (let turn = 0; turn < 4; turn++) {
    await timed(
      window,
      `${label}open ⌘K`,
      () => window.keyboard.press("ControlOrMeta+k"),
      async () => {
        await until(window, '[data-testid="palette"]', 1);
      },
    );
    await window.keyboard.press("Escape");
    await expect(window.getByTestId("palette")).toHaveCount(0);
  }
}

const percentile = (values: readonly number[], share: number) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted.length === 0
    ? null
    : (sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * share) - 1)] as number);
};
const spread = (values: readonly number[]) => ({
  n: values.length,
  median: percentile(values, 0.5),
  p95: percentile(values, 0.95),
  max: percentile(values, 1),
});

test.beforeEach(() => {
  test.setTimeout(40 * 60_000);
});

/** Fills the Library: 2,000 Documents of mixed kinds and sizes, 300 Notes, six Folders and a Tag. */
async function fillLibrary(window: Page, root: string) {
  const fixtures = writeFixtures(root, 2000);
  const paths = [...(await filesUnder(fixtures.formats)), ...(await filesUnder(fixtures.scale))];
  for (let index = 0; index < NOTES; index++) {
    await mindWrittenBefore(window, `Field note ${index + 1}`, [
      { heading: "Observations" },
      { note: `Visit ${index + 1}: the estuary was calm, and the tide gauge read ${index}.` },
    ]);
  }
  const started = Date.now();
  await (await bridge(window)).evaluate((core, files) => core.addDocuments(files), paths);
  await readAll(window, paths.length - 5, 25 * 60_000);
  const readingMs = Date.now() - started;
  const folders = ["Coastal", "Policy", "Tea", "Models", "Contracts", "Archive"];
  const tagName = "Field season";
  await (await coreOf(window)).evaluate(
    async (core, { folders, tagName }) => {
      const made = [];
      for (const name of folders)
        made.push(await core.createLibraryGroup({ name, description: "" }));
      const tag = await core.createTag({ name: tagName });
      const documents = await core.listDocuments();
      for (const [index, group] of made.entries()) {
        const ids = documents.filter((_, at) => at % folders.length === index).map((d) => d.id);
        await core.moveToFolder({ documentIds: ids.slice(0, 150), folderId: group.id });
      }
      await core.addTagToDocuments(
        documents.filter((_, at) => at % 5 === 0).map((each) => each.id),
        tag.id,
      );
    },
    { folders, tagName },
  );
  return { paths, readingMs, folders, tagName };
}

test("the Library at 2,000 Documents and 300 Notes", async () => {
  const dataDir = await createDataFolder();
  const root = await createDataFolder();
  const { app, window } = await launchApp(dataDir);
  try {
    await setWindowSize(app, window, 1440, 900);
    await dismissChatSetup(window);
    const { paths, readingMs, folders, tagName } = await fillLibrary(window, root);
    await record(window);
    await openAll(window);
    await showAllAs(window, "list");
    await expect(documentsInAll(window).first()).toBeVisible();

    await searches(window, "");
    await scrolls(window, "");
    await filters(window, "", tagName, folders[0] as string);
    await singles(window, "", SINGLE, folders);
    await fifties(window, folders);

    const arriving = join(root, "arriving");
    await mkdir(arriving, { recursive: true });
    const newPaths: string[] = [];
    for (let index = 0; index < ARRIVING; index++) {
      const path = join(arriving, `Arriving ${index + 1}.${index % 10 === 0 ? "pdf" : "md"}`);
      await writeFile(
        path,
        index % 10 === 0
          ? buildPdf([{ lines: [`Arriving ${index + 1}`, "The harbour logged the tides."] }])
          : `# Arriving ${index + 1}\n\nThe harbour logged ${index} tides this week.\n`,
      );
      newPaths.push(path);
    }
    await (await bridge(window)).evaluate((core, files) => {
      void core.addDocuments(files);
    }, newPaths);
    await searches(window, "while reading: ");
    await scrolls(window, "while reading: ");
    await filters(window, "while reading: ", tagName, folders[0] as string);
    await singles(window, "while reading: ", 4, folders);
    const stillReading = await (await bridge(window)).evaluate(
      async (core) =>
        (await core.listDocuments()).filter(
          (each) => !["ready", "failed", "no-text"].includes(each.status),
        ).length,
    );

    const { inputs, frames, ticks } = await rec(window);
    const phases = [
      ...new Set([
        ...inputs.map((each) => each.phase),
        ...results.map((r) => r.phase),
        ...ticks.map((each) => each.phase),
      ]),
    ];
    const byPhase = phases
      .filter((name) => name !== "setup" && name !== "idle")
      .map((name) => {
        const actions = results.filter((each) => each.phase === name);
        const paints = (
          actions.length > 0
            ? actions.map((each) => each.paint)
            : inputs.filter((each) => each.phase === name).map((each) => each.paint)
        ).filter((each): each is number => typeof each === "number");
        const own = ticks.filter((each) => each.phase === name);
        const gaps = own.slice(1).map((tick, at) => tick.at - (own[at] as { at: number }).at);
        return {
          phase: name,
          inputToPaint: spread(paints),
          inputToResult: actions.length > 0 ? spread(actions.map((each) => each.result)) : null,
          frameGaps: gaps.length > 0 ? spread(gaps) : null,
          longFrames: frames.filter((each) => each.phase === name).length,
        };
      });
    const report = {
      os: process.platform,
      documents: paths.length,
      notes: NOTES,
      readingMs,
      stillReadingAtEnd: stillReading,
      phases: byPhase,
      longFrames: frames
        .toSorted((a, b) => b.duration - a.duration)
        .slice(0, 60)
        .map((frame) => ({
          ...frame,
          scripts: frame.scripts.toSorted((a, b) => b.ms - a.ms).slice(0, 6),
        })),
    };
    await mkdir(OUT, { recursive: true });
    await writeFile(join(OUT, `${process.platform}.json`), JSON.stringify(report, null, 2));
    await test.info().attach("library2000.json", {
      body: JSON.stringify(report, null, 2),
      contentType: "application/json",
    });
    console.log(
      `library2000 ${process.platform}: ${paths.length} Documents read in ${readingMs} ms`,
    );
    for (const each of byPhase) {
      const fmt = (s: ReturnType<typeof spread> | null) =>
        s ? `${s.median?.toFixed(0)}/${s.p95?.toFixed(0)}/${s.max?.toFixed(0)} (n=${s.n})` : "-";
      console.log(
        `${each.phase.padEnd(44)} paint ${fmt(each.inputToPaint).padEnd(22)} result ${fmt(each.inputToResult).padEnd(22)} frames ${fmt(each.frameGaps).padEnd(22)} long ${each.longFrames}`,
      );
    }
    for (const frame of report.longFrames.slice(0, 25)) {
      console.log(
        `long ${frame.duration.toFixed(0)} ms (blocking ${frame.blocking.toFixed(0)}) in ${frame.phase}: ${frame.scripts.map((s) => `${s.fn || s.invoker}@${s.src} ${s.ms}`).join(", ")}`,
      );
    }
  } finally {
    await app.close();
    await removeDataFolder(dataDir);
    await removeDataFolder(root);
  }
});

/** From now, a line for every change to the page: the time, the rows drawn, `key`'s row and the undo line. */
const traceFrom = (window: Page, key: string) =>
  window.evaluate((key) => {
    const trace: string[] = [];
    const started = performance.now();
    const holder = globalThis as unknown as {
      trace2000: string[];
      observer2000?: MutationObserver;
    };
    holder.trace2000 = trace;
    let last = "";
    const note = (why: string) => {
      const row = document.querySelector(`[data-item="${key}"]`);
      const state = `rows ${
        document.querySelectorAll('[data-testid="all-row"][data-item^="document:"]').length
      }, row ${row ? (row.querySelector('[data-testid="all-folder"]')?.textContent ?? "shown") : "absent"}, line ${
        document.querySelector('[data-testid="undo-line"]')?.textContent?.slice(0, 48) ?? ""
      }`;
      if (why === "mutation" && state === last) return;
      last = state;
      trace.push(`${(performance.now() - started).toFixed(0)} ms ${why}: ${state}`);
    };
    for (const type of ["keydown", "pointerdown"]) {
      globalThis.addEventListener(
        type,
        (event) => note(`${type} ${(event as KeyboardEvent).key ?? ""}`),
        {
          capture: true,
        },
      );
    }
    holder.observer2000?.disconnect();
    holder.observer2000 = new MutationObserver(() => note("mutation"));
    holder.observer2000.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
    });
  }, key);

test("Move, delete and Undo of fifty, traced", async () => {
  const dataDir = await createDataFolder();
  const root = await createDataFolder();
  const { app, window } = await launchApp(dataDir);
  try {
    await setWindowSize(app, window, 1440, 900);
    await dismissChatSetup(window);
    const { folders } = await fillLibrary(window, root);
    await openAll(window);
    await showAllAs(window, "list");
    await expect(documentsInAll(window).first()).toBeVisible();
    for (let turn = 0; turn < 3; turn++) {
      const seen = await selectFifty(window, turn * 3);
      const folder = folders[(turn + 1) % folders.length] as string;
      await window.getByTestId("all-selection-move").click();
      const picker = window.getByTestId("move-to-picker");
      await picker.getByTestId("move-to-option").filter({ hasText: folder }).first().click();
      await expect(byKey(window, seen).getByTestId("all-folder")).toHaveText(folder);
      const gone = await selectFifty(window, turn * 3);
      await traceFrom(window, gone);
      await window.getByTestId("all-selection-delete").click();
      await expect(byKey(window, gone)).toHaveCount(0);
      await window.keyboard.press("ControlOrMeta+z");
      await expect(byKey(window, gone)).toHaveCount(1, { timeout: 30_000 });
      await window.waitForTimeout(1500);
      const trace = await window.evaluate(
        () => (globalThis as unknown as { trace2000: string[] }).trace2000,
      );
      console.log(
        `fifty ${turn + 1}, ${process.platform}, same row ${gone === seen}:\n${trace.slice(0, 80).join("\n")}`,
      );
      await window.keyboard.press("Escape");
    }
  } finally {
    await app.close();
    await removeDataFolder(dataDir);
    await removeDataFolder(root);
  }
});

test("Undo of deleting fifty, traced", async () => {
  const dataDir = await createDataFolder();
  const root = await createDataFolder();
  const { app, window } = await launchApp(dataDir);
  try {
    await setWindowSize(app, window, 1440, 900);
    await dismissChatSetup(window);
    await fillLibrary(window, root);
    await record(window);
    await openAll(window);
    await showAllAs(window, "list");
    await expect(documentsInAll(window).first()).toBeVisible();
    for (let turn = 0; turn < 3; turn++) {
      const gone = await selectFifty(window, turn * 3);
      await window.getByTestId("all-selection-delete").click();
      await expect(byKey(window, gone)).toHaveCount(0);
      // The last turn waits for the delete to settle, the others press ⌘Z at once, as the run does.
      if (turn === 2) await window.waitForTimeout(1000);
      await window.evaluate((gone) => {
        const page = document.querySelector('[data-testid="all-page"]');
        const trace: string[] = [];
        const started = performance.now();
        (globalThis as unknown as { trace2000: string[] }).trace2000 = trace;
        const scrolled = () =>
          [page, ...(page?.querySelectorAll("*") ?? [])]
            .filter((each): each is Element => each instanceof Element && each.scrollTop > 0)
            .map((each) => `${each.getAttribute("data-testid") ?? each.tagName}:${each.scrollTop}`)
            .join(",");
        const note = (why: string) =>
          trace.push(
            `${(performance.now() - started).toFixed(0)} ms ${why}: rows ${
              document.querySelectorAll('[data-testid="all-row"][data-item^="document:"]').length
            }, gone ${document.querySelector(`[data-item="${gone}"]`) ? "shown" : "absent"}, line ${
              document.querySelector('[data-testid="undo-line"]')?.textContent?.slice(0, 40) ?? ""
            }, scrolled ${scrolled()}`,
          );
        globalThis.addEventListener("keydown", () => note("keydown"), {
          capture: true,
          once: true,
        });
        const holder = globalThis as unknown as { observer2000?: MutationObserver };
        holder.observer2000?.disconnect();
        holder.observer2000 = new MutationObserver(() => note("mutation"));
        holder.observer2000.observe(document.body, {
          childList: true,
          subtree: true,
          characterData: true,
        });
        const frame = () => {
          if (performance.now() - started > 3000) return;
          requestAnimationFrame(frame);
        };
        requestAnimationFrame(frame);
      }, gone);
      await window.keyboard.press("ControlOrMeta+z");
      await expect(byKey(window, gone)).toHaveCount(1, { timeout: 30_000 });
      await window.waitForTimeout(300);
      const trace = await window.evaluate(
        () => (globalThis as unknown as { trace2000: string[] }).trace2000,
      );
      console.log(`fifty undo ${turn + 1}, ${process.platform}:\n${trace.slice(0, 40).join("\n")}`);
      await window.keyboard.press("Escape");
    }
  } finally {
    await app.close();
    await removeDataFolder(dataDir);
    await removeDataFolder(root);
  }
});
