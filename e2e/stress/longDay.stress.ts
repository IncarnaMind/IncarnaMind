import { copyFile, mkdir, rm, writeFile } from "node:fs/promises";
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
import { heapClasses, heapRetainers, measureDay, minuteIdle, takeHeap } from "./longDayMeasure";
import { makeNote, writeWalkAiScenario } from "./walkEngine";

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

const median = (values: readonly number[]) => [...values].sort((a, b) => a - b)[1] ?? 0;

test("a long day of work and hidden idle", async () => {
  if (!Number.isFinite(MINUTES) || MINUTES <= 0 || !Number.isFinite(IDLE_MS) || IDLE_MS < 0)
    throw new Error("The duration and idle interval must be nonnegative numbers.");
  if (MINUTES >= 40 && IDLE_MS < 600_000)
    throw new Error("A long run needs ten minutes hidden each round.");
  test.setTimeout((MINUTES + 35) * 60_000);
  await mkdir(OUTPUT, { recursive: true });
  const data = await createDataFolder();
  const home = await createDataFolder();
  const sources = await createDataFolder();
  const linked = await createDataFolder();
  const output = await createDataFolder();
  const scenario = await createDataFolder();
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
    const cdp = await window.context().newCDPSession(window);
    await cdp.send("Performance.enable");
    await cdp.send("HeapProfiler.enable");
    const rows: Array<Record<string, unknown>> = [];
    const started = performance.now();
    let round = 0;
    let thirdHeap = "";
    do {
      round += 1;
      await startFrameProbe(window);
      const noteOpenTimes = [];
      for (let i = 0; i < 3; i += 1)
        noteOpenTimes.push(await timed(() => openFromAllByKey(window, `mind:${second}`)));
      const noteOpenMs = median(noteOpenTimes);
      await openFromAllByKey(window, `mind:${first}`);
      await pointAndClick(
        window,
        window.getByTestId("mind-editor").first().getByTestId("citation-chip"),
      );
      await expect(window.getByTestId("viewer-title")).toHaveText("Harbour guide");
      const pdfOpenTimes: number[] = [];
      for (const name of files) {
        const document = documents.find((each) => each.path.endsWith(name));
        if (!document) throw new Error(`Missing ${name}`);
        for (let i = 0; i < (document.id === pdf.id ? 3 : 1); i += 1) {
          const elapsed = await timed(async () => {
            await openFromAllByKey(window, `document:${document.id}`);
            await expect(window.getByTestId("viewer").last()).toBeVisible();
          });
          if (document.id === pdf.id) pdfOpenTimes.push(elapsed);
        }
      }
      const pdfOpenMs = median(pdfOpenTimes);
      const searchTimes = [];
      for (let i = 0; i < 3; i += 1) {
        await window.keyboard.press("ControlOrMeta+k");
        const search = window.getByTestId("palette-search");
        await expect(search).toBeFocused();
        searchTimes.push(
          await timed(async () => {
            await search.fill("Harbour");
            await expect(window.getByTestId("palette-item").first()).toBeVisible();
          }),
        );
        await window.keyboard.press("Escape");
      }
      const searchMs = median(searchTimes);
      await newMind(window);
      const tempId = await frontMind(window).getAttribute("data-mind-id");
      if (!tempId) throw new Error("The new Note has no id.");
      const tempEditor = frontMind(window).getByTestId("mind-editor");
      const keyTimes = [];
      for (const character of QUOTE.slice(0, 3)) {
        keyTimes.push(
          await timed(async () => {
            await window.keyboard.type(character);
            await window.evaluate(
              () => new Promise<void>((done) => requestAnimationFrame(() => done())),
            );
          }),
        );
      }
      const keyMs = median(keyTimes);
      await window.keyboard.type(QUOTE.slice(3));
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
      }
      if (round === 2) {
        await app.evaluate(({ powerMonitor }) => {
          powerMonitor.emit("suspend");
          powerMonitor.emit("resume");
        });
        await writeFile(offline, "offline");
        await window.context().setOffline(true);
        await window.clock.setFixedTime(new Date(Date.now() + 86_400_000));
        await window.context().setOffline(false);
        await rm(offline);
        await window.clock.setFixedTime(new Date());
      }
      await checkNote(window);
      await expect(window.getByTestId("note-check-stop")).toHaveCount(0, { timeout: 60_000 });
      await expect(window.getByTestId("claim-mark").first()).toBeAttached({ timeout: 60_000 });
      const turns = await window.evaluate(async (mindId) => {
        const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        const conversation = await core.latestNoteConversation(mindId);
        return conversation ? core.noteConversation(conversation) : [];
      }, tempId);
      expect(turns).toHaveLength(2);
      expect(turns.every(({ outcome }) => outcome === "landed")).toBe(true);
      await expect(window.getByTestId("note-ask-problem")).toHaveCount(0);
      await expect(window.getByTestId("error-notice")).toHaveCount(0);
      await exportFromMenu(window, "docx");
      await expect(window.getByTestId("export-done")).toBeVisible({ timeout: 60_000 });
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
      await openAll(window);
      await fromAllItemMenu(window, allItemByKey(window, `mind:${tempId}`), "mind.delete");
      await window.evaluate(async (mindId) => {
        const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        await core.deletePermanently([{ kind: "mind", id: mindId }]);
      }, tempId);
      await restoreTabs(window, before.tabIds);
      expect(await reading(window)).toEqual(before);
      expect(failures).toEqual([]);
      const frame = await stopFrameProbe(window);
      const native = await app.browserWindow(window);
      await native.evaluate((target) => target.hide());
      const hiddenAt = performance.now();
      await delay(Math.max(0, IDLE_MS - 60_000));
      const idle = await minuteIdle(app, window);
      await delay(Math.max(0, IDLE_MS - (performance.now() - hiddenAt)));
      const hiddenMs = Math.round(performance.now() - hiddenAt);
      const memory = await measureDay(app, cdp, data);
      const finalRound = performance.now() - started >= MINUTES * 60_000;
      if (round === 3 || finalRound) {
        const file = join(OUTPUT, `heap-${round}.heapsnapshot`);
        await takeHeap(cdp, file);
        if (round === 3) thirdHeap = file;
        if (finalRound && thirdHeap && thirdHeap !== file) {
          const [firstHeap, lastHeap] = await Promise.all([
            heapClasses(thirdHeap),
            heapClasses(file),
          ]);
          const names = new Set([...Object.keys(firstHeap), ...Object.keys(lastHeap)]);
          const growth = [...names]
            .map((name) => ({
              name,
              bytes: (lastHeap[name]?.bytes ?? 0) - (firstHeap[name]?.bytes ?? 0),
              count: (lastHeap[name]?.count ?? 0) - (firstHeap[name]?.count ?? 0),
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
      }
      rows.push({
        round,
        elapsedMs: Math.round(performance.now() - started),
        hiddenMs,
        idle,
        memory,
        frame,
        noteOpenMs,
        pdfOpenMs,
        searchMs,
        keyMs,
      });
      await writeFile(join(OUTPUT, "rounds.json"), JSON.stringify(rows, null, 2));
      console.log(`LONG_DAY_ROUND ${JSON.stringify(rows.at(-1))}`);
      await native.evaluate((target) => {
        target.show();
        target.focus();
      });
    } while (performance.now() - started < MINUTES * 60_000);
    expect(round).toBeGreaterThanOrEqual(MINUTES >= 40 ? 3 : 1);
    await cdp.detach();
  } finally {
    await app.close();
    for (const folder of [data, home, sources, linked, output, scenario])
      await removeDataFolder(folder);
  }
});
