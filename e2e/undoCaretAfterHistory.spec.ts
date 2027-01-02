import { realpath } from "node:fs/promises";
import { expect, type Page, test } from "@playwright/test";
import type { Editor } from "@tiptap/core";
import { ANSWER_BLOCK, PROPOSAL_ATTRIBUTE, QUESTION_BLOCK } from "../src/core/api";
import { blockProposal } from "../src/core/proposals/write";
import { openFromAllByKey } from "./all";
import {
  createDataFolder,
  dismissChatSetup,
  focusSettled,
  frontMind,
  launchApp,
  mindNode,
  removeDataFolder,
  setWindowSize,
} from "./app";
import {
  blockProposalParagraph,
  plainParagraph,
  rewrittenBlock,
  seedNote,
} from "./editorActions/fixtures";

interface CaretInfo {
  parentType: string;
  parentId: string | null;
  text: string;
  offset: number;
  from: number;
  hiddenBlockVisible: boolean;
}

async function caretOf(window: Page): Promise<CaretInfo> {
  const editor = frontMind(window).getByTestId("mind-editor");
  return editor.evaluate((dom) => {
    const note = (dom as unknown as { editor: Editor }).editor;
    const { $from, from } = note.state.selection;
    const hiddenEl = dom.querySelector('[data-id="folded-old"]');
    const hiddenBlockVisible = hiddenEl !== null && getComputedStyle(hiddenEl).display !== "none";
    return {
      parentType: $from.parent.type.name,
      parentId: ($from.parent.attrs.id as string | null) ?? null,
      text: $from.parent.textContent,
      offset: $from.parentOffset,
      from,
      hiddenBlockVisible,
    };
  });
}

async function clickTextAt(window: Page, blockId: string, charOffset: number): Promise<void> {
  const editor = frontMind(window).getByTestId("mind-editor");
  const block = editor.locator(`[data-id="${blockId}"]`).first();
  await block.scrollIntoViewIfNeeded();
  const point = await block.evaluate((element, target) => {
    const walker = element.ownerDocument.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    let remaining = target;
    let last: Text | null = null;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = node as Text;
      const parent = text.parentElement;
      if (parent && getComputedStyle(parent).display === "none") continue;
      const len = text.textContent?.length ?? 0;
      last = text;
      if (remaining < len) {
        const range = element.ownerDocument.createRange();
        range.setStart(text, remaining);
        range.setEnd(text, remaining + 1);
        const rect = range.getBoundingClientRect();
        return { x: rect.left + 0.5, y: rect.top + rect.height / 2 };
      }
      remaining -= len;
    }
    if (!last) {
      const rect = element.getBoundingClientRect();
      return { x: rect.left + 2, y: rect.top + rect.height / 2 };
    }
    const len = last.textContent?.length ?? 0;
    const range = element.ownerDocument.createRange();
    range.setStart(last, Math.max(0, len - 1));
    range.setEnd(last, len);
    const rect = range.getBoundingClientRect();
    return { x: rect.right - 0.5, y: rect.top + rect.height / 2 };
  }, charOffset);
  await window.mouse.click(point.x, point.y);
  await focusSettled(window, editor);
}

async function clickBlockEnd(window: Page, blockId: string): Promise<void> {
  const editor = frontMind(window).getByTestId("mind-editor");
  const block = editor.locator(`[data-id="${blockId}"]`).first();
  await block.scrollIntoViewIfNeeded();
  const box = await block.boundingBox();
  if (!box) throw new Error(`Block ${blockId} is not visible.`);
  await window.mouse.click(box.x + box.width - 2, box.y + box.height / 2);
  await focusSettled(window, editor);
}

async function pasteTwoParagraphs(window: Page, first: string, second: string): Promise<void> {
  const editor = frontMind(window).getByTestId("mind-editor");
  await editor.evaluate(
    (dom, { a, b }) => {
      const data = new DataTransfer();
      data.setData("text/html", `<p>${a}</p><p>${b}</p>`);
      data.setData("text/plain", `${a}\n${b}`);
      const event = new ClipboardEvent("paste", {
        clipboardData: data,
        bubbles: true,
        cancelable: true,
      });
      const root = dom.querySelector(".ProseMirror") ?? dom;
      root.dispatchEvent(event);
    },
    { a: first, b: second },
  );
}

test("Undo and Redo keep the caret at the changed Block without unfolding sections", async () => {
  test.setTimeout(300_000);
  const data = await createDataFolder();
  const home = await realpath(await createDataFolder());
  const { app, window } = await launchApp(data, { home });
  try {
    await dismissChatSetup(window);
    await setWindowSize(app, window, 1280, 900);

    const id = await seedNote(window, "Undo caret after history", (doc, blocks) => {
      blocks.push([
        rewrittenBlock(doc, "Earlier heading", "Current heading", {
          id: "folded-heading",
          proposalId: "chg-h",
          request: "req-1",
          nodeName: "heading",
        }),
        blockProposalParagraph(doc, "Removed body.", "delete", {
          id: "folded-old",
          proposalId: "chg-old",
          request: "req-1",
        }),
        mindNode(
          "paragraph",
          {
            id: "folded-new",
            [PROPOSAL_ATTRIBUTE]: blockProposal({ id: "chg-new", request: "req-1" }, "insert", ""),
          },
          ["Waiting new paragraph."],
        ),
        mindNode("heading", { id: "plain-heading", level: 2 }, ["Ordinary section"]),
        plainParagraph("Ordinary middle words.", "ordinary-middle"),
        plainParagraph("Ordinary end line.", "ordinary-end"),
        mindNode("bulletList", { id: "list" }, [
          mindNode("listItem", {}, [plainParagraph("First item words.", "list-one")]),
          mindNode("listItem", {}, [plainParagraph("Second item words.", "list-two")]),
        ]),
        mindNode("table", { id: "table" }, [
          mindNode("tableRow", {}, [
            mindNode("tableCell", {}, [plainParagraph("Cell alpha beta.", "cell-one")]),
          ]),
        ]),
        plainParagraph("Paste target.", "paste-target"),
        plainParagraph("Block to delete.", "delete-target"),
        plainParagraph("Keep below delete.", "after-delete"),
        mindNode(QUESTION_BLOCK, { id: "q1" }, ["Folded question?"]),
        mindNode(ANSWER_BLOCK, { id: "a1", questionId: "q1" }, [
          plainParagraph("Answer text.", "ans-body"),
        ]),
        plainParagraph("Beside folded answer.", "beside-folded"),
      ]);
    });

    await openFromAllByKey(window, `mind:${id}`);
    const editor = frontMind(window).getByTestId("mind-editor");
    await expect(editor.locator('[data-id="folded-new"]')).toBeVisible();
    expect((await caretOf(window)).hiddenBlockVisible).toBe(false);

    // 1. Waiting new paragraph inside a folded rewritten section: Enter, pause, Undo, Redo, type.
    await clickBlockEnd(window, "folded-new");
    await window.waitForTimeout(600);
    await window.keyboard.press("Enter");
    await expect.poll(async () => (await caretOf(window)).text).toBe("");
    await window.waitForTimeout(600);
    await window.keyboard.press("ControlOrMeta+z");
    await expect
      .poll(() => caretOf(window))
      .toMatchObject({
        parentId: "folded-new",
        text: "Waiting new paragraph.",
        offset: "Waiting new paragraph.".length,
        hiddenBlockVisible: false,
      });
    await window.keyboard.press("ControlOrMeta+Shift+z");
    await expect
      .poll(() => caretOf(window))
      .toMatchObject({
        parentType: "paragraph",
        text: "",
        offset: 0,
        hiddenBlockVisible: false,
      });
    await window.keyboard.type("x");
    await expect
      .poll(() => caretOf(window))
      .toMatchObject({
        parentType: "paragraph",
        text: "x",
        hiddenBlockVisible: false,
      });
    expect(await editor.locator('[data-id="folded-heading"] ins.proposal-insert').innerText()).toBe(
      "Current heading",
    );

    // 2. Ordinary paragraph (middle + end): two Enter steps with pauses, click elsewhere, Undo twice, Redo twice, type.
    await clickTextAt(window, "ordinary-middle", "Ordinary ".length);
    await window.waitForTimeout(600);
    await window.keyboard.press("Enter");
    await expect
      .poll(() => caretOf(window))
      .toMatchObject({
        parentType: "paragraph",
        text: "middle words.",
        offset: 0,
      });
    await window.waitForTimeout(600);
    await clickBlockEnd(window, "ordinary-end");
    await window.waitForTimeout(600);
    await window.keyboard.press("Enter");
    await expect
      .poll(() => caretOf(window))
      .toMatchObject({
        parentType: "paragraph",
        text: "",
        offset: 0,
      });
    // Click elsewhere before Undo twice.
    await clickBlockEnd(window, "plain-heading");
    await window.keyboard.press("ControlOrMeta+z");
    await expect
      .poll(() => caretOf(window))
      .toMatchObject({
        parentId: "ordinary-end",
        text: "Ordinary end line.",
        offset: "Ordinary end line.".length,
      });
    await window.keyboard.press("ControlOrMeta+z");
    await expect
      .poll(() => caretOf(window))
      .toMatchObject({
        parentId: "ordinary-middle",
        text: "Ordinary middle words.",
        offset: "Ordinary ".length,
      });
    // Click elsewhere before Redo twice.
    await clickBlockEnd(window, "plain-heading");
    await window.keyboard.press("ControlOrMeta+Shift+z");
    await expect
      .poll(() => caretOf(window))
      .toMatchObject({
        parentType: "paragraph",
        text: "middle words.",
        offset: 0,
      });
    await window.keyboard.press("ControlOrMeta+Shift+z");
    await expect
      .poll(() => caretOf(window))
      .toMatchObject({
        parentType: "paragraph",
        text: "",
        offset: 0,
      });
    await window.keyboard.type("E");
    await expect
      .poll(() => caretOf(window))
      .toMatchObject({
        parentType: "paragraph",
        text: "E",
      });

    // 3. List item: Enter at middle and end, Undo twice, Redo twice, type.
    await clickTextAt(window, "list-one", "First ".length);
    await window.waitForTimeout(600);
    await window.keyboard.press("Enter");
    await expect
      .poll(() => caretOf(window))
      .toMatchObject({
        parentType: "paragraph",
        text: "item words.",
        offset: 0,
      });
    await window.waitForTimeout(600);
    await clickBlockEnd(window, "list-two");
    await window.waitForTimeout(600);
    await window.keyboard.press("Enter");
    await expect
      .poll(() => caretOf(window))
      .toMatchObject({
        parentType: "paragraph",
        text: "",
        offset: 0,
      });
    await window.keyboard.press("ControlOrMeta+z");
    await expect
      .poll(() => caretOf(window))
      .toMatchObject({
        parentId: "list-two",
        text: "Second item words.",
        offset: "Second item words.".length,
      });
    await window.keyboard.press("ControlOrMeta+z");
    await expect
      .poll(() => caretOf(window))
      .toMatchObject({
        parentId: "list-one",
        text: "First item words.",
        offset: "First ".length,
      });
    await window.keyboard.press("ControlOrMeta+Shift+z");
    await expect
      .poll(() => caretOf(window))
      .toMatchObject({
        parentType: "paragraph",
        text: "item words.",
        offset: 0,
      });
    await window.keyboard.press("ControlOrMeta+Shift+z");
    await expect
      .poll(() => caretOf(window))
      .toMatchObject({
        parentType: "paragraph",
        text: "",
        offset: 0,
      });
    await window.keyboard.type("L");
    await expect.poll(() => caretOf(window)).toMatchObject({ parentType: "paragraph", text: "L" });

    // 4. Table cell: Enter in middle, Undo, Redo, type.
    await clickTextAt(window, "cell-one", "Cell ".length);
    await window.waitForTimeout(600);
    await window.keyboard.press("Enter");
    await expect
      .poll(() => caretOf(window))
      .toMatchObject({
        parentType: "paragraph",
        text: "alpha beta.",
        offset: 0,
      });
    await window.waitForTimeout(600);
    await window.keyboard.press("ControlOrMeta+z");
    await expect
      .poll(() => caretOf(window))
      .toMatchObject({
        parentId: "cell-one",
        text: "Cell alpha beta.",
        offset: "Cell ".length,
      });
    await window.keyboard.press("ControlOrMeta+Shift+z");
    await expect
      .poll(() => caretOf(window))
      .toMatchObject({
        parentType: "paragraph",
        text: "alpha beta.",
        offset: 0,
      });
    await window.keyboard.type("T");
    await expect
      .poll(() => caretOf(window))
      .toMatchObject({
        parentType: "paragraph",
        text: "Talpha beta.",
      });

    // 5. Paste of two paragraphs: Undo, Redo, type.
    await clickBlockEnd(window, "paste-target");
    await window.waitForTimeout(600);
    await pasteTwoParagraphs(window, "First pasted.", "Second pasted.");
    await expect
      .poll(() => caretOf(window))
      .toMatchObject({
        parentType: "paragraph",
        text: "Second pasted.",
        offset: "Second pasted.".length,
      });
    await window.waitForTimeout(600);
    await window.keyboard.press("ControlOrMeta+z");
    await expect
      .poll(() => caretOf(window))
      .toMatchObject({
        parentId: "paste-target",
        text: "Paste target.",
        offset: "Paste target.".length,
      });
    await window.keyboard.press("ControlOrMeta+Shift+z");
    await expect
      .poll(() => caretOf(window))
      .toMatchObject({
        parentType: "paragraph",
        text: "Second pasted.",
        offset: "Second pasted.".length,
      });
    await window.keyboard.type("P");
    await expect
      .poll(() => caretOf(window))
      .toMatchObject({
        parentType: "paragraph",
        text: "Second pasted.P",
      });

    // 6. Deleted Block: whole-Block delete, Undo restores caret inside it, Redo leaves caret beside it.
    await clickTextAt(window, "delete-target", "Block ".length);
    await window.waitForTimeout(600);
    await window.keyboard.press("ControlOrMeta+Shift+Backspace");
    await expect(editor.locator('[data-id="delete-target"]')).toHaveCount(0);
    const afterDelete = await caretOf(window);
    await window.waitForTimeout(600);
    await window.keyboard.press("ControlOrMeta+z");
    await expect
      .poll(() => caretOf(window))
      .toMatchObject({
        parentId: "delete-target",
        text: "Block to delete.",
        offset: "Block ".length,
      });
    await window.keyboard.press("ControlOrMeta+Shift+z");
    await expect.poll(async () => (await caretOf(window)).parentId).toBe(afterDelete.parentId);
    await window.keyboard.type("D");
    await expect(editor.locator('[data-id="delete-target"]')).toHaveCount(0);

    // 7. Paragraph beside a folded Question+Answer, and Undo/Redo targeting the folded Answer.
    await clickBlockEnd(window, "ans-body");
    await window.waitForTimeout(600);
    await window.keyboard.type(" more");
    await expect
      .poll(() => caretOf(window))
      .toMatchObject({
        parentId: "ans-body",
        text: "Answer text. more",
      });
    await window.waitForTimeout(600);
    const foldButton = editor.locator(".question-fold").first();
    await foldButton.click();
    await expect(editor.locator('[data-id="a1"]')).toHaveClass(/answer-folded/);
    await clickBlockEnd(window, "beside-folded");
    await window.waitForTimeout(600);
    await window.keyboard.press("Enter");
    await expect.poll(() => caretOf(window)).toMatchObject({ parentType: "paragraph", text: "" });
    await window.waitForTimeout(600);
    // Undo once -> back to beside-folded; Undo twice -> undoes " more" inside folded Answer, caret stays outside folded Answer!
    await window.keyboard.press("ControlOrMeta+z");
    await expect
      .poll(() => caretOf(window))
      .toMatchObject({
        parentId: "beside-folded",
        text: "Beside folded answer.",
      });
    await window.keyboard.press("ControlOrMeta+z");
    await expect.poll(async () => (await caretOf(window)).parentId).not.toBe("ans-body");
    await expect(editor.locator('[data-id="a1"]')).toHaveClass(/answer-folded/);
    // Redo once -> redoes " more" inside folded Answer, caret stays outside and section stays folded!
    await window.keyboard.press("ControlOrMeta+Shift+z");
    await expect.poll(async () => (await caretOf(window)).parentId).not.toBe("ans-body");
    await expect(editor.locator('[data-id="a1"]')).toHaveClass(/answer-folded/);
    // Redo twice -> redoes Enter after beside-folded, caret in new paragraph!
    await window.keyboard.press("ControlOrMeta+Shift+z");
    await expect.poll(() => caretOf(window)).toMatchObject({ parentType: "paragraph", text: "" });
    await window.keyboard.type("F");
    await expect.poll(() => caretOf(window)).toMatchObject({ parentType: "paragraph", text: "F" });
    await expect(editor.locator('[data-id="a1"]')).toHaveClass(/answer-folded/);
  } finally {
    await app.close();
    for (const folder of [data, home]) await removeDataFolder(folder);
  }
});
