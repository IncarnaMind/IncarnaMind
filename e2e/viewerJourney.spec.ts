import { copyFile, readFile, realpath, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { GROUP_MIN_WIDTH } from "../src/renderer/src/groupWidths";
import { translate } from "../src/shared/i18n";
import type { MessageKey, MessageParams } from "../src/shared/i18n/types";
import { buildPdf } from "../tests/helpers/pdf";
import { openDocumentBeside, openDocumentFromAll, openFromAll } from "./all";
import {
  addDocuments,
  capture,
  catchCopies,
  copied,
  coreOf,
  createDataFolder,
  dismissChatSetup,
  documentIdOf,
  interceptOpenExternal,
  launchApp,
  motionSettled,
  pointAndClick,
  removeDataFolder,
  runCommand,
  setLanguage,
  setSidebarShown,
  setWindowSize,
  slideSelect,
  stubClipboard,
  urlsOpened,
  widthOf,
  writeNote,
} from "./app";

/*
 * Reading a Document of each kind, each of the viewer's smaller controls pressed as a person would
 * and looked at for what it did (#332), at the width of a small laptop.
 */

const FORMATS = join(__dirname, "../tests/fixtures/formats");
const PIXEL = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);
const filler = (about: string) =>
  Array.from({ length: 14 }, (_, at) => `${about}, paragraph ${at + 1} of the record.`).join(
    "\n\n",
  );
const COSTS = `# Harbour costs

A contingency of 4% is held for weather delays.

The rates are in [the port's tariff](https://tariff.example/harbour).

![The quay at dawn](quay.png)

${filler("The quay")}

## Dredging

The dredging takes eleven days.

${filler("The dredger")}

## Handover

The handover is in March.

${filler("The handover")}
`;

let dataDir: string;
let sources: string;
let server: Server;
let port: number;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await realpath(await createDataFolder());
  const article = await readFile(join(__dirname, "../tests/fixtures/web/article.html"));
  server = createServer((_request, response) => {
    response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    response.end(article);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = (server.address() as AddressInfo).port;
  await writeFile(
    join(sources, "Harbour guide.pdf"),
    buildPdf([
      { lines: ["The harbour opens at six."] },
      { lines: ["The harbour closes at ten."] },
      { lines: ["The harbour master keeps the log."] },
    ]),
  );
  await writeFile(join(sources, "Harbour costs.md"), COSTS);
  await writeFile(join(sources, "quay.png"), PIXEL);
  await copyFile(join(FORMATS, "Quarterly Research Update.pptx"), join(sources, "Update.pptx"));
  await copyFile(join(FORMATS, "Regional Revenue.xlsx"), join(sources, "Revenue.xlsx"));
  await copyFile(join(FORMATS, "Coastal Flood Risk Review.docx"), join(sources, "Risks.docx"));
});
test.afterEach(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  for (const dir of [dataDir, sources]) await removeDataFolder(dir);
});

/** Goes to an outline's entry: it is marked as the one in view, and what it names is in view. */
async function goByOutline(viewer: Locator, entry: string, arrivesAt: Locator) {
  const window = viewer.page();
  const outline = viewer.getByTestId("outline");
  if (!(await outline.isVisible())) {
    await pointAndClick(window, viewer.getByTestId("outline-button"));
  }
  const item = outline.getByTestId("outline-item").filter({ hasText: entry });
  await expect(arrivesAt).not.toBeInViewport();
  await pointAndClick(window, item);
  await expect(arrivesAt).toBeInViewport();
  await expect(item).toHaveAttribute("aria-current", "location");
}

async function hideOutline(viewer: Locator) {
  await pointAndClick(viewer.page(), viewer.getByTestId("outline-button"));
  await expect(viewer.getByTestId("outline")).toHaveCount(0);
}

const zoomOf = async (page: Locator) => Math.round(await widthOf(page));

const noteShown = (window: Page) => window.locator('[data-testid="mind-editor"]:visible').first();

for (const language of ["en", "zh-CN"] as const) {
  const t = (key: MessageKey, params?: MessageParams) => translate(language, key, params);

  // protects=a PDF's page, zoom and Find controls, also where a narrow viewer folds them into ⋯; fails_when=a press does nothing, goes the wrong way, or a folded tool differs from its button.
  test(`a PDF's pages, zoom and Find, wide and narrow (${language})`, async () => {
    test.setTimeout(120_000);
    const { app, window } = await launchApp(dataDir);
    try {
      await setWindowSize(app, window, 1024, 700);
      await dismissChatSetup(window);
      await setLanguage(window, language);
      await addDocuments(window, [join(sources, "Harbour guide.pdf")]);
      await writeNote(window, "Tides", [{ text: "High water is at noon." }]);
      await openDocumentFromAll(window, "Harbour guide");
      const viewer = window.getByTestId("viewer");
      const pageNumber = viewer.getByTestId("pdf-page-number");
      const page = viewer.locator('[data-page-number="1"]');
      await expect(page).toHaveAttribute("data-drawn", "true");

      const previous = viewer.getByTestId("pdf-previous-page");
      await expect(previous).toBeDisabled();
      await pointAndClick(window, viewer.getByTestId("pdf-next-page"));
      await expect(pageNumber).toHaveValue("2");
      await pointAndClick(window, previous);
      await expect(pageNumber).toHaveValue("1");
      await expect(page).toBeInViewport();

      const wide = await zoomOf(page);
      await pointAndClick(window, viewer.getByTestId("pdf-zoom-out"));
      await expect.poll(() => zoomOf(page)).toBeLessThan(wide);
      await capture(window, `pdf-zoomed-out-${language}`);

      // Find's arrows go on to the next page that has the word, and back.
      await pointAndClick(window, viewer.getByTestId("pdf-find"));
      await viewer.getByTestId("pdf-find-field").fill("harbour");
      const found = viewer.getByTestId("pdf-find-count");
      const at = (current: number) => t("editor.find.count", { current, total: 3 });
      await expect(found).toHaveText(at(1));
      await pointAndClick(window, viewer.getByTestId("pdf-find-next"));
      await expect(found).toHaveText(at(2));
      await expect(viewer.locator('[data-page-number="2"]')).toBeInViewport();
      await pointAndClick(window, viewer.getByTestId("pdf-find-next"));
      await pointAndClick(window, viewer.getByTestId("pdf-find-previous"));
      await expect(found).toHaveText(at(2));
      await capture(window, `pdf-found-${language}`);
      await window.keyboard.press("Escape");
      await expect(viewer.getByTestId("pdf-find-bar")).toHaveCount(0);

      // Beside a Note, narrow: the zoom is in ⋯, and does the same there.
      await setWindowSize(app, window, 1440, 700);
      await openFromAll(window, "Tides");
      await openDocumentBeside(window, "Harbour guide");
      await expect(window.getByTestId("tab-group")).toHaveCount(2);
      // Folded away on macOS, the sidebar leaves the first group the traffic lights' room, and the
      // zoom fits in the header.
      await setSidebarShown(window, true);
      await motionSettled(window);
      // As narrow as the divider goes: the first group also holds the sidebar's button.
      const least = Number(await window.getByTestId("group-divider").getAttribute("aria-valuemin"));
      expect(least).toBeGreaterThanOrEqual(GROUP_MIN_WIDTH);
      await window.evaluate(async (first) => {
        const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        const groups = document.querySelector('[data-testid="tab-groups"]');
        if (!groups) throw new Error("No groups.");
        const room = groups.getBoundingClientRect().width - 1;
        await core.changeLayout("main", { type: "resize", widths: [first, room - first] });
      }, least);
      await expect.poll(() => widthOf(viewer)).toBeCloseTo(least, 0);
      await expect(viewer.getByTestId("pdf-zoom-in")).toBeHidden();
      const fromMore = async (id: string) => {
        await pointAndClick(window, viewer.getByTestId("document-file-menu"));
        const tool = window.getByTestId("document-file-actions").getByTestId(id);
        await expect(tool).toBeVisible();
        if (id === "pdf-menu-zoom-in") await capture(window, `pdf-narrow-menu-${language}`);
        await pointAndClick(window, tool);
        await expect(tool).toHaveCount(0);
      };
      await fromMore("pdf-menu-fit-width");
      await motionSettled(window);
      const fitted = await zoomOf(page);
      expect(fitted).toBeLessThanOrEqual(await widthOf(viewer));
      await fromMore("pdf-menu-zoom-in");
      await expect.poll(() => zoomOf(page)).toBeGreaterThan(fitted);
      const larger = await zoomOf(page);
      await fromMore("pdf-menu-zoom-out");
      await expect.poll(() => zoomOf(page)).toBeLessThan(larger);
      await fromMore("pdf-menu-fit-width");
      await expect.poll(() => zoomOf(page)).toBe(fitted);
    } finally {
      await app.close();
    }
  });

  // protects=a comment on a Document's words, its outline, links and pictures, a web page's address and a sheet's cells by command; fails_when=Cancel keeps words, a changed comment is lost, an entry goes elsewhere, or a command does nothing.
  test(`a comment, the outline, a link, a picture, an address and cells (${language})`, async () => {
    test.setTimeout(150_000);
    const { app, window } = await launchApp(dataDir, { web: port });
    try {
      await setWindowSize(app, window, 1024, 700);
      await dismissChatSetup(window);
      await setLanguage(window, language);
      await interceptOpenExternal(app);
      await catchCopies(window);
      await addDocuments(
        window,
        ["Harbour costs.md", "Update.pptx", "Revenue.xlsx", "Risks.docx"].map((name) =>
          join(sources, name),
        ),
      );
      const viewer = window.getByTestId("viewer").last();

      const address = `http://127.0.0.1:${port}/tea`;
      await window.getByTestId("plus-menu").click();
      await window.getByTestId("plus-more").click();
      await window.getByTestId("plus-add-web-page").click();
      const dialog = window.getByTestId("add-web-page-dialog");
      await dialog.getByTestId("add-web-page-addresses").fill(address);
      await dialog.getByTestId("add-web-page-confirm").click();
      await expect(dialog).toBeHidden();
      await expect
        .poll(async () =>
          (await coreOf(window)).evaluate(async (core) =>
            (await core.listDocuments()).some((each) => each.web && each.status === "ready"),
          ),
        )
        .toBe(true);

      // A comment on words: Cancel keeps none of it, Save keeps it, a click on it opens it again.
      await openDocumentFromAll(window, "Harbour costs");
      const costs = await documentIdOf(window, "Harbour costs");
      const comments = async () =>
        (await coreOf(window)).evaluate(
          async (core, id) => (await core.listAnnotations(id)).map((each) => each.note),
          costs,
        );
      const words = "A contingency of 4% is held";
      await slideSelect(window, viewer.locator("p").filter({ hasText: words }).first(), words);
      await pointAndClick(window, window.getByTestId("viewer-selection-note"));
      const comment = window.getByTestId("annotation-note");
      const field = comment.getByTestId("annotation-note-field");
      await expect(field).toBeFocused();
      await window.keyboard.type("Not this");
      await pointAndClick(window, comment.getByTestId("annotation-note-cancel"));
      await expect(field).toHaveCount(0);
      expect(await comments()).toEqual([null]);
      await pointAndClick(window, comment.getByTestId("annotation-note-start"));
      await expect(field).toHaveValue("");
      await window.keyboard.type("问一下风险登记表。");
      await pointAndClick(window, comment.getByTestId("annotation-note-save"));
      await expect.poll(comments).toEqual(["问一下风险登记表。"]);
      await capture(window, `comment-saved-${language}`);
      await pointAndClick(window, comment.getByTestId("annotation-note-text"));
      await expect(field).toHaveValue("问一下风险登记表。");
      await window.keyboard.press("End");
      await window.keyboard.type(" Asked.");
      await pointAndClick(window, comment.getByTestId("annotation-note-save"));
      await expect.poll(comments).toEqual(["问一下风险登记表。 Asked."]);
      await pointAndClick(window, comment.getByTestId("annotation-delete"));
      await expect(comment).toHaveCount(0);
      await expect.poll(comments).toEqual([]);
      await expect(window.getByTestId("undo-message")).toHaveText(t("annotations.deleted"));
      await pointAndClick(window, window.getByTestId("undo-action"));
      await expect.poll(comments).toEqual(["问一下风险登记表。 Asked."]);

      // Its link opens in the browser, its picture over the window.
      await pointAndClick(window, viewer.getByRole("link", { name: "the port's tariff" }));
      await expect.poll(() => urlsOpened(app)).toEqual(["https://tariff.example/harbour"]);
      await pointAndClick(window, viewer.getByRole("button", { name: "The quay at dawn" }));
      await expect(window.getByTestId("picture-viewer")).toBeVisible();
      await capture(window, `markdown-picture-${language}`);
      await window.keyboard.press("Escape");
      await expect(window.getByTestId("picture-viewer")).toBeHidden();

      await goByOutline(
        viewer,
        "Dredging",
        viewer.getByRole("heading", { name: "Dredging", exact: true }),
      );
      await capture(window, `markdown-outline-${language}`);
      // The last heading, which the end of the file keeps from the top, is still the one marked.
      await goByOutline(
        viewer,
        "Handover",
        viewer.getByRole("heading", { name: "Handover", exact: true }),
      );
      await hideOutline(viewer);

      // The highlights of one colour in the whole Library become a Note.
      const colour = t("annotations.colour.yellow").toLowerCase();
      await runCommand(
        window,
        "annotations.collectColour.yellow",
        t("annotations.collect.colour", { colour }),
      );
      await expect(noteShown(window).locator("blockquote").first()).toContainText(words);
      await expect(noteShown(window)).toContainText("问一下风险登记表。 Asked.");
      await capture(window, `colour-collected-${language}`);

      await openDocumentBeside(window, "Update");
      await expect(viewer.locator('[data-slide="1"]')).toBeVisible();
      await goByOutline(viewer, "Pipeline by stage", viewer.locator('[data-slide="4"]'));
      await capture(window, `deck-outline-${language}`);
      await hideOutline(viewer);

      await openDocumentBeside(window, "Risks");
      const heading = "3.1 Limitations";
      await goByOutline(viewer, heading, viewer.locator(".docx-view p", { hasText: heading }));
      await capture(window, `word-outline-${language}`);
      await hideOutline(viewer);

      await openDocumentBeside(window, "Tea");
      await expect(viewer.getByTestId("viewer-web-title")).toBeVisible();
      await goByOutline(
        viewer,
        "Steeping times",
        viewer.getByRole("heading", { name: "Steeping times" }),
      );
      await capture(window, `web-outline-${language}`);
      await hideOutline(viewer);
      await runCommand(window, "document.copyAddress", t("webPages.copyAddress"));
      await expect.poll(() => copied(window)).toBe(address);

      // Cells held by the keys, copied and put in the Note beside from ⌘K.
      await openDocumentBeside(window, "Revenue");
      const cell = viewer.getByTestId("viewer-grid").locator('td[data-ref="B5"]');
      await pointAndClick(window, cell);
      await window.keyboard.press("Shift+ArrowRight");
      const clipboard = await stubClipboard(window);
      await runCommand(window, "viewer.range.copy", t("command.viewer.range.copy"));
      await expect
        .poll(async () => (await clipboard())["text/plain"])
        .toContain("£530,400\t£547,900");
      await pointAndClick(window, cell);
      await window.keyboard.press("Shift+ArrowRight");
      await runCommand(window, "viewer.range.addToNote", t("command.viewer.range.addToNote"));
      await expect(noteShown(window).locator("table").first()).toContainText("£547,900");
      await capture(window, `cells-in-note-${language}`);

      // Below the table's last row the keys go on from the cell pressed, not back into the table.
      const announced = viewer.getByTestId("viewer-selection-announce");
      await pointAndClick(window, viewer.getByTestId("viewer-grid").locator('td[data-ref="B12"]'));
      await window.keyboard.press("Shift+ArrowRight");
      await expect(announced).toContainText(
        t("viewer.selection.size", {
          rows: t("viewer.selection.size.rows.one"),
          columns: t("viewer.selection.size.columns", { count: "2" }),
        }),
      );
    } finally {
      await app.close();
    }
  });
}
