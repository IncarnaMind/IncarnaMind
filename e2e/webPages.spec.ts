import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import {
  allItem,
  openAll,
  openAllItemMenu,
  openFolderInAll,
  watchFolderAnnouncements,
} from "./all";
import {
  createDataFolder,
  dismissChatSetup,
  interceptOpenExternal,
  launchApp,
  motionSettled,
  newMind,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  urlsOpened,
} from "./app";
import {
  askNoteOwnAi,
  assertNoBuiltInChatModel,
  connectOwnAiStandIn,
  installOwnAiDriverShim,
  writeOwnAiScenario,
} from "./ownAiStandIn";

/*
 * Web pages saved as Documents (#261), from a local test server: added from
 * the "+" menu and by a paste or a drop on a Folder, opened as their snapshot, cited
 * by section and paragraph, and refused, saying why, when they can't be
 * fetched. Set INCARNAMIND_SCREENSHOTS to a folder to also save screenshots there.
 */

const SCREENSHOTS = process.env.INCARNAMIND_SCREENSHOTS;
const ARTICLE = readFileSync(join(__dirname, "../tests/fixtures/web/article.html"));
const TITLE = "Tea - The Open Encyclopedia";

let dataDir: string;
let home: string;
let bin: string;
let scenario: string;
let server: Server;
let site: string;
/** The server's port: it stands in for the web too, so a page's pictures are asked of it (#756). */
let port: number;
/** What the server was asked for. */
let hits: string[];
/** What `/back` waits for: a site that was down and answers again. */
let siteBack: Promise<void> | null;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  home = await createDataFolder();
  bin = await createDataFolder();
  scenario = await createDataFolder();
  hits = [];
  siteBack = null;
  server = createServer((request, response) => {
    hits.push(decodeURIComponent(request.url ?? ""));
    if (request.url?.startsWith("/tea")) {
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      response.end(ARTICLE);
    } else if (request.url === "/back" && siteBack) {
      void siteBack.then(() => {
        response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        response.end(String(ARTICLE).replaceAll(TITLE, "Harbour notice"));
      });
    } else {
      response.writeHead(404);
      response.end("Not found");
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = (server.address() as AddressInfo).port;
  site = `http://127.0.0.1:${port}`;
});
test.afterEach(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  await removeDataFolder(dataDir);
  await removeDataFolder(home);
  await removeDataFolder(bin);
  await removeDataFolder(scenario);
});

async function screenshot(target: Page | Locator, name: string): Promise<void> {
  if (!SCREENSHOTS) return;
  await target.screenshot({ path: join(SCREENSHOTS, `${name}.png`) });
}

/** "Add a web page…" from the "+" menu, with these addresses, one per line. Returns the dialog. */
async function addWebPages(window: Page, addresses: string[]): Promise<Locator> {
  await window.getByTestId("plus-menu").click();
  await window.getByTestId("plus-more").click();
  await window.getByTestId("plus-add-web-page").click();
  const dialog = window.getByTestId("add-web-page-dialog");
  await dialog.getByTestId("add-web-page-addresses").fill(addresses.join("\n"));
  await screenshot(window, "add-web-page-dialog");
  await dialog.getByTestId("add-web-page-confirm").click();
  return dialog;
}

/**
 * Pastes text on the element with the focus, as ⌘V does, without the
 * system's clipboard, which is the machine's.
 */
const paste = (window: Page, text: string) =>
  window.evaluate((pasted) => {
    const data = new DataTransfer();
    data.setData("text/plain", pasted);
    const event = new ClipboardEvent("paste", { clipboardData: data, bubbles: true });
    (document.activeElement ?? document.body).dispatchEvent(event);
  }, text);

/** A Document's status, by its name, as the core has it. */
const statusOf = (window: Page, name: string) =>
  window.evaluate(
    async (documentName) =>
      (
        await (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.listDocuments()
      ).find((each) => each.name === documentName)?.status ?? null,
    name,
  );

/** How many Documents a Folder holds, by its name, as the core has it. */
const documentsIn = (window: Page, name: string) =>
  window.evaluate(async (folderName) => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    const library = await bridge.getLibrary();
    const folder = library.groups.find((group) => group.name === folderName);
    return library.assignments.filter((each) => each.groupId === folder?.id).length;
  }, name);

/** Drags a link from a browser over the element, as the system does, and drops it unless `drop` is false. */
const dragLink = (target: Locator, address: string, drop = true) =>
  target.evaluate(
    (element, [link, dropping]) => {
      const transfer = new DataTransfer();
      transfer.setData("text/uri-list", link);
      transfer.setData("text/plain", link);
      const box = element.getBoundingClientRect();
      const at = { clientX: box.left + box.width / 2, clientY: box.top + box.height / 2 };
      const types = dropping ? ["dragenter", "dragover", "drop"] : ["dragenter", "dragover"];
      for (const type of types) {
        element.dispatchEvent(
          new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: transfer, ...at }),
        );
      }
    },
    [address, drop] as const,
  );

test("a web page added from the + menu is a Document named by its title, opened as its snapshot; one that can't be fetched says why", async () => {
  const { app, window } = await launchApp(dataDir, { home, web: port });
  await dismissChatSetup(window);
  await assertNoBuiltInChatModel(window);
  await interceptOpenExternal(app);

  const dialog = await addWebPages(window, [`${site}/tea`, `${site}/gone`]);

  // The dialog says how each went, a page that couldn't be fetched with why and "Try again".
  const results = dialog.getByTestId("add-web-page-result");
  await expect(results.filter({ hasText: `${site}/tea` })).toContainText("Added");
  await expect(dialog.getByTestId("add-web-page-problem")).toHaveText(
    "Couldn’t fetch: the page doesn’t exist · Try again",
  );
  await screenshot(window, "add-web-page-results");
  await dialog.getByTestId("add-web-page-done").click();
  await expect(dialog).toBeHidden();
  await expect(window.locator('[data-testid^="web-page-problem"]')).toHaveCount(0);

  await expect.poll(() => statusOf(window, TITLE)).toBe("ready");
  const row = allItem(window, TITLE);

  // It opens as a clean reading page, its title over the article, when it was fetched above.
  await openAll(window);
  await row.getByTestId("all-open").click();
  const viewer = window.getByTestId("viewer");
  await expect(viewer.getByTestId("viewer-web-title")).toHaveText(TITLE);
  await expect(viewer.getByTestId("viewer-web-fetched")).toHaveText(
    /^Fetched \d{1,2} \w{3,4} \d{4}$/,
  );
  const article = viewer.getByTestId("viewer-web-article");
  await expect(article).toContainText("Tea was first introduced to Portuguese priests");
  await expect(article.locator("script, iframe, img")).toHaveCount(0);
  await expect(article.locator(".document-image-placeholder")).toContainText(
    "A tea plantation on a hillside",
  );
  await screenshot(window, "web-page-viewer");

  // The header opens the live page; the menu fetches it again, opens it and copies its address.
  await viewer.getByTestId("document-file-menu").click();
  await window.getByTestId("document.openLivePage").click();
  await openAll(window);
  const menu = await openAllItemMenu(window, row);
  await expect(menu.getByTestId("document.fetchAgain")).toBeVisible();
  await expect(menu.getByTestId("document.showInFolder")).toHaveCount(0);
  await menu.getByTestId("document.openLivePage").click();
  await expect.poll(() => urlsOpened(app)).toEqual([`${site}/tea`, `${site}/tea`]);
  await app.close();
});

// protects=Try again in the dialog and the sidebar's word on a page still being fetched (#332); fails_when=Try again asks the site nothing, or the sidebar stays silent while the page is fetched with the dialog closed.
test("a page whose site is down is fetched by Try again once it answers, the sidebar saying so meanwhile", async () => {
  const { app, window } = await launchApp(dataDir, { home, web: port });
  try {
    await dismissChatSetup(window);
    const dialog = await addWebPages(window, [`${site}/back`]);
    const again = dialog.getByTestId("add-web-page-try-again");
    await expect(again).toBeVisible();
    let answer = () => {};
    siteBack = new Promise((resolve) => {
      answer = resolve;
    });
    await pointAndClick(window, again);
    await expect(dialog.getByTestId("add-web-page-result")).toContainText("Fetching");
    await dialog.getByTestId("add-web-page-done").click();
    await expect(dialog).toBeHidden();
    const fetching = window.getByTestId("web-pages-fetching");
    await expect(fetching).toBeVisible();
    await screenshot(window, "web-page-fetching");
    answer();
    await expect(fetching).toHaveCount(0);
    await expect.poll(() => statusOf(window, "Harbour notice")).toBe("ready");
  } finally {
    await app.close();
  }
});

test("a link pasted or dropped on a Folder in All is saved there; one that can't be fetched says why below", async () => {
  const { app, window } = await launchApp(dataDir, { home, web: port });
  await dismissChatSetup(window);
  await window.evaluate(() =>
    (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.createLibraryGroup({
      name: "Reading",
      description: "",
    }),
  );
  const folder = await openFolderInAll(window, "Reading");
  const announcements = await watchFolderAnnouncements(window);
  const row = folder;
  await folder.getByTestId("folder-menu").focus();
  await paste(window, `${site}/tea-again`);
  await expect.poll(() => documentsIn(window, "Reading")).toBe(1);
  await expect(allItem(window, TITLE)).toBeVisible();

  // Over the card, it lights with the page's words; over a Folder only the Folder lights and the
  // card's overlay is quiet, so the Folder being aimed at stays in sight; dropped on it, it is
  // saved there.
  await dragLink(window.getByTestId("tab-groups"), `${site}/tea-dropped`, false);
  await expect(window.getByTestId("drop-overlay")).toContainText("drop it on a Folder");
  await dragLink(row, `${site}/tea-dropped`, false);
  await expect(window.getByTestId("drop-overlay")).toHaveCount(0);
  await expect(folder).toHaveAttribute("data-drop-target", "true");
  await expect(window.getByTestId("drop-label")).toHaveText("Add the web page to Reading");
  await screenshot(window, "web-page-drag");
  await dragLink(row, `${site}/tea-dropped`);
  await expect.poll(() => documentsIn(window, "Reading")).toBe(2);
  await announcements.assertFolderFirst("Reading", 2);

  // The browser's own cancel (Esc) sends the page no dragleave: the first pointer move after it
  // ends the drag, so the Folder goes dark (#229).
  const rowBox = await row.boundingBox();
  if (!rowBox) throw new Error("The Folder's line isn't showing.");
  const point = {
    x: Math.round(rowBox.x + rowBox.width / 2),
    y: Math.round(rowBox.y + rowBox.height / 2),
  };
  const session = await window.context().newCDPSession(window);
  const data = {
    items: [{ mimeType: "text/uri-list", data: `${site}/tea-cancelled` }],
    files: [],
    dragOperationsMask: 1,
  };
  try {
    await session.send("Input.dispatchDragEvent", { type: "dragEnter", ...point, data });
    await session.send("Input.dispatchDragEvent", { type: "dragOver", ...point, data });
    await expect(folder).toHaveAttribute("data-drop-target", "true");
    await session.send("Input.dispatchDragEvent", { type: "dragCancel", ...point, data });
    await window.mouse.move(point.x + 24, point.y + 24);
    await expect(folder).not.toHaveAttribute("data-drop-target", "true");
    await expect(window.getByTestId("drop-label")).toHaveCount(0);
  } finally {
    await session.detach();
  }

  await folder.getByTestId("folder-menu").focus();
  await paste(window, `${site}/gone`);
  const problem = window.locator('[data-testid^="web-page-problem"]');
  await expect(problem).toContainText("Couldn’t fetch: the page doesn’t exist");
  await expect(problem.getByTestId("web-page-try-again")).toBeVisible();
  await screenshot(window, "web-page-pasted");
  await app.close();
});

test("with “Keep everything on this computer” on, a link pasted in All isn't fetched either: the status says so, in both languages, and Fetch this page once adds it", async () => {
  const { app, window } = await launchApp(dataDir, { home, web: port });
  await dismissChatSetup(window);
  await window.evaluate(async () => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    await bridge.setLocalOnly(true);
    await bridge.createLibraryGroup({ name: "Reading", description: "" });
  });
  const folder = await openFolderInAll(window, "Reading");
  await folder.getByTestId("folder-menu").focus();

  await paste(window, `${site}/tea-pasted`);
  const problem = window.locator('[data-testid^="web-page-problem"]');
  await expect(problem).toContainText(
    "Not fetched: “Keep everything on this computer” is on. It would contact",
  );
  expect(hits).toEqual([]);
  await expect(problem.getByRole("button", { name: "Don’t fetch" })).toBeVisible();
  await setLanguage(window, "zh-CN");
  await expect(problem).toContainText("未抓取：已开启“所有内容都留在这台电脑上”。抓取会连接");
  await expect(problem.getByTestId("web-page-fetch-once")).toHaveText("只抓取这一次");
  await setLanguage(window, "en");

  await problem.getByTestId("web-page-fetch-once").click();
  await expect.poll(() => documentsIn(window, "Reading")).toBe(1);
  await expect(problem).toHaveCount(0);
  await app.close();
});

test("an own-AI reply cites a web page by section and paragraph; its card says the site and when it was fetched, and opens the snapshot at the quote", async () => {
  const claudeBin = await installOwnAiDriverShim(bin);
  const { app, window } = await launchApp(dataDir, {
    home,
    web: port,
    ownAi: claudeBin,
    extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenario },
  });
  await dismissChatSetup(window);
  await connectOwnAiStandIn(window);
  await interceptOpenExternal(app);
  await expect(await addWebPages(window, [`${site}/tea`])).toBeHidden();
  await expect.poll(() => statusOf(window, TITLE)).toBe("ready");
  const webDocId = await window.evaluate(async (title) => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    return (await bridge.listDocuments()).find((each) => each.name === title)?.id;
  }, TITLE);
  expect(webDocId).toBeTruthy();

  await writeOwnAiScenario(scenario, {
    mode: "cite-script",
    target: "note",
    entries: [
      {
        docId: webDocId,
        quoteMatch: "Dutch East India Company",
        citeQuote:
          "In the early 17th century, a ship of the Dutch East India Company brought the first green tea leaves to Amsterdam from China.",
        text: "A ship of the Dutch East India Company brought the first green tea leaves to Amsterdam {{H}}.",
      },
    ],
  });
  await newMind(window);
  await askNoteOwnAi(window, "Who first brought tea to Amsterdam?");

  const citation = window.getByTestId("mind-editor").getByTestId("citation").first();
  await expect(citation).toHaveAttribute("data-check", "found");
  await citation.getByTestId("citation-chip").click();
  const card = window.getByTestId("citation-card");
  await expect(card.getByTestId("citation-badge")).toHaveText(/^Quote found in § History, ¶\s\d$/);
  await expect(card.getByTestId("citation-web-source")).toHaveText(
    /^The Open Encyclopedia · Fetched \d{1,2} \w{3,4} \d{4}$/,
  );
  const highlight = window.getByTestId("viewer").locator("[data-quote-highlight]").first();
  await expect(highlight).toBeVisible();
  await expect(highlight).toBeInViewport();
  await expect(window.getByTestId("viewer-quote-mark")).toBeVisible();
  await screenshot(window, "web-page-citation");

  for (const language of ["en", "zh-CN"] as const) {
    await setLanguage(window, language);
    for (const width of [900, 1440]) {
      await setWindowSize(app, window, width, 900);
      const browserWindow = await app.browserWindow(window);
      await browserWindow.evaluate((win) => win.setPosition(10, 10));
      if (!(await card.isVisible())) await citation.getByTestId("citation-chip").click();
      await expect(card).toBeVisible();
      await motionSettled(window);
      await test.info().attach(`citation-web-${width}-${language}`, {
        body: await window.screenshot(),
        contentType: "image/png",
      });
    }
  }
  await setLanguage(window, "en");

  await card.getByTestId("citation-menu").click();
  await card.getByTestId("citation-actions").getByTestId("document.openLivePage").click();
  await expect.poll(() => urlsOpened(app)).toEqual([`${site}/tea`]);
  await app.close();
});

test("with “Keep everything on this computer” on, a web page by address isn't fetched: one line says it would contact the site, and Fetch this page once adds it with the setting still on", async () => {
  const { app, window } = await launchApp(dataDir, { home, web: port });
  await dismissChatSetup(window);
  await window.evaluate(async () => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    await bridge.setLocalOnly(true);
  });

  const address = `${site}/tea/茶`;
  const dialog = await addWebPages(window, [address]);
  const problem = dialog.getByTestId("add-web-page-problem");
  await expect(problem).toContainText(
    `Not fetched: “Keep everything on this computer” is on. It would contact 127.0.0.1:${port}.`,
  );
  await expect(problem.getByTestId("add-web-page-fetch-once")).toHaveText("Fetch this page once");
  await expect(problem.getByTestId("add-web-page-keep-local")).toHaveText("Don’t fetch");
  await screenshot(window, "web-page-local-mode");
  expect(hits).toEqual([]);
  await window.evaluate(() => document.documentElement.setAttribute("lang", "zh-CN"));

  await problem.getByTestId("add-web-page-fetch-once").click();
  await expect(dialog).toBeHidden();
  await expect.poll(() => statusOf(window, TITLE)).toBe("ready");
  expect(hits.filter((url) => url === "/tea/茶")).toHaveLength(1);
  expect(
    await window.evaluate(async () => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      return (await bridge.getEmbeddingSettings()).localOnly;
    }),
  ).toBe(true);

  // Not fetched: the line goes.
  const second = await addWebPages(window, [`${site}/tea?again`]);
  await second.getByTestId("add-web-page-keep-local").click();
  await expect(second.getByTestId("add-web-page-problem")).toHaveCount(0);
  expect(hits.filter((url) => url.includes("again"))).toEqual([]);
  await app.close();
});
