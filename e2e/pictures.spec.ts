import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { gradientPng } from "../tests/helpers/png";
import {
  afterEditorFocus,
  createDataFolder,
  dismissChatSetup,
  launchApp,
  newMind,
  pointAndClick,
  removeDataFolder,
  runCommand,
  setLanguage,
  setWindowSize,
} from "./app";

/*
 * Pictures in a Note (#1937): a screenshot pasted, a photo dropped and made
 * small, a HEIC read by the computer's own decoder, the description the User
 * writes for one, and Undo. As a person does it, through the editor.
 */
let dataDir: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
});

/** Keeps the window's picture for the pull request, when INCARNAMIND_SHOTS names a folder. */
async function shot(window: Page, name: string): Promise<void> {
  const folder = process.env.INCARNAMIND_SHOTS;
  if (folder) await window.screenshot({ path: join(folder, `${name}.png`) });
}

/** Opens a Note with the cursor in it, in a window of a fixed size. */
async function startNote(language: "en" | "zh-CN" = "en", width = 1280) {
  const running = await launchApp(dataDir);
  const { app, window } = running;
  await dismissChatSetup(window);
  await setLanguage(window, language);
  await setWindowSize(app, window, width, 700);
  await newMind(window);
  const editor = window.getByTestId("mind-editor");
  await pointAndClick(window, editor);
  await afterEditorFocus(window);
  return { ...running, editor };
}

/** A file on disk the window can be given, as a paste or a drop brings one. */
function writePicture(name: string, bytes: Buffer): string {
  const path = join(dataDir, name);
  writeFileSync(path, bytes);
  return path;
}

/** Gives the window these files, as a file input does, and takes it away again. */
async function loadFiles(window: Page, paths: string[]): Promise<void> {
  await window.evaluate(() => {
    const input = document.createElement("input");
    input.type = "file";
    input.multiple = true;
    input.dataset.testid = "picture-source";
    input.hidden = true;
    document.body.append(input);
  });
  await window.getByTestId("picture-source").setInputFiles(paths);
}

/** Pastes what was loaded where the cursor is. */
async function paste(window: Page): Promise<void> {
  await window.evaluate(() => {
    const input = document.querySelector<HTMLInputElement>('[data-testid="picture-source"]');
    const editor = document.querySelector('[data-testid="mind-editor"]');
    if (!input?.files || !editor) throw new Error("No files to paste, or no editor.");
    const transfer = new DataTransfer();
    for (const file of Array.from(input.files)) transfer.items.add(file);
    editor.dispatchEvent(
      new ClipboardEvent("paste", { clipboardData: transfer, bubbles: true, cancelable: true }),
    );
    input.remove();
  });
}

/** The kept picture in the editor: drawn size and the data URL it keeps. */
const keptPicture = (editor: Locator) =>
  editor
    .getByTestId("mind-picture-image")
    .first()
    .evaluate((image) => {
      const element = image as HTMLImageElement;
      return {
        src: element.src,
        width: element.naturalWidth,
        height: element.naturalHeight,
        alt: element.alt,
      };
    });

test("a screenshot pasted becomes a picture; its description is written in place, and ⌘Z takes each back", async () => {
  const { app, window, editor } = await startNote("en", 900);
  try {
    await shot(window, "pictures-before");
    // ⌘K reaches it too, as every command.
    await window.keyboard.press("ControlOrMeta+k");
    await expect(window.getByTestId("palette-search")).toBeFocused();
    await window.keyboard.type("picture");
    await expect(window.locator('[data-key="command:picture.insert"]')).toContainText(
      "Insert a picture…",
    );
    await window.keyboard.press("Escape");
    const png = writePicture("Screenshot 2026-10-30 at 09.41.png", gradientPng());
    await loadFiles(window, [png]);
    await paste(window);
    await expect(editor.getByTestId("mind-picture")).toHaveCount(1);
    expect((await keptPicture(editor)).src).toMatch(/^data:image\//);

    // ⌘Z takes the pasted picture back, as any other change.
    await pointAndClick(window, editor);
    await window.keyboard.press("ControlOrMeta+z");
    await expect(editor.getByTestId("mind-picture")).toHaveCount(0);

    // Pasted again, a click selects it and shows the line under it where the User describes it.
    await loadFiles(window, [png]);
    await paste(window);
    const picture = editor.getByTestId("mind-picture").first();
    await expect(picture).toBeVisible();
    await pointAndClick(window, picture);
    const alt = editor.getByTestId("picture-alt").first();
    await expect(alt).toBeVisible();
    await alt.fill("A chart of spring tides");
    await alt.press("Enter");
    expect((await keptPicture(editor)).alt).toBe("A chart of spring tides");
    await shot(window, "pictures-en-900");

    // ⌘Z takes the description back; the picture stays.
    await pointAndClick(window, editor);
    await window.keyboard.press("ControlOrMeta+z");
    await expect.poll(async () => (await keptPicture(editor)).alt).toBe("");
    await expect(editor.getByTestId("mind-picture")).toHaveCount(1);
  } finally {
    await app.close();
  }
});

test("typing after a picture inserted above another keeps both pictures", async () => {
  const { app, window, editor } = await startNote("en", 900);
  try {
    // Asked for beside the Enter that opens it, the chooser can lose to the key: a system dialog
    // opens instead, with no one to answer it (#1741). Asked for first, it is in place by then.
    const chooser = window.waitForEvent("filechooser", { timeout: 20000 }).catch(() => null);
    const png = writePicture("picture.png", gradientPng());
    await loadFiles(window, [png]);
    await paste(window);
    await expect(editor.getByTestId("mind-picture")).toHaveCount(1);

    await pointAndClick(window, editor.locator("p").first());
    await window.keyboard.type("/picture");
    // Enter runs the item the menu shows as chosen, and Picture is in sight from the first "/".
    await expect(window.getByTestId("slash-item-picture")).toHaveAttribute("aria-selected", "true");
    await window.keyboard.press("Enter");
    const opened = await chooser;
    if (!opened) throw new Error("The Picture item opened no file chooser.");
    await opened.setFiles(png);
    await expect(editor.getByTestId("mind-picture")).toHaveCount(2);
    await window.keyboard.type("Between pictures.");
    await expect(editor.getByTestId("mind-picture")).toHaveCount(2);
    await expect(editor.locator("p", { hasText: "Between pictures." })).toHaveCount(1);

    const again = window.waitForEvent("filechooser", { timeout: 20000 });
    await runCommand(window, "picture.insert", "Insert a picture…");
    await (await again).setFiles(png);
    await expect(editor.getByTestId("mind-picture")).toHaveCount(3);
    await pointAndClick(window, editor.locator("p", { hasText: "Between pictures." }));
    await window.keyboard.press("ControlOrMeta+z");
    await expect(editor.getByTestId("mind-picture")).toHaveCount(2);
    const order = await editor.evaluate((element) =>
      [...element.children].map((child) =>
        child.getAttribute("data-testid") === "mind-picture" ||
        child.querySelector('[data-testid="mind-picture"]')
          ? "PICTURE"
          : (child.textContent ?? "").trim(),
      ),
    );
    expect(order.slice(0, 4)).toEqual(["", "PICTURE", "Between pictures.", "PICTURE"]);
  } finally {
    await app.close();
  }
});

test("a picture inside a table cell stays within the cell", async () => {
  const { app, window, editor } = await startNote("en", 900);
  try {
    await window.keyboard.type("/table");
    await expect(window.getByTestId("slash-item-table")).toHaveAttribute("aria-selected", "true");
    await window.keyboard.press("Enter");
    await expect(window.getByTestId("table-grid-picker")).toBeVisible();
    await window.keyboard.press("Enter");
    const cell = editor.locator("table tr").first().locator("th, td").first();
    await pointAndClick(window, cell);
    const png = writePicture("wide.png", gradientPng(800));
    await loadFiles(window, [png]);
    await paste(window);
    const picture = cell.getByTestId("mind-picture-image");
    await expect(picture).toBeVisible();
    const cellBox = await cell.boundingBox();
    const pictureBox = await picture.boundingBox();
    if (!cellBox || !pictureBox) throw new Error("Missing cell or picture geometry");
    expect(pictureBox.width).toBeLessThanOrEqual(cellBox.width + 1);
  } finally {
    await app.close();
  }
});

test("a photo of about 20 MB dropped is made small enough to keep", async () => {
  // Making a 24-megapixel photo in the page, and reading it, takes a while on CI's runners.
  test.setTimeout(90_000);
  const { app, window, editor } = await startNote("zh-CN", 1600);
  try {
    const size = await window.evaluate(async () => {
      const canvas = document.createElement("canvas");
      canvas.width = 6000;
      canvas.height = 4000;
      const context = canvas.getContext("2d");
      if (!context) throw new Error("No canvas.");
      const image = context.createImageData(6000, 4000);
      const pixels = image.data;
      let seed = 7;
      for (let at = 0; at < pixels.length; at += 4) {
        seed = (seed * 1664525 + 1013904223) >>> 0;
        pixels[at] = seed & 0xff;
        pixels[at + 1] = (seed >>> 8) & 0xff;
        pixels[at + 2] = (seed >>> 16) & 0xff;
        pixels[at + 3] = 255;
      }
      context.putImageData(image, 0, 0);
      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, "image/jpeg", 0.92),
      );
      if (!blob) throw new Error("The photo wasn't made.");
      const target = document.querySelector('[data-testid="mind-editor"]');
      if (!target) throw new Error("No editor.");
      const transfer = new DataTransfer();
      transfer.items.add(new File([blob], "IMG_2204.jpg", { type: "image/jpeg" }));
      const box = target.getBoundingClientRect();
      target.dispatchEvent(
        new DragEvent("drop", {
          bubbles: true,
          cancelable: true,
          dataTransfer: transfer,
          clientX: box.x + 100,
          clientY: box.y + 40,
        }),
      );
      return blob.size;
    });
    // A photo of about 20 MB, as a phone or a camera makes it.
    expect(size).toBeGreaterThan(15 * 1024 * 1024);
    await expect(editor.getByTestId("mind-picture")).toHaveCount(1);
    const kept = await keptPicture(editor);
    expect(Math.max(kept.width, kept.height)).toBeLessThanOrEqual(1600);
    expect(kept.src.length).toBeLessThan(1_600_000);
    expect(kept.src).toMatch(/^data:image\/jpeg;/);
    // The description's line says what it is for, in Chinese.
    await pointAndClick(window, editor.getByTestId("mind-picture"));
    await expect(editor.getByTestId("picture-alt").first()).toHaveAttribute(
      "placeholder",
      "描述这张图片",
    );

    // A JPEG pasted, and a PNG dropped from the computer, are pictures too.
    await window.evaluate(async () => {
      const canvas = document.createElement("canvas");
      canvas.width = 320;
      canvas.height = 200;
      const context = canvas.getContext("2d");
      if (!context) throw new Error("No canvas.");
      context.fillStyle = "#336699";
      context.fillRect(0, 0, 320, 200);
      context.fillStyle = "#ffffff";
      context.fillRect(40, 40, 120, 60);
      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, "image/jpeg", 0.9),
      );
      if (!blob) throw new Error("The JPEG wasn't made.");
      const target = document.querySelector('[data-testid="mind-editor"]');
      if (!target) throw new Error("No editor.");
      const data = new DataTransfer();
      data.items.add(new File([blob], "chart.jpg", { type: "image/jpeg" }));
      target.dispatchEvent(
        new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }),
      );
    });
    await expect(editor.getByTestId("mind-picture")).toHaveCount(2);

    await loadFiles(window, [writePicture("Screenshot.png", gradientPng())]);
    await window.evaluate(() => {
      const input = document.querySelector<HTMLInputElement>('[data-testid="picture-source"]');
      const target = document.querySelector('[data-testid="mind-editor"]');
      if (!input?.files || !target) throw new Error("No files to drop, or no editor.");
      const transfer = new DataTransfer();
      for (const file of Array.from(input.files)) transfer.items.add(file);
      const box = target.getBoundingClientRect();
      target.dispatchEvent(
        new DragEvent("drop", {
          bubbles: true,
          cancelable: true,
          dataTransfer: transfer,
          clientX: box.x + 120,
          clientY: box.y + 60,
        }),
      );
      input.remove();
    });
    await expect(editor.getByTestId("mind-picture")).toHaveCount(3);
    await shot(window, "pictures-zh-1600");
  } finally {
    await app.close();
  }
});

test("typing above while a photo is made small keeps it where it was pasted", async () => {
  test.setTimeout(90_000);
  const { app, window, editor } = await startNote("en", 1280);
  try {
    await window.keyboard.type("One.");
    await window.keyboard.press("Enter");
    await window.keyboard.type("Two.");

    // A photo of many megabytes, pasted at the end of the Note, which takes a moment to be made small.
    await window.evaluate(async () => {
      const canvas = document.createElement("canvas");
      canvas.width = 6000;
      canvas.height = 4000;
      const context = canvas.getContext("2d");
      if (!context) throw new Error("No canvas.");
      const image = context.createImageData(6000, 4000);
      const pixels = image.data;
      let seed = 11;
      for (let at = 0; at < pixels.length; at += 4) {
        seed = (seed * 1664525 + 1013904223) >>> 0;
        pixels[at] = seed & 0xff;
        pixels[at + 1] = (seed >>> 8) & 0xff;
        pixels[at + 2] = (seed >>> 16) & 0xff;
        pixels[at + 3] = 255;
      }
      context.putImageData(image, 0, 0);
      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, "image/jpeg", 0.92),
      );
      if (!blob) throw new Error("The photo wasn't made.");
      const target = document.querySelector('[data-testid="mind-editor"]');
      if (!target) throw new Error("No editor.");
      const data = new DataTransfer();
      data.items.add(new File([blob], "IMG_2205.jpg", { type: "image/jpeg" }));
      target.dispatchEvent(
        new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }),
      );
    });

    // Typed meanwhile, above it: the word goes in at the start of "One.", and continuing to type
    // after the picture lands must not lose the caret to the paragraph under the picture (#1741).
    await editor.locator("p", { hasText: "One." }).click({ position: { x: 1, y: 8 } });
    await window.keyboard.type("Early.", { delay: 40 });

    await expect(editor.getByTestId("mind-picture")).toHaveCount(1);
    await window.keyboard.type("Still.");
    // The picture stands at the end, where it was pasted, not where the ended Note now is... it was
    // asked for after "Two."; the line typed meanwhile is before it and moves nothing.
    const order = await editor.evaluate((element) =>
      [...element.children].map((child) =>
        child.querySelector('[data-testid="mind-picture"]') !== null ||
        child.getAttribute("data-testid") === "mind-picture"
          ? "PICTURE"
          : (child.textContent ?? "").trim(),
      ),
    );
    expect(order).toEqual(["Early.Still.One.", "Two.", "PICTURE", ""]);
    // The line typed meanwhile is there, and the picture is not before it.
    expect(order[0]).toContain("Early.");
  } finally {
    await app.close();
  }
});

test("Chrome's Copy image pastes the picture; words copied with one paste as words, said once", async () => {
  const { app, window, editor } = await startNote("en", 1280);
  try {
    // What Chrome's "Copy image" puts on the clipboard: an <img> in HTML with no words, and the image.
    await window.evaluate(async () => {
      const canvas = document.createElement("canvas");
      canvas.width = 120;
      canvas.height = 80;
      const context = canvas.getContext("2d");
      if (!context) throw new Error("No canvas.");
      context.fillStyle = "#224466";
      context.fillRect(0, 0, 120, 80);
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
      if (!blob) throw new Error("No picture.");
      const target = document.querySelector('[data-testid="mind-editor"]');
      if (!target) throw new Error("No editor.");
      const data = new DataTransfer();
      data.items.add(new File([blob], "image.png", { type: "image/png" }));
      data.setData("text/html", '<img src="https://images.example/chart.png">');
      target.dispatchEvent(
        new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }),
      );
    });
    await expect(editor.getByTestId("mind-picture")).toHaveCount(1);

    // Words copied with a picture: the words paste, and one line says the picture with them wasn't added.
    await window.evaluate(async () => {
      const canvas = document.createElement("canvas");
      canvas.width = 60;
      canvas.height = 40;
      const context = canvas.getContext("2d");
      if (!context) throw new Error("No canvas.");
      context.fillStyle = "#884422";
      context.fillRect(0, 0, 60, 40);
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
      if (!blob) throw new Error("No picture.");
      const target = document.querySelector('[data-testid="mind-editor"]');
      if (!target) throw new Error("No editor.");
      const data = new DataTransfer();
      data.items.add(new File([blob], "image.png", { type: "image/png" }));
      data.setData("text/html", "<p>Spring tides rise twice a day.</p>");
      target.dispatchEvent(
        new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }),
      );
    });
    await expect(editor.getByTestId("mind-picture")).toHaveCount(1);
    await expect(editor).toContainText("Spring tides rise twice a day.");
    await expect(window.getByTestId("copied-line")).toContainText(
      "Pasted the text; a picture with it wasn’t added.",
    );

    // Cells copied in Excel come with a picture of the same cells: the table pastes, and nothing is
    // said to be missing.
    await expect(window.getByTestId("copied-line")).not.toContainText("Pasted the text", {
      timeout: 6_000,
    });
    await window.evaluate(async () => {
      const canvas = document.createElement("canvas");
      canvas.width = 60;
      canvas.height = 40;
      canvas.getContext("2d")?.fillRect(0, 0, 60, 40);
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
      if (!blob) throw new Error("No picture.");
      const target = document.querySelector('[data-testid="mind-editor"]');
      if (!target) throw new Error("No editor.");
      const data = new DataTransfer();
      data.items.add(new File([blob], "image.png", { type: "image/png" }));
      data.setData(
        "text/html",
        '<html xmlns:x="urn:schemas-microsoft-com:office:excel"><body><table><tr><td>Tide</td><td>4.2 m</td></tr></table></body></html>',
      );
      data.setData("text/plain", "Tide\t4.2 m");
      target.dispatchEvent(
        new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }),
      );
    });
    await expect(editor.locator("table")).toContainText("4.2 m");
    await expect(editor.getByTestId("mind-picture")).toHaveCount(1);
    await expect(window.getByTestId("copied-line")).not.toContainText("Pasted the text");

    // Words copied from a web page with a picture that comes as no file (an address only): the
    // words paste, and the same line says the picture wasn't added. The line goes first, so what
    // appears after this paste is this paste's.
    await expect(window.getByTestId("copied-line")).not.toContainText("Pasted the text", {
      timeout: 6_000,
    });
    await window.evaluate(() => {
      const target = document.querySelector('[data-testid="mind-editor"]');
      if (!target) throw new Error("No editor.");
      const data = new DataTransfer();
      data.setData(
        "text/html",
        '<p>Neap tides are weaker.</p><img src="https://images.example/neap.png">',
      );
      data.setData("text/plain", "Neap tides are weaker.");
      target.dispatchEvent(
        new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }),
      );
    });
    await expect(editor).toContainText("Neap tides are weaker.");
    await expect(editor.getByTestId("mind-picture")).toHaveCount(1);
    await expect(window.getByTestId("copied-line")).toContainText(
      "Pasted the text; a picture with it wasn’t added.",
    );
  } finally {
    await app.close();
  }
});

test("a HEIC pasted is read by the computer's own decoder", async () => {
  test.skip(process.platform !== "darwin", "Only macOS's sips reads a HEIC here.");
  const png = writePicture("photo.png", gradientPng());
  const heic = join(dataDir, "photo.heic");
  execFileSync("sips", ["-s", "format", "heic", png, "--out", heic]);
  const { app, window, editor } = await startNote("en", 1280);
  try {
    await loadFiles(window, [heic]);
    await paste(window);
    await expect(editor.getByTestId("mind-picture")).toHaveCount(1);
    expect((await keptPicture(editor)).src).toMatch(/^data:image\/(png|jpeg);/);
  } finally {
    await app.close();
  }
});

test("jumping to the end of a Note that ends with a picture keeps the picture and types below it (#4838)", async () => {
  const { app, window, editor } = await startNote("en", 900);
  try {
    await window.keyboard.type("Before picture.");
    await window.keyboard.press("Enter");
    const png = writePicture("trailing.png", gradientPng());
    await loadFiles(window, [png]);
    await paste(window);
    await expect(editor.getByTestId("mind-picture")).toHaveCount(1);

    // Ensure the picture is the last Block (drop any empty paragraph pasted below it).
    await editor.evaluate((element) => {
      const ed = (
        element as unknown as {
          editor?: {
            state: {
              doc: {
                lastChild: { type: { name: string }; content: { size: number } } | null;
                content: { size: number };
              };
              tr: { delete(from: number, to: number): unknown };
            };
            view: { dispatch(tr: unknown): void };
          };
        }
      ).editor;
      const last = ed?.state.doc.lastChild;
      if (ed && last?.type.name === "paragraph" && last.content.size === 0) {
        const size = ed.state.doc.content.size;
        ed.view.dispatch(ed.state.tr.delete(size - 2, size));
      }
    });

    await pointAndClick(window, editor.locator("p", { hasText: "Before picture." }));
    await afterEditorFocus(window);
    await window.keyboard.press(process.platform === "darwin" ? "Meta+ArrowDown" : "Control+End");
    await window.keyboard.type("After picture.");

    await expect(editor.getByTestId("mind-picture")).toHaveCount(1);
    await expect(editor.locator("p", { hasText: "After picture." })).toHaveCount(1);
    const order = await editor.evaluate((element) =>
      [...element.children]
        .map((child) =>
          child.getAttribute("data-testid") === "mind-picture" ||
          child.querySelector('[data-testid="mind-picture"]')
            ? "PICTURE"
            : (child.textContent ?? "").trim(),
        )
        .filter((entry) => entry.length > 0),
    );
    expect(order).toEqual(["Before picture.", "PICTURE", "After picture."]);
  } finally {
    await app.close();
  }
});
