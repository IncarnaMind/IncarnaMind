import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { deflateRawSync } from "node:zlib";
import { expect, type Locator, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core";
import { openPackage, writeZip } from "../src/core/documents/formats/zip";
import type { Language } from "../src/core/language";
import { EMU_PER_PIXEL, MARGIN, PAPER } from "../src/core/pageDefaults";
import {
  afterEditorFocus,
  coreOf,
  createDataFolder,
  dismissChatSetup,
  launchApp,
  motionSettled,
  newMind,
  pointAndClick,
  removeDataFolder,
  runCommand,
  setLanguage,
  setWindowSize,
} from "./app";

const COPY = {
  en: {
    slash: "/table",
    insertTable: "Insert table…",
    gridDefault: "3 rows × 3 columns",
    grid2x2: "2 rows × 2 columns",
    grid4x2: "4 rows × 2 columns",
  },
  "zh-CN": {
    slash: "/表格",
    insertTable: "插入表格…",
    gridDefault: "3 行 × 3 列",
    grid2x2: "2 行 × 2 列",
    grid4x2: "4 行 × 2 列",
  },
} as const;

async function setAppearance(window: Page, appearance: "light" | "dark"): Promise<void> {
  await window.evaluate(
    (theme) =>
      (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.updateSettings({
        device: { appearance: theme },
      }),
    appearance,
  );
  await expect(window.locator("html")).toHaveAttribute("data-theme", appearance);
}

async function captureMatrix(
  app: Parameters<typeof setWindowSize>[0],
  window: Page,
  name: string,
  language: Language,
): Promise<void> {
  const folder = process.env.INCARNAMIND_SCREENSHOTS;
  if (!folder) return;
  await mkdir(folder, { recursive: true });
  for (const { width, height } of [
    { width: 1300, height: 780 },
    { width: 900, height: 720 },
  ]) {
    await setWindowSize(app, window, width, height);
    for (const theme of ["light", "dark"] as const) {
      await setAppearance(window, theme);
      await motionSettled(window);
      await window.screenshot({
        path: join(folder, `${name}-${language}-${theme}-${width}.png`),
        animations: "disabled",
      });
    }
  }
  await setAppearance(window, "light");
  await setWindowSize(app, window, 1300, 780);
  await motionSettled(window);
}

async function pasteSamplePng(window: Page, width = 420, height = 130): Promise<void> {
  await window.evaluate(
    async ({ w, h }) => {
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("No canvas context");
      ctx.fillStyle = "#e8eef5";
      ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = "#2b4263";
      ctx.fillRect(24, 68, Math.round(w * 0.52), 34);
      ctx.fillStyle = "#334155";
      ctx.font = "16px system-ui, sans-serif";
      ctx.fillText("07:40 passenger count — 42 riders", 24, 38);
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
      if (!blob) throw new Error("PNG creation failed");
      const editor = document.querySelector('[data-testid="mind-editor"]');
      if (!editor) throw new Error("No editor");
      const data = new DataTransfer();
      data.items.add(new File([blob], "passengers.png", { type: "image/png" }));
      editor.dispatchEvent(
        new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }),
      );
    },
    { w: width, h: height },
  );
}

const pictureAttrs = (image: Locator) =>
  image.evaluate((el) => {
    const img = el as HTMLImageElement;
    const rect = img.getBoundingClientRect();
    return {
      width: Number(img.getAttribute("width")),
      height: Number(img.getAttribute("height")),
      renderedWidth: Math.round(rect.width),
      renderedHeight: Math.round(rect.height),
      alt: img.alt,
    };
  });

let dataDir: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
});

for (const language of ["en", "zh-CN"] as const) {
  test(`picture description Esc/Enter, Word table grid picker, and picture corner/keyboard resize round-trip (${language})`, async () => {
    const words = COPY[language];
    const running = await launchApp(dataDir);
    const { app, window } = running;
    try {
      await dismissChatSetup(window);
      await setLanguage(window, language);
      await setWindowSize(app, window, 1300, 780);
      await newMind(window);
      const editor = window.getByTestId("mind-editor");
      await pointAndClick(window, editor);
      await afterEditorFocus(window);

      // /table opens Word's grid picker; arrows + Enter pick exact rows and columns.
      await window.keyboard.type(words.slash);
      await expect(window.getByTestId("slash-item-table")).toHaveAttribute("aria-selected", "true");
      await window.keyboard.press("Enter");
      const picker = window.getByTestId("table-grid-picker");
      await expect(picker).toBeVisible();
      await expect(window.getByTestId("table-grid-size")).toHaveText(words.gridDefault);
      await window.keyboard.press("ArrowLeft");
      await window.keyboard.press("ArrowUp");
      await expect(window.getByTestId("table-grid-size")).toHaveText(words.grid2x2);
      await captureMatrix(app, window, "table-grid", language);
      await window.keyboard.press("Enter");
      await expect(picker).toBeHidden();
      const firstTable = editor.locator("table").first();
      await expect(firstTable.locator("tr")).toHaveCount(2);
      await expect(firstTable.locator("tr").first().locator("th")).toHaveCount(2);
      const savedTableWidth = Math.round((await firstTable.boundingBox())?.width ?? 0);

      // Esc and Tab both close the grid picker and return focus to the editor without adding a table.
      await window.keyboard.type("Crossing");
      await window.keyboard.press("ArrowDown");
      await window.keyboard.press("ArrowDown");
      await window.keyboard.type(words.slash);
      await window.keyboard.press("Enter");
      await expect(picker).toBeVisible();
      await window.keyboard.press("Escape");
      await expect(picker).toBeHidden();
      await expect(editor).toBeFocused();
      await expect(editor.locator("table")).toHaveCount(1);

      await window.keyboard.type(words.slash);
      await window.keyboard.press("Enter");
      await expect(picker).toBeVisible();
      await window.keyboard.press("Tab");
      await expect(picker).toBeHidden();
      await expect(editor).toBeFocused();
      await expect(editor.locator("table")).toHaveCount(1);

      // Opening the grid picker from ⌘K while Search is focused returns focus to Search on Esc and Shift+Tab.
      const searchButton = window.getByTestId("sidebar-search");
      await searchButton.focus();
      await window.keyboard.press("Enter");
      await expect(window.getByTestId("palette")).toBeVisible();
      await window.getByTestId("palette-search").fill(words.insertTable);
      await window
        .getByTestId("palette-item")
        .filter({ hasText: words.insertTable })
        .first()
        .click();
      await expect(picker).toBeVisible();
      await window.keyboard.press("Escape");
      await expect(picker).toBeHidden();
      await expect(searchButton).toBeFocused();

      await searchButton.focus();
      await window.keyboard.press("Enter");
      await expect(window.getByTestId("palette")).toBeVisible();
      await window.getByTestId("palette-search").fill(words.insertTable);
      await window
        .getByTestId("palette-item")
        .filter({ hasText: words.insertTable })
        .first()
        .click();
      await expect(picker).toBeVisible();
      await window.keyboard.press("Shift+Tab");
      await expect(picker).toBeHidden();
      await expect(searchButton).toBeFocused();

      // ⌘K Insert table… opens the same grid picker; hovering and clicking inserts 4 × 2.
      await pointAndClick(window, editor.locator("p").last());
      await afterEditorFocus(window);
      await runCommand(window, "table.insert", words.insertTable);
      await expect(picker).toBeVisible();
      const cell42 = window.getByTestId("table-grid-cell-4-2");
      const cellBox = await cell42.boundingBox();
      if (!cellBox) throw new Error("Missing grid cell 4x2");
      await window.mouse.move(cellBox.x + 1, cellBox.y + 1);
      await window.mouse.move(cellBox.x + cellBox.width / 2, cellBox.y + cellBox.height / 2);
      await expect(window.getByTestId("table-grid-size")).toHaveText(words.grid4x2);
      await cell42.click();
      await expect(picker).toBeHidden();
      const secondTable = editor.locator("table").nth(1);
      await expect(secondTable.locator("tr")).toHaveCount(4);
      await expect(secondTable.locator("tr").first().locator("th")).toHaveCount(2);

      // Remove the second table so the Note stays tidy for the picture checks.
      await window.keyboard.press("ControlOrMeta+z");
      await expect(editor.locator("table")).toHaveCount(1);

      // Picture description: Esc discards draft and returns focus to selected picture; Enter/blur saves.
      await pointAndClick(window, editor.locator("p").last());
      await afterEditorFocus(window);
      await pasteSamplePng(window, 420, 130);
      const picture = editor.getByTestId("mind-picture").first();
      const image = editor.getByTestId("mind-picture-image").first();
      await expect(picture).toBeVisible();

      // An unselected block picture with no description has no extra vertical baseline gap under it.
      const [figureBox, imgBox] = await Promise.all([picture.boundingBox(), image.boundingBox()]);
      if (!figureBox || !imgBox) throw new Error("Missing picture or image bounding box");
      expect(Math.abs(figureBox.height - imgBox.height)).toBeLessThanOrEqual(1);

      await pointAndClick(window, image);
      await expect(picture).toHaveAttribute("data-picture-selected", "true");

      // Corner handles appear when selected.
      for (const corner of ["nw", "ne", "sw", "se"]) {
        await expect(picture.getByTestId(`picture-resize-${corner}`)).toBeVisible();
      }
      await captureMatrix(app, window, "picture-selected", language);

      // Type a draft description and press Esc: draft is discarded, focus returns to the picture (never BODY).
      const altInput = picture.getByTestId("picture-alt");
      await pointAndClick(window, altInput);
      await altInput.fill("Check the east gate sensor");
      await altInput.press("Escape");
      await expect(picture).toHaveAttribute("data-picture-selected", "true");
      await expect(image).toBeFocused();
      expect((await pictureAttrs(image)).alt).toBe("");
      await captureMatrix(app, window, "picture-alt-escape", language);

      // Enter saves description and returns focus to the picture.
      await pointAndClick(window, altInput);
      await altInput.fill("East gate sensor");
      await altInput.press("Enter");
      await expect(image).toBeFocused();
      expect((await pictureAttrs(image)).alt).toBe("East gate sensor");

      // Editing an existing description and pressing Esc restores the earlier text.
      await pointAndClick(window, altInput);
      await altInput.fill("Accidental overwrite");
      await altInput.press("Escape");
      await expect(image).toBeFocused();
      expect((await pictureAttrs(image)).alt).toBe("East gate sensor");

      // Leaving the field (blur) saves the updated description.
      await pointAndClick(window, altInput);
      await altInput.fill("Saved on blur");
      await pointAndClick(window, firstTable.locator("th").first());
      expect((await pictureAttrs(image)).alt).toBe("Saved on blur");

      // Pressing and releasing a resize handle without moving writes no size and adds no Undo step.
      await pointAndClick(window, image);
      const beforeDrag = await pictureAttrs(image);
      const seHandle = picture.getByTestId("picture-resize-se");
      const seBox = await seHandle.boundingBox();
      if (!seBox) throw new Error("Missing SE resize handle");
      await window.mouse.move(seBox.x + seBox.width / 2, seBox.y + seBox.height / 2);
      await window.mouse.down();
      await window.mouse.up();
      await expect(picture.getByTestId("picture-size-badge")).toHaveCount(0);
      expect(await pictureAttrs(image)).toEqual(beforeDrag);

      // Drag bottom-right corner handle to shrink while keeping aspect ratio, and Undo restores it.
      await window.mouse.move(seBox.x + seBox.width / 2, seBox.y + seBox.height / 2);
      await window.mouse.down();
      await window.mouse.move(seBox.x + seBox.width / 2 - 120, seBox.y + seBox.height / 2, {
        steps: 6,
      });
      await expect(picture.getByTestId("picture-size-badge")).toBeVisible();
      await window.mouse.up();
      const afterDrag = await pictureAttrs(image);
      expect(afterDrag.width).toBeLessThan(beforeDrag.width - 80);
      expect(afterDrag.width / afterDrag.height).toBeCloseTo(
        beforeDrag.width / beforeDrag.height,
        1,
      );
      await captureMatrix(app, window, "picture-resized", language);

      // ⌘Z undoes the drag resize in one step.
      await window.keyboard.press("ControlOrMeta+z");
      await expect.poll(async () => (await pictureAttrs(image)).width).toBe(beforeDrag.width);

      // Keyboard resize via corner slider handle (ArrowLeft × 3) keeps aspect ratio.
      await pointAndClick(window, image);
      await seHandle.focus();
      await window.keyboard.press("ArrowLeft");
      await window.keyboard.press("ArrowLeft");
      await window.keyboard.press("ArrowLeft");
      const afterKeys = await pictureAttrs(image);
      expect(afterKeys.width).toBe(beforeDrag.width - 72);
      expect(afterKeys.width / afterKeys.height).toBeCloseTo(
        beforeDrag.width / beforeDrag.height,
        1,
      );

      // Export to Word (.docx) and re-import: resized picture size survives round-trip.
      const core = await coreOf(window);
      const mindId = await core.evaluate(async (c) => (await c.listMinds())[0]?.id ?? "");
      const exported = await core.evaluate(async (c, id) => {
        const result = await c.exportMind(id, { format: "docx" });
        return Array.from(result.data);
      }, mindId);
      const docxPath = join(dataDir, `resized-${language}.docx`);
      await writeFile(docxPath, Buffer.from(exported));
      const importedId = await core.evaluate(async (c, filePath) => {
        const imported = await c.importWordFile({ path: filePath, origin: "own" });
        if (!imported.ok) throw new Error(`Import refused: ${imported.refusal}`);
        return imported.mind.id;
      }, docxPath);
      await window.locator(`[data-testid="mind-list-item"][data-mind-id="${importedId}"]`).click();
      const importedImg = window.getByTestId("mind-editor").locator("img.mind-image").first();
      await expect(importedImg).toBeVisible();
      const roundTripped = await pictureAttrs(importedImg);
      expect(roundTripped.width).toBe(afterKeys.width);
      expect(roundTripped.height).toBe(afterKeys.height);

      // Selecting the re-imported Word picture exposes corner handles; resizing twice from the
      // keyboard keeps the handle focused and ⌘Z undoes both steps.
      await pointAndClick(window, importedImg);
      const importedHandle = window.getByTestId("mind-editor").getByTestId("picture-resize-se");
      await expect(importedHandle).toBeVisible();
      await importedHandle.focus();
      await window.keyboard.press("ArrowLeft");
      await expect(importedHandle).toBeFocused();
      await window.keyboard.press("ArrowLeft");
      await expect(importedHandle).toBeFocused();
      const afterImportedKeys = await pictureAttrs(importedImg);
      expect(afterImportedKeys.width).toBe(roundTripped.width - 48);
      await window.keyboard.press("ControlOrMeta+z");
      await window.keyboard.press("ControlOrMeta+z");
      await expect
        .poll(async () => (await pictureAttrs(importedImg)).width)
        .toBe(roundTripped.width);

      // Reopen the existing Note in a fresh app launch: picture and table keep their saved sizes.
      await app.close();

      const reopened = await launchApp(dataDir);
      try {
        await dismissChatSetup(reopened.window);
        await setWindowSize(reopened.app, reopened.window, 1300, 780);
        await reopened.window
          .locator(`[data-testid="mind-list-item"][data-mind-id="${mindId}"]`)
          .click();
        const reopenedEditor = reopened.window.getByTestId("mind-editor");
        const reopenedTable = reopenedEditor.locator("table").first();
        await expect(reopenedTable.locator("tr")).toHaveCount(2);
        await expect(reopenedTable.locator("tr").first().locator("th")).toHaveCount(2);
        const reopenedTableWidth = Math.round((await reopenedTable.boundingBox())?.width ?? 0);
        expect(Math.abs(reopenedTableWidth - savedTableWidth)).toBeLessThanOrEqual(2);
        const reopenedImg = reopenedEditor.getByTestId("mind-picture-image").first();
        await expect(reopenedImg).toBeVisible();
        const reopenedAttrs = await pictureAttrs(reopenedImg);
        expect(reopenedAttrs.width).toBe(afterKeys.width);
        expect(reopenedAttrs.height).toBe(afterKeys.height);
      } finally {
        await reopened.app.close();
      }
    } finally {
      await app.close().catch(() => undefined);
    }
  });
}

test("corner drags follow the drawn size at 900 px and 1300 px for oversized, ordinary, and undersized pictures", async () => {
  const running = await launchApp(dataDir);
  const { app, window } = running;
  try {
    await dismissChatSetup(window);
    await setWindowSize(app, window, 1300, 780);
    await newMind(window);
    const editor = window.getByTestId("mind-editor");
    for (const [w, h] of [
      [650, 130],
      [420, 130],
      [200, 200],
    ] as const) {
      await pointAndClick(window, editor.locator("p").last());
      await afterEditorFocus(window);
      await pasteSamplePng(window, w, h);
    }
    await expect(editor.getByTestId("mind-picture")).toHaveCount(3);

    const core = await coreOf(window);
    const mindId = await core.evaluate(async (c) => (await c.listMinds())[0]?.id ?? "");
    const exported = await core.evaluate(async (c, id) => {
      const result = await c.exportMind(id, { format: "docx" });
      return Array.from(result.data);
    }, mindId);

    const archive = openPackage(Uint8Array.from(exported));
    const names = archive.names();
    const docXml = new TextDecoder().decode(
      (await archive.read("word/document.xml")) ?? new Uint8Array(),
    );
    const fallbackSize = { cx: 10 * EMU_PER_PIXEL, cy: 10 * EMU_PER_PIXEL };
    const targetSizes = [
      { cx: 650 * EMU_PER_PIXEL, cy: 130 * EMU_PER_PIXEL },
      { cx: 420 * EMU_PER_PIXEL, cy: 130 * EMU_PER_PIXEL },
      fallbackSize,
    ];
    let extentIndex = 0;
    let extIndex = 0;
    const patchedXml = docXml
      .replace(/<w:pgSz[^>]*\/>/, `<w:pgSz w:w="${PAPER.a4.width}" w:h="${PAPER.a4.height}"/>`)
      .replace(
        /<w:pgMar[^>]*\/>/,
        `<w:pgMar w:top="${MARGIN}" w:right="${MARGIN}" w:bottom="${MARGIN}" w:left="${MARGIN}" w:header="720" w:footer="720" w:gutter="0"/>`,
      )
      .replace(/<wp:extent cx="\d+" cy="\d+"\/>/g, () => {
        const size = targetSizes[extentIndex++] ?? fallbackSize;
        return `<wp:extent cx="${size.cx}" cy="${size.cy}"/>`;
      })
      .replace(/<a:ext cx="\d+" cy="\d+"\/>/g, () => {
        const size = targetSizes[extIndex++] ?? fallbackSize;
        return `<a:ext cx="${size.cx}" cy="${size.cy}"/>`;
      });

    const entries = await Promise.all(
      names.map(async (name) => ({
        name,
        data:
          name === "word/document.xml"
            ? new TextEncoder().encode(patchedXml)
            : ((await archive.read(name)) ?? new Uint8Array()),
      })),
    );
    const docxPath = join(dataDir, "picture-bounds-a4.docx");
    await writeFile(
      docxPath,
      writeZip(entries, (data) => deflateRawSync(data)),
    );

    const importedId = await core.evaluate(async (c, filePath) => {
      const imported = await c.importWordFile({ path: filePath, origin: "own" });
      if (!imported.ok) throw new Error(`Import refused: ${imported.refusal}`);
      return imported.mind.id;
    }, docxPath);
    await window.locator(`[data-testid="mind-list-item"][data-mind-id="${importedId}"]`).click();

    const images = editor.locator("img.mind-image");
    await expect(images).toHaveCount(3);
    const wideImage = images.nth(0);
    const mediumImage = images.nth(1);
    const tinyImage = images.nth(2);

    const dragSe = async (img: Locator, dx: number) => {
      await img.scrollIntoViewIfNeeded();
      await pointAndClick(window, img);
      const handle = editor.getByTestId("picture-resize-se");
      await expect(handle).toBeVisible();
      const box = await handle.boundingBox();
      if (!box) throw new Error("Missing SE resize handle");
      const cx = box.x + box.width / 2;
      const cy = box.y + box.height / 2;
      await window.mouse.move(cx, cy);
      await window.mouse.down();
      await window.mouse.move(cx + dx, cy, { steps: 4 });
      await window.mouse.up();
    };

    for (const width of [900, 1300]) {
      await setWindowSize(app, window, width, 780);
      await motionSettled(window);

      // Oversized 650 x 130 A4 picture: outward drag keeps 650 x 130 saved; inward drag shrinks
      // visibly from the size drawn on screen and saves what the User saw.
      await expect.poll(async () => (await pictureAttrs(wideImage)).width).toBe(650);
      const wideBefore = await pictureAttrs(wideImage);
      if (width === 900) expect(wideBefore.renderedWidth).toBeLessThan(650);
      await dragSe(wideImage, 40);
      expect(await pictureAttrs(wideImage)).toMatchObject({ width: 650, height: 130 });

      await dragSe(wideImage, -20);
      const wideAfterIn = await pictureAttrs(wideImage);
      expect(Math.abs(wideAfterIn.width - (wideBefore.renderedWidth - 20))).toBeLessThanOrEqual(2);
      expect(Math.abs(wideAfterIn.renderedWidth - wideAfterIn.width)).toBeLessThanOrEqual(2);
      await window.keyboard.press("ControlOrMeta+z");
      await expect.poll(async () => (await pictureAttrs(wideImage)).width).toBe(650);

      // Ordinary 420 x 130 picture: both inward and outward drags follow pointer and save.
      const medBefore = await pictureAttrs(mediumImage);
      expect(medBefore.width).toBe(420);
      await dragSe(mediumImage, -40);
      const medSmaller = await pictureAttrs(mediumImage);
      expect(Math.abs(medSmaller.width - 380)).toBeLessThanOrEqual(2);
      await dragSe(mediumImage, 40);
      const medLarger = await pictureAttrs(mediumImage);
      expect(Math.abs(medLarger.width - 420)).toBeLessThanOrEqual(2);
      await window.keyboard.press("ControlOrMeta+z");
      await window.keyboard.press("ControlOrMeta+z");
      await expect.poll(async () => (await pictureAttrs(mediumImage)).width).toBe(420);

      // Undersized 10 x 10 picture (48 px minimum): inward drag stays 10 x 10; outward drag grows.
      await expect.poll(async () => (await pictureAttrs(tinyImage)).width).toBe(10);
      await dragSe(tinyImage, -20);
      expect(await pictureAttrs(tinyImage)).toMatchObject({ width: 10, height: 10 });
      await dragSe(tinyImage, 60);
      const tinyGrown = await pictureAttrs(tinyImage);
      expect(tinyGrown.width).toBeGreaterThanOrEqual(48);
      expect(Math.abs(tinyGrown.renderedWidth - tinyGrown.width)).toBeLessThanOrEqual(2);
      await window.keyboard.press("ControlOrMeta+z");
      await expect.poll(async () => (await pictureAttrs(tinyImage)).width).toBe(10);
    }

    // Positive keyboard step on 10 x 10 reaches the 48 px minimum.
    await pointAndClick(window, tinyImage);
    const tinyHandle = editor.getByTestId("picture-resize-se");
    await expect(tinyHandle).toBeVisible();
    await tinyHandle.focus();
    await window.keyboard.press("ArrowRight");
    await expect.poll(async () => (await pictureAttrs(tinyImage)).width).toBe(48);
    expect((await pictureAttrs(tinyImage)).height).toBe(48);
  } finally {
    await app.close().catch(() => undefined);
  }
});
