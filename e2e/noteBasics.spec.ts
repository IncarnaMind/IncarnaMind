import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { type ElectronApplication, expect, type Locator, type Page, test } from "@playwright/test";
import * as Y from "yjs";
import { CONTENT_SCHEMA_VERSION, type CoreBridge } from "../src/core/api";
import { openFromAll } from "./all";
import {
  addDocuments,
  blocksUpdate,
  createDataFolder,
  dismissChatSetup,
  frontMind,
  frontMindName,
  launchApp,
  mindNode,
  motionSettled,
  newMind,
  openMoreMenu,
  openPageMenu,
  paletteOffers,
  pointAndClick,
  removeDataFolder,
  runCommand,
  setLanguage,
  setWindowSize,
  slideSelect,
} from "./app";
import { pdfText } from "./pdfText";

/*
 * Note basics (#1935): find and replace, a Note duplicated from its menu, a
 * table of contents, printing's way in, and tidying Chinese text. Each by the
 * mouse and the keyboard, in English and Chinese.
 */
/** Set INCARNAMIND_SCREENSHOTS to a folder to also save screenshots. */
async function screenshot(target: Page | Locator, name: string): Promise<void> {
  const folder = process.env.INCARNAMIND_SCREENSHOTS;
  if (!folder) return;
  await mkdir(folder, { recursive: true });
  await target.screenshot({ path: join(folder, `${name}.png`) });
}

let dataDir: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
});

async function startMind(language: "en" | "zh-CN" = "en", width = 1280) {
  const running = await launchApp(dataDir);
  const { app, window } = running;
  await dismissChatSetup(window);
  await setLanguage(window, language);
  await setWindowSize(app, window, width, 700);
  await newMind(window);
  const editor = window.getByTestId("mind-editor");
  await pointAndClick(window, editor);
  return { ...running, editor };
}

/** Writes Blocks into the Mind in front through the core, as an edit from another device arrives. */
async function write(window: Page, blocks: Y.XmlElement[]): Promise<void> {
  const update = Array.from(blocksUpdate(blocks));
  await window.evaluate(async (bytes) => {
    const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    const [mind] = await core.listMinds();
    if (!mind) throw new Error("There is no Note.");
    await core.applyMindUpdate(mind.id, new Uint8Array(bytes));
  }, update);
}

interface TidyRelation {
  order: string[];
  workingInClick: boolean;
  busySeen: boolean;
  tidySeen: boolean;
  resultSeen: boolean;
}

interface PrintCall {
  text: string;
  lang: string;
  options: unknown;
  pdf: string;
}

const printCalls = (app: ElectronApplication): Promise<PrintCall[]> =>
  app.evaluate(() => (globalThis as unknown as { __printCalls?: PrintCall[] }).__printCalls ?? []);

/**
 * Answers the print dialog where it cannot be: the app's print page prints itself to a PDF as
 * the printer would print it, and the page's text, language and the PDF come back to the test.
 */
async function answerPrintDialog(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ webContents }) => {
    const [first] = webContents.getAllWebContents();
    if (!first) throw new Error("There is no window to print from.");
    const prototype = Object.getPrototypeOf(first) as {
      print: (options: unknown, callback: (success: boolean, reason?: string) => void) => void;
    };
    (globalThis as unknown as { __printCalls?: PrintCall[] }).__printCalls = [];
    prototype.print = (options, callback) => {
      const page = webContents
        .getAllWebContents()
        .find((contents) => contents.getURL().includes("print.html"));
      if (!page) {
        callback(false, "The print page didn't open.");
        return;
      }
      void page
        .executeJavaScript("[document.body.innerText, document.documentElement.lang]")
        .then(async ([text, lang]) => {
          const pdf = await page.printToPDF({
            preferCSSPageSize: true,
            printBackground: true,
            margins: { top: 0, bottom: 0, left: 0, right: 0 },
          });
          (globalThis as unknown as { __printCalls?: PrintCall[] }).__printCalls?.push({
            text: String(text),
            lang: String(lang),
            options,
            pdf: Buffer.from(pdf).toString("base64"),
          });
          callback(true);
        })
        .catch((error: unknown) => callback(false, String(error)));
    };
  });
}

/** Names the Note in front through the core. */
async function rename(window: Page, title: string): Promise<void> {
  await window.evaluate(async (name) => {
    const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    const [mind] = await core.listMinds();
    if (!mind) throw new Error("There is no Note.");
    await core.renameMind(mind.id, name);
  }, title);
}

/** What the focus probes below leave on the page for the test to read. */
type FocusProbe = { __keysGoTo?: Promise<string | undefined>; __noteHasKeys?: Promise<boolean> };

/**
 * Presses ⌥⌘F and goes to the Replace field the moment the bar has put the cursor in Find, before
 * the next frame, as a quick hand does on a busy computer. Returns the test id of the field that
 * has the keys two frames on.
 */
async function goToReplaceAtOnce(window: Page): Promise<string | undefined> {
  await window.evaluate(() => {
    (globalThis as unknown as FocusProbe).__keysGoTo = new Promise((resolve) => {
      const moved = (event: FocusEvent) => {
        if (!(event.target instanceof HTMLElement)) return;
        if (event.target.dataset.testid !== "find-field") return;
        document.removeEventListener("focusin", moved);
        queueMicrotask(() => {
          document.querySelector<HTMLElement>('[data-testid="replace-field"]')?.focus();
          const focused = () =>
            document.activeElement instanceof HTMLElement
              ? document.activeElement.dataset.testid
              : undefined;
          requestAnimationFrame(() => requestAnimationFrame(() => resolve(focused())));
        });
      };
      document.addEventListener("focusin", moved);
    });
  });
  await window.keyboard.press("ControlOrMeta+Alt+f");
  return window.evaluate(() => (globalThis as unknown as FocusProbe).__keysGoTo);
}

/** Presses Esc in the find bar. Returns whether the Note has the keys the moment the bar is gone. */
async function noteHasKeysAsFindCloses(window: Page): Promise<boolean> {
  await window.evaluate(() => {
    const bar = document.querySelector('[data-testid="find-bar"]');
    (globalThis as unknown as FocusProbe).__noteHasKeys = new Promise((resolve) => {
      const observer = new MutationObserver(() => {
        if (bar?.isConnected) return;
        observer.disconnect();
        resolve(document.activeElement?.closest('[data-testid="mind-editor"]') != null);
      });
      observer.observe(document.body, { childList: true });
    });
  });
  await window.keyboard.press("Escape");
  return window.evaluate(() => (globalThis as unknown as FocusProbe).__noteHasKeys ?? false);
}

const citationNode = () =>
  mindNode("citation", {
    passageId: "passage-1",
    documentId: "document-1",
    documentName: "Tides",
    contentHash: "hash",
    pageFrom: "1",
    pageTo: "1",
    quote: "Spring tides happen at new moon.",
    check: "found",
  });

test("find and replace: Match case and Whole word, Replace and Replace all, the line with Undo, and every Citation kept", async () => {
  const { window, editor } = await startMind();
  const paragraphs = Array.from({ length: 20 }, () =>
    mindNode("paragraph", { id: randomUUID() }, ["A tide rises.", citationNode()]),
  );
  await write(window, paragraphs);
  const chips = editor.getByTestId("citation-chip");
  await expect(chips).toHaveCount(20);

  await window.keyboard.press("ControlOrMeta+f");
  const field = window.getByTestId("find-field");
  const count = window.getByTestId("find-count");
  await expect(field).toBeFocused();
  await field.fill("tide");
  await expect(count).toHaveText("1 of 20");

  // Match case: the text is lower case already, so a capital finds nothing.
  await window.getByTestId("find-match-case").click();
  await expect(window.getByTestId("find-match-case")).toHaveAttribute("aria-pressed", "true");
  await field.fill("TIDE");
  await expect(count).toHaveText("No matches");
  await field.fill("tide");
  await expect(count).toHaveText("1 of 20");
  await window.getByTestId("find-match-case").click();

  // Whole word: "tid" is inside the word, so it doesn't match.
  await window.getByTestId("find-whole-word").click();
  await field.fill("tid");
  await expect(count).toHaveText("No matches");
  await field.fill("tide");
  await expect(count).toHaveText("1 of 20");
  await window.getByTestId("find-whole-word").click();

  // ⌥⌘F shows Replace, and the Replace field keeps the cursor when the User goes to it at once.
  // Replace all is one step, and its line offers Undo.
  await expect(field).not.toBeFocused();
  expect(await goToReplaceAtOnce(window)).toBe("replace-field");
  const replacement = window.getByTestId("replace-field");
  await expect(replacement).toBeVisible();
  await replacement.fill("wave");
  await expect(field).toHaveValue("tide");
  await window.getByTestId("replace-all").click();
  const line = window.getByTestId("find-replaced");
  await expect(line).toHaveText("Replaced 20 · Undo");
  await screenshot(window, "note-find-replace-en");
  await expect(editor).toContainText("A wave rises.");
  await expect(chips).toHaveCount(20);

  // The line's Undo takes every replacement back, and the Citations were never touched.
  await line.click();
  await expect(editor).toContainText("A tide rises.");
  await expect(line).toHaveCount(0);
  await expect(chips).toHaveCount(20);

  // Replace replaces one and goes on.
  await window.getByTestId("replace-one").click();
  await expect(window.getByTestId("find-replaced")).toHaveText("Replaced 1 · Undo");
  await expect(editor).toContainText("A wave rises.");
  await window.getByTestId("find-replaced").click();
  await expect(editor).toContainText("A tide rises.");
  // Esc gives the Note the keys at once: what is typed straight after lands in it.
  expect(await noteHasKeysAsFindCloses(window)).toBe(true);
  await expect(window.getByTestId("find-bar")).toHaveCount(0);

  // In Chinese the line says the same in its own words.
  await setLanguage(window, "zh-CN");
  await window.keyboard.press("ControlOrMeta+Alt+f");
  await expect(window.getByTestId("replace-field")).toBeVisible();
  await window.getByTestId("find-field").fill("tide");
  await window.getByTestId("replace-field").fill("wave");
  await window.getByTestId("replace-all").click();
  await expect(window.getByTestId("find-replaced")).toHaveText("已替换 20 处 · 撤销");
  await screenshot(window, "note-find-replace-zh");
  await expect(chips).toHaveCount(20);
  await window.getByTestId("find-replaced").click();
  await expect(editor).toContainText("A tide rises.");
});

test("Duplicate in the Note's menu makes “{name} (copy)” with its Citations, opens it, and Undo sends it to Recently deleted", async () => {
  const { window, editor } = await startMind();
  await write(
    window,
    Array.from({ length: 3 }, () =>
      mindNode("paragraph", { id: randomUUID() }, ["At new moon.", citationNode()]),
    ),
  );
  await rename(window, "Tide notes");
  await expect(frontMindName(window)).toHaveText("Tide notes");
  await expect(editor.getByTestId("citation-chip")).toHaveCount(3);

  const menu = await openPageMenu(window);
  await expect(menu.getByTestId("mind.duplicate")).toBeVisible();
  await pointAndClick(window, menu.getByTestId("mind.duplicate"));

  await expect(frontMindName(window)).toHaveText("Tide notes (copy)");
  await expect(window.getByTestId("mind-tab")).toHaveCount(2);
  await expect(
    frontMind(window).getByTestId("mind-editor").getByTestId("citation-chip"),
  ).toHaveCount(3);
  await expect(window.getByTestId("undo-line")).toContainText("Duplicated “Tide notes”");

  await pointAndClick(window, window.getByTestId("undo-action"));
  await expect(frontMindName(window)).toHaveText("Tide notes");
  await expect(window.getByTestId("mind-tab")).toHaveCount(1);
});

test("a table of contents from the slash menu follows the headings as they change, and an entry jumps to its heading", async () => {
  const { window, editor } = await startMind();
  await window.keyboard.type("/h1");
  await window.keyboard.press("Enter");
  await window.keyboard.type("Spring tides");
  await window.keyboard.press("Enter");
  await window.keyboard.type("Body text");
  await window.keyboard.press("Enter");
  await window.keyboard.type("/toc");
  await expect(window.getByTestId("slash-item-contents")).toHaveAttribute("aria-selected", "true");
  await window.keyboard.press("Enter");
  const contents = editor.getByTestId("table-of-contents");
  await expect(contents).toBeVisible();
  await expect(editor.getByRole("navigation", { name: "Contents" })).toBeVisible();
  await screenshot(editor, "note-toc-en");
  const entries = contents.getByTestId("table-of-contents-entry");
  await expect(entries).toHaveText(["Spring tides"]);

  // A heading added below is in it as it is written.
  await editor.locator("p").filter({ hasText: "Body text" }).click();
  await window.keyboard.press("End");
  await window.keyboard.press("Enter");
  await window.keyboard.type("/h2");
  await window.keyboard.press("Enter");
  await window.keyboard.type("Neap tides");
  await expect(entries).toHaveText(["Spring tides", "Neap tides"]);

  // An entry jumps to its heading: typing goes on in it.
  await entries.nth(1).click();
  await window.keyboard.type("!");
  await expect(editor.locator("h2")).toHaveText("!Neap tides");

  // ⌘K reaches the TOC and Print, and the Note's menu has Duplicate. Tidy Chinese text has
  // nothing to do in a Note with no Chinese text, so neither lists it.
  expect(await paletteOffers(window, "mind.tableOfContents", "table of contents")).toBe(1);
  expect(await paletteOffers(window, "mind.print", "Print")).toBe(1);
  expect(await paletteOffers(window, "mind.tidy", "Tidy Chinese text")).toBe(0);
  const menu = await openPageMenu(window);
  await motionSettled(window);
  await screenshot(window, "note-page-menu-en");
  await expect(menu.getByTestId("mind.duplicate")).toBeVisible();
  await expect((await openMoreMenu(window, menu)).getByTestId("mind.tidy")).toHaveCount(0);
  await window.keyboard.press("Escape");
  await window.keyboard.press("Escape");

  // In Chinese the block, its landmark and its entries speak Chinese.
  await setLanguage(window, "zh-CN");
  await expect(contents).toContainText("目录");
  await expect(editor.getByRole("navigation", { name: "目录" })).toBeVisible();
  await expect(entries).toHaveText(["Spring tides", "!Neap tides"]);
});

for (const language of ["en", "zh-CN"] as const) {
  for (const width of [900, 1600] as const) {
    test(`the new Note basics hold their layout at ${width} px in ${language}`, async () => {
      const { window, editor } = await startMind(language, width);
      const view = await window.evaluate(() => ({ width: innerWidth, height: innerHeight }));

      const menu = await openPageMenu(window);
      await motionSettled(window);
      const menuBox = await menu.boundingBox();
      expect(menuBox).not.toBeNull();
      expect(menuBox?.x).toBeGreaterThanOrEqual(0);
      expect((menuBox?.x ?? 0) + (menuBox?.width ?? 0)).toBeLessThanOrEqual(view.width + 1);
      await screenshot(window, `note-menu-${language}-${width}`);
      await window.keyboard.press("Escape");
      await expect(menu).toBeHidden();
      await motionSettled(window);

      await window.keyboard.press("ControlOrMeta+Alt+f");
      await expect(window.getByTestId("replace-field")).toBeVisible();
      const bar = await window.getByTestId("find-bar").boundingBox();
      expect(bar).not.toBeNull();
      expect(bar?.x).toBeGreaterThanOrEqual(0);
      expect((bar?.x ?? 0) + (bar?.width ?? 0)).toBeLessThanOrEqual(view.width + 1);
      await screenshot(window, `note-find-${language}-${width}`);
      await window.keyboard.press("Escape");
      await expect(window.getByTestId("find-bar")).toHaveCount(0);

      await window.keyboard.press("End");
      await window.keyboard.press("Enter");
      await window.keyboard.type("/h1");
      await window.keyboard.press("Enter");
      await window.keyboard.type(language === "zh-CN" ? "潮汐" : "Spring tides");
      await window.keyboard.press("Enter");
      await window.keyboard.type(language === "zh-CN" ? "/目录" : "/toc");
      await window.keyboard.press("Enter");
      const contents = editor.getByTestId("table-of-contents");
      await expect(contents).toBeVisible();
      const contentsBox = await contents.boundingBox();
      expect(contentsBox?.x).toBeGreaterThanOrEqual(0);
      expect((contentsBox?.x ?? 0) + (contentsBox?.width ?? 0)).toBeLessThanOrEqual(view.width + 1);
      await screenshot(editor, `note-toc-${language}-${width}`);
    });
  }
}

test("Tidy Chinese text sets spaces and full-width punctuation in the whole Note or the selection, with a line and Undo", async () => {
  const { window, editor } = await startMind("zh-CN");
  // An empty Note has no Chinese text to tidy, so ⌘K doesn't list it yet.
  expect(await paletteOffers(window, "mind.tidy", "整理中文排版")).toBe(0);
  const line = "导出为Word文件,你好。";
  await window.keyboard.type(line);
  const paragraph = editor.locator("p").first();
  await expect(paragraph).toHaveText(line);

  // On the selection only: "Word文件" gets its space, the comma after it stays.
  await slideSelect(window, paragraph, "Word文件");
  const menu = await openPageMenu(window);
  await pointAndClick(window, (await openMoreMenu(window, menu)).getByTestId("mind.tidy"));
  await expect(paragraph).toHaveText("导出为 Word 文件,你好。");
  await expect(window.getByTestId("undo-line")).toContainText("已整理 1 处 · 撤销");
  await motionSettled(window);
  await screenshot(window, "note-tidy-zh");
  await pointAndClick(window, window.getByTestId("undo-action"));
  await expect(paragraph).toHaveText(line);

  // The whole Note: the space and the full-width comma.
  await paragraph.click();
  await window.keyboard.press("End");
  await runCommand(window, "mind.tidy", "整理中文排版");
  await expect(paragraph).toHaveText("导出为 Word 文件，你好。");
  await expect(window.getByTestId("undo-line")).toContainText("已整理 1 处 · 撤销");
  await motionSettled(window);
  await screenshot(window, "note-tidy-zh");
  await pointAndClick(window, window.getByTestId("undo-action"));
  await expect(paragraph).toHaveText(line);

  // The English line says it too.
  await setLanguage(window, "en");
  await runCommand(window, "mind.tidy", "Tidy Chinese text");
  await expect(paragraph).toHaveText("导出为 Word 文件，你好。");
  await expect(window.getByTestId("undo-line")).toContainText("Tidied 1 place · Undo");
});

test("Tidy Chinese text spaces Latin text beside an address, a date and a file name in the Note", async () => {
  const { window, editor } = await startMind();
  const lines = ["访问https://example.com和Word文件", "截至2026/10/30后", "打开report.docx后"];
  for (const [index, line] of lines.entries()) {
    if (index > 0) await window.keyboard.press("Enter");
    await window.keyboard.type(line);
  }

  await runCommand(window, "mind.tidy", "Tidy Chinese text");

  const paragraphs = editor.locator("p");
  await expect(paragraphs).toHaveCount(3);
  await expect(paragraphs.nth(0)).toHaveText("访问 https://example.com 和 Word 文件");
  await expect(paragraphs.nth(1)).toHaveText("截至 2026/10/30 后");
  await expect(paragraphs.nth(2)).toHaveText("打开 report.docx 后");
  await expect(window.getByTestId("undo-line")).toContainText("Tidied 3 places · Undo");
});

test("Tidy's working line is in the Note as the command is clicked, before the tidy changes it, and the result replaces it", async () => {
  test.setTimeout(180_000);
  const { window, editor } = await startMind();
  const blocks = Array.from({ length: 5_000 }, (_, index) => {
    const paragraph = new Y.XmlElement("paragraph");
    paragraph.setAttribute("id", `tidy-${index}`);
    paragraph.insert(0, [new Y.XmlText("导出为Word文件,你好。")]);
    return paragraph;
  });
  await write(window, blocks);
  await expect(editor.locator("p", { hasText: "导出为Word文件,你好。" }).first()).toBeVisible({
    timeout: 60_000,
  });

  // The click, the working line, the first tidy change and the result line, in the order they
  // reach the page: the line is already there when the click finishes, not after the work.
  await window.evaluate(() => {
    const state: TidyRelation = {
      order: [],
      workingInClick: false,
      busySeen: false,
      tidySeen: false,
      resultSeen: false,
    };
    (window as unknown as { __tidyRelation?: TidyRelation }).__tidyRelation = state;
    const busy = () =>
      document.querySelector('[data-testid="undo-note"]')?.textContent?.includes("Tidying") ??
      false;
    document.addEventListener(
      "click",
      () => {
        state.workingInClick = busy();
        state.order.push("click");
      },
      { once: true },
    );
    const busyObserver = new MutationObserver(() => {
      if (!state.busySeen && busy()) {
        state.busySeen = true;
        state.order.push("working");
        busyObserver.disconnect();
      }
    });
    busyObserver.observe(document.body, { subtree: true, childList: true, characterData: true });
    const tidied = () =>
      [...document.querySelectorAll('[data-testid="mind-editor"] p')].some((paragraph) =>
        (paragraph.textContent ?? "").includes("导出为 Word 文件，你好。"),
      );
    const tidyObserver = new MutationObserver(() => {
      if (!state.tidySeen && tidied()) {
        state.tidySeen = true;
        state.order.push("tidy");
        tidyObserver.disconnect();
      }
    });
    const editorRoot = document.querySelector('[data-testid="mind-editor"]');
    if (editorRoot)
      tidyObserver.observe(editorRoot, { subtree: true, childList: true, characterData: true });
    const resultObserver = new MutationObserver(() => {
      const line = document.querySelector('[data-testid="undo-message"]');
      if (!state.resultSeen && line?.textContent?.includes("Tidied")) {
        state.resultSeen = true;
        state.order.push("result");
        resultObserver.disconnect();
      }
    });
    resultObserver.observe(document.body, { subtree: true, childList: true, characterData: true });
  });

  await runCommand(window, "mind.tidy", "Tidy Chinese text");
  await expect(editor.locator("p", { hasText: "导出为 Word 文件，你好。" }).first()).toBeVisible({
    timeout: 60_000,
  });
  await expect(window.getByTestId("undo-note")).toHaveCount(0);
  await expect(window.getByTestId("undo-message")).toContainText("Tidied");

  const relation = await window.evaluate(
    () => (window as unknown as { __tidyRelation?: TidyRelation }).__tidyRelation,
  );
  expect(relation?.workingInClick).toBe(true);
  expect(relation?.busySeen).toBe(true);
  expect(relation?.tidySeen).toBe(true);
  expect(relation?.resultSeen).toBe(true);
  const order = relation?.order ?? [];
  expect(order).toContain("working");
  expect(order).toContain("tidy");
  expect(order).toContain("result");
  expect(order.indexOf("working")).toBeLessThan(order.indexOf("tidy"));
  expect(order.indexOf("tidy")).toBeLessThan(order.indexOf("result"));
});

for (const language of ["en", "zh-CN"] as const) {
  test(`Print sends the Note's print page to the printer (${language})`, async () => {
    test.setTimeout(180_000);
    const { app, window, editor } = await startMind();
    const line = "Printed from the Note. 打印测试。";
    await window.keyboard.type(line);
    await expect(editor.locator("p").first()).toHaveText(line);
    if (language === "zh-CN") await setLanguage(window, "zh-CN");
    await answerPrintDialog(app);

    // By ⌘P from the text, and from ⌘K.
    if (language === "en") await window.keyboard.press("ControlOrMeta+p");
    else await runCommand(window, "mind.print", "打印");
    await expect.poll(() => printCalls(app), { timeout: 30_000 }).toHaveLength(1);
    const [printed] = await printCalls(app);
    expect(printed?.lang).toBe(language);
    expect(printed?.options).toMatchObject({ printBackground: true, silent: false });
    expect(printed?.text).toContain("Printed from the Note.");

    const bytes = Buffer.from(printed?.pdf ?? "", "base64");
    expect(bytes.subarray(0, 5).toString("latin1")).toBe("%PDF-");
    expect((await pdfText(bytes)).join("\n")).toContain("Printed from the Note.");
    // The system dialog itself is the only part no headless run can answer.
    await expect(window.getByTestId("undo-problem")).toHaveCount(0);
  });
}

test("find and replace in a Note a newer version wrote: Replace is off, says why in both languages, and nothing changes", async () => {
  const { app, window } = await launchApp(dataDir);
  try {
    await dismissChatSetup(window);
    const doc = new Y.Doc();
    const paragraph = new Y.XmlElement("paragraph");
    paragraph.setAttribute("id", "block-1");
    paragraph.insert(0, [new Y.XmlText("tide tide")]);
    doc.getXmlFragment("blocks").push([paragraph]);
    doc.getMap("settings").set("schemaVersion", CONTENT_SCHEMA_VERSION + 1);
    const update = Array.from(Y.encodeStateAsUpdate(doc));
    await window.evaluate(async (bytes) => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const mind = await core.createMind({ title: "From the other computer" });
      await core.applyMindUpdate(mind.id, new Uint8Array(bytes));
      await core.closeMind(mind.id);
    }, update);
    await openFromAll(window, "From the other computer");
    const editor = window.getByTestId("mind-editor");
    await expect(editor).toContainText("tide tide");
    await expect(window.getByTestId("mind-notice-read-only")).toContainText("Read-only");

    await editor.click();
    await window.keyboard.press("ControlOrMeta+Alt+f");
    const bar = window.getByTestId("find-bar");
    await expect(bar).toBeVisible();
    await window.getByTestId("find-field").fill("tide");
    await window.getByTestId("replace-field").fill("wave");
    await expect(window.getByTestId("find-count")).toContainText("2");
    await expect(window.getByTestId("replace-one")).toBeDisabled();
    await expect(window.getByTestId("replace-all")).toBeDisabled();
    await expect(window.getByTestId("find-read-only")).toContainText(
      "A newer IncarnaMind wrote this note",
    );
    await expect(editor).toContainText("tide tide");
    await expect(window.getByTestId("find-replaced")).toHaveCount(0);

    await setLanguage(window, "zh-CN");
    if ((await bar.count()) === 0) {
      await editor.click();
      await window.keyboard.press("ControlOrMeta+Alt+f");
      await window.getByTestId("find-field").fill("tide");
    }
    await expect(window.getByTestId("find-read-only")).toContainText(
      "较新版本的 IncarnaMind 修改过这篇笔记",
    );
    await expect(editor).toContainText("tide tide");
  } finally {
    await app.close();
  }
});

test("after Replace all the find field keeps the keyboard: ⌘Z takes the replacement back and Esc closes the bar", async () => {
  const { app, window } = await startMind("en");
  try {
    const editor = window.getByTestId("mind-editor");
    await window.keyboard.type("tide tide");
    await window.keyboard.press("ControlOrMeta+Alt+f");
    await window.getByTestId("find-field").fill("tide");
    await window.getByTestId("replace-field").fill("wave");
    await window.getByTestId("replace-all").click();
    await expect(editor).toContainText("wave wave");
    await expect(window.getByTestId("find-replaced")).toContainText("Replaced 2");
    await expect(window.getByTestId("find-field")).toBeFocused();

    await window.keyboard.press("ControlOrMeta+z");
    await expect(editor).toContainText("tide tide");
    await expect(window.getByTestId("find-replaced")).toHaveCount(0);

    await window.getByTestId("replace-all").click();
    await expect(editor).toContainText("wave wave");
    await window.keyboard.press("Escape");
    await expect(window.getByTestId("find-bar")).toHaveCount(0);
  } finally {
    await app.close();
  }
});

test("Whole word is off for a Chinese query, and the hint says why, in both languages", async () => {
  const { app, window } = await startMind("en");
  try {
    await window.keyboard.press("ControlOrMeta+Alt+f");
    await window.getByTestId("find-field").fill("潮汐");
    await expect(window.getByTestId("find-whole-word")).toBeDisabled();
    await expect(window.getByTestId("find-whole-word")).toHaveAttribute(
      "title",
      /Chinese text has no word spaces/,
    );
    await setLanguage(window, "zh-CN");
    if ((await window.getByTestId("find-bar").count()) === 0) {
      await window.getByTestId("mind-editor").click();
      await window.keyboard.press("ControlOrMeta+Alt+f");
    }
    await window.getByTestId("find-field").fill("潮汐");
    await expect(window.getByTestId("find-whole-word")).toHaveAttribute(
      "title",
      /中文没有词间空格/,
    );
    await window.getByTestId("find-field").fill("tide");
    await expect(window.getByTestId("find-whole-word")).toBeEnabled();
  } finally {
    await app.close();
  }
});

test("Find stays in its Note's corner as a file opened beside it slides the sidebar away (#5175)", async () => {
  const { app, window } = await startMind("en", 1440);
  try {
    await addDocuments(window, [
      join(__dirname, "../tests/fixtures/formats/Coastal Flood Risk Review.docx"),
    ]);
    const groups = window.getByTestId("tab-group");
    await window.keyboard.press("ControlOrMeta+Alt+Backslash");
    await expect(groups).toHaveCount(2);
    await motionSettled(window);
    const note = groups.nth(1);
    await pointAndClick(window, note.getByTestId("mind-editor"));
    await window.keyboard.press("ControlOrMeta+f");
    const bar = window.getByTestId("find-bar");
    await expect(bar).toBeVisible();
    const sidebar = window.locator('[data-testid="sidebar-panel"][data-hidden="true"]');
    await expect(sidebar).toHaveCount(0);
    await window.evaluate(async () => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const documentId = (await core.listDocuments())[0]?.id ?? "";
      const groupId = (await core.getLayout("main")).groups[0]?.id ?? "";
      await core.changeLayout("main", {
        type: "open",
        item: { kind: "document", documentId },
        where: { in: "group", groupId },
      });
    });
    await expect(sidebar).toHaveCount(1);
    await motionSettled(window);
    const gap = async () => {
      const [over, page] = await Promise.all([
        bar.boundingBox(),
        note.locator(".mind-scroller").boundingBox(),
      ]);
      if (!over || !page) throw new Error("Not drawn.");
      return Math.round(page.x + page.width - (over.x + over.width));
    };
    await expect.poll(gap).toBe(16);
  } finally {
    await app.close();
  }
});

for (const language of ["en", "zh-CN"] as const) {
  test(`the Find bar stays inside a 900x640 window with the sidebar open, including at 150% (${language})`, async () => {
    const { app, window, editor } = await startMind(language, 900);
    try {
      await setWindowSize(app, window, 900, 640);
      await window.keyboard.type("Spring tides rise along the harbour.");
      await window.keyboard.press("ControlOrMeta+Alt+Backslash");
      await expect(window.getByTestId("tab-group")).toHaveCount(2);
      await motionSettled(window);

      const note = window.getByTestId("tab-group").nth(1);
      await pointAndClick(window, note.getByTestId("mind-editor"));
      await window.keyboard.press("ControlOrMeta+f");
      const bar = window.getByTestId("find-bar");
      await expect(bar).toBeVisible();
      await window.getByTestId("find-field").fill("tide");

      const checkFits = async () => {
        const viewportWidth = await window.evaluate(() => globalThis.innerWidth);
        for (const testId of [
          "find-field",
          "find-match-case",
          "find-whole-word",
          "find-previous",
          "find-next",
          "find-close",
        ]) {
          const box = await window.getByTestId(testId).boundingBox();
          expect(box, `${testId} should be visible`).not.toBeNull();
          if (!box) continue;
          expect(box.x, `${testId} left edge`).toBeGreaterThanOrEqual(0);
          expect(box.x + box.width, `${testId} right edge`).toBeLessThanOrEqual(viewportWidth + 1);
        }
      };

      await checkFits();
      await window.getByTestId("find-match-case").click();
      await expect(window.getByTestId("find-match-case")).toHaveAttribute("aria-pressed", "true");

      const browserWindow = await app.browserWindow(window);
      await browserWindow.evaluate((win) => win.webContents.setZoomFactor(1.5));
      await motionSettled(window);
      await checkFits();
      if (language === "en") await screenshot(window, "note-find-bar-narrow-150-en");
      await window.getByTestId("find-whole-word").click();
      await expect(window.getByTestId("find-whole-word")).toHaveAttribute("aria-pressed", "true");
      await browserWindow.evaluate((win) => win.webContents.setZoomFactor(1));
      await expect(editor).toBeVisible();
    } finally {
      await app.close();
    }
  });
}
