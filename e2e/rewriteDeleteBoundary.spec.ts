import { realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import * as Y from "yjs";
import {
  BLOCK_ID_ATTRIBUTE,
  CITATION_NODE,
  type CoreBridge,
  GENERATED_MARK,
  MIND_CONTENT_FIELD,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
} from "../src/core/api";
import { blockProposal, setProposal } from "../src/core/proposals/write";
import { markKeyOf } from "../src/shared/markKeys";
import { NODE_CHARACTER, recordedTarget } from "../src/shared/proposals";
import { openFromAllByKey } from "./all";
import {
  acceptPlainTextKeys,
  addDocuments,
  createDataFolder,
  dismissChatSetup,
  dragBlock,
  expectReadyDocuments,
  frontMind,
  launchApp,
  pointAndClick,
  removeDataFolder,
  slideToHandle,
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
  const ref = { id, request: "req-1", target: recordedTarget(oldText) };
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
      const ed = (
        dom as unknown as {
          editor?: {
            view: { focus(): void };
            commands: { setTextSelection(p: number): void };
          };
        }
      ).editor;
      if (!ed) throw new Error("missing editor");
      ed.view.focus();
      ed.commands.setTextSelection(at);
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
  await pointAndClick(
    window,
    editor.locator("ins.proposal-insert:visible, del.proposal-delete:visible").first(),
  );
  const reject = frontMind(window).getByTestId("change-reject").first();
  await expect(reject).toBeVisible();
  await pointAndClick(window, reject);
}

for (const direction of ["ArrowLeft", "ArrowRight"] as const)
  test(`${direction} before composition keeps words around a hidden original`, async () => {
    test.setTimeout(90_000);
    const { app, window } = await launchApp(dataDir, { home });
    try {
      await acceptPlainTextKeys(window);
      await dismissChatSetup(window);
      const mindId = await seedNote(window, "Composition and original", (content) => {
        content.insert(0, [
          plainParagraph("p1", "alpha"),
          rewrittenParagraph("p2", "OLD ", "omega"),
        ]);
      });
      await openFromAllByKey(window, `mind:${mindId}`);
      const editor = frontMind(window).getByTestId("mind-editor");
      await expect(editor.locator("del.proposal-delete")).toBeHidden();
      await pointAndClick(window, editor.locator("p").first());
      const cdp = await window.context().newCDPSession(window);
      try {
        await window.keyboard.press("ControlOrMeta+a");
        await expect
          .poll(() =>
            editor.evaluate((dom) => {
              const ed = (
                dom as unknown as { editor: { state: { selection: { empty: boolean } } } }
              ).editor;
              return ed.state.selection.empty;
            }),
          )
          .toBe(false);
        await window.keyboard.press(direction);
        await cdp.send("Input.imeSetComposition", {
          text: "chao",
          selectionStart: 4,
          selectionEnd: 4,
        });
        await cdp.send("Input.insertText", { text: "潮汐" });
      } finally {
        await cdp.detach();
      }
      await expect
        .poll(async () => (await readDoc(window)).text)
        .toBe(direction === "ArrowLeft" ? "潮汐alpha\nOLD omega" : "alpha\nOLD omega潮汐");
      await window.keyboard.press("ControlOrMeta+z");
      await expect.poll(async () => (await readDoc(window)).text).toBe("alpha\nOLD omega");
    } finally {
      await app.close();
    }
  });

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

test("Arrow keys across hidden stretches, Block menu Delete, and drag by handle keep Proposals intact", async () => {
  test.setTimeout(120_000);
  const { app, window } = await launchApp(dataDir, { home });
  try {
    await acceptPlainTextKeys(window);
    await dismissChatSetup(window);

    const mindId = await seedNote(window, "Arrows, delete, and drag", (c) => {
      c.insert(0, [
        plainParagraph("p1", "First."),
        rewrittenParagraph("p2", "OLD original.", "NEW text."),
        plainParagraph("p3", "Last."),
      ]);
    });
    await openFromAllByKey(window, `mind:${mindId}`);
    const editor = frontMind(window).getByTestId("mind-editor");
    const rewritten = editor.locator("p.change-rewritten").first();
    await expect(rewritten).toBeVisible();
    await expect(rewritten.locator("del.proposal-delete")).toBeHidden();

    // 1. ArrowRight from end of p1 crosses hidden stretch into p2 and on to p3 without getting stuck.
    await pointAndClick(window, editor.locator("p").first());
    await focusAtDocPos(window, 1 + "First.".length);
    await expect.poll(async () => (await readDoc(window)).offset).toBe("First.".length);
    for (let i = 0; i < 12; i++) await window.keyboard.press("ArrowRight");
    const afterRight = await editor.evaluate((dom) => {
      const ed = (
        dom as unknown as {
          editor?: { state: { selection: { $from: { parent: { textContent: string } } } } };
        }
      ).editor;
      return ed?.state.selection.$from.parent.textContent ?? "";
    });
    expect(afterRight).toBe("Last.");

    // ArrowLeft back through p2 crosses hidden stretch into p1 without getting stuck.
    for (let i = 0; i < 15; i++) await window.keyboard.press("ArrowLeft");
    const afterLeft = await editor.evaluate((dom) => {
      const ed = (
        dom as unknown as {
          editor?: { state: { selection: { $from: { parent: { textContent: string } } } } };
        }
      ).editor;
      return ed?.state.selection.$from.parent.textContent ?? "";
    });
    expect(afterLeft).toBe("First.");

    // 2. Block menu Delete removes the whole rewritten paragraph; 1 Undo restores it pending & collapsed.
    await (await slideToHandle(window, rewritten)).click();
    await expect(window.getByTestId("block-actions")).toBeVisible();
    await window.getByTestId("block.delete").click();
    await expect(window.getByTestId("block-actions")).toBeHidden();
    await expect.poll(async () => (await readDoc(window)).text).toBe("First.\nLast.");
    await window.keyboard.press("ControlOrMeta+z");
    await expect(rewritten).toBeVisible();
    await expect(rewritten.locator("del.proposal-delete")).toBeHidden();
    await expect
      .poll(async () => (await readDoc(window)).text)
      .toBe("First.\nOLD original.NEW text.\nLast.");

    // 3. Drag by the handle moves the rewritten paragraph above p1 while keeping it pending & collapsed.
    await dragBlock(window, rewritten, editor.locator("p").first());
    await expect
      .poll(async () => (await readDoc(window)).text)
      .toBe("OLD original.NEW text.\nFirst.\nLast.");
    await expect(editor.locator("p.change-rewritten").first()).toBeVisible();
    await expect(
      editor.locator("p.change-rewritten").first().locator("del.proposal-delete"),
    ).toBeHidden();

    // 1 Undo moves it back to the middle, still pending.
    await window.keyboard.press("ControlOrMeta+z");
    await expect
      .poll(async () => (await readDoc(window)).text)
      .toBe("First.\nOLD original.NEW text.\nLast.");

    // Drag up again and Refuse in the new place -> restores OLD original. at the top.
    await dragBlock(
      window,
      editor.locator("p.change-rewritten").first(),
      editor.locator("p").first(),
    );
    await expect
      .poll(async () => (await readDoc(window)).text)
      .toBe("OLD original.NEW text.\nFirst.\nLast.");
    await rejectChange(window);
    await expect
      .poll(async () => (await readDoc(window)).text)
      .toBe("OLD original.\nFirst.\nLast.");
  } finally {
    await app.close();
  }
});

test("Replace all and Cut + Paste with a Citation preserve hidden originals, Refuse, and 1 Undo", async () => {
  test.setTimeout(120_000);
  const sources = await createDataFolder();
  const { app, window } = await launchApp(dataDir, { home });
  try {
    await acceptPlainTextKeys(window);
    await dismissChatSetup(window);

    // 1. Replace all skips hidden words, replaces visible matches, keeps Proposal pending, undoes in 1 step, and Refuse restores original.
    const replaceId = await seedNote(window, "Replace all boundary", (c) => {
      c.insert(0, [
        plainParagraph("p1", "OLD target line."),
        rewrittenParagraph("p2", "OLD hidden line.", "NEW target line."),
      ]);
    });
    await openFromAllByKey(window, `mind:${replaceId}`);
    const editor = frontMind(window).getByTestId("mind-editor");
    await expect(editor.locator("p.change-rewritten del.proposal-delete")).toBeHidden();

    await window.keyboard.press("ControlOrMeta+Alt+f");
    const findField = window.getByTestId("find-field");
    await expect(findField).toBeVisible();
    await findField.fill("OLD");
    await expect(window.getByTestId("find-count")).toHaveText("1 of 1");

    await findField.fill("target");
    await window.getByTestId("replace-field").fill("updated");
    await window.getByTestId("replace-all").click();
    await expect(window.getByTestId("find-replaced")).toHaveText("Replaced 2 · Undo");
    await expect
      .poll(async () => (await readDoc(window)).text)
      .toBe("OLD updated line.\nOLD hidden line.NEW updated line.");

    // 1 Undo restores both replacements.
    await window.keyboard.press("Escape");
    await window.keyboard.press("ControlOrMeta+z");
    await expect
      .poll(async () => (await readDoc(window)).text)
      .toBe("OLD target line.\nOLD hidden line.NEW target line.");

    // Replace all again, then Refuse restores the untouched hidden original.
    await window.keyboard.press("ControlOrMeta+Alt+f");
    await window.getByTestId("find-field").fill("target");
    await window.getByTestId("replace-field").fill("updated");
    await window.getByTestId("replace-all").click();
    await expect(window.getByTestId("find-replaced")).toHaveText("Replaced 2 · Undo");
    await window.keyboard.press("Escape");
    await rejectChange(window);
    await expect.poll(async () => (await readDoc(window)).text).toContain("OLD hidden line.");

    // 2. Cut + Paste with a Citation puts the same formatted Citation on the clipboard as Copy, keeps hidden original for Refuse, and 1 Undo restores.
    const docPath = join(sources, "Harbour.txt");
    await writeFile(docPath, "Harbour quote from the north quay log.\n");
    await addDocuments(window, [docPath]);
    await expectReadyDocuments(window, 1);
    const docInfo = await window.evaluate(async () => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const docs = await core.listDocuments();
      const first = docs[0];
      return first ? { id: first.id, name: first.name, contentHash: first.contentHash } : null;
    });
    expect(docInfo).not.toBeNull();

    const cutId = await seedNote(window, "Cut paste citation", (c) => {
      const p1 = new Y.XmlElement("paragraph");
      p1.setAttribute(BLOCK_ID_ATTRIBUTE, "p1");
      const removed = `OLD cited ${NODE_CHARACTER}`;
      const ref = { id: "chg-c", request: "req-1", target: recordedTarget(removed) };
      const tBefore = new Y.XmlText();
      tBefore.insert(0, "OLD cited ", { [markKeyOf(PROPOSAL_DELETE_MARK, ref.id)]: ref });
      const cite = new Y.XmlElement(CITATION_NODE);
      cite.setAttribute("passageId", `passage-${docInfo?.id ?? ""}`);
      cite.setAttribute("documentId", docInfo?.id ?? "");
      cite.setAttribute("documentName", docInfo?.name ?? "Harbour.txt");
      cite.setAttribute("contentHash", docInfo?.contentHash ?? "");
      cite.setAttribute("location", { kind: "text", offset: 0, length: 38 } as unknown as string);
      cite.setAttribute("quote", "Harbour quote from the north quay log.");
      cite.setAttribute("check", "found");
      setProposal(cite, blockProposal(ref, "delete", removed));
      const tAfter = new Y.XmlText();
      tAfter.insert(0, "NEW visible words.", {
        [markKeyOf(PROPOSAL_INSERT_MARK, ref.id)]: ref,
        [GENERATED_MARK]: {},
      });
      const newCite = new Y.XmlElement(CITATION_NODE);
      newCite.setAttribute("passageId", `passage-${docInfo?.id ?? ""}`);
      newCite.setAttribute("documentId", docInfo?.id ?? "");
      newCite.setAttribute("documentName", docInfo?.name ?? "Harbour.txt");
      newCite.setAttribute("contentHash", docInfo?.contentHash ?? "");
      newCite.setAttribute("location", {
        kind: "text",
        offset: 0,
        length: 38,
      } as unknown as string);
      newCite.setAttribute("quote", "Harbour quote from the north quay log.");
      newCite.setAttribute("check", "found");
      setProposal(newCite, blockProposal(ref, "insert", ""));
      p1.insert(0, [tBefore, cite, tAfter, newCite]);
      c.insert(0, [p1, plainParagraph("p2", "Target: ")]);
    });
    await openFromAllByKey(window, `mind:${cutId}`);
    const cutEditor = frontMind(window).getByTestId("mind-editor");
    await expect(cutEditor.locator("p.change-rewritten")).toBeVisible();
    await expect(cutEditor.locator("p.change-rewritten del.proposal-delete")).toBeHidden();

    // Select all of paragraph 1 and Cut -> visible NEW words + added Citation go, hidden OLD + old Citation stay.
    await pointAndClick(window, cutEditor.locator("p.change-rewritten"));
    await expect(cutEditor).toBeFocused();
    await cutEditor.evaluate((dom) => {
      const ed = (
        dom as unknown as {
          editor?: {
            view: { focus(): void };
            commands: {
              setTextSelection(range: { from: number; to: number }): void;
            };
            state: { doc: { child(i: number): { nodeSize: number } } };
          };
        }
      ).editor;
      if (!ed) throw new Error("missing editor");
      ed.view.focus();
      ed.commands.setTextSelection({ from: 1, to: ed.state.doc.child(0).nodeSize - 1 });
    });
    await window.keyboard.press("ControlOrMeta+x");
    await expect.poll(async () => (await readDoc(window)).text).toBe("OLD cited \nTarget: ");

    // Paste at end of paragraph 2 -> visible NEW words and added Citation arrive, with no hidden OLD words.
    const targetEnd = await cutEditor.evaluate((dom) => {
      const ed = (dom as unknown as { editor?: { state: { doc: { content: { size: number } } } } })
        .editor;
      return (ed?.state.doc.content.size ?? 1) - 1;
    });
    await focusAtDocPos(window, targetEnd);
    await window.keyboard.press("ControlOrMeta+v");
    await expect(cutEditor.locator("p").nth(1).getByTestId("citation")).toHaveCount(1);
    await expect(cutEditor.locator("p").nth(1)).toContainText("Target: NEW visible words.");
    await expect(cutEditor.locator("p").nth(1)).not.toContainText("OLD cited");

    // 1 Undo removes paste; another Undo restores the cut rewritten paragraph; Refuse restores original.
    await window.keyboard.press("ControlOrMeta+z");
    await expect(cutEditor.locator("p").nth(1).getByTestId("citation")).toHaveCount(0);
    await window.keyboard.press("ControlOrMeta+z");
    await expect(cutEditor.locator("p.change-rewritten")).toBeVisible();
    await rejectChange(window);
    await expect(cutEditor.locator("p").first()).toContainText("OLD cited");
    await expect(cutEditor.locator("p").first().getByTestId("citation")).toHaveCount(1);
  } finally {
    await app.close();
    await removeDataFolder(sources);
  }
});
