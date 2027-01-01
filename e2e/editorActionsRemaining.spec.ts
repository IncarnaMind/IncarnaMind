import { randomUUID } from "node:crypto";
import { expect, type Page, test } from "@playwright/test";
import * as Y from "yjs";
import {
  BLOCK_ID_ATTRIBUTE,
  type CoreBridge,
  GENERATED_MARK,
  PROPOSAL_ATTRIBUTE,
} from "../src/core/api";
import { recordedTarget } from "../src/shared/proposals";
import { openFromAllByKey } from "./all";
import {
  createDataFolder,
  dismissChatSetup,
  dragBlock,
  frontMind,
  launchApp,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  slideToHandle,
} from "./app";
import {
  blockProposalParagraph,
  deleteNote,
  noteTabBlock,
  plainParagraph,
  questionAndAnswerBlocks,
  rewrittenParagraph,
  seedNote,
  setProposalRequest,
  wordsChangedParagraph,
} from "./editorActions/fixtures";
import {
  checkAcceptAndRefuse,
  checkUndoRedoAndStored,
  takeSnapshot,
} from "./editorActions/inspect";

let dataDir: string;
let home: string;

test.beforeEach(async () => {
  dataDir = await createDataFolder();
  home = await createDataFolder();
});

test.afterEach(async () => {
  for (const dir of [dataDir, home]) await removeDataFolder(dir);
});

async function openSeededNote(window: Page, mindId: string): Promise<void> {
  await openFromAllByKey(window, `mind:${mindId}`);
  await expect(frontMind(window).getByTestId("mind-editor")).toBeVisible();
}

async function closeActiveTabAndDelete(window: Page, mindId: string): Promise<void> {
  await window.keyboard.press("ControlOrMeta+w");
  await window.waitForTimeout(100);
  await deleteNote(window, mindId);
}

async function selectRangeInEditor(
  window: Page,
  range: { from: number; to: number },
): Promise<void> {
  await frontMind(window)
    .getByTestId("mind-editor")
    .evaluate((dom, r) => {
      const ed = (
        dom as unknown as {
          editor?: {
            view: { focus(): void };
            commands: { setTextSelection(sel: { from: number; to: number }): void };
          };
        }
      ).editor;
      if (!ed) throw new Error("missing editor");
      ed.view.focus();
      ed.commands.setTextSelection(r);
    }, range);
}

async function textRangeOf(window: Page, snippet: string): Promise<{ from: number; to: number }> {
  return frontMind(window)
    .getByTestId("mind-editor")
    .evaluate((dom, needle) => {
      const ed = (
        dom as unknown as {
          editor?: {
            state: {
              doc: {
                descendants(
                  fn: (node: { isText?: boolean; text?: string }, pos: number) => void,
                ): void;
              };
            };
          };
        }
      ).editor;
      if (!ed) throw new Error("missing editor");
      let found: { from: number; to: number } | null = null;
      ed.state.doc.descendants((node, pos) => {
        if (found || !node.isText || !node.text) return;
        const idx = node.text.indexOf(needle);
        if (idx !== -1) found = { from: pos + idx, to: pos + idx + needle.length };
      });
      if (!found) throw new Error(`Snippet not found in editor: ${needle}`);
      return found;
    }, snippet);
}

test("remaining editor actions: Find & Replace, Turn into Table & Formula guards, comments/links, tables, fold drag, Note tabs, and duplicate", async () => {
  test.setTimeout(300_000);
  const { app, window } = await launchApp(dataDir, { home });
  const replaceShortcut = "ControlOrMeta+Alt+f";

  try {
    await setWindowSize(app, window, 1500, 900);
    await dismissChatSetup(window);
    await setLanguage(window, "en");

    // 1. Find & Replace (one and all) skips pending deletions across words-changed, rewritten-shown, removed block, and removed table row (EN)
    {
      const mindId = await seedNote(window, "Find Replace Pending Deletes EN", (yDoc, blocks) => {
        const req = "req-tbl";
        setProposalRequest(yDoc, req);
        const table = new Y.XmlElement("table");
        table.setAttribute(BLOCK_ID_ATTRIBUTE, randomUUID());
        const r0 = new Y.XmlElement("tableRow");
        const h0 = new Y.XmlElement("tableHeader");
        h0.insert(0, [plainParagraph("ferry berth")]);
        const h1 = new Y.XmlElement("tableHeader");
        h1.insert(0, [plainParagraph("status")]);
        r0.insert(0, [h0, h1]);
        const r1 = new Y.XmlElement("tableRow");
        r1.setAttribute(PROPOSAL_ATTRIBUTE, {
          id: "prop-row-del",
          request: req,
          kind: "delete",
          target: recordedTarget("ferry removedclosed"),
        } as unknown as string);
        const c0 = new Y.XmlElement("tableCell");
        c0.insert(0, [plainParagraph("ferry removed")]);
        const c1 = new Y.XmlElement("tableCell");
        c1.insert(0, [plainParagraph("closed")]);
        r1.insert(0, [c0, c1]);
        table.insert(0, [r0, r1]);

        blocks.push([
          plainParagraph("Plain ferry note."),
          wordsChangedParagraph(yDoc, "The ", "ferry", "ship", " departs."),
          rewrittenParagraph(yDoc, "Original ferry text.", "Updated harbour craft."),
          blockProposalParagraph(yDoc, "Removed ferry paragraph.", "delete"),
          table,
        ]);
      });
      const violations: string[] = [];
      try {
        await openSeededNote(window, mindId);
        const editor = frontMind(window).getByTestId("mind-editor");
        // Expand original on the rewritten paragraph so its deleted text is visible on screen.
        const showOrig = editor.locator(".change-was button").first();
        await expect(showOrig).toBeVisible();
        await showOrig.click();

        const before = await takeSnapshot(window, mindId);
        await editor.locator("p", { hasText: "Plain ferry note." }).first().click();
        await window.keyboard.press(replaceShortcut);
        await expect(window.getByTestId("find-bar")).toBeVisible();
        await window.getByTestId("find-field").fill("ferry");
        // Only the 2 replaceable matches ("Plain ferry note." and "ferry berth") are counted.
        await expect(window.getByTestId("find-count")).toContainText("1 of 2");
        await window.getByTestId("replace-field").fill("boat");
        await window.getByTestId("replace-all").click();
        await expect(window.getByTestId("find-count")).not.toContainText("of 2");
        await window.getByTestId("find-close").click();

        const after = await takeSnapshot(window, mindId);
        expect(after.visibleDomText).toContain("Plain boat note.");
        expect(after.visibleDomText).toContain("boat berth");
        expect(after.visibleOrdinaryText).not.toContain("The boatship");
        expect(after.visibleDomText).toContain("Removed ferry paragraph.");
        expect(after.visibleDomText).toContain("ferry removed");
        await checkUndoRedoAndStored(window, mindId, before, after, violations);
        await checkAcceptAndRefuse(
          window,
          mindId,
          "The ship departs.",
          "The ferry departs.",
          violations,
          "find-replace-all-en",
        );
        expect(violations).toEqual([]);
      } finally {
        await closeActiveTabAndDelete(window, mindId);
      }
    }

    // 2. Find & Replace one (zh-CN) steps cleanly over replaceable words without touching pending deletions
    {
      await setLanguage(window, "zh-CN");
      const mindId = await seedNote(window, "查找替换待定删除", (yDoc, blocks) => {
        blocks.push([
          wordsChangedParagraph(yDoc, "港口", "渡轮", "客船", "靠岸。"),
          plainParagraph("上午渡轮发船，下午渡轮返航。"),
        ]);
      });
      const violations: string[] = [];
      try {
        await openSeededNote(window, mindId);
        const editor = frontMind(window).getByTestId("mind-editor");
        await editor.locator("p", { hasText: "上午渡轮发船" }).first().click();
        await window.keyboard.press(replaceShortcut);
        await expect(window.getByTestId("find-bar")).toBeVisible();
        await window.getByTestId("find-field").fill("渡轮");
        await expect(window.getByTestId("find-count")).toContainText("1 / 2");
        await window.getByTestId("replace-field").fill("快艇");
        await window.getByTestId("replace-one").click();
        await expect(window.getByTestId("find-count")).toContainText("1 / 1");
        await window.getByTestId("replace-one").click();
        await window.getByTestId("find-close").click();

        const after = await takeSnapshot(window, mindId);
        expect(after.visibleDomText).toContain("上午快艇发船，下午快艇返航。");
        expect(after.visibleOrdinaryText).not.toContain("港口快艇客船");
        await checkAcceptAndRefuse(
          window,
          mindId,
          "港口客船靠岸。",
          "港口渡轮靠岸。",
          violations,
          "find-replace-one-zh",
        );
        expect(violations).toEqual([]);
      } finally {
        await setLanguage(window, "en");
        await closeActiveTabAndDelete(window, mindId);
      }
    }

    // 3. Selection toolbar: Turn into > Table disabled on waiting changes, Formula disabled on pending deletions, link & comment beside waiting changes
    {
      const OLD = "HIDDEN_TABLE_OLD";
      const NEW = "Visible harbour line.";
      const mindId = await seedNote(window, "Selection Guards Link Comment", (yDoc, blocks) => {
        blocks.push([
          rewrittenParagraph(yDoc, OLD, NEW),
          wordsChangedParagraph(yDoc, "Near ", "oldport", "newport", " quay."),
          blockProposalParagraph(yDoc, "Removed block text.", "delete"),
        ]);
      });
      const violations: string[] = [];
      try {
        await openSeededNote(window, mindId);
        const visRange = await textRangeOf(window, "harbour");
        await selectRangeInEditor(window, visRange);
        await expect(window.getByTestId("selection-menu")).toBeVisible();

        // Turn into > Table is disabled on a rewritten paragraph and does not expose OLD.
        await window.getByTestId("selection-turn-into").click();
        const tableItem = window.getByTestId("turn-into-table");
        await expect(tableItem).toBeVisible();
        await expect(tableItem).toHaveAttribute("aria-disabled", "true");
        await tableItem.click({ force: true });
        const afterTableTry = await takeSnapshot(window, mindId);
        expect(afterTableTry.visibleDomText).not.toContain(OLD);
        expect(afterTableTry.visibleDomText).toContain(NEW);
        await window.keyboard.press("Escape");
        await expect(window.getByTestId("selection-turn-into-menu")).toBeHidden();

        // Formula is disabled when selection is inside a removed whole block.
        const removedRange = await textRangeOf(window, "Removed block");
        await selectRangeInEditor(window, removedRange);
        await expect(window.getByTestId("selection-menu")).toBeVisible();
        await expect(window.getByTestId("format-math")).toHaveAttribute("aria-disabled", "true");

        // Apply link on words beside a words-changed proposal -> 1 Undo/Redo + Accept/Refuse.
        const besideRange = await textRangeOf(window, "quay");
        await selectRangeInEditor(window, besideRange);
        await expect(window.getByTestId("selection-menu")).toBeVisible();
        const beforeLink = await takeSnapshot(window, mindId);
        await window.getByTestId("format-link").click();
        const linkInput = window.getByTestId("link-field");
        await expect(linkInput).toBeVisible();
        await linkInput.fill("https://example.com");
        await linkInput.press("Enter");
        const afterLink = await takeSnapshot(window, mindId);
        expect(afterLink.visibleDomText).not.toContain(OLD);
        await checkUndoRedoAndStored(window, mindId, beforeLink, afterLink, violations);

        // Add comment on visible words of the rewritten-hidden paragraph -> hidden stays hidden.
        await selectRangeInEditor(window, visRange);
        await expect(window.getByTestId("selection-menu")).toBeVisible();
        await pointAndClick(window, window.getByTestId("selection-comment"));
        const commentBox = window.locator(".comment-field").first();
        await expect(commentBox).toBeFocused();
        await window.keyboard.type("Check harbour wording.");
        await pointAndClick(window, window.getByTestId("comment-save"));
        const afterComment = await takeSnapshot(window, mindId);
        expect(afterComment.visibleDomText).not.toContain(OLD);
        expect(afterComment.comments.length).toBeGreaterThanOrEqual(1);

        await checkAcceptAndRefuse(window, mindId, NEW, OLD, violations, "link-comment-rewritten");
        expect(violations).toEqual([]);
      } finally {
        await closeActiveTabAndDelete(window, mindId);
      }
    }

    // 4. Folded Q+A drag-move + Block handle Delete + Note tabs (add, rename, moveUp, delete) + mind.duplicate
    {
      const OLD_ANS = "HIDDEN_FOLDED_OLD";
      const NEW_ANS = "Visible folded answer.";
      const mindId = await seedNote(window, "Fold Drag Tabs Duplicate", (yDoc, blocks) => {
        const [q, a] = questionAndAnswerBlocks("Tide forecast?", [
          rewrittenParagraph(yDoc, OLD_ANS, NEW_ANS),
        ]);
        blocks.push([
          noteTabBlock("Alpha"),
          plainParagraph("Anchor top."),
          q,
          a,
          noteTabBlock("Beta"),
          plainParagraph("Beta content."),
        ]);
      });
      const violations: string[] = [];
      try {
        await openSeededNote(window, mindId);
        const editor = frontMind(window).getByTestId("mind-editor");
        const foldBtn = editor.locator(".question-fold").first();
        await foldBtn.click();

        // Drag the folded Question+Answer above "Anchor top."
        const beforeDrag = await takeSnapshot(window, mindId);
        await dragBlock(
          window,
          editor.locator(".question-block").first(),
          editor.locator(":scope > p", { hasText: "Anchor top." }).first(),
        );
        const afterDrag = await takeSnapshot(window, mindId);
        expect(afterDrag.visibleDomText).not.toContain(OLD_ANS);
        await checkUndoRedoAndStored(window, mindId, beforeDrag, afterDrag, violations);

        // Unfold to verify the hidden rewrite is intact and decidable.
        await editor.locator(".question-fold").first().click();
        await checkAcceptAndRefuse(window, mindId, NEW_ANS, OLD_ANS, violations, "folded-qa-drag");

        // Note tabs: add a new tab, rename it, move it up, delete it.
        const outline = window.getByTestId("outline");
        if (!(await outline.isVisible())) {
          await pointAndClick(window, window.getByTestId("outline-button"));
        }
        await pointAndClick(window, outline.getByTestId("note-tab-new"));
        const nameField = outline.getByTestId("note-tab-name");
        await expect(nameField).toBeVisible();
        await nameField.fill("Gamma");
        await nameField.press("Enter");
        await expect(outline.getByTestId("note-tab").filter({ hasText: "Gamma" })).toBeVisible();

        const gammaRow = outline.getByTestId("note-tab").filter({ hasText: "Gamma" }).first();
        await gammaRow.click({ button: "right" });
        await window.getByTestId("noteTab.moveUp").click();
        const tabNames = await outline.getByTestId("note-tab").allInnerTexts();
        expect(tabNames.map((s) => s.trim())).toEqual(["Alpha", "Gamma", "Beta"]);

        await outline.getByTestId("note-tab").filter({ hasText: "Gamma" }).first().click({
          button: "right",
        });
        await window.getByTestId("noteTab.delete").click();
        await expect(outline.getByTestId("note-tab")).toHaveCount(2);

        // Duplicate Note via core and confirm hidden rewrite stays hidden and decidable in copy.
        const copyId = await window.evaluate(async (id) => {
          const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
          const copy = await core.duplicateMind(id);
          return copy.id;
        }, mindId);
        try {
          await openSeededNote(window, copyId);
          const copySnap = await takeSnapshot(window, copyId);
          expect(copySnap.visibleDomText).not.toContain(OLD_ANS);
          expect(copySnap.visibleDomText).toContain(NEW_ANS);
          await checkAcceptAndRefuse(
            window,
            copyId,
            NEW_ANS,
            OLD_ANS,
            violations,
            "duplicate-mind",
          );
        } finally {
          await closeActiveTabAndDelete(window, copyId);
        }
        expect(violations).toEqual([]);
      } finally {
        await closeActiveTabAndDelete(window, mindId);
      }
    }

    // 5. Table mergeCells, splitCell, and headerRow with proposed column and rewritten-hidden cell
    {
      const OLD_CELL = "HIDDEN_MERGE_CELL";
      const NEW_CELL = "Visible merged cell";
      const mindId = await seedNote(window, "Table Merge Split Header", (yDoc, blocks) => {
        const req = "req-col";
        setProposalRequest(yDoc, req);
        const colProp = {
          id: "prop-col-ins",
          request: req,
          kind: "insert",
          target: recordedTarget(""),
        };
        const table = new Y.XmlElement("table");
        table.setAttribute(BLOCK_ID_ATTRIBUTE, randomUUID());
        const r0 = new Y.XmlElement("tableRow");
        const h0 = new Y.XmlElement("tableHeader");
        h0.insert(0, [plainParagraph("Item")]);
        const h1 = new Y.XmlElement("tableHeader");
        h1.insert(0, [plainParagraph("Metric")]);
        const h2 = new Y.XmlElement("tableHeader");
        h2.setAttribute(PROPOSAL_ATTRIBUTE, colProp as unknown as string);
        const hp = new Y.XmlElement("paragraph");
        hp.setAttribute(BLOCK_ID_ATTRIBUTE, randomUUID());
        const ht = new Y.XmlText();
        ht.insert(0, "Added Col", { [GENERATED_MARK]: {} });
        hp.insert(0, [ht]);
        h2.insert(0, [hp]);
        r0.insert(0, [h0, h1, h2]);

        const r1 = new Y.XmlElement("tableRow");
        const c0 = new Y.XmlElement("tableCell");
        c0.insert(0, [plainParagraph("Q1")]);
        const c1 = new Y.XmlElement("tableCell");
        c1.insert(0, [rewrittenParagraph(yDoc, OLD_CELL, NEW_CELL)]);
        const c2 = new Y.XmlElement("tableCell");
        c2.setAttribute(PROPOSAL_ATTRIBUTE, colProp as unknown as string);
        const cp = new Y.XmlElement("paragraph");
        cp.setAttribute(BLOCK_ID_ATTRIBUTE, randomUUID());
        const ct = new Y.XmlText();
        ct.insert(0, "99", { [GENERATED_MARK]: {} });
        cp.insert(0, [ct]);
        c2.insert(0, [cp]);
        r1.insert(0, [c0, c1, c2]);
        table.insert(0, [r0, r1]);
        blocks.push([table]);
      });
      const violations: string[] = [];
      try {
        await openSeededNote(window, mindId);
        const editor = frontMind(window).getByTestId("mind-editor");
        const before = await takeSnapshot(window, mindId);
        // Toggle Header row via table Block handle menu
        await pointAndClick(window, editor.locator("th", { hasText: "Item" }).first());
        await (await slideToHandle(window, editor.locator("table").first())).click();
        const menu = window.getByTestId("block-actions");
        await expect(menu).toBeVisible();
        await menu.getByTestId("table.headerRow").click();
        await expect(menu).toBeHidden();
        const afterHeader = await takeSnapshot(window, mindId);
        expect(afterHeader.visibleDomText).not.toContain(OLD_CELL);
        await checkUndoRedoAndStored(window, mindId, before, afterHeader, violations);
        // Accept and Refuse the proposed column first (the first visible proposal in DOM order).
        await checkAcceptAndRefuse(window, mindId, "Added Col", "", violations, "table-header-col");
        // Accept and Refuse the rewritten-hidden cell as well.
        await editor.locator("td ins.proposal-insert").first().click();
        await frontMind(window)
          .getByTestId("change-card")
          .first()
          .getByTestId("change-accept")
          .click();
        expect((await takeSnapshot(window, mindId)).visibleDomText).toContain(NEW_CELL);
        await editor.focus();
        await window.keyboard.press("ControlOrMeta+z");
        await editor.locator("td ins.proposal-insert").first().click();
        await frontMind(window)
          .getByTestId("change-card")
          .first()
          .getByTestId("change-reject")
          .click();
        const refusedCell = await takeSnapshot(window, mindId);
        expect(refusedCell.visibleDomText).toContain(OLD_CELL);
        expect(refusedCell.visibleDomText).not.toContain(NEW_CELL);
        expect(violations).toEqual([]);
      } finally {
        await closeActiveTabAndDelete(window, mindId);
      }
    }
  } finally {
    await app.close();
  }
});
