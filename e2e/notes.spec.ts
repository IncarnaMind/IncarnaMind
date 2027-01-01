import { expect, test } from "@playwright/test";
import { openFirstNote } from "./all";
import {
  coreOf,
  createDataFolder,
  dismissChatSetup,
  dragBlock,
  fontsDrawing,
  launchApp,
  newMind,
  removeDataFolder,
  setLanguage,
  slideToHandle,
} from "./app";
import { assertNoBuiltInChatModel } from "./ownAiStandIn";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

let dataDir: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
});

test("a heading and a formula inserted from the slash menu are still there, rendered, after reopening the app", async () => {
  const first = await launchApp(dataDir);
  const { window } = first;
  await dismissChatSetup(window);
  await assertNoBuiltInChatModel(window);
  await newMind(window);
  const editor = window.getByTestId("mind-editor");
  await editor.click();

  // "/" opens the slash menu, and Esc closes it.
  const menu = window.getByTestId("slash-menu");
  await window.keyboard.type("/");
  await expect(menu).toBeVisible();
  await window.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await window.keyboard.press("Backspace");

  // The arrows choose an entry: Cite… and Link a Document come first when nothing is typed,
  // then Text, then Heading 1.
  await window.keyboard.type("/");
  await expect(window.getByTestId("slash-item-cite")).toHaveAttribute("aria-selected", "true");
  await window.keyboard.press("ArrowDown");
  await expect(window.getByTestId("slash-item-link-document")).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await window.keyboard.press("ArrowDown");
  await expect(window.getByTestId("slash-item-text")).toHaveAttribute("aria-selected", "true");
  await window.keyboard.press("ArrowDown");
  await expect(window.getByTestId("slash-item-heading-1")).toHaveAttribute("aria-selected", "true");
  await window.keyboard.press("Enter");
  await window.keyboard.type("Results");
  const heading = editor.locator("h1");
  await expect(heading).toHaveText("Results");
  const headingId = await heading.getAttribute("data-id");
  expect(headingId).toMatch(UUID);

  // Typing after the slash finds an entry: a math block, whose LaTeX field opens on insert.
  await window.keyboard.press("Enter");
  await window.keyboard.type("/math");
  await expect(window.getByTestId("slash-item-math")).toHaveAttribute("aria-selected", "true");
  await window.keyboard.press("Enter");
  const latexField = window.getByTestId("math-editor");
  await expect(latexField).toBeFocused();
  await window.keyboard.type("E = mc^2");
  await window.keyboard.press("Enter");
  await expect(latexField).toHaveCount(0);
  const formula = editor.locator('[data-type="block-math"]');
  await expect(formula).toHaveAttribute("data-latex", "E = mc^2");
  await expect(formula.locator(".katex")).toBeVisible();
  // Reopening the math popover: both Escape and clicking elsewhere in the Note dismiss it.
  await formula.click();
  await expect(latexField).toBeVisible();
  await window.keyboard.press("Escape");
  await expect(latexField).toHaveCount(0);
  await formula.click();
  await expect(latexField).toBeVisible();
  await heading.click();
  await expect(latexField).toHaveCount(0);
  await first.app.close();

  // After a restart: the same heading Block, and the formula rendered by KaTeX.
  const second = await launchApp(dataDir);
  await openFirstNote(second.window);
  const reopened = second.window.getByTestId("mind-editor");
  await expect(reopened.locator("h1")).toHaveText("Results");
  await expect(reopened.locator("h1")).toHaveAttribute("data-id", `${headingId}`);
  const restored = reopened.locator('[data-type="block-math"]');
  await expect(restored).toHaveAttribute("data-latex", "E = mc^2");
  await expect(restored.locator(".katex")).toBeVisible();
  await second.app.close();
});

test("a Block dragged above another stays there after reopening the app", async () => {
  const first = await launchApp(dataDir);
  const { window } = first;
  await dismissChatSetup(window);
  await assertNoBuiltInChatModel(window);
  await newMind(window);
  const editor = window.getByTestId("mind-editor");
  await editor.click();
  for (const [index, text] of ["First", "Second", "Third"].entries()) {
    if (index > 0) await window.keyboard.press("Enter");
    await window.keyboard.type(text);
  }
  const paragraphs = editor.locator("p");
  await expect(paragraphs).toHaveText(["First", "Second", "Third"]);

  // Pointing at a Block shows its handle, which stays while the mouse crosses the margin to it.
  // Dragging it down the margin to the top of "First" moves the Block above it.
  await dragBlock(window, paragraphs.nth(2), paragraphs.nth(0));
  await expect(paragraphs).toHaveText(["Third", "First", "Second"]);
  await first.app.close();

  const second = await launchApp(dataDir);
  await openFirstNote(second.window);
  await expect(second.window.getByTestId("mind-editor").locator("p")).toHaveText([
    "Third",
    "First",
    "Second",
  ]);
  await second.app.close();
});

test("Esc closes a Block's menu, and the handle then moves on to the Block under the mouse", async () => {
  const { app, window } = await launchApp(dataDir);
  await dismissChatSetup(window);
  await assertNoBuiltInChatModel(window);
  await newMind(window);
  const editor = window.getByTestId("mind-editor");
  await editor.click();
  for (const [index, text] of ["One", "Two", "Three"].entries()) {
    if (index > 0) await window.keyboard.press("Enter");
    await window.keyboard.type(text);
  }
  const paragraphs = editor.locator("p");

  // Opened with the mouse, the menu takes the focus, so Esc closes it.
  await (await slideToHandle(window, paragraphs.nth(0))).click();
  const menu = window.getByTestId("block-actions");
  await expect(menu).toBeVisible();
  await expect(window.getByTestId("block.includeInContext")).toBeFocused();
  await window.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  // The Note has the focus again: typing goes into the Block the menu was about.
  await window.keyboard.type("a");
  await expect(paragraphs.nth(0)).toContainText("a");

  // The handle isn't stuck on the first Block: it follows the mouse to the third.
  const handle = await slideToHandle(window, paragraphs.nth(2));
  const grip = await handle.boundingBox();
  const third = await paragraphs.nth(2).boundingBox();
  if (!grip || !third) throw new Error("The handle or the Block isn't visible.");
  expect(Math.abs(grip.y + grip.height / 2 - (third.y + third.height / 2))).toBeLessThan(4);

  // A right-click ON the grip opens the same menu; a button takes the focus on a right mouse
  // button too, so Esc must still leave the Note typeable, with the cursor in that Block.
  await handle.click({ button: "right" });
  await expect(menu).toBeVisible();
  await window.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(editor).toBeFocused();
  await window.keyboard.type("b");
  await expect(paragraphs.nth(2)).toContainText("b");
  await expect(paragraphs.nth(0)).not.toContainText("b");
  await app.close();
});

test("a paragraph's right-click has Cut, Copy and Paste first, in English and Chinese; its handle's menu has the Block's own items", async () => {
  const { app, window } = await launchApp(dataDir);
  await dismissChatSetup(window);
  await assertNoBuiltInChatModel(window);
  await newMind(window);
  const editor = window.getByTestId("mind-editor");
  await editor.click();
  await window.keyboard.type("The ferry runs late.");
  await window.keyboard.press("Enter");
  await window.keyboard.type("Commuters wait.");
  const paragraphs = editor.locator("p");
  const menu = window.getByTestId("block-actions");
  // Selected by the keyboard: "late." at the end of the first line.
  const selectEnd = async (letters: number) => {
    await paragraphs.nth(0).click();
    await window.keyboard.press("End");
    for (let n = 0; n < letters; n++) await window.keyboard.press("Shift+ArrowLeft");
    await window.keyboard.press("Escape");
  };
  const rightClickSelection = async () => {
    const at = await window.evaluate(() => {
      const box = document.getSelection()?.getRangeAt(0).getBoundingClientRect();
      return box ? { x: box.left + box.width / 2, y: box.top + box.height / 2 } : null;
    });
    if (!at) throw new Error("Nothing is selected.");
    await window.mouse.move(at.x, at.y, { steps: 4 });
    await window.mouse.click(at.x, at.y, { button: "right" });
  };
  const copyLabel = process.platform === "darwin" ? "拷贝" : "复制";
  for (const [language, labels] of [
    ["en", ["Cut", "Copy", "Paste"]],
    ["zh-CN", ["剪切", copyLabel, "粘贴"]],
  ] as const) {
    await setLanguage(window, language);
    await selectEnd(5);
    await rightClickSelection();
    await expect(menu).toBeVisible();
    // Cut, Copy and Paste first, with their keys, then the Block's own items after a rule.
    const items = menu.getByRole("menuitem");
    for (const [index, label] of labels.entries()) {
      await expect(items.nth(index)).toContainText(label);
    }
    await expect(menu.getByTestId("text-cut")).not.toHaveAttribute("aria-disabled", "true");
    await expect(menu.getByTestId("block.includeInContext")).toBeVisible();
    await window.keyboard.press("Escape");
    await expect(menu).toBeHidden();
  }
  await setLanguage(window, "en");

  // Copy takes the words selected; a right-click with nothing selected offers Paste only, there.
  await selectEnd(5);
  await rightClickSelection();
  await menu.getByTestId("text-copy").click();
  await expect(menu).toBeHidden();
  await expect.poll(() => app.evaluate(({ clipboard }) => clipboard.readText())).toBe("late.");
  const end = await paragraphs.nth(1).boundingBox();
  if (!end) throw new Error("The second paragraph isn't on screen.");
  await window.mouse.click(end.x + end.width - 2, end.y + end.height / 2, { button: "right" });
  await expect(menu).toBeVisible();
  await expect(menu.getByTestId("text-cut")).toHaveAttribute("aria-disabled", "true");
  await expect(menu.getByTestId("text-copy")).toHaveAttribute("aria-disabled", "true");
  await menu.getByTestId("text-paste").click();
  await expect(paragraphs.nth(1)).toHaveText("Commuters wait.late.");

  // Cut takes them out of the Note.
  await selectEnd(5);
  await rightClickSelection();
  await menu.getByTestId("text-cut").click();
  await expect(paragraphs.nth(0)).toHaveText("The ferry runs ");

  // The handle's own menu is the Block's: no Cut, Copy or Paste.
  await (await slideToHandle(window, paragraphs.nth(0))).click();
  await expect(menu).toBeVisible();
  await expect(menu.getByTestId("text-cut")).toHaveCount(0);
  await expect(window.getByTestId("block.includeInContext")).toBeFocused();
  await app.close();
});

test("a Block is deleted from its handle's menu, and with the keyboard", async () => {
  const { app, window } = await launchApp(dataDir);
  await dismissChatSetup(window);
  await assertNoBuiltInChatModel(window);
  await newMind(window);
  const editor = window.getByTestId("mind-editor");
  await editor.click();
  for (const [index, text] of [
    "Keep",
    "Delete from the menu",
    "Delete with the keyboard",
  ].entries()) {
    if (index > 0) await window.keyboard.press("Enter");
    await window.keyboard.type(text);
  }
  const paragraphs = editor.locator("p");

  // Clicking the handle opens the Block's menu.
  await (await slideToHandle(window, paragraphs.nth(1))).click();
  await expect(window.getByTestId("block-actions")).toBeVisible();
  await window.getByTestId("block.delete").click();
  await expect(window.getByTestId("block-actions")).toBeHidden();
  await expect(paragraphs).toHaveText(["Keep", "Delete with the keyboard"]);

  // Cmd/Ctrl+Shift+Backspace deletes the Block the cursor is in.
  await paragraphs.nth(1).click();
  await window.keyboard.press("ControlOrMeta+Shift+Backspace");
  await expect(paragraphs).toHaveText(["Keep"]);
  await app.close();
});

test("the app and a Mind's writing are in the system's font and its scale, and in the bundled Source Serif 4 once in the Serif style, Chinese in a system face of the same kind", async () => {
  const { app, window } = await launchApp(dataDir);
  await dismissChatSetup(window);
  await assertNoBuiltInChatModel(window);
  await newMind(window);
  const editor = window.getByTestId("mind-editor");
  await editor.click();
  await window.keyboard.type("# Spring tides");
  await window.keyboard.press("Enter");
  await window.keyboard.type("## When they come");
  await window.keyboard.press("Enter");
  await window.keyboard.type("Spring tides come ");
  await window.keyboard.press("ControlOrMeta+I");
  await window.keyboard.type("at new moon");
  await window.keyboard.press("Enter");
  await window.keyboard.type("大潮在新月和满月时出现。");
  await expect(editor.locator("p")).toHaveText([
    "Spring tides come at new moon",
    "大潮在新月和满月时出现。",
  ]);
  const paragraph = '[data-testid="mind-editor"] p';
  const familyOf = () =>
    editor
      .locator("p")
      .first()
      .evaluate((first) => getComputedStyle(first).fontFamily);
  const typeOf = (selector: string) =>
    window
      .locator(selector)
      .first()
      .evaluate((element) => {
        const style = getComputedStyle(element);
        return {
          family: style.fontFamily,
          size: Number.parseFloat(style.fontSize),
          leading: Number.parseFloat(style.lineHeight),
          weight: Number.parseInt(style.fontWeight, 10),
          spacing: Number.parseFloat(style.letterSpacing) || 0,
        };
      });
  // Chromium writes BlinkMacSystemFont as a quoted system-ui in the computed value.
  const system =
    /^-apple-system, (?:BlinkMacSystemFont|"system-ui"), "SF Pro Text", "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans", "Liberation Sans", system-ui, "Noto Sans CJK SC", sans-serif$/;

  // The sidebar and the writing are the system's font, which nothing bundled draws.
  for (const family of [
    await typeOf('[data-testid="sidebar"]').then((type) => type.family),
    await familyOf(),
  ])
    expect(family).toMatch(system);
  expect((await fontsDrawing(window, paragraph)).filter((font) => font.bundled)).toEqual([]);
  const sansChinese = await fontsDrawing(window, `${paragraph}:nth-of-type(2)`);
  expect(sansChinese).not.toEqual([]);
  expect(sansChinese.filter((font) => font.bundled)).toEqual([]);
  // By its PostScript name: the system's font has no Chinese, and the face macOS falls back to
  // comes with its family named in one of the system's languages ("蘋方-簡" on CI's Mac).
  if (process.platform === "darwin") {
    expect(sansChinese.map((font) => font.name)).toEqual([expect.stringMatching(/^PingFangSC-/)]);
  }

  // The scale by computed style, not pictures: the title 32/40 weight 600 and tightened, a
  // heading 22/30 weight 600, the writing 16/26 (#3766).
  const [title, heading, body] = await Promise.all([
    typeOf('[data-testid="mind-editor"] h1'),
    typeOf('[data-testid="mind-editor"] h2'),
    typeOf(`${paragraph}:first-of-type`),
  ]);
  expect(title).toMatchObject({ size: 32, leading: 40, weight: 600 });
  expect(heading).toMatchObject({ size: 22, leading: 30, weight: 600 });
  expect(body).toMatchObject({ size: 16, leading: 26 });
  expect(title.spacing).toBeLessThan(0);
  expect(heading.spacing).toBe(0);
  expect(title.size).toBeGreaterThan(heading.size);
  expect(heading.size).toBeGreaterThan(body.size);

  const [mind] = await (await coreOf(window)).evaluate((core) => core.listMinds());
  if (!mind) throw new Error("The Mind wasn't made.");
  await (await coreOf(window)).evaluate(
    (core, mindId) => core.setMindStyle(mindId, { font: "serif", size: "default" }),
    mind.id,
  );
  await expect.poll(familyOf).toMatch(/^"?Source Serif 4"?,/);
  // Upright and italic are both the bundled font, which the CSP (font-src 'self') lets load.
  const latin = await fontsDrawing(window, paragraph);
  expect(latin).toHaveLength(2);
  expect(latin.every((font) => font.family === "Source Serif 4" && font.bundled)).toBe(true);
  // Chinese falls through to the system's Simplified Chinese serif.
  const chinese = await fontsDrawing(window, `${paragraph}:nth-of-type(2)`);
  expect(chinese).not.toEqual([]);
  expect(chinese.filter((font) => font.bundled)).toEqual([]);
  expect(chinese.map((font) => font.family)).not.toEqual(sansChinese.map((font) => font.family));
  if (process.platform === "darwin")
    expect(chinese.map((font) => font.family)).toEqual(["Songti SC"]);

  // Code is still bundled, and the interface no longer ships a face of its own.
  const [mono, own] = await window.evaluate(async () =>
    Promise.all([
      (await document.fonts.load("13px 'JetBrains Mono'")).map((face) => face.status),
      [...document.fonts].filter((face) => face.family === "Source Sans 3").length,
    ]),
  );
  expect(mono).toEqual(["loaded"]);
  expect(own).toBe(0);
  await app.close();
});

test("text highlighted with the keyboard stays highlighted after reopening the app", async () => {
  const first = await launchApp(dataDir);
  const { window } = first;
  await dismissChatSetup(window);
  await assertNoBuiltInChatModel(window);
  await newMind(window);
  const editor = window.getByTestId("mind-editor");
  await editor.click();

  // Typing makes quotes curly and "--" a dash.
  await window.keyboard.type('"Neap" tides -- the weakest');
  await expect(editor.locator("p")).toHaveText("“Neap” tides — the weakest");

  // Select "strongest" and press Cmd/Ctrl+Shift+H: it is highlighted, and the menu says so.
  await window.keyboard.press("Enter");
  await window.keyboard.type("Spring tides are the strongest");
  for (const _ of "strongest") await window.keyboard.press("Shift+ArrowLeft");
  await expect(window.getByTestId("selection-menu")).toBeVisible();
  await expect
    .poll(() => window.evaluate(() => globalThis.getSelection()?.toString()))
    .toBe("strongest");
  await window.keyboard.press("ControlOrMeta+Shift+H");
  await expect(editor.locator("p mark")).toHaveText("strongest");
  await expect(window.getByTestId("format-highlight")).toHaveAttribute("aria-checked", "true");
  await first.app.close();

  const second = await launchApp(dataDir);
  await openFirstNote(second.window);
  const reopened = second.window.getByTestId("mind-editor");
  await expect(reopened.locator("p")).toHaveText([
    "“Neap” tides — the weakest",
    "Spring tides are the strongest",
  ]);
  await expect(reopened.locator("p").nth(1).locator("mark")).toHaveText("strongest");
  await second.app.close();
});
