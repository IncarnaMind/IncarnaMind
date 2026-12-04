import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { gradientPng } from "../tests/helpers/png";
import {
  afterEditorFocus,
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

      // Paste Word HTML immediately after typing (within Yjs UndoManager's 500 ms capture window).
      await pasteHtml(window, report, "Field Report: Northern Estuary");
      await expect(editor).toContainText(copy.pastedNeedle);
      await expect(editor).toContainText(copy.item);

      // One Undo removes only the pasted Word HTML; the typed bullet item stays.
      await window.keyboard.press("ControlOrMeta+z");
      await expect(editor).not.toContainText(copy.pastedNeedle);
      await expect(editor.locator("ul > li")).toContainText(copy.item);

      // Redo brings the pasted Word HTML back.
      await window.keyboard.press("ControlOrMeta+Shift+z");
      await expect(editor).toContainText(copy.pastedNeedle);
      await expect(editor).toContainText(copy.item);

      // Drop text immediately after typing: Undo removes only the drop; Redo restores it.
      await window.keyboard.press("Enter");
      await window.keyboard.type("Draft: ");
      await dropText(window, copy.dropped);
      await expect(editor).toContainText(copy.dropped);
      await window.keyboard.press("ControlOrMeta+z");
      await expect(editor).not.toContainText(copy.dropped);
      await expect(editor).toContainText("Draft:");
      await window.keyboard.press("ControlOrMeta+Shift+z");
      await expect(editor).toContainText(copy.dropped);

      // Paste a picture immediately after typing: Undo removes only the picture; Redo restores it.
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
    } finally {
      await app.close();
    }
  });
}
