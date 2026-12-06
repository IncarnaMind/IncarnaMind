import { mkdir, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import type { CoreBridge, LinkedFolder } from "../src/core/api";
import { offeredSettingsPages } from "../src/renderer/src/settingsPages";
import { expectDocumentTagging, openAll, sidebarFolder } from "./all";
import {
  useLocalChatModel as connectLocalChatModel,
  coreOf,
  createDataFolder,
  dismissChatSetup,
  launchApp,
  nameMind,
  newMind,
  removeDataFolder,
  showSourceLocations,
  taggingWaitsForAModel,
} from "./app";

/*
 * The app's chrome lines up (DESIGN.md, Layout): every sidebar row puts its
 * icon at x 16 and its text at x 40, section labels share the icon column,
 * and every pane header is 44px. Set INCARNAMIND_SCREENSHOTS to a folder to also save screenshots of
 * the sidebar, first run and each Settings page there.
 */

const SCREENSHOTS = process.env.INCARNAMIND_SCREENSHOTS;

/** The tiny MCP server the core tests use: `book_boat` may change something, so it asks. */
const TIDE_SERVER = resolve(__dirname, "../tests/fixtures/mcp-server.mjs");

let dataDir: string;
/** Where the files a test adds are written: outside the data folder. */
let sources: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(sources);
});

async function screenshot(page: Page, name: string, clip?: Locator): Promise<void> {
  if (!SCREENSHOTS) return;
  const path = join(SCREENSHOTS, `${name}.png`);
  if (clip) await clip.screenshot({ path });
  else await page.screenshot({ path });
}

/** Where an element's text starts, in CSS pixels from the window's left edge. */
function textLeft(locator: Locator): Promise<number> {
  return locator.evaluate((element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    const first = range.getClientRects()[0];
    if (!first) throw new Error("The element has no text.");
    return first.left;
  });
}

async function boxOf(locator: Locator) {
  const box = await locator.boundingBox();
  if (!box) throw new Error("The element isn't visible.");
  return box;
}

/**
 * Links a folder through the core's bridge, as "Add folder…" does once the User picked it, its
 * filing as one Folder turned off (#3613): its row stays a Linked folder's, its files loose.
 */
const linkFolder = (page: Page, path: string) =>
  page.evaluate(async (wanted) => {
    const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    const linked = await core.addLinkedFolder(wanted);
    if (linked.bound) await core.unbindFolder(linked.bound.folder.id, linked.bound.filed);
    return linked;
  }, path) as Promise<LinkedFolder>;

/** Writes `files` (relative paths) under `root`, each holding its own name. */
async function writeTree(root: string, files: string[]): Promise<void> {
  for (const file of files) {
    await mkdir(dirname(join(root, file)), { recursive: true });
    await writeFile(join(root, file), `${basename(file, ".txt")}.\n`);
  }
}

test("sidebar rows share one text edge, Home, Search, All, each Folder, New Folder and Settings, and pane headers are 44px", async () => {
  // An own Folder, a Linked folder's Folder and a Linked folder filed as none (#4169).
  const papersPath = join(sources, "Papers");
  const reportsPath = join(sources, "Reports");
  await writeTree(papersPath, [
    "Language Models are Unsupervised Multitask Learners.txt",
    "2026/Attention Is All You Need.txt",
  ]);
  await writeTree(reportsPath, ["Quarterly report.txt"]);
  const { app, window } = await launchApp(dataDir);
  await dismissChatSetup(window);
  await newMind(window);
  await nameMind(window, "Reading notes: LM scaling");
  await (await coreOf(window)).evaluate(async (core, path) => {
    await core.createLibraryGroup({ name: "Thesis", description: "" });
    await core.addLinkedFolder(path);
  }, papersPath);
  await linkFolder(window, reportsPath);
  await showSourceLocations(window);

  const sidebar = window.getByTestId("sidebar");
  const sidebarLeft = (await boxOf(sidebar)).x;
  const folderRows = window.getByTestId("sidebar-folder");
  await expect(folderRows).toHaveCount(3);
  const rows = [
    window.getByTestId("sidebar-home"),
    window.getByTestId("sidebar-search"),
    window.getByTestId("sidebar-all"),
    ...(await folderRows.getByTestId("sidebar-folder-open").all()),
    window.getByTestId("sidebar-folder-new"),
    window.getByTestId("sidebar-footer").getByRole("button", { name: "Settings" }),
  ];
  for (const row of rows) {
    expect((await boxOf(row.locator("svg").first())).x - sidebarLeft).toBeCloseTo(16, 0);
    expect((await textLeft(row.locator("span").first())) - sidebarLeft).toBeCloseTo(40, 0);
    expect((await boxOf(row)).height).toBeCloseTo(28, 0);
  }
  // Section labels share the icon column.
  for (const section of ["sidebar-folders", "sidebar-conversations"]) {
    const heading = window.getByTestId(section).getByRole("heading");
    expect((await textLeft(heading)) - sidebarLeft).toBeCloseTo(16, 0);
  }
  // The header starts the window's title bar: macOS's traffic lights there (e2e/titleBar.spec.ts),
  // or else the app's mark, on the icon column.
  const header = window.getByTestId("sidebar-header");
  if (process.platform !== "darwin") {
    expect((await boxOf(header.getByTestId("app-mark"))).x - sidebarLeft).toBeCloseTo(16, 0);
  }

  // The sidebar's header is 44px; the card's band of tabs is 36px, 8px down, so its bottom
  // lines up with the header's rule.
  const mindHeader = window.getByTestId("tab-strip");
  const sidebarHeader = await boxOf(header);
  const mindHeaderBox = await boxOf(mindHeader);
  expect(sidebarHeader.height).toBe(44);
  expect(mindHeaderBox.height).toBe(36);
  expect(mindHeaderBox.y + mindHeaderBox.height).toBe(sidebarHeader.y + sidebarHeader.height);
  await expect(
    mindHeader.locator('[role="tab"][aria-selected="true"]').getByTestId("tab-title"),
  ).toHaveText("Reading notes: LM scaling");

  // A row pointed at keeps no highlight once the pointer moves on.
  const thesis = folderRows.filter({ hasText: "Thesis" });
  await thesis.hover();
  await window.mouse.move(800, 400);
  await expect
    .poll(() => thesis.evaluate((element) => getComputedStyle(element).backgroundColor))
    .toBe("rgba(0, 0, 0, 0)");
  await screenshot(window, "sidebar");
  await screenshot(window, "sidebar-only", sidebar);
  await app.close();
});

test("the status footer doesn't move the sidebar's rows when tagging starts or stops", async () => {
  const paper = join(sources, "Report on attention.txt");
  await writeFile(paper, "A report on attention in language models.\n");
  const { app, window } = await launchApp(dataDir, { fakeChat: true });
  await dismissChatSetup(window);
  await taggingWaitsForAModel(window);
  await newMind(window);
  await nameMind(window, "Field notes");
  // An empty Linked folder: its own Folder is listed, with nothing in it to tag.
  await mkdir(join(sources, "Projects"));
  await linkFolder(window, join(sources, "Projects"));
  await openAll(window);
  await expect(sidebarFolder(window, "Projects")).toBeVisible();

  const rowsArea = window.getByTestId("sidebar-rows");
  const footer = window.getByTestId("sidebar-footer");
  const status = window.getByTestId("sidebar-status");
  const watched = [
    window.getByTestId("sidebar-all"),
    window.getByTestId("sidebar-folders").getByRole("heading"),
    sidebarFolder(window, "Projects"),
    window.getByTestId("sidebar-conversations").getByRole("heading"),
  ];
  const layout = async () => ({
    rows: await Promise.all(watched.map(async (each) => (await boxOf(each)).y)),
    tree: await boxOf(rowsArea),
    footer: await boxOf(footer),
    status: await boxOf(status),
  });
  await expect(watched[1] as Locator).toBeVisible();
  const before = await layout();

  // Local mode refuses the one chat model: the Document is ready, and tagging waits. The footer
  // says so.
  // Added by the core, not through the picker, whose step puts an undo line in the footer.
  await (await coreOf(window)).evaluate(async (core, file) => core.addDocuments([file]), paper);
  await expectDocumentTagging(window, "Report", "waiting-for-provider");
  // Tags are named only once a Tag exists (#1942), so the User gives this one one first.
  await (await coreOf(window)).evaluate(async (core) => {
    const [document] = (await core.listDocuments()).filter((each) =>
      each.name.startsWith("Report"),
    );
    const tag = await core.createTag({ name: "Reports", description: "" });
    if (document) await core.addTagToDocuments([document.id], tag.id);
  });
  await expect(status.getByTestId("tagging-waiting")).toBeVisible();
  await screenshot(window, "sidebar-tagging-waits", window.getByTestId("sidebar"));
  // The plain words keep the row one 28px line (#763), so the footer keeps its height.
  expect(await layout()).toEqual(before);

  // A model on this computer: tagging starts, then stops. Nothing above the footer moves.
  await connectLocalChatModel(window);
  await expectDocumentTagging(window, "Report", "tagged");
  await expect(status.locator("[role]")).toHaveCount(0);
  expect(await layout()).toEqual(before);
  await app.close();
});

test("an Answer that waits for the User's approval shows an amber dot on the assistant, folded too, and none on the Mind", async () => {
  const { app, window } = await launchApp(dataDir, { fakeChat: true });
  await dismissChatSetup(window);
  await connectLocalChatModel(window);
  await window.evaluate(
    async ({ node, server }) => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const connector = await core.addConnector({ name: "Tides", command: node, args: [server] });
      for (let tries = 0; tries < 300; tries++) {
        const found = (await core.listConnectors()).find((each) => each.id === connector.id);
        if (found?.state === "ready") return;
        await new Promise((done) => setTimeout(done, 100));
      }
      throw new Error("The Connector didn't get ready.");
    },
    { node: process.execPath, server: TIDE_SERVER },
  );

  await newMind(window);
  await nameMind(window, "Trip");
  const editor = window.getByTestId("mind-editor");
  await editor.click();
  await window.keyboard.press("ControlOrMeta+j");
  await window.keyboard.type("Please book_boat from Dover");
  await window.keyboard.press("Enter");

  // The Answer is in the assistant, and so is its dot, by the conversation's title.
  const assistant = window.getByTestId("assistant");
  const card = assistant.getByTestId("approval-card");
  await expect(card).toBeVisible({ timeout: 15_000 });
  const dot = assistant.getByRole("img", { name: "Waiting for your approval" });
  await expect(dot).toBeVisible();
  expect((await boxOf(dot)).width).toBe(6);
  const header = await boxOf(assistant.getByTestId("assistant-header"));
  const dotBox = await boxOf(dot);
  expect(dotBox.y).toBeGreaterThanOrEqual(header.y);
  expect(dotBox.y + dotBox.height).toBeLessThanOrEqual(header.y + header.height);
  // The Mind it was asked beside has none, in the sidebar or on its tab: the Answer isn't in it.
  await expect(window.getByTestId("mind-approval")).toHaveCount(0);
  await expect(window.getByTestId("mind-tab-status")).toHaveCount(0);
  await screenshot(window, "assistant-approval", assistant);

  // Folded, the card is out of sight; the dot stays on what unfolds it.
  const fold = assistant.getByTestId("assistant-fold");
  await fold.click();
  await expect(card).toBeHidden();
  await expect(dot).toBeVisible();
  await screenshot(window, "assistant-approval-folded", assistant);
  await fold.click();

  await card.getByTestId("approval-deny").click();
  await expect(dot).toHaveCount(0);
  // The Answer goes on and then ends, as slowly as the machine is.
  await expect(assistant.getByTestId("assistant-answer").last()).toHaveAttribute(
    "data-status",
    "done",
    { timeout: 15_000 },
  );
  await app.close();
});

test("first run and every Settings page", async () => {
  test.skip(!SCREENSHOTS, "Only takes screenshots: set INCARNAMIND_SCREENSHOTS to a folder.");
  const { app, window } = await launchApp(dataDir);
  try {
    await screenshot(window, "first-run");
    await dismissChatSetup(window);
    await connectLocalChatModel(window);
    await window.getByRole("button", { name: "Settings" }).click();
    const settings = window.getByTestId("settings");
    for (const page of offeredSettingsPages) {
      await settings.getByTestId(`settings-nav-${page}`).click();
      await expect(settings).toHaveAttribute("data-page", page);
      await expect(settings.getByTestId(`settings-page-${page}`)).not.toBeEmpty();
      await screenshot(window, `settings-${page}`);
    }
  } finally {
    await app.close();
  }
});
