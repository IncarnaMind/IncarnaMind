import { realpath } from "node:fs/promises";
import { expect, type Page, test } from "@playwright/test";
import * as Y from "yjs";
import {
  BLOCK_ID_ATTRIBUTE,
  type CoreBridge,
  GENERATED_MARK,
  MIND_CONTENT_FIELD,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
} from "../src/core/api";
import { markKeyOf } from "../src/shared/markKeys";
import { openFromAllByKey } from "./all";
import {
  acceptPlainTextKeys,
  createDataFolder,
  dismissChatSetup,
  frontMind,
  launchApp,
  pointAndClick,
  removeDataFolder,
} from "./app";

let dataDir: string;
let home: string;

test.beforeEach(async () => {
  dataDir = await createDataFolder();
  home = await realpath(await createDataFolder());
});

test.afterEach(async () => {
  for (const folder of [dataDir, home]) await removeDataFolder(folder);
});

function rewrittenText(oldText: string, newText: string, id = "chg-1"): Y.XmlText {
  const text = new Y.XmlText();
  const ref = { id, request: "req-1" };
  text.insert(0, oldText, { [markKeyOf(PROPOSAL_DELETE_MARK, ref.id)]: ref });
  text.insert(oldText.length, newText, {
    [markKeyOf(PROPOSAL_INSERT_MARK, ref.id)]: ref,
    [GENERATED_MARK]: {},
  });
  return text;
}

function plainParagraph(id: string, value: string): Y.XmlElement {
  const p = new Y.XmlElement("paragraph");
  p.setAttribute(BLOCK_ID_ATTRIBUTE, id);
  const t = new Y.XmlText();
  t.insert(0, value);
  p.insert(0, [t]);
  return p;
}

function rewrittenParagraph(id: string, oldText: string, newText: string): Y.XmlElement {
  const p = new Y.XmlElement("paragraph");
  p.setAttribute(BLOCK_ID_ATTRIBUTE, id);
  p.insert(0, [rewrittenText(oldText, newText)]);
  return p;
}

async function seedNote(
  window: Page,
  title: string,
  build: (content: Y.XmlFragment) => void,
): Promise<string> {
  const doc = new Y.Doc();
  build(doc.getXmlFragment(MIND_CONTENT_FIELD));
  const mindId = await window.evaluate(
    async ({ name, update }) => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const mind = await core.createMind({ title: name });
      await core.applyMindUpdate(mind.id, new Uint8Array(update));
      await core.closeMind(mind.id);
      return mind.id;
    },
    { name: title, update: Array.from(Y.encodeStateAsUpdate(doc)) },
  );
  doc.destroy();
  return mindId;
}

async function readDoc(
  window: Page,
): Promise<{ text: string; offset: number; parentSize: number }> {
  return frontMind(window)
    .getByTestId("mind-editor")
    .evaluate((dom) => {
      const ed = (
        dom as unknown as {
          editor?: {
            state: {
              selection: {
                $from: { parentOffset: number; parent: { content: { size: number } } };
              };
              doc: {
                textBetween(a: number, b: number, s: string): string;
                content: { size: number };
              };
            };
          };
        }
      ).editor;
      if (!ed) throw new Error("missing editor");
      return {
        text: ed.state.doc.textBetween(0, ed.state.doc.content.size, "\n"),
        offset: ed.state.selection.$from.parentOffset,
        parentSize: ed.state.selection.$from.parent.content.size,
      };
    });
}

async function focusAtDocPos(window: Page, pos: number): Promise<void> {
  await frontMind(window)
    .getByTestId("mind-editor")
    .evaluate((dom, at) => {
      const ed = (dom as unknown as { editor?: { commands: { focus(p: number): void } } }).editor;
      if (!ed) throw new Error("missing editor");
      ed.commands.focus(at);
    }, pos);
}

async function clickLeftEdge(window: Page, locator: ReturnType<Page["locator"]>): Promise<void> {
  const box = await locator.boundingBox();
  expect(box).not.toBeNull();
  await window.mouse.click(
    (box?.x ?? 0) + 4,
    (box?.y ?? 0) + Math.min(10, (box?.height ?? 20) / 2),
  );
}

async function rejectChange(window: Page): Promise<void> {
  const editor = frontMind(window).getByTestId("mind-editor");
  await pointAndClick(window, editor.locator("ins.proposal-insert").first());
  const reject = frontMind(window).getByTestId("change-reject").first();
  await expect(reject).toBeVisible();
  await pointAndClick(window, reject);
}

test("Chinese collapsed rewritten paragraph: Backspace, Delete, Enter, Refuse, and 1 Undo", async () => {
  test.setTimeout(90_000);
  const { app, window } = await launchApp(dataDir, { home });
  try {
    await acceptPlainTextKeys(window);
    await dismissChatSetup(window);
    const first = "First paragraph stays intact.";
    const oldText = "疏浚，发现7：检查用了10天，列出7处维修。这项工作可以等到春天。";
    const newText = "建议修订 73-20：根据最新潮汐表调整了靠泊顺序与维修窗口。";
    const mindId = await seedNote(window, "Chinese rewrite boundary", (c) => {
      c.insert(0, [plainParagraph("p1", first), rewrittenParagraph("p2", oldText, newText)]);
    });
    await openFromAllByKey(window, `mind:${mindId}`);

    const editor = frontMind(window).getByTestId("mind-editor");
    const rewritten = editor.locator("p.change-rewritten").first();
    await expect(rewritten).toBeVisible();
    await expect(rewritten.locator("del.proposal-delete")).toBeHidden();

    // 1. Backspace at visual start joins with previous paragraph while keeping hidden original.
    await clickLeftEdge(window, rewritten);
    await expect.poll(async () => (await readDoc(window)).offset).toBe(oldText.length);
    await window.keyboard.press("Backspace");
    await expect
      .poll(async () => (await readDoc(window)).text)
      .toBe(`${first}${oldText}${newText}`);

    // 2. 1 Undo restores the collapsed rewritten paragraph.
    await window.keyboard.press("ControlOrMeta+z");
    await expect(rewritten).toBeVisible();
    await expect(rewritten.locator("del.proposal-delete")).toBeHidden();

    // 3. Enter at visual start inserts an empty line before, keeping hidden original + new text together.
    await clickLeftEdge(window, rewritten);
    await expect.poll(async () => (await readDoc(window)).offset).toBe(oldText.length);
    await window.keyboard.press("Enter");
    await expect
      .poll(async () => (await readDoc(window)).text)
      .toBe(`${first}\n\n${oldText}${newText}`);
    await window.keyboard.press("ControlOrMeta+z");
    await expect
      .poll(async () => (await readDoc(window)).text)
      .toBe(`${first}\n${oldText}${newText}`);

    // 4. Delete at end of paragraph before joins without erasing hidden original.
    await pointAndClick(window, editor.locator("p").first());
    await focusAtDocPos(window, 1 + first.length);
    await expect.poll(async () => (await readDoc(window)).offset).toBe(first.length);
    await window.keyboard.press("Delete");
    await expect
      .poll(async () => (await readDoc(window)).text)
      .toBe(`${first}${oldText}${newText}`);

    // 5. Rejecting still restores the entire original text.
    await rejectChange(window);
    await expect(editor).toContainText(`${first}${oldText}`);
    await expect(editor).not.toContainText(newText);
  } finally {
    await app.close();
  }
});

test("English collapsed rewritten paragraph and real Chromium IME composition", async () => {
  test.setTimeout(90_000);
  const { app, window } = await launchApp(dataDir, { home });
  try {
    await acceptPlainTextKeys(window);
    await dismissChatSetup(window);
    const first = "Opening sentence.";
    const oldText = "The earlier draft listed four repairs for spring.";
    const newText = "Revised schedule moves berth repairs to autumn.";
    const mindId = await seedNote(window, "English and IME boundary", (c) => {
      c.insert(0, [plainParagraph("p1", first), rewrittenParagraph("p2", oldText, newText)]);
    });
    await openFromAllByKey(window, `mind:${mindId}`);

    const editor = frontMind(window).getByTestId("mind-editor");
    const rewritten = editor.locator("p.change-rewritten").first();
    await expect(rewritten).toBeVisible();
    await expect(rewritten.locator("del.proposal-delete")).toBeHidden();

    // 1. Real Chromium IME composition at visual start lands in visible text without altering hidden original.
    await clickLeftEdge(window, rewritten);
    await expect.poll(async () => (await readDoc(window)).offset).toBe(oldText.length);
    const cdp = await window.context().newCDPSession(window);
    try {
      await cdp.send("Input.imeSetComposition", {
        text: "nihao",
        selectionStart: 5,
        selectionEnd: 5,
      });
      await cdp.send("Input.insertText", { text: "你好" });
    } finally {
      await cdp.detach();
    }
    await expect
      .poll(async () => (await readDoc(window)).text)
      .toBe(`${first}\n${oldText}你好${newText}`);

    // 1 Undo removes the composed text and restores collapsed rewritten paragraph.
    await window.keyboard.press("ControlOrMeta+z");
    await expect(rewritten).toBeVisible();
    await expect(rewritten.locator("del.proposal-delete")).toBeHidden();

    // 2. Backspace at visual start joins with previous paragraph cleanly.
    await clickLeftEdge(window, rewritten);
    await expect.poll(async () => (await readDoc(window)).offset).toBe(oldText.length);
    await window.keyboard.press("Backspace");
    await expect
      .poll(async () => (await readDoc(window)).text)
      .toBe(`${first}${oldText}${newText}`);

    // 3. Reject restores the English original whole.
    await rejectChange(window);
    await expect(editor).toContainText(`${first}${oldText}`);
    await expect(editor).not.toContainText(newText);
  } finally {
    await app.close();
  }
});

test("Note's first paragraph, heading, list item, and table cell preserve hidden originals", async () => {
  test.setTimeout(120_000);
  const { app, window } = await launchApp(dataDir, { home });
  try {
    await acceptPlainTextKeys(window);
    await dismissChatSetup(window);

    // 1. Note's first paragraph: Backspace at visual start does nothing; hidden original stays.
    const firstId = await seedNote(window, "First paragraph boundary", (c) => {
      c.insert(0, [rewrittenParagraph("p1", "Original opening line.", "Rewritten opening line.")]);
    });
    await openFromAllByKey(window, `mind:${firstId}`);
    const editor = frontMind(window).getByTestId("mind-editor");
    const firstP = editor.locator("p.change-rewritten").first();
    await expect(firstP).toBeVisible();
    await expect(firstP.locator("del.proposal-delete")).toBeHidden();
    await clickLeftEdge(window, firstP);
    await expect
      .poll(async () => (await readDoc(window)).offset)
      .toBe("Original opening line.".length);
    await window.keyboard.press("Backspace");
    await expect
      .poll(async () => (await readDoc(window)).text)
      .toBe("Original opening line.Rewritten opening line.");
    await rejectChange(window);
    await expect(editor).toContainText("Original opening line.");

    // 2. Heading: Backspace at visual start joins into previous paragraph, keeping hidden original.
    const headingId = await seedNote(window, "Heading boundary", (c) => {
      const h = new Y.XmlElement("heading");
      h.setAttribute(BLOCK_ID_ATTRIBUTE, "h1");
      h.setAttribute("level", 2 as unknown as string);
      h.insert(0, [rewrittenText("Old Heading", "New Heading")]);
      c.insert(0, [plainParagraph("p0", "Intro."), h]);
    });
    await openFromAllByKey(window, `mind:${headingId}`);
    const heading = editor.locator("h2.change-rewritten").first();
    await expect(heading).toBeVisible();
    await expect(heading.locator("del.proposal-delete")).toBeHidden();
    await clickLeftEdge(window, heading);
    await expect.poll(async () => (await readDoc(window)).offset).toBe("Old Heading".length);
    await window.keyboard.press("Backspace");
    await expect
      .poll(async () => (await readDoc(window)).text)
      .toBe("Intro.Old HeadingNew Heading");
    await window.keyboard.press("ControlOrMeta+z");
    await expect(heading).toBeVisible();
    await clickLeftEdge(window, heading);
    await window.keyboard.press("Backspace");
    await expect
      .poll(async () => (await readDoc(window)).text)
      .toBe("Intro.Old HeadingNew Heading");
    await rejectChange(window);
    await expect(editor).toContainText("Intro.Old Heading");

    // 3. List item: Backspace at visual start of 2nd item joins into 1st, keeping hidden original.
    const listId = await seedNote(window, "List item boundary", (c) => {
      const list = new Y.XmlElement("bulletList");
      list.setAttribute(BLOCK_ID_ATTRIBUTE, "lst-1");
      const li1 = new Y.XmlElement("listItem");
      li1.insert(0, [plainParagraph("li-p1", "Item one.")]);
      const li2 = new Y.XmlElement("listItem");
      li2.insert(0, [rewrittenParagraph("li-p2", "Old item two.", "New item two.")]);
      list.insert(0, [li1, li2]);
      c.insert(0, [list]);
    });
    await openFromAllByKey(window, `mind:${listId}`);
    const listP = editor.locator("li p.change-rewritten").first();
    await expect(listP).toBeVisible();
    await expect(listP.locator("del.proposal-delete")).toBeHidden();
    await clickLeftEdge(window, listP);
    await expect.poll(async () => (await readDoc(window)).offset).toBe("Old item two.".length);
    await window.keyboard.press("Backspace");
    await expect
      .poll(async () => (await readDoc(window)).text)
      .toBe("Item one.Old item two.New item two.");
    await rejectChange(window);
    await expect(editor).toContainText("Item one.Old item two.");

    // 4. Table cell: Backspace at visual start does not cross cell boundary; hidden original stays.
    const tableId = await seedNote(window, "Table cell boundary", (c) => {
      const tbl = new Y.XmlElement("table");
      tbl.setAttribute(BLOCK_ID_ATTRIBUTE, "tbl-1");
      const row = new Y.XmlElement("tableRow");
      const c1 = new Y.XmlElement("tableCell");
      c1.insert(0, [plainParagraph("c1-p1", "Cell A")]);
      const c2 = new Y.XmlElement("tableCell");
      c2.insert(0, [rewrittenParagraph("c2-p1", "Old Cell B", "New Cell B")]);
      row.insert(0, [c1, c2]);
      tbl.insert(0, [row]);
      c.insert(0, [tbl]);
    });
    await openFromAllByKey(window, `mind:${tableId}`);
    const cellP = editor.locator("td p.change-rewritten").first();
    await expect(cellP).toBeVisible();
    await expect(cellP.locator("del.proposal-delete")).toBeHidden();
    await clickLeftEdge(window, cellP);
    await expect.poll(async () => (await readDoc(window)).offset).toBe("Old Cell B".length);
    await window.keyboard.press("Backspace");
    await expect
      .poll(async () => (await readDoc(window)).text)
      .toBe("Cell A\nOld Cell BNew Cell B");
    await rejectChange(window);
    await expect(editor).toContainText("Old Cell B");
  } finally {
    await app.close();
  }
});
