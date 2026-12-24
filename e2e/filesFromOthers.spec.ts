import { readFile, writeFile } from "node:fs/promises";
import { join, parse } from "node:path";
import { type ElectronApplication, expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { MOST_CUES, MOST_PARAGRAPHS } from "../src/renderer/src/viewer/drawLimits";
import { paragraph, run, wordFile } from "../tests/helpers/word";
import {
  addDocuments,
  createDataFolder,
  dismissChatSetup,
  documentIdOf,
  forceQuit,
  frontMind,
  interceptOpenExternal,
  interceptOpenPath,
  launchApp,
  nameMind,
  newMind,
  openDocumentAt,
  pathsOpened,
  removeDataFolder,
  setLanguage,
  urlsOpened,
} from "./app";
import { connectCanvasAgent, publishCanvas, showCanvasTab } from "./canvases";
import { connectOwnAiStandIn, installOwnAiDriverShim, launchWithOwnAi } from "./ownAiStandIn";

/*
 * Files somebody else made: one too large to draw, a file, Note or Canvas whose drawing stopped its
 * page, and links whose words don't say where they go.
 */

const SENTENCE = "The survey found silt in each of the nine basins.";

let dataDir: string;
let sources: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(sources);
});

async function addFile(window: Page, name: string, content: string | Buffer): Promise<string> {
  const path = join(sources, name);
  await writeFile(path, content);
  await addDocuments(window, [path]);
  return documentIdOf(window, parse(name).name);
}

/** Keeps the page busy, as drawing a file that never ends would. */
const busy = (app: ElectronApplication, ms: number) =>
  app.evaluate(({ BrowserWindow }, wanted) => {
    const main = BrowserWindow.getAllWindows().find((each) =>
      each.webContents.getURL().includes("window=main"),
    );
    if (!main) throw new Error("The app's window isn't there.");
    void main.webContents
      .executeJavaScript(
        `{ const until = performance.now() + ${wanted}; while (performance.now() < until); }`,
      )
      .catch(() => undefined);
  }, ms);

const stoppedItems = () =>
  readFile(join(dataDir, "stopped-items.json"), "utf8").then(
    (text) => (JSON.parse(text) as { id: string }[]).map(({ id }) => id),
    () => [],
  );

const HOURS_MS = 3_600_000;

test("a file too large to draw says so, opens in its own app and is still searched", async () => {
  const { app, window } = await launchApp(dataDir);
  await dismissChatSetup(window);
  await interceptOpenPath(app);
  const word = await addFile(
    window,
    "harbour.docx",
    wordFile({ body: paragraph(run(SENTENCE)) + "<w:p/>".repeat(MOST_PARAGRAPHS) }),
  );
  const cue = (index: number) => {
    const at = new Date(index * 1000).toISOString().slice(11, 19);
    return `${at}.000 --> ${at}.900\nYes.\n`;
  };
  const subtitles = await addFile(
    window,
    "call.vtt",
    `WEBVTT\n\n${Array.from({ length: MOST_CUES + 1 }, (_, index) => cue(index)).join("\n")}`,
  );

  for (const documentId of [word, subtitles]) {
    await openDocumentAt(window, { documentId });
    const line = window.getByTestId("viewer-too-large");
    await expect(line).toContainText(
      "This file is too large to open: split it into smaller files",
      { timeout: 15_000 },
    );
  }
  await window.getByTestId("viewer-fix-open").click();
  await expect.poll(() => pathsOpened(app)).toHaveLength(1);
  const found = await window.evaluate(async () => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    return JSON.stringify(await bridge.searchPassages("silt basins", { limit: 1 }));
  });
  expect(found).toContain("nine basins");
});

test("a check's rows of a file too large to draw say their sentence and go nowhere", async () => {
  test.setTimeout(120_000);
  const bin = await createDataFolder();
  const { window } = await launchWithOwnAi(dataDir, { ownAi: await installOwnAiDriverShim(bin) });
  try {
    await dismissChatSetup(window);
    await addFile(window, "survey.md", `${SENTENCE}\n`);
    const words = "Penguins nest on the harbour cliffs.";
    const word = await addFile(
      window,
      "harbour.docx",
      wordFile({ body: paragraph(run(words)) + "<w:p/>".repeat(MOST_PARAGRAPHS) }),
    );
    await connectOwnAiStandIn(window);
    await openDocumentAt(window, { documentId: word });
    await expect(window.getByTestId("viewer-too-large")).toBeVisible({ timeout: 15_000 });
    const check = window.getByTestId("file-check").getByTestId("note-check");
    await check.click();
    await expect(check).toHaveAttribute("data-state", "look", { timeout: 60_000 });
    const card = window.getByTestId("file-check-card");
    if (!(await card.isVisible())) await check.click();
    await expect(card.getByTestId("file-check-item")).toHaveText([words]);
    await expect(card.getByTestId("file-check-item")).toBeDisabled();
    await expect(card.getByTestId("file-health-look")).toBeDisabled();
  } finally {
    await removeDataFolder(bin);
  }
});

test("a file that stopped the window is drawn again only when asked", async () => {
  test.slow();
  const first = await launchApp(dataDir);
  await dismissChatSetup(first.window);
  const documentId = await addFile(first.window, "harbour.md", `# Harbour\n\n${SENTENCE}\n`);
  await openDocumentAt(first.window, { documentId });
  await expect(first.window.getByTestId("viewer")).toContainText(SENTENCE, { timeout: 15_000 });

  await busy(first.app, 5000);
  await expect.poll(stoppedItems).toEqual([documentId]);
  await expect.poll(stoppedItems, { timeout: 15_000 }).toEqual([]);

  await busy(first.app, HOURS_MS);
  await expect.poll(stoppedItems).toEqual([documentId]);
  await forceQuit(first.app);

  const second = await launchApp(dataDir);
  await interceptOpenPath(second.app);
  const line = second.window.getByTestId("stopped-item");
  await expect(line).toContainText("This file stopped IncarnaMind last time");
  await expect(second.window.getByTestId("viewer")).not.toContainText(SENTENCE);
  await second.window.getByTestId("stopped-item-external").click();
  await expect.poll(() => pathsOpened(second.app)).toHaveLength(1);
  await setLanguage(second.window, "zh-CN");
  await expect(line).toContainText("上次打开这个文件时，IncarnaMind 停止了响应");
  await second.window.getByTestId("stopped-item-open").click();
  await expect(second.window.getByTestId("viewer")).toContainText(SENTENCE);
  await expect.poll(stoppedItems).toEqual([]);
});

test("a Note that stopped the window opens again when asked, with its words", async () => {
  test.slow();
  const first = await launchApp(dataDir);
  await dismissChatSetup(first.window);
  await newMind(first.window);
  await nameMind(first.window, "Harbour notes");
  const mindId = await frontMind(first.window).getAttribute("data-mind-id");
  await busy(first.app, HOURS_MS);
  await expect.poll(stoppedItems).toEqual([mindId]);
  await forceQuit(first.app);

  const second = await launchApp(dataDir);
  await expect(second.window.getByTestId("stopped-item")).toContainText(
    "This note stopped IncarnaMind last time",
  );
  await expect(second.window.getByTestId("stopped-item-external")).toHaveCount(0);
  await second.window.getByTestId("stopped-item-open").click();
  await expect(frontMind(second.window)).toHaveAttribute("data-mind-id", mindId ?? "");
  await expect.poll(stoppedItems).toEqual([]);
});

test("a Canvas that stopped answering is drawn again only when asked", async () => {
  test.slow();
  const first = await launchApp(dataDir);
  await dismissChatSetup(first.window);
  const agent = await connectCanvasAgent(first.window);
  const fine = await publishCanvas(agent, "Fine", "<p>Fine</p>");
  const endless = await publishCanvas(agent, "Endless", "<script>while (true) {}</script>");
  await agent.close();
  await showCanvasTab(first.window, fine);
  await showCanvasTab(first.window, endless);
  await expect.poll(stoppedItems, { timeout: 15_000 }).toEqual([endless]);
  await first.app.close();

  const second = await launchApp(dataDir);
  const line = second.window.getByTestId("stopped-item");
  await expect(line).toContainText("This Canvas stopped answering last time");
  await setLanguage(second.window, "zh-CN");
  await expect(line).toContainText("上次打开这个页面时，它停止了响应");
  await expect(second.window.getByTestId("canvas-frame")).toHaveCount(0);
  await second.window.getByTestId("stopped-item-open").click();
  await expect(second.window.getByTestId("canvas-frame")).toBeAttached();
  await showCanvasTab(second.window, fine);
  await expect(line).toHaveCount(0);
  await second.app.close();
});

test("a link shows its real address, and an e-mail link gives the mail app the address alone", async () => {
  const { app, window } = await launchApp(dataDir);
  await dismissChatSetup(window);
  await interceptOpenExternal(app);
  const documentId = await addFile(
    window,
    "links.md",
    "[https://bank.example](https://elsewhere.example/sign-in)\n\n[Write to us](mailto:office@harbour.example?subject=Hello&attach=notes.txt)\n",
  );
  await openDocumentAt(window, { documentId });
  const viewer = window.getByTestId("viewer");
  const address = window.getByTestId("link-address");

  await viewer.getByRole("link", { name: "https://bank.example" }).hover();
  await expect(address).toHaveText("https://elsewhere.example/sign-in");
  await viewer.getByRole("link", { name: "Write to us" }).hover();
  await expect(address).toHaveText("office@harbour.example");
  await viewer.getByRole("link", { name: "Write to us" }).click();
  await expect.poll(() => urlsOpened(app)).toEqual(["mailto:office@harbour.example"]);
});
