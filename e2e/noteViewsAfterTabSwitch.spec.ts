import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { Editor } from "@tiptap/core";
import type { CoreBridge } from "../src/core/api";
import { buildPdf } from "../tests/helpers/pdf";
import { gradientPng } from "../tests/helpers/png";
import {
  addDocuments,
  createDataFolder,
  dismissChatSetup,
  launchApp,
  mindWrittenBefore,
  newMind,
  pointAndClick,
  removeDataFolder,
  setWindowSize,
} from "./app";

/*
 * A Note's parts drawn by their own views, after its tab is shown again (#3188): showing a tab no
 * longer draws the Note a second time, so each part with a view of its own (a Citation and its
 * card, a table, a Chart, a picture, a Question and its Answer) must be there and work as it did,
 * with typing, Undo and Find. The Note's paragraphs are drawn once: an upgrade of the editor
 * library that brings the second drawing back fails here.
 */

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

const QUOTE = "Harbours publish the times of high water every 12 months.";
const TABLE = `<table><tr><th>Metric</th><th>2023</th><th>2024</th><th>2025</th></tr><tr><td>Revenue</td><td>289.4</td><td>301.2</td><td>330.6</td></tr><tr><td>Net income</td><td>41.2</td><td>45.0</td><td>52.3</td></tr></table>`;

const shownEditor = (window: Page) =>
  window.locator('[data-testid="tab-group"][data-focused] [data-testid="mind-editor"]:visible');

/** Pastes a picture file where the cursor is, as a screenshot pasted is. */
async function pastePicture(window: Page, path: string) {
  await window.evaluate(() => {
    const input = document.createElement("input");
    input.type = "file";
    input.dataset.testid = "picture-source";
    input.hidden = true;
    document.body.append(input);
  });
  await window.getByTestId("picture-source").setInputFiles([path]);
  await window.evaluate(() => {
    const input = document.querySelector<HTMLInputElement>('[data-testid="picture-source"]');
    const editor = document.querySelector('[data-testid="mind-editor"]');
    if (!input?.files || !editor) throw new Error("No file to paste, or no editor.");
    const transfer = new DataTransfer();
    for (const file of Array.from(input.files)) transfer.items.add(file);
    editor.dispatchEvent(
      new ClipboardEvent("paste", { clipboardData: transfer, bubbles: true, cancelable: true }),
    );
    input.remove();
  });
}

test("after Ctrl+Tab away and back, a Note's Citation, table, Chart, picture and Question are there and work, and typing, Undo and Find do", async () => {
  test.setTimeout(180_000);
  await writeFile(join(sources, "Tides.pdf"), buildPdf([{ lines: ["Harbour times", QUOTE] }]));
  const picture = join(sources, "Screenshot.png");
  await writeFile(picture, gradientPng());
  const { app, window } = await launchApp(dataDir);
  try {
    await dismissChatSetup(window);
    await setWindowSize(app, window, 1400, 900);
    await addDocuments(window, [join(sources, "Tides.pdf")]);
    const [tides] = await window.evaluate(() =>
      (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.listDocuments(),
    );

    await newMind(window);
    const editor = shownEditor(window);
    await editor.evaluate(
      (dom, content) => {
        (dom as unknown as { editor: Editor }).editor.commands.insertContentAt(0, content);
      },
      [
        {
          type: "paragraph",
          content: [
            { type: "text", text: "Harbours publish the times of high water." },
            {
              type: "citation",
              attrs: {
                passageId: "passage-1",
                documentId: tides?.id,
                documentName: "Tides",
                contentHash: tides?.contentHash,
                pageFrom: 1,
                pageTo: 1,
                location: null,
                quote: QUOTE,
                check: "found",
                checkReason: null,
              },
            },
          ],
        },
        { type: "paragraph", content: [{ type: "text", text: "Revenue by year" }] },
      ],
    );
    await pointAndClick(window, editor.getByText("Revenue by year"));
    await window.keyboard.press("End");
    await window.keyboard.press("Enter");
    await window.evaluate((html) => {
      const data = new DataTransfer();
      data.setData("text/html", html);
      data.setData("text/plain", "table");
      (document.activeElement ?? document.body).dispatchEvent(
        new ClipboardEvent("paste", { clipboardData: data, bubbles: true }),
      );
    }, TABLE);
    const grid = editor.locator("table");
    await expect(grid.locator("tr")).toHaveCount(3);
    const revenue = grid.locator("td").filter({ hasText: "Revenue" });
    await pointAndClick(window, revenue);
    await pointAndClick(window, revenue, { button: "right" });
    await pointAndClick(window, window.getByTestId("block-actions").getByTestId("chart.fromTable"));
    await expect(editor.getByTestId("chart").getByTestId("chart-point")).toHaveCount(6);
    await window.keyboard.press("ControlOrMeta+End");
    await pastePicture(window, picture);
    await expect(editor.getByTestId("mind-picture")).toHaveCount(1);
    await window.keyboard.press("ControlOrMeta+End");
    await window.keyboard.press("Enter");
    await window.keyboard.type("Tides follow the Moon.");

    const other = await mindWrittenBefore(window, "Harbour log", [
      { note: "The harbour log records the berth and the tide." },
      { question: "When is high water?", answer: "High water is twice a day." },
    ]);
    await window.evaluate(async (mindId) => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      await bridge.changeLayout("main", { type: "open", item: { kind: "mind", mindId } });
    }, other);
    await expect(shownEditor(window)).toContainText("When is high water?");
    await expect(shownEditor(window)).toContainText("High water is twice a day.");

    await window.evaluate(() => {
      const removed: MutationRecord[] = [];
      new MutationObserver((records) => removed.push(...records)).observe(document.body, {
        childList: true,
        subtree: true,
      });
      (globalThis as unknown as { removed: MutationRecord[] }).removed = removed;
    });
    await window.keyboard.press("Control+Tab");
    const note = shownEditor(window);
    await expect(note).toContainText("Tides follow the Moon.");
    // The editor's first drawing is the only one: a paragraph taken out of the shown editor after it
    // was in the page was drawn a second time.
    const drawnAgain = await note.evaluate(
      (editor) =>
        new Promise<number>((done) =>
          requestAnimationFrame(() =>
            requestAnimationFrame(() =>
              done(
                (globalThis as unknown as { removed: MutationRecord[] }).removed
                  .filter((record) => record.target === editor)
                  .flatMap((record) => [...record.removedNodes])
                  .filter((node) => node.nodeName === "P").length,
              ),
            ),
          ),
        ),
    );
    expect(drawnAgain).toBe(0);
    await expect(note.getByTestId("citation-chip")).toHaveCount(1);
    await expect(note.locator("table tr")).toHaveCount(3);
    await expect(note.getByTestId("chart").getByTestId("chart-point")).toHaveCount(6);
    await expect(note.getByTestId("mind-picture-image")).toBeVisible();
    expect(
      await note
        .getByTestId("mind-picture-image")
        .evaluate((image) => (image as HTMLImageElement).naturalWidth),
    ).toBeGreaterThan(0);

    await note.getByTestId("citation-chip").hover();
    const card = window.getByTestId("citation-card");
    await expect(card).toBeVisible();
    await expect(card).toContainText("Tides");
    await window.keyboard.press("Escape");
    await expect(card).toHaveCount(0);

    await pointAndClick(window, note.getByText("Tides follow the Moon."));
    await window.keyboard.press("End");
    await window.keyboard.type(" It comes twice a day.");
    await expect(note).toContainText("Tides follow the Moon. It comes twice a day.");
    await window.keyboard.press("ControlOrMeta+z");
    await expect(note).not.toContainText("It comes twice a day.");
    await expect(note).toContainText("Tides follow the Moon.");

    await window.keyboard.press("ControlOrMeta+F");
    await expect(window.getByTestId("find-field")).toBeFocused();
    await window.keyboard.type("Moon");
    await expect(window.getByTestId("find-count")).toHaveText("1 of 1");
    await expect(note.locator(".find-match--current")).toHaveText("Moon");
    await window.keyboard.press("Escape");

    await window.keyboard.press("Control+Tab");
    await expect(shownEditor(window)).toContainText("When is high water?");
    await expect(shownEditor(window)).toContainText("High water is twice a day.");
  } finally {
    await app.close();
  }
});

test("a Note's spaces stay as typed when another Note's tab closes while it is hidden, and Backspace before a Citation takes one character at a time (#5175)", async () => {
  await writeFile(join(sources, "Tides.pdf"), buildPdf([{ lines: ["Harbour times", QUOTE] }]));
  const { app, window } = await launchApp(dataDir);
  try {
    await dismissChatSetup(window);
    await setWindowSize(app, window, 1400, 900);
    await addDocuments(window, [join(sources, "Tides.pdf")]);
    const [tides] = await window.evaluate(() =>
      (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.listDocuments(),
    );
    const note = shownEditor(window);
    const said = () =>
      note.evaluate((dom) => (dom as unknown as { editor: Editor }).editor.state.doc.textContent);
    const tab = (name: string) => window.getByTestId("mind-tab").filter({ hasText: name });

    await newMind(window);
    await window.keyboard.type("Moon notes");
    await window.keyboard.press("Enter");
    await window.keyboard.type("Ships  wait.");
    await expect(tab("Moon notes")).toBeVisible();
    await newMind(window);
    await window.keyboard.type("Harbour list");
    await expect(tab("Harbour list")).toBeVisible();
    await pointAndClick(window, window.getByTestId("sidebar-home"));
    await expect(note).toHaveCount(0);
    await pointAndClick(window, tab("Harbour list").locator("..").getByTestId("tab-close"));
    await expect(tab("Harbour list")).toHaveCount(0);

    await pointAndClick(window, tab("Moon notes"));
    await pointAndClick(window, note.getByText("wait."));
    await window.keyboard.press("End");
    await window.keyboard.type("  Boats  leave. ");
    expect(await said()).toBe("Moon notesShips  wait.  Boats  leave. ");

    await note.evaluate(
      (dom, attrs) => {
        const { editor } = dom as unknown as { editor: Editor };
        editor.chain().focus("end").insertContent({ type: "citation", attrs }).run();
      },
      {
        passageId: "passage-1",
        documentId: tides?.id,
        documentName: "Tides",
        contentHash: tides?.contentHash,
        pageFrom: 1,
        pageTo: 1,
        location: null,
        quote: QUOTE,
        check: "found",
        checkReason: null,
      },
    );
    await expect(note.getByTestId("citation-chip")).toBeVisible();
    for (let press = 0; press < 4; press++) await window.keyboard.press("Backspace");
    await expect(note.getByTestId("citation-chip")).toHaveCount(0);
    expect(await said()).toBe("Moon notesShips  wait.  Boats  leav");
  } finally {
    await app.close();
  }
});

test("the cursor beside a Block that holds no text has the text's colour on the light and the dark theme", async () => {
  const { app, window } = await launchApp(dataDir);
  try {
    await dismissChatSetup(window);
    await newMind(window);
    const note = shownEditor(window);
    await note.evaluate((dom) => {
      const { editor } = dom as unknown as { editor: Editor };
      editor.chain().setContent("<hr><p>High water at noon.</p>").focus("end").run();
    });
    await window.keyboard.press(process.platform === "darwin" ? "Meta+ArrowUp" : "Control+Home");
    const cursor = note.locator(".ProseMirror-gapcursor");
    // It has no size of its own: the line is drawn after it.
    await expect(cursor).toHaveCSS("display", "block");
    for (const colorScheme of ["light", "dark"] as const) {
      await window.emulateMedia({ colorScheme });
      const [line, text] = await cursor.evaluate((el) => {
        const { color } = getComputedStyle(el.parentElement?.querySelector("p") ?? el);
        return [getComputedStyle(el, "::after").borderTopColor, color];
      });
      expect(line, colorScheme).toBe(text);
    }
  } finally {
    await app.close();
  }
});
