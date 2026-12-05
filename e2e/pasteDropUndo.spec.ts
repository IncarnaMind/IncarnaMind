import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { gradientPng } from "../tests/helpers/png";
import {
  afterEditorFocus,
  clickEndOf,
  createDataFolder,
  dismissChatSetup,
  frontMind,
  launchApp,
  newMind,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "./app";

/*
 * Pasting or dropping in a Note stands as its own Undo step: typing a list and pasting
 * Word HTML, dropping text, or pasting a picture right after leaves the typed words in
 * place on one Undo and restores the paste or drop on Redo.
 */

let dataDir: string;
let home: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  home = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(home);
});

const fieldReport = () =>
  readFile(join(__dirname, "../tests/fixtures/formats/word-clipboard-field-report.html"), "utf8");

async function pasteHtml(window: Page, html: string, plain: string): Promise<void> {
  await window.evaluate(
    ({ copiedHtml, copiedPlain }) => {
      const data = new DataTransfer();
      data.setData("text/html", copiedHtml);
      data.setData("text/plain", copiedPlain);
      (document.activeElement ?? document.body).dispatchEvent(
        new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }),
      );
    },
    { copiedHtml: html, copiedPlain: plain },
  );
}

/** Stages a file on a hidden input before typing so the paste fires within the capture window. */
async function stageImageFile(window: Page, filePath: string): Promise<void> {
  await window.evaluate(() => {
    const input = document.createElement("input");
    input.type = "file";
    input.dataset.testid = "paste-picture-source";
    input.hidden = true;
    document.body.append(input);
  });
  await window.getByTestId("paste-picture-source").setInputFiles([filePath]);
}

async function pasteStagedImage(window: Page): Promise<void> {
  await window.evaluate(() => {
    const input = document.querySelector<HTMLInputElement>('[data-testid="paste-picture-source"]');
    const editor = document.querySelector('[data-testid="mind-editor"]');
    if (!input?.files || !editor) throw new Error("Missing picture input or editor.");
    const transfer = new DataTransfer();
    for (const file of Array.from(input.files)) transfer.items.add(file);
    editor.dispatchEvent(
      new ClipboardEvent("paste", { clipboardData: transfer, bubbles: true, cancelable: true }),
    );
    input.remove();
  });
}

async function dropText(window: Page, text: string): Promise<void> {
  await window.evaluate((dropped) => {
    const editor = document.querySelector('[data-testid="mind-editor"]');
    const target = editor?.querySelector("p:last-of-type") ?? editor;
    if (!editor || !target) throw new Error("Missing editor.");
    target.scrollIntoView({ block: "center" });
    const rect = target.getBoundingClientRect();
    const data = new DataTransfer();
    data.setData("text/plain", dropped);
    editor.dispatchEvent(
      new DragEvent("drop", {
        bubbles: true,
        cancelable: true,
        dataTransfer: data,
        clientX: rect.left + Math.min(rect.width - 2, 40),
        clientY: rect.top + Math.min(rect.height / 2, 10),
      }),
    );
  }, text);
}

for (const language of ["en", "zh-CN"] as const) {
  // protects=typing a list and pasting Word HTML, dropping text, or pasting a picture right after keeps the typed text on one Undo and restores the paste or drop on Redo; fails_when=one Undo removes both the typed list and the paste/drop/picture together
  test(`type then paste Word HTML, drop text, and paste a picture each undo alone (${language})`, async () => {
    const copy =
      language === "en"
        ? {
            title: "Harbour notes",
            lead: "The harbour handled 1,240 ship calls in 2025.",
            item: "Review the timetable",
            pastedNeedle: "Reject gaps longer than a month.",
            dropped: "Dropped remark",
            typedBeforePicture: "Survey map below",
          }
        : {
            title: "港口笔记",
            lead: "2025 年港口接待了 1,240 次靠港。",
            item: "核对渡轮时刻表",
            pastedNeedle: "Reject gaps longer than a month.",
            dropped: "拖入的备注",
            typedBeforePicture: "下方为测绘图",
          };

    const report = await fieldReport();
    const pngPath = join(dataDir, "site-map.png");
    await writeFile(pngPath, gradientPng());

    const { app, window } = await launchApp(dataDir, { home });
    try {
      await dismissChatSetup(window);
      await setLanguage(window, language);
      await setWindowSize(app, window, 1280, 800);
      await newMind(window, { title: true });
      const editor = frontMind(window).getByTestId("mind-editor");
      await pointAndClick(window, editor);
      await afterEditorFocus(window);

      await window.keyboard.type(copy.title);
      await window.keyboard.press("Enter");
      await window.keyboard.type(copy.lead);
      await window.keyboard.press("Enter");
      await window.keyboard.type(`- ${copy.item}`);
      await expect(editor.locator("ul > li")).toContainText(copy.item);

      await pasteHtml(window, report, "Field Report: Northern Estuary");
      await expect(editor).toContainText(copy.pastedNeedle);
      await expect(editor).toContainText(copy.item);

      await window.keyboard.press("ControlOrMeta+z");
      await expect(editor).not.toContainText(copy.pastedNeedle);
      await expect(editor.locator("ul > li")).toContainText(copy.item);

      await window.keyboard.press("ControlOrMeta+Shift+z");
      await expect(editor).toContainText(copy.pastedNeedle);
      await expect(editor).toContainText(copy.item);

      await window.keyboard.press("Enter");
      await window.keyboard.type("Draft: ");
      await dropText(window, copy.dropped);
      await expect(editor).toContainText(copy.dropped);
      await window.keyboard.press("ControlOrMeta+z");
      await expect(editor).not.toContainText(copy.dropped);
      await expect(editor).toContainText("Draft:");
      await window.keyboard.press("ControlOrMeta+Shift+z");
      await expect(editor).toContainText(copy.dropped);

      await stageImageFile(window, pngPath);
      await pointAndClick(window, editor.locator("p").last());
      await window.keyboard.press("End");
      await window.keyboard.press("Enter");
      await window.keyboard.type(copy.typedBeforePicture);
      await pasteStagedImage(window);
      await expect(editor.getByTestId("mind-picture")).toHaveCount(1);

      await window.keyboard.press("ControlOrMeta+z");
      await expect(editor.getByTestId("mind-picture")).toHaveCount(0);
      await expect(editor).toContainText(copy.typedBeforePicture);

      await window.keyboard.press("ControlOrMeta+Shift+z");
      await expect(editor.getByTestId("mind-picture")).toHaveCount(1);
      await expect(editor).toContainText(copy.typedBeforePicture);

      await clickEndOf(window, editor.locator("p").last());
      await window.keyboard.press("Enter");
      await window.keyboard.type("Draft");
      await window.keyboard.press("Shift+ArrowLeft");
      await window.keyboard.press("ControlOrMeta+x");
      await expect(editor.locator("p").last()).toHaveText("Draf");
      await window.keyboard.press("ControlOrMeta+z");
      await expect(editor.locator("p").last()).toHaveText("Draft");

      await clickEndOf(window, editor.locator("p").last());
      await window.keyboard.press("Enter");
      await window.keyboard.type("Plain ");
      await window.keyboard.press("ControlOrMeta+b");
      await window.keyboard.type("bold");
      await expect(editor.locator("p").last()).toHaveText("Plain bold");
      await window.keyboard.press("ControlOrMeta+z");
      await expect(editor.locator("p").last()).toHaveText("Plain ");
    } finally {
      await app.close();
    }
  });

  // protects=typing title, sentence, /table, Crossing, Tab, Riders and pressing Undo removes only Riders while keeping Crossing, the table, the sentence and the title (and Redo brings Riders back); fails_when=one Undo removes the title, sentence and table together
  test(`inserting /table and moving between cells with Tab undo one step at a time (${language})`, async () => {
    const copy =
      language === "en"
        ? {
            title: "October Ferry Brief",
            lead: "The north quay holds 42 boats and the south quay holds 19 boats.",
          }
        : {
            title: "十月渡轮运行简报",
            lead: "北码头可停靠 42 艘船，南码头可停靠 19 艘船。",
          };

    const { app, window } = await launchApp(dataDir, { home });
    try {
      await dismissChatSetup(window);
      await setLanguage(window, language);
      await setWindowSize(app, window, 900, 720);
      await newMind(window, { title: true });
      const editor = frontMind(window).getByTestId("mind-editor");
      await pointAndClick(window, editor);
      await afterEditorFocus(window);

      await window.keyboard.type(copy.title);
      await window.keyboard.press("Enter");
      await window.keyboard.type(copy.lead);
      await window.keyboard.press("Enter");
      await window.keyboard.type("/table");
      await expect(window.getByTestId("slash-item-table")).toHaveAttribute("aria-selected", "true");
      await window.keyboard.press("Enter");
      await expect(editor.locator("table")).toHaveCount(1);

      await window.keyboard.type("Crossing");
      await window.keyboard.press("Tab");
      await window.keyboard.type("Riders");
      await expect(editor.locator("table")).toContainText("Crossing");
      await expect(editor.locator("table")).toContainText("Riders");

      await window.keyboard.press("ControlOrMeta+z");
      await expect(editor.locator("table")).not.toContainText("Riders");
      await expect(editor.locator("table")).toContainText("Crossing");
      await expect(editor).toContainText(copy.lead);
      await expect(editor).toContainText(copy.title);

      await window.keyboard.press("ControlOrMeta+Shift+z");
      await expect(editor.locator("table")).toContainText("Riders");

      await window.keyboard.press("ControlOrMeta+z");
      await expect(editor.locator("table")).not.toContainText("Riders");
      await expect(editor.locator("table")).toContainText("Crossing");

      await window.keyboard.press("ControlOrMeta+z");
      await expect(editor.locator("table")).toHaveCount(1);
      await expect(editor.locator("table")).not.toContainText("Crossing");
      await expect(editor).toContainText(copy.lead);
      await expect(editor).toContainText(copy.title);

      await window.keyboard.press("ControlOrMeta+z");
      await expect(editor.locator("table")).toHaveCount(0);
      await expect(editor).toContainText(copy.lead);
      await expect(editor).toContainText(copy.title);

      await clickEndOf(window, editor.locator("p").last());
      await window.keyboard.press("Enter");
      await window.keyboard.type("Tides ");
      await window.keyboard.type("/footnote");
      await expect(window.getByTestId("slash-item-footnote")).toHaveAttribute(
        "aria-selected",
        "true",
      );
      await window.keyboard.press("Enter");
      const popover = window.getByTestId("footnote-popover");
      const footnoteField = popover.getByTestId("footnote-text");
      await expect(popover).toBeVisible();
      await window.keyboard.press("Escape");
      await expect(popover).toHaveCount(0);
      await window.keyboard.press("ControlOrMeta+z");
      await expect(editor.getByTestId("footnote-marker")).toHaveCount(0);
      await expect(editor).toContainText("Tides /footnote");
      await window.keyboard.press("ControlOrMeta+Shift+z");
      await expect(editor.getByTestId("footnote-marker")).toHaveCount(1);
      await editor.getByTestId("footnote-marker").first().click();
      await expect(footnoteField).toBeFocused();
      await window.keyboard.type("Moon tide");
      await window.keyboard.press("Escape");
      await expect(popover).toHaveCount(0);
      await editor.getByTestId("footnote-marker").first().click();
      await expect(footnoteField).toBeFocused();
      await window.keyboard.type("s");
      await window.keyboard.press("ArrowLeft");
      await window.keyboard.type("!");
      await expect(footnoteField).toHaveText("Moon tide!s");
      await window.keyboard.press("ControlOrMeta+z");
      await expect(footnoteField).toHaveText("Moon tides");
    } finally {
      await app.close();
    }
  });
}

test("cancelled pinyin, pinyin after typing, /picture, and non-moving arrows keep exact Undo steps", async () => {
  const pngPath = join(dataDir, "tide-photo.png");
  await writeFile(pngPath, gradientPng());
  const { app, window } = await launchApp(dataDir, { home });
  try {
    await dismissChatSetup(window);
    await setWindowSize(app, window, 1000, 720);
    await newMind(window);
    const editor = frontMind(window).getByTestId("mind-editor");
    const line = editor.locator("h1, p").first();
    await pointAndClick(window, editor);
    await afterEditorFocus(window);
    const cdp = await window.context().newCDPSession(window);

    await window.keyboard.type("Draft");
    await expect(line).toHaveText("Draft");
    await window.keyboard.press("ControlOrMeta+z");
    await expect(line).toHaveText("");

    await cdp.send("Input.imeSetComposition", { text: "chao", selectionStart: 4, selectionEnd: 4 });
    await window.waitForTimeout(650);
    await cdp.send("Input.imeSetComposition", {
      text: "chaoxi",
      selectionStart: 6,
      selectionEnd: 6,
    });
    await cdp.send("Input.imeSetComposition", { text: "", selectionStart: 0, selectionEnd: 0 });
    await expect(line).toHaveText("");
    await window.keyboard.press("ControlOrMeta+Shift+z");
    await expect(line).toHaveText("Draft");

    await window.keyboard.press("ControlOrMeta+z");
    await expect(line).toHaveText("");
    await window.keyboard.type("Harbour ");
    await cdp.send("Input.imeSetComposition", { text: "chao", selectionStart: 4, selectionEnd: 4 });
    await window.waitForTimeout(650);
    await cdp.send("Input.imeSetComposition", {
      text: "chaoxi",
      selectionStart: 6,
      selectionEnd: 6,
    });
    await cdp.send("Input.insertText", { text: "潮汐" });
    await expect(line).toHaveText("Harbour 潮汐");
    await window.keyboard.press("ControlOrMeta+z");
    await expect(line).toHaveText("Harbour ");

    await clickEndOf(window, line);
    await window.keyboard.press("Enter");
    const secondLine = editor.locator("h1, p").nth(1);
    await window.keyboard.type("Tide /picture");
    await expect(window.getByTestId("slash-item-picture")).toHaveAttribute("aria-selected", "true");
    await window.evaluate(() => {
      const original = HTMLInputElement.prototype.click;
      HTMLInputElement.prototype.click = function () {
        if (this.type === "file") {
          this.dataset.testid = "picture-picker-input";
          HTMLInputElement.prototype.click = original;
          return;
        }
        return original.call(this);
      };
    });
    await window.keyboard.press("Enter");
    await window.getByTestId("picture-picker-input").setInputFiles(pngPath);
    await expect(editor.getByTestId("mind-picture")).toHaveCount(1);
    await expect(secondLine).toHaveText("Tide ");
    await window.keyboard.type("Caption");
    await expect(secondLine).toHaveText("Tide ");
    await expect(editor.locator("p").last()).toHaveText("Caption");
    await window.keyboard.press("ControlOrMeta+z");
    await expect(editor.locator("p").last()).toHaveText("");
    await window.keyboard.press("ControlOrMeta+z");
    await expect(editor.getByTestId("mind-picture")).toHaveCount(0);
    await expect(secondLine).toHaveText("Tide /picture");
    await window.keyboard.press("ControlOrMeta+Shift+z");
    await expect(editor.getByTestId("mind-picture")).toHaveCount(1);
    await expect(secondLine).toHaveText("Tide ");

    await newMind(window);
    const secondEditor = frontMind(window).getByTestId("mind-editor");
    const firstBlock = secondEditor.locator("h1, p").first();
    await pointAndClick(window, secondEditor);
    await afterEditorFocus(window);

    await window.keyboard.type("Draft");
    await window.keyboard.press("ArrowRight");
    await window.keyboard.type("!");
    await expect(firstBlock).toHaveText("Draft!");
    await window.keyboard.press("ControlOrMeta+z");
    await expect(firstBlock).toHaveText("");

    await window.keyboard.type("Tail");
    await window.keyboard.press("ArrowLeft");
    await window.keyboard.press("ArrowLeft");
    await window.keyboard.press("ArrowLeft");
    await window.keyboard.press("ArrowLeft");
    await window.keyboard.press("Delete");
    await window.keyboard.press("ArrowLeft");
    await window.keyboard.press("ArrowUp");
    await window.keyboard.type("S");
    await expect(firstBlock).toHaveText("Sail");
    await window.keyboard.press("ControlOrMeta+z");
    await expect(firstBlock).toHaveText("Tail");
  } finally {
    await app.close();
  }
});
