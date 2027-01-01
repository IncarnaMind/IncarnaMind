import { appendFile, copyFile, mkdir, open, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { expect, type Page, test } from "@playwright/test";
import type { Editor } from "@tiptap/core";
import type { CoreBridge } from "../../src/core/api";
import { buildPdf } from "../../tests/helpers/pdf";
import { allItemByKey, fromAllItemMenu, openAll, openFromAllByKey } from "../all";
import {
  acceptPlainTextKeys,
  addDocuments,
  checkNote,
  createDataFolder,
  dismissChatSetup,
  exportFromMenu,
  frontMind,
  mindNode,
  newMind,
  pointAndClick,
  removeDataFolder,
  setGroupBeside,
  setLanguage,
  setWindowSize,
} from "../app";
import { askNoteOwnAi, connectOwnAiStandIn, launchWithOwnAi } from "../ownAiStandIn";
import { setAppearance, startFrameProbe, stopFrameProbe } from "./helpers";
import {
  forceGc,
  heapClasses,
  heapRetainers,
  measureDay,
  minuteIdle,
  openFiles,
  takeDatabase,
  takeHeap,
  trend,
} from "./longDayMeasure";
import { makeNote, writeWalkAiScenario } from "./walkEngine";
import { createWorktreeTempDir, removeWorktreeTempDir } from "./windowHarness";

const MINUTES = Number(process.env.LONG_DAY_MINUTES ?? "300");
const IDLE_MS = Number(process.env.LONG_DAY_IDLE_SECONDS ?? "600") * 1000;
const QUOTE = "The harbour opens at six every morning.";
const OUTPUT = join(process.cwd(), "test-results", "long-day");

type Reading = { noteIds: string[]; documentIds: string[]; tabIds: string[] };
async function reading(window: Page): Promise<Reading> {
  return window.evaluate(async () => {
    const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    const [notes, documents, layout] = await Promise.all([
      core.listMinds(),
      core.listDocuments(),
      core.getLayout("main"),
    ]);
    return {
      noteIds: notes.map(({ id }) => id).sort(),
      documentIds: documents.map(({ id }) => id).sort(),
      tabIds: layout.groups.flatMap(({ tabs }) => tabs.map(({ id }) => id)).sort(),
    };
  });
}

async function restoreTabs(window: Page, kept: readonly string[]) {
  await window.evaluate(async (wanted) => {
    const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    const layout = await core.getLayout("main");
    for (const group of layout.groups)
      for (const tab of group.tabs)
        if (!wanted.includes(tab.id))
          await core.changeLayout("main", { type: "close", tabId: tab.id });
  }, kept);
}

async function timed(work: () => Promise<void>) {
  const start = performance.now();
  await work();
  return Math.round(performance.now() - start);
}

function shiftClock() {
  const realDate = Date;
  (globalThis as unknown as { longDayRealDate: DateConstructor }).longDayRealDate = realDate;
  globalThis.Date = new Proxy(realDate, {
    construct(target, args) {
      return Reflect.construct(target, args.length ? args : [realDate.now() + 86_400_000]);
    },
    apply() {
      return new realDate(realDate.now() + 86_400_000).toString();
    },
    get(target, property, receiver) {
      if (property === "now") return () => realDate.now() + 86_400_000;
      return Reflect.get(target, property, receiver);
    },
  });
  return { now: Date.now(), constructed: Number(new Date()) };
}

function restoreClock() {
  const saved = globalThis as unknown as { longDayRealDate?: DateConstructor };
  if (!saved.longDayRealDate) throw new Error("The real clock was not saved.");
  globalThis.Date = saved.longDayRealDate;
  delete saved.longDayRealDate;
  return Date.now();
}

const median = (values: readonly number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
};

type Round = {
  round: number;
  elapsedMs: number;
  hiddenMs: number;
  idle: Awaited<ReturnType<typeof minuteIdle>>;
  memory: Awaited<ReturnType<typeof measureDay>>;
  frame: Awaited<ReturnType<typeof stopFrameProbe>>;
  noteOpenMs: number;
  pdfOpenMs: number;
  searchMs: number;
  keyMs: number;
};

const fields: Record<string, (row: Round) => number | null> = {
  mainResident: (row) => row.memory.main.rss,
  mainHeap: (row) => row.memory.main.heapUsed,
  windowHeap: (row) => row.memory.heapBytes,
  windowResidentMb: (row) => {
    const windows = row.memory.electron.filter((item) => item.type === "Tab");
    return windows.length ? windows.reduce((sum, item) => sum + item.workingSetKb / 1024, 0) : null;
  },
  helperResidentMb: (row) => {
    const helpers = row.memory.electron.filter(
      (item) => item.type !== "Browser" && item.type !== "Tab",
    );
    return helpers.length ? Math.max(...helpers.map((item) => item.workingSetKb / 1024)) : null;
  },
  windowNodes: (row) => row.memory.dom.nodes,
  windowElements: (row) => row.memory.dom.elements,
  windowListeners: (row) => row.memory.dom.jsEventListeners,
  totalResidentMb: (row) => row.memory.memory.totalMB,
  processes: (row) => row.memory.processes.length,
  openFiles: (row) =>
    row.memory.processes.some((item) => item.count === null)
      ? null
      : row.memory.processes.reduce((sum, item) => sum + (item.count ?? 0), 0),
  dataBytes: (row) => row.memory.dataBytes,
  logBytes: (row) => row.memory.logBytes,
  databaseFileBytes: (row) => row.memory.databaseBytes,
  walBytes: (row) => row.memory.walBytes,
  databaseBytes: (row) => row.memory.databaseBytes + row.memory.walBytes,
  idleCpu: (row) => median(row.idle.samples.map((sample) => sample.totalCpuPercent)),
  keyMs: (row) => row.keyMs,
  searchMs: (row) => row.searchMs,
  noteOpenMs: (row) => row.noteOpenMs,
  pdfOpenMs: (row) => row.pdfOpenMs,
};

function readings(row: Round): Record<string, number | null> {
  return Object.fromEntries(Object.entries(fields).map(([name, read]) => [name, read(row)]));
}

function trends(rows: readonly Round[]) {
  const afterWarmup = rows.slice(2);
  const measuredRows = afterWarmup.map(readings);
  const names = Object.keys(fields);
  return Object.fromEntries(
    names.map((name) => {
      const measured = measuredRows.map((row) => row[name] ?? null);
      return [
        name,
        measured.some((value) => value === null)
          ? { state: "not-measured", values: measured }
          : {
              state: trend(measured.filter((value): value is number => value !== null)),
              values: measured,
            },
      ];
    }),
  );
}

function summary(row: Round): string {
  const mb = (bytes: number) => (bytes / 1024 ** 2).toFixed(1);
  const tabs = row.memory.electron.filter((item) => item.type === "Tab");
  const windowMb = tabs.length
    ? (tabs.reduce((sum, item) => sum + item.workingSetKb, 0) / 1024).toFixed(1)
    : "not measured";
  const heap = row.memory.heapBytes === null ? "not measured" : mb(row.memory.heapBytes);
  const files = row.memory.processes.some((item) => item.count === null)
    ? "not measured"
    : String(row.memory.processes.reduce((sum, item) => sum + (item.count ?? 0), 0));
  return `| ${row.round} | ${(row.elapsedMs / 60_000).toFixed(1)} | ${(row.hiddenMs / 60_000).toFixed(1)} | ${mb(row.memory.main.rss)} | ${windowMb} | ${row.memory.memory.totalMB} | ${heap} | ${row.memory.dom.nodes} | ${row.memory.dom.elements} | ${row.memory.dom.jsEventListeners} | ${row.memory.processes.length} | ${files} | ${mb(row.memory.dataBytes)} | ${mb(row.memory.logBytes)} | ${mb(row.memory.databaseBytes + row.memory.walBytes)} | ${median(row.idle.samples.map((sample) => sample.totalCpuPercent))} | ${row.keyMs} | ${row.searchMs} | ${row.noteOpenMs} | ${row.pdfOpenMs} |`;
}

test("a long day of work and hidden idle", async () => {
  if (!Number.isFinite(MINUTES) || MINUTES <= 0 || !Number.isFinite(IDLE_MS) || IDLE_MS < 0)
    throw new Error("The duration and idle interval must be nonnegative numbers.");
  if (MINUTES >= 40 && IDLE_MS < 600_000)
    throw new Error("A long run needs ten minutes hidden each round.");
  test.setTimeout((MINUTES + 35) * 60_000);
  await mkdir(OUTPUT, { recursive: true });
  const data = await createDataFolder();
  const home = await createWorktreeTempDir("long-day-home");
  const sources = await createWorktreeTempDir("long-day-sources");
  const linked = await createWorktreeTempDir("long-day-linked");
  const output = await createWorktreeTempDir("long-day-output");
  const scenario = await createWorktreeTempDir("long-day-scenario");
  if (process.platform === "win32") {
    const probe = join(sources, "open-file-probe.tmp");
    await writeFile(probe, "probe");
    const held = await open(probe, "r");
    try {
      const measured = await openFiles(process.pid);
      expect(measured.names, JSON.stringify(measured)).toContain("open-file-probe.tmp");
    } finally {
      await held.close();
    }
    expect((await openFiles(process.pid)).names).not.toContain("open-file-probe.tmp");
  }
  const offline = join(scenario, "offline");
  const files = [
    "Harbour guide.pdf",
    "Coastal Flood Risk Review.docx",
    "Regional Revenue.xlsx",
    "Quarterly Research Update.pptx",
    "Harbour transcript.vtt",
    "Harbour notes.md",
  ];
  await writeFile(join(sources, files[0] ?? ""), buildPdf([{ lines: [QUOTE] }]));
  for (const name of files.slice(1, 4))
    await copyFile(join(process.cwd(), "tests", "fixtures", "formats", name), join(sources, name));
  await writeFile(
    join(sources, "Harbour transcript.vtt"),
    `WEBVTT\n\n00:00:01.000 --> 00:00:04.000\n${QUOTE}\n`,
  );
  await writeFile(join(sources, "Harbour notes.md"), `# Harbour\n\n${QUOTE}\n`);
  const linkedFile = join(linked, "Changing.md");
  await writeFile(linkedFile, "# Changing\n\nThe first account.\n");
  const { app, window } = await launchWithOwnAi(data, {
    home,
    switches: ["--js-flags=--expose-gc"],
    extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenario, INCARNAMIND_TEST_OFFLINE_FILE: offline },
  });
  const failures: string[] = [];
  window.on("pageerror", (error) => failures.push(error.message));
  try {
    await setWindowSize(app, window, 1440, 660);
    await dismissChatSetup(window);
    await acceptPlainTextKeys(window);
    await connectOwnAiStandIn(window);
    await setLanguage(window, "en");
    await setAppearance(window, "light");
    await addDocuments(
      window,
      files.map((name) => join(sources, name)),
    );
    const prepared = await window.evaluate(
      async ({ folder, outputDir }) => {
        const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        await core.setOutputLocation(outputDir);
        await core.addLinkedFolder(folder);
        return (await core.listDocuments()).map(({ id, path, name }) => ({ id, path, name }));
      },
      { folder: linked, outputDir: output },
    );
    await expect
      .poll(
        async () =>
          window.evaluate(async () =>
            (
              await (
                globalThis as unknown as { incarnamind: CoreBridge }
              ).incarnamind.listDocuments()
            ).some((doc) => doc.path.endsWith("Changing.md") && doc.status === "ready"),
          ),
        { timeout: 60_000 },
      )
      .toBe(true);
    const documents = await window.evaluate(async () =>
      (
        await (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.listDocuments()
      ).map(({ id, path, name }) => ({ id, path, name })),
    );
    const pdf = prepared.find((document) => document.path.endsWith("Harbour guide.pdf"));
    const linkedDoc = documents.find((document) => document.path.endsWith("Changing.md"));
    if (!pdf || !linkedDoc) throw new Error("The test Documents were not indexed.");
    const id = () => ({ id: crypto.randomUUID() });
    const first = await makeNote(window, "Harbour reference", [
      mindNode("paragraph", id(), [QUOTE]),
    ]);
    const second = await makeNote(window, "Harbour follow-up", [
      mindNode("paragraph", id(), ["The berth is clear."]),
    ]);
    await openFromAllByKey(window, `mind:${first}`);
    const attrs = await window.evaluate(
      async ({ documentId, quote }) => {
        const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        return {
          ...(await core.citeSelection({ documentId, parts: [{ unit: 1, text: quote }] })),
          documentId,
          documentName: "Harbour guide",
        };
      },
      { documentId: pdf.id, quote: QUOTE },
    );
    expect(attrs.check).toBe("found");
    const editor = window.getByTestId("mind-editor").first();
    await editor.evaluate((dom, citation) => {
      const target = (dom as unknown as { editor: Editor }).editor;
      const firstBlock = target.state.doc.firstChild;
      if (!firstBlock) throw new Error("The Note has no paragraph.");
      target.commands.insertContentAt(1 + firstBlock.content.size, {
        type: "citation",
        attrs: citation,
      });
    }, attrs);
    await expect(editor.getByTestId("citation-chip")).toBeVisible();
    await openAll(window);
    await openFromAllByKey(window, `mind:${first}`);
    const before = await reading(window);
    const timedTargetsAlreadyOpen = await window.evaluate(
      async ({ note, document }) => {
        const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        const layout = await core.getLayout("main");
        return layout.groups
          .flatMap(({ tabs }) => tabs)
          .some(({ item }) =>
            item.kind === "mind"
              ? item.mindId === note
              : item.kind === "document" && item.documentId === document,
          );
      },
      { note: second, document: pdf.id },
    );
    expect(timedTargetsAlreadyOpen).toBe(false);
    const cdp = await window.context().newCDPSession(window);
    await cdp.send("Performance.enable");
    await cdp.send("HeapProfiler.enable");
    const rows: Round[] = [];
    const started = performance.now();
    let round = 0;
    let thirdHeap = "";
    let done = false;
    do {
      round += 1;
      const outputBefore = (await readdir(output)).sort();
      await startFrameProbe(window);
      await openFromAllByKey(window, `mind:${second}`);
      await openFromAllByKey(window, `mind:${first}`);
      await pointAndClick(
        window,
        window.getByTestId("mind-editor").first().getByTestId("citation-chip"),
      );
      await expect(window.getByTestId("viewer-title")).toHaveText("Harbour guide");
      for (const name of files) {
        const document = documents.find((each) => each.path.endsWith(name));
        if (!document) throw new Error(`Missing ${name}`);
        await openFromAllByKey(window, `document:${document.id}`);
        await expect(window.getByTestId("viewer").last()).toBeVisible();
      }
      const activeTab = window.locator(
        '[data-testid="tab-group"][data-focused] [role="tab"][aria-selected="true"]',
      );
      const closingTab = await activeTab.getAttribute("data-tab-id");
      if (!closingTab || before.tabIds.includes(closingTab))
        throw new Error("The Document tab was not opened for this round.");
      await activeTab.focus();
      await window.keyboard.press("ControlOrMeta+w");
      await expect(window.locator(`[data-tab-id="${closingTab}"]`)).toHaveCount(0);
      await newMind(window);
      const tempId = await frontMind(window).getAttribute("data-mind-id");
      if (!tempId) throw new Error("The new Note has no id.");
      const tempEditor = frontMind(window).getByTestId("mind-editor");
      await window.keyboard.type(QUOTE);
      await expect(tempEditor).toContainText(QUOTE);
      await window.keyboard.press("Enter");
      await window.keyboard.type("The berth is clear for the tide.");
      await window.keyboard.press("Enter");
      await window.keyboard.type("The inspection will finish tomorrow.");
      for (const decision of ["accept", "reject"] as const) {
        await writeWalkAiScenario(scenario, {
          kind: "suggestion-open",
          seed: round * 2 + (decision === "reject" ? 1 : 0),
          lang: "en",
        });
        await askNoteOwnAi(window, "Suggest revisions", { forceConversation: true });
        const button = window.getByTestId(`proposals-${decision}-all`);
        await expect(button).toBeVisible({ timeout: 30_000 });
        await pointAndClick(window, button);
        await expect(button).toHaveCount(0);
        if (decision === "accept") {
          await pointAndClick(window, tempEditor);
          await window.keyboard.press("ControlOrMeta+End");
          await window.keyboard.press("Enter");
          await window.keyboard.type("The User added a note about the next tide.");
        }
      }
      if (round === 2) {
        await writeWalkAiScenario(scenario, {
          kind: "stop",
          seed: 11,
          lang: "en",
          delayMs: 20_000,
        });
        await Promise.all([
          askNoteOwnAi(window, "Add a tide update", {
            forceConversation: true,
            timeout: 60_000,
          }),
          (async () => {
            await expect(window.getByTestId("note-ask-stop")).toBeVisible({ timeout: 30_000 });
            expect(await app.evaluate(({ powerMonitor }) => powerMonitor.emit("suspend"))).toBe(
              true,
            );
            await writeFile(offline, "offline");
            await window.context().setOffline(true);
            await expect.poll(() => window.evaluate(() => navigator.onLine)).toBe(false);
            const timer = await window.evaluate(() => {
              const probe = { ticks: 0 };
              (globalThis as unknown as { longDayTimerProbe: typeof probe }).longDayTimerProbe =
                probe;
              return (globalThis as unknown as Window).setInterval(() => {
                probe.ticks += 1;
              }, 20);
            });
            const mainTime = await app.evaluate(shiftClock);
            expect(Math.abs(mainTime.now - Date.now() - 86_400_000)).toBeLessThan(60_000);
            expect(Math.abs(mainTime.constructed - mainTime.now)).toBeLessThan(1000);
            const nextDay = Date.now() + 86_400_000;
            const windowTime = await window.evaluate(shiftClock);
            expect(Math.abs(windowTime.now - nextDay)).toBeLessThan(1000);
            expect(Math.abs(windowTime.constructed - windowTime.now)).toBeLessThan(1000);
            const stoppedAt = await window.evaluate((id) => {
              (globalThis as unknown as Window).clearInterval(id);
              return (globalThis as unknown as { longDayTimerProbe: { ticks: number } })
                .longDayTimerProbe.ticks;
            }, timer);
            await delay(150);
            expect(
              await window.evaluate(
                () =>
                  (globalThis as unknown as { longDayTimerProbe: { ticks: number } })
                    .longDayTimerProbe.ticks,
              ),
            ).toBe(stoppedAt);
            await window.evaluate(() => {
              delete (globalThis as unknown as { longDayTimerProbe?: { ticks: number } })
                .longDayTimerProbe;
            });
            await delay(1000);
            await expect(window.getByTestId("note-ask-stop")).toBeVisible();
            await window.context().setOffline(false);
            await expect.poll(() => window.evaluate(() => navigator.onLine)).toBe(true);
            await rm(offline);
            expect(await app.evaluate(({ powerMonitor }) => powerMonitor.emit("resume"))).toBe(
              true,
            );
            const restoredMainTime = await app.evaluate(restoreClock);
            expect(Math.abs(restoredMainTime - Date.now())).toBeLessThan(60_000);
            await window.evaluate(restoreClock);
            expect(Math.abs((await window.evaluate(() => Date.now())) - Date.now())).toBeLessThan(
              60_000,
            );
          })(),
        ]);
        await expect(tempEditor).toContainText("Mid-run update 11");
        const contents = await tempEditor.evaluate(
          (dom) => (dom as unknown as { editor: Editor }).editor.state.doc.textContent,
        );
        expect(contents.split("Mid-run update 11")).toHaveLength(2);
      }
      const focusedGroup = window.locator('[data-testid="tab-group"][data-focused]');
      await checkNote(window, focusedGroup);
      await expect(focusedGroup.getByTestId("note-check-stop")).toHaveCount(0, {
        timeout: 60_000,
      });
      await expect(frontMind(window).getByTestId("claim-mark").first()).toBeAttached({
        timeout: 60_000,
      });
      const turns = await window.evaluate(async (mindId) => {
        const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        const conversation = await core.latestNoteConversation(mindId);
        return conversation ? core.noteConversation(conversation) : [];
      }, tempId);
      expect(turns).toHaveLength(round === 2 ? 3 : 2);
      expect(turns.every(({ outcome }) => outcome === "landed")).toBe(true);
      await expect(window.getByTestId("note-ask-problem")).toHaveCount(0);
      await expect(window.getByTestId("error-notice")).toHaveCount(0);
      await expect(
        window.locator(
          '[data-testid="note-column-unsent-problem"]:visible, [data-testid="action-problem-message"]:visible, [data-testid="answer-error"]:visible',
        ),
      ).toHaveCount(0);
      await exportFromMenu(window, "docx");
      await expect(window.getByTestId("export-done")).toBeVisible({ timeout: 60_000 });
      await expect
        .poll(async () => (await readdir(output)).filter((name) => !outputBefore.includes(name)))
        .toHaveLength(1);
      const exports = (await readdir(output)).filter((name) => !outputBefore.includes(name));
      const exported = exports[0];
      if (!exported || !exported.endsWith(".docx")) throw new Error("The Word export is missing.");
      await rm(join(output, exported));
      expect((await readdir(output)).sort()).toEqual(outputBefore);
      await setGroupBeside(window, true);
      await setGroupBeside(window, false);
      await setLanguage(window, "zh-CN");
      await setAppearance(window, "dark");
      await setLanguage(window, "en");
      await setAppearance(window, "light");
      const updated = `Linked revision ${round}: the berth is clear.`;
      await writeFile(linkedFile, `# Changing\n\n${updated}\n`);
      await expect
        .poll(
          async () =>
            window.evaluate(
              async (documentId) =>
                (
                  await (
                    globalThis as unknown as { incarnamind: CoreBridge }
                  ).incarnamind.readDocumentText(documentId)
                ).pages
                  .map(({ text }) => text)
                  .join("\n"),
              linkedDoc.id,
            ),
          { timeout: 60_000 },
        )
        .toContain(updated);
      await restoreTabs(window, before.tabIds);
      expect((await reading(window)).tabIds).toEqual(before.tabIds);
      expect(failures).toEqual([]);
      const frame = await stopFrameProbe(window);
      const native = await app.browserWindow(window);
      await native.evaluate((target) => target.hide());
      const hiddenAt = performance.now();
      await delay(Math.max(0, IDLE_MS - 60_000));
      const idle = await minuteIdle(app, window);
      await delay(Math.max(0, IDLE_MS - (performance.now() - hiddenAt)));
      const hiddenMs = Math.round(performance.now() - hiddenAt);
      await native.evaluate((target) => {
        target.show();
        target.focus();
      });
      await forceGc(app, cdp);
      const noteOpenTimes: number[] = [];
      for (let i = 0; i < 3; i += 1) {
        await restoreTabs(window, before.tabIds);
        noteOpenTimes.push(
          await timed(async () => {
            await openFromAllByKey(window, `mind:${second}`);
            await expect(frontMind(window)).toHaveAttribute("data-mind-id", second);
            await expect(frontMind(window).getByTestId("mind-editor")).toBeVisible();
          }),
        );
      }
      const pdfOpenTimes: number[] = [];
      for (let i = 0; i < 3; i += 1) {
        await restoreTabs(window, before.tabIds);
        pdfOpenTimes.push(
          await timed(async () => {
            await openFromAllByKey(window, `document:${pdf.id}`);
            await expect(
              window.getByTestId("viewer").last().locator('[data-page-number="1"]'),
            ).toHaveAttribute("data-drawn", "true", { timeout: 30_000 });
          }),
        );
      }
      const searchTimes: number[] = [];
      for (let i = 0; i < 3; i += 1) {
        await window.keyboard.press("ControlOrMeta+k");
        const search = window.getByTestId("palette-search");
        await expect(search).toBeFocused();
        searchTimes.push(
          await timed(async () => {
            await search.fill("Harbour");
            await expect(
              window.getByTestId("palette-item").filter({ hasText: "Harbour reference" }).first(),
            ).toBeVisible();
          }),
        );
        await window.keyboard.press("Escape");
      }
      await openFromAllByKey(window, `mind:${tempId}`);
      await expect(frontMind(window)).toHaveAttribute("data-mind-id", tempId);
      await pointAndClick(window, frontMind(window).getByTestId("mind-editor"));
      await window.keyboard.press("ControlOrMeta+End");
      const keyTimes: number[] = [];
      for (const character of "tide".slice(0, 3)) {
        keyTimes.push(
          await timed(async () => {
            await window.keyboard.type(character);
            await window.evaluate(
              () => new Promise<void>((done) => requestAnimationFrame(() => done())),
            );
          }),
        );
      }
      await openAll(window);
      await fromAllItemMenu(window, allItemByKey(window, `mind:${tempId}`), "mind.delete");
      const deleted = window.getByTestId("recently-deleted");
      const heading = deleted.getByTestId("deleted-heading");
      if ((await heading.getAttribute("aria-expanded")) !== "true") await heading.click();
      const row = deleted.locator(`[data-testid="deleted-item"][data-deleted-id="${tempId}"]`);
      await row.hover();
      await pointAndClick(window, row.getByTestId("deleted-delete"));
      await pointAndClick(window, window.getByTestId("confirm-delete-permanently"));
      await expect(row).toHaveCount(0);
      await restoreTabs(window, before.tabIds);
      expect(await reading(window)).toEqual(before);
      expect(failures).toEqual([]);
      const memory = await measureDay(app, cdp, data);
      const measured: Round = {
        round,
        elapsedMs: Math.round(performance.now() - started),
        hiddenMs,
        idle,
        memory,
        frame,
        noteOpenMs: median(noteOpenTimes),
        pdfOpenMs: median(pdfOpenTimes),
        searchMs: median(searchTimes),
        keyMs: median(keyTimes),
      };
      rows.push(measured);
      await writeFile(join(OUTPUT, "rounds.json"), JSON.stringify(rows, null, 2));
      await writeFile(join(OUTPUT, "trends.json"), JSON.stringify(trends(rows), null, 2));
      const summaryPath = process.env.GITHUB_STEP_SUMMARY;
      if (summaryPath) {
        const header =
          round === 1
            ? "## Long day\n\n| Round | Minutes | Hidden min | Main MB | Window MB | Electron MB | Heap MB | Nodes | Elements | Listeners | Processes | Open files | Data MB | Log MB | DB + WAL MB | Idle CPU % | Key ms | Search ms | Note ms | PDF ms |\n| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |\n"
            : "";
        await appendFile(summaryPath, `${header}${summary(measured)}\n`);
      }
      console.log(`LONG_DAY_ROUND ${JSON.stringify(rows.at(-1))}`);
      if (round === 3) {
        thirdHeap = join(OUTPUT, `heap-${round}.heapsnapshot`);
        await takeDatabase(data, join(OUTPUT, `database-${round}.sqlite`));
        await takeHeap(cdp, thirdHeap);
      }
      done = performance.now() - started >= MINUTES * 60_000;
      if (done && thirdHeap && round > 3) {
        const file = join(OUTPUT, `heap-${round}.heapsnapshot`);
        await takeDatabase(data, join(OUTPUT, `database-${round}.sqlite`));
        await takeHeap(cdp, file);
        const [firstHeap, lastHeap] = await Promise.all([
          heapClasses(thirdHeap),
          heapClasses(file),
        ]);
        const names = new Set([...firstHeap.keys(), ...lastHeap.keys()]);
        const growth = [...names]
          .map((name) => ({
            name,
            bytes: (lastHeap.get(name)?.bytes ?? 0) - (firstHeap.get(name)?.bytes ?? 0),
            count: (lastHeap.get(name)?.count ?? 0) - (firstHeap.get(name)?.count ?? 0),
          }))
          .sort((a, b) => b.bytes - a.bytes)
          .slice(0, 50);
        await writeFile(join(OUTPUT, "heap-growth.json"), JSON.stringify(growth, null, 2));
        const holders = await heapRetainers(
          file,
          growth
            .filter((item) => item.bytes > 0)
            .slice(0, 10)
            .map((item) => item.name),
        );
        await writeFile(join(OUTPUT, "heap-holders.json"), JSON.stringify(holders, null, 2));
      }
    } while (!done);
    expect(round).toBeGreaterThanOrEqual(MINUTES >= 40 ? 3 : 1);
    await cdp.detach();
  } finally {
    await app.close();
    await removeDataFolder(data);
    for (const folder of [home, sources, linked, output, scenario])
      await removeWorktreeTempDir(folder);
  }
});
