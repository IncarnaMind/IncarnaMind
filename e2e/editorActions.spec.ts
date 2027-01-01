import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { CoreBridge, Document } from "../src/core/api";
import { openFromAllByKey } from "./all";
import {
  addDocuments,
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
  rewrittenBlock,
  rewrittenParagraph,
  richAnnotatedParagraph,
  seedNote,
  tableWithMergedAndProposal,
} from "./editorActions/fixtures";
import {
  type CaseResult,
  checkAcceptAndRefuse,
  checkUndoRedoAndStored,
  takeSnapshot,
} from "./editorActions/inspect";

let dataDir: string;
let sources: string;
let home: string;

test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await createDataFolder();
  home = await createDataFolder();
});

test.afterEach(async () => {
  for (const dir of [dataDir, sources, home]) await removeDataFolder(dir);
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

async function setSelectionInEditor(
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

test("first ten editor action cases in one window", async () => {
  test.setTimeout(360_000);
  const { app, window } = await launchApp(dataDir, { home });
  const results: CaseResult[] = [];
  const copyModifier = process.platform === "darwin" ? "Alt" : "Control";
  try {
    await setWindowSize(app, window, 1500, 900);
    await dismissChatSetup(window);
    await setLanguage(window, "en");

    const sourcePath = join(sources, "Harbour Report.txt");
    await writeFile(
      sourcePath,
      "Spring tides peak at new moon and full moon along the outer pier.",
    );
    await addDocuments(window, [sourcePath]);
    await expect
      .poll(async () =>
        window.evaluate(async () => {
          const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
          return (await core.listDocuments()).map((d) => d.status);
        }),
      )
      .toEqual(["ready"]);
    const [doc] = (await window.evaluate(async () => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      return core.listDocuments();
    })) as [Document];

    const record = (entry: CaseResult) => results.push(entry);

    // Case 1 (53155271430 #3): Block handle drag-move x proposal-rewritten-hidden
    {
      const OLD = "HIDDEN_DRAG_OLD";
      const NEW = "Dragged rewritten paragraph.";
      const mindId = await seedNote(window, "Case 1 drag move", (yDoc, blocks) => {
        blocks.push([
          plainParagraph("Anchor top paragraph."),
          rewrittenParagraph(yDoc, OLD, NEW),
          plainParagraph("Anchor bottom paragraph."),
        ]);
      });
      const violations: string[] = [];
      try {
        await openSeededNote(window, mindId);
        const editor = frontMind(window).getByTestId("mind-editor");
        const before = await takeSnapshot(window, mindId);
        await dragBlock(
          window,
          editor.locator("p.change-rewritten").first(),
          editor.locator(":scope > p").first(),
        );
        const after = await takeSnapshot(window, mindId);
        if (after.visibleDomText.includes(OLD)) {
          violations.push(`Rule 2: hidden original "${OLD}" exposed after drag move`);
        }
        if (!after.visibleDomText.includes(NEW)) {
          violations.push(`Rule 1: rewritten text "${NEW}" lost after drag move`);
        }
        await checkAcceptAndRefuse(window, mindId, NEW, OLD, violations, "moved rewritten block");
        await checkUndoRedoAndStored(window, mindId, before, after, violations);
        record({
          id: "case-1",
          action: "block-handle-drag-move",
          content: "proposal-rewritten-hidden",
          language: "en",
          passed: violations.length === 0,
          violations,
        });
      } catch (err) {
        record({
          id: "case-1",
          action: "block-handle-drag-move",
          content: "proposal-rewritten-hidden",
          language: "en",
          passed: false,
          violations: [`Exception: ${String(err)}`],
        });
      } finally {
        await closeActiveTabAndDelete(window, mindId);
      }
    }

    // Case 2 (53155271430 #4): Block handle copy-drag (Alt on macOS, Control on Linux/Win) x proposal-rewritten-hidden
    {
      const OLD = "HIDDEN_COPYDRAG_OLD";
      const NEW = "Copy-dragged rewritten block.";
      const mindId = await seedNote(window, "Case 2 copy drag", (yDoc, blocks) => {
        blocks.push([
          plainParagraph("Top destination."),
          rewrittenParagraph(yDoc, OLD, NEW),
          plainParagraph("Bottom anchor."),
        ]);
      });
      const violations: string[] = [];
      try {
        await openSeededNote(window, mindId);
        const editor = frontMind(window).getByTestId("mind-editor");
        const before = await takeSnapshot(window, mindId);
        const handle = await slideToHandle(window, editor.locator("p.change-rewritten").first());
        const grip = await handle.boundingBox();
        const to = await editor.locator(":scope > p").first().boundingBox();
        if (!grip || !to) throw new Error("Missing handle or target box");
        await window.keyboard.down(copyModifier);
        await window.mouse.down();
        await window.mouse.move(grip.x + grip.width / 2, to.y + 4, { steps: 12 });
        await window.mouse.up();
        await window.keyboard.up(copyModifier);
        const after = await takeSnapshot(window, mindId);
        if (after.visibleDomText.includes(OLD)) {
          violations.push(`Rule 2: hidden original "${OLD}" exposed after copy-drag`);
        }
        if (after.duplicateProposalIds.length > 0) {
          violations.push(
            `Rule 2: copy-drag left duplicate proposal IDs: ${after.duplicateProposalIds.join(",")}`,
          );
        }
        await checkUndoRedoAndStored(window, mindId, before, after, violations);
        record({
          id: "case-2",
          action: `block-handle-copy-drag(${copyModifier})`,
          content: "proposal-rewritten-hidden",
          language: "en",
          passed: violations.length === 0,
          violations,
          details: {
            visibleBlocks: after.visibleBlocks,
            duplicateProposalIds: after.duplicateProposalIds,
          },
        });
      } catch (err) {
        record({
          id: "case-2",
          action: `block-handle-copy-drag(${copyModifier})`,
          content: "proposal-rewritten-hidden",
          language: "en",
          passed: false,
          violations: [`Exception: ${String(err)}`],
        });
      } finally {
        await closeActiveTabAndDelete(window, mindId);
      }
    }

    // Case 3 (53155271430 #5): Find & Replace (single + all) x proposal-rewritten-hidden
    {
      const OLD = "HIDDEN_REPLACE_ORIGINAL_TEXT";
      const NEW = "The harbour ferry departs at dawn.";
      const mindId = await seedNote(window, "Case 3 find replace", (yDoc, blocks) => {
        blocks.push([
          plainParagraph("The ferry departs on time."),
          rewrittenParagraph(yDoc, OLD, NEW),
        ]);
      });
      const violations: string[] = [];
      try {
        await openSeededNote(window, mindId);
        const before = await takeSnapshot(window, mindId);
        await window.keyboard.press("ControlOrMeta+Alt+f");
        await window.getByTestId("find-field").fill("HIDDEN_REPLACE");
        const hiddenCount = await window.getByTestId("find-count").textContent();
        if (hiddenCount?.includes("of 1")) {
          violations.push(`Rule 2: Find matched hidden original (${hiddenCount})`);
        }
        await window.getByTestId("find-field").fill("ferry");
        await window.getByTestId("replace-field").fill("boat");
        await window.getByTestId("replace-all").click();
        await window.keyboard.press("Escape");
        const after = await takeSnapshot(window, mindId);
        if (after.visibleDomText.includes(OLD)) {
          violations.push(`Rule 2: Find & Replace exposed hidden original "${OLD}"`);
        }
        if (!after.visibleDomText.includes("The harbour boat departs at dawn.")) {
          violations.push("Rule 1: Replace did not update visible text");
        }
        await checkAcceptAndRefuse(
          window,
          mindId,
          "The harbour boat departs at dawn.",
          OLD,
          violations,
          "after Find & Replace",
        );
        await checkUndoRedoAndStored(window, mindId, before, after, violations);
        record({
          id: "case-3",
          action: "find-replace-all",
          content: "proposal-rewritten-hidden",
          language: "en",
          passed: violations.length === 0,
          violations,
        });
      } catch (err) {
        record({
          id: "case-3",
          action: "find-replace-all",
          content: "proposal-rewritten-hidden",
          language: "en",
          passed: false,
          violations: [`Exception: ${String(err)}`],
        });
      } finally {
        await closeActiveTabAndDelete(window, mindId);
      }
    }

    // Case 4 (53155271430 #10): Table row below x merged-cell + proposal-table-row-removed + check-mark (ZH)
    {
      const mindId = await seedNote(window, "Case 4 table row below ZH", (yDoc, blocks) => {
        blocks.push([
          tableWithMergedAndProposal(yDoc, {
            mergedHeading: "港口汇总表",
            row1: ["泊位甲", "120"],
            removedRow: ["已删旧行", "999"],
            checkedCell: "大潮出现在新月前后。",
            row3Right: "已核对",
          }),
        ]);
      });
      const violations: string[] = [];
      try {
        await openSeededNote(window, mindId);
        const editor = frontMind(window).getByTestId("mind-editor");
        const before = await takeSnapshot(window, mindId);
        await pointAndClick(window, editor.locator("td", { hasText: "泊位甲" }).first());
        await window.keyboard.press("ControlOrMeta+Alt+ArrowDown");
        const after = await takeSnapshot(window, mindId);
        if (after.proposals.length !== before.proposals.length) {
          violations.push(
            `Rule 2: table row-below changed proposal count (${before.proposals.length} -> ${after.proposals.length})`,
          );
        }
        if (after.claimChecks.length !== before.claimChecks.length) {
          violations.push(
            `Rule 4: table row-below changed check marks (${before.claimChecks.length} -> ${after.claimChecks.length})`,
          );
        }
        await checkUndoRedoAndStored(window, mindId, before, after, violations);
        record({
          id: "case-4",
          action: "table-row-below",
          content: "merged-cell+proposal-table-row-removed+check-mark",
          language: "zh-CN",
          passed: violations.length === 0,
          violations,
        });
      } catch (err) {
        record({
          id: "case-4",
          action: "table-row-below",
          content: "merged-cell+proposal-table-row-removed+check-mark",
          language: "zh-CN",
          passed: false,
          violations: [`Exception: ${String(err)}`],
        });
      } finally {
        await closeActiveTabAndDelete(window, mindId);
      }
    }

    // Case 5: Block menu Delete x proposal-rewritten-hidden + sibling rich annotated block
    {
      const OLD = "HIDDEN_DELETE_OLD";
      const NEW = "Block to delete via menu.";
      const mindId = await seedNote(window, "Case 5 block delete", (yDoc, blocks) => {
        blocks.push([
          richAnnotatedParagraph(yDoc, {
            sentence: "Spring tides peak strongly at full moon.",
            boldWord: "strongly",
            commentWord: "tides",
            commentText: "Check pier gauge.",
            documentId: doc.id,
            documentName: doc.name,
            contentHash: doc.contentHash,
            citationQuote: "Spring tides peak at new moon and full moon",
            footnoteText: "Measured at outer pier.",
          }),
          rewrittenParagraph(yDoc, OLD, NEW),
          plainParagraph("Trailing line."),
        ]);
      });
      const violations: string[] = [];
      try {
        await openSeededNote(window, mindId);
        const editor = frontMind(window).getByTestId("mind-editor");
        const before = await takeSnapshot(window, mindId);
        await (await slideToHandle(window, editor.locator("p.change-rewritten").first())).click();
        await expect(window.getByTestId("block-actions")).toBeVisible();
        await window.getByTestId("block.delete").click();
        await expect(window.getByTestId("block-actions")).toBeHidden();
        const after = await takeSnapshot(window, mindId);
        if (after.visibleDomText.includes(OLD) || after.visibleDomText.includes(NEW)) {
          violations.push("Rule 1/2: deleted rewritten block still present");
        }
        if (after.proposals.length !== 0) {
          violations.push(`Rule 2: deleted block left ${after.proposals.length} proposal marks`);
        }
        if (
          after.citations.length !== before.citations.length ||
          after.footnotes.length !== before.footnotes.length ||
          after.claimChecks.length !== before.claimChecks.length ||
          after.comments.length !== before.comments.length
        ) {
          violations.push("Rule 1: sibling annotations changed when deleting rewritten block");
        }
        await checkUndoRedoAndStored(window, mindId, before, after, violations);
        record({
          id: "case-5",
          action: "block-menu-delete",
          content: "proposal-rewritten-hidden+rich-sibling",
          language: "en",
          passed: violations.length === 0,
          violations,
        });
      } catch (err) {
        record({
          id: "case-5",
          action: "block-menu-delete",
          content: "proposal-rewritten-hidden+rich-sibling",
          language: "en",
          passed: false,
          violations: [`Exception: ${String(err)}`],
        });
      } finally {
        await closeActiveTabAndDelete(window, mindId);
      }
    }

    // Case 6: Turn into (Heading 2, Bullet list, Quote) x rewritten section (.change-hidden removed block) + added block
    {
      const OLD_H = "OLD_SECTION_HEADING";
      const NEW_H = "New section heading";
      const REMOVED = "HIDDEN_REMOVED_SECTION_PARAGRAPH";
      const OLD_P = "OLD_SECTION_BODY";
      const NEW_P = "New section body.";
      const ADDED = "Added proposed paragraph.";
      const mindId = await seedNote(window, "Case 6 turn into", (yDoc, blocks) => {
        const req = "req-section-1";
        blocks.push([
          rewrittenBlock(yDoc, OLD_H, NEW_H, {
            nodeName: "heading",
            level: 2,
            proposalId: "prop-sec-h",
            request: req,
          }),
          blockProposalParagraph(yDoc, REMOVED, "delete", {
            proposalId: "prop-sec-del",
            request: req,
          }),
          rewrittenParagraph(yDoc, OLD_P, NEW_P, {
            proposalId: "prop-sec-p",
            request: req,
          }),
          blockProposalParagraph(yDoc, ADDED, "insert", {
            proposalId: "prop-added-1",
            request: "req-added-1",
          }),
        ]);
      });
      const violations: string[] = [];
      try {
        await openSeededNote(window, mindId);
        const editor = frontMind(window).getByTestId("mind-editor");
        const before = await takeSnapshot(window, mindId);
        // Sub-check A: Turn the single added paragraph into Heading 2 -> must keep block Proposal attribute.
        await pointAndClick(window, editor.locator("p", { hasText: ADDED }).first());
        const addedRange = await editor.evaluate((dom) => {
          const ed = (
            dom as unknown as {
              editor?: {
                state: { doc: { child(i: number): { nodeSize: number }; childCount: number } };
              };
            }
          ).editor;
          if (!ed) throw new Error("missing editor");
          let pos = 0;
          for (let i = 0; i < ed.state.doc.childCount - 1; i++) {
            pos += ed.state.doc.child(i).nodeSize;
          }
          const last = ed.state.doc.child(ed.state.doc.childCount - 1);
          return { from: pos + 1, to: pos + last.nodeSize - 1 };
        });
        await setSelectionInEditor(window, addedRange);
        await expect(window.getByTestId("selection-menu")).toBeVisible();
        await window.getByTestId("selection-turn-into").click();
        await window.getByTestId("turn-into-heading-2").click();
        const afterAdded = await takeSnapshot(window, mindId);
        if (!afterAdded.proposals.some((p) => p.id === "prop-added-1")) {
          violations.push(
            "Rule 2 (Turn into Heading 2 on added block): dropped block Proposal attribute prop-added-1",
          );
        }
        await checkUndoRedoAndStored(window, mindId, before, afterAdded, violations);
        // Undo back to original state before sub-check B.
        await editor.focus();
        await window.keyboard.press("ControlOrMeta+z");
        const beforeB = await takeSnapshot(window, mindId);
        // Sub-check B: Select across the rewritten section and Turn into Bullet list -> must not expose hidden removed block or hidden originals!
        const secRange = await editor.evaluate((dom) => {
          const ed = (
            dom as unknown as {
              editor?: {
                state: { doc: { child(i: number): { nodeSize: number } } };
              };
            }
          ).editor;
          if (!ed) throw new Error("missing editor");
          const end =
            ed.state.doc.child(0).nodeSize +
            ed.state.doc.child(1).nodeSize +
            ed.state.doc.child(2).nodeSize -
            1;
          return { from: 1 + "OLD_SECTION_HEADING".length, to: end };
        });
        await setSelectionInEditor(window, secRange);
        await expect(window.getByTestId("selection-menu")).toBeVisible();
        await window.getByTestId("selection-turn-into").click();
        await window.getByTestId("turn-into-bullet-list").click();
        const afterB = await takeSnapshot(window, mindId);
        if (afterB.visibleDomText.includes(REMOVED)) {
          violations.push(
            `Rule 2 (Turn into Bullet list across section): exposed hidden removed block "${REMOVED}"`,
          );
        }
        if (afterB.visibleDomText.includes(OLD_H) || afterB.visibleDomText.includes(OLD_P)) {
          violations.push(
            "Rule 2 (Turn into Bullet list across section): exposed hidden rewritten original",
          );
        }
        await checkUndoRedoAndStored(window, mindId, beforeB, afterB, violations);
        record({
          id: "case-6",
          action: "turn-into(heading-2,bullet-list)",
          content: "proposal-rewritten-section+proposal-added-block",
          language: "en",
          passed: violations.length === 0,
          violations,
        });
      } catch (err) {
        record({
          id: "case-6",
          action: "turn-into(heading-2,bullet-list)",
          content: "proposal-rewritten-section+proposal-added-block",
          language: "en",
          passed: false,
          violations: [`Exception: ${String(err)}`],
        });
      } finally {
        await closeActiveTabAndDelete(window, mindId);
      }
    }

    // Case 7: Insert Page break (CmdOrCtrl+Enter) at visual start of proposal-rewritten-hidden
    {
      const OLD = "HIDDEN_PAGEBREAK_OLD";
      const NEW = "Visible line after page break.";
      const mindId = await seedNote(window, "Case 7 page break", (yDoc, blocks) => {
        blocks.push([plainParagraph("Intro."), rewrittenParagraph(yDoc, OLD, NEW)]);
      });
      const violations: string[] = [];
      try {
        await openSeededNote(window, mindId);
        const editor = frontMind(window).getByTestId("mind-editor");
        const before = await takeSnapshot(window, mindId);
        const visualStart = await editor.evaluate((dom) => {
          const ed = (
            dom as unknown as {
              editor?: { state: { doc: { child(i: number): { nodeSize: number } } } };
            }
          ).editor;
          if (!ed) throw new Error("missing editor");
          return ed.state.doc.child(0).nodeSize + 1 + "HIDDEN_PAGEBREAK_OLD".length;
        });
        await setSelectionInEditor(window, { from: visualStart, to: visualStart });
        await window.keyboard.press("ControlOrMeta+Enter");
        const after = await takeSnapshot(window, mindId);
        if (after.visibleDomText.includes(OLD)) {
          violations.push(`Rule 2 (Page break at visual start): exposed hidden original "${OLD}"`);
        }
        if (!after.visibleDomText.includes(NEW)) {
          violations.push(`Rule 1 (Page break): lost visible text "${NEW}"`);
        }
        await checkAcceptAndRefuse(window, mindId, NEW, OLD, violations, "after Page break");
        await checkUndoRedoAndStored(window, mindId, before, after, violations);
        record({
          id: "case-7",
          action: "insert-page-break",
          content: "proposal-rewritten-hidden",
          language: "en",
          passed: violations.length === 0,
          violations,
          details: { visibleBlocks: after.visibleBlocks },
        });
      } catch (err) {
        record({
          id: "case-7",
          action: "insert-page-break",
          content: "proposal-rewritten-hidden",
          language: "en",
          passed: false,
          violations: [`Exception: ${String(err)}`],
        });
      } finally {
        await closeActiveTabAndDelete(window, mindId);
      }
    }

    // Case 8: Comment + Bold + Link on selection spanning proposal-rewritten-hidden
    {
      const OLD = "HIDDEN_COMMENT_OLD";
      const NEW = "Visible commented text.";
      const mindId = await seedNote(window, "Case 8 comment and format", (yDoc, blocks) => {
        blocks.push([rewrittenParagraph(yDoc, OLD, NEW)]);
      });
      const violations: string[] = [];
      try {
        await openSeededNote(window, mindId);
        const editor = frontMind(window).getByTestId("mind-editor");
        const before = await takeSnapshot(window, mindId);
        // Select whole paragraph (pos 1..end, as triple-click does) and toggle Bold -> must not expose hidden original.
        const fullEnd = 1 + OLD.length + NEW.length;
        await pointAndClick(window, editor.locator("p.change-rewritten").first());
        await setSelectionInEditor(window, { from: 1, to: fullEnd });
        await window.keyboard.press("ControlOrMeta+b");
        const afterBold = await takeSnapshot(window, mindId);
        if (afterBold.visibleDomText.includes(OLD)) {
          violations.push(`Rule 2 (Bold): exposed hidden original "${OLD}"`);
        }
        await checkUndoRedoAndStored(window, mindId, before, afterBold, violations);
        await editor.focus();
        await window.keyboard.press("ControlOrMeta+z");

        // Now add a Comment on selection spanning hidden + visible -> check comment card quote doesn't expose OLD.
        await setSelectionInEditor(window, { from: 1, to: fullEnd });
        await window.keyboard.press("ControlOrMeta+Alt+m");
        const commentDraft = frontMind(window).getByTestId("comment-draft").first();
        await expect(commentDraft).toBeVisible();
        const cardText = (await commentDraft.textContent()) ?? "";
        if (cardText.includes(OLD)) {
          violations.push(`Rule 2 (Comment card): quote exposed hidden original "${OLD}"`);
        }
        await window.keyboard.press("Escape");
        record({
          id: "case-8",
          action: "selection-bold+comment",
          content: "proposal-rewritten-hidden",
          language: "en",
          passed: violations.length === 0,
          violations,
        });
      } catch (err) {
        record({
          id: "case-8",
          action: "selection-bold+comment",
          content: "proposal-rewritten-hidden",
          language: "en",
          passed: false,
          violations: [`Exception: ${String(err)}`],
        });
      } finally {
        await closeActiveTabAndDelete(window, mindId);
      }
    }

    // Case 9: Table actions (headerRow, columnRight, deleteRow) x rewritten cell + removed row + merged cell (ZH)
    {
      const OLD_CELL = "隐藏单元格旧文";
      const NEW_CELL = "泊位甲新版";
      const mindId = await seedNote(window, "Case 9 table actions ZH", (yDoc, blocks) => {
        blocks.push([
          tableWithMergedAndProposal(yDoc, {
            mergedHeading: "港口汇总表",
            row1: ["泊位甲", "120"],
            rewrittenCell: { oldText: OLD_CELL, newText: NEW_CELL },
            removedRow: ["已删旧行", "999"],
            checkedCell: "大潮出现在新月前后。",
            row3Right: "已核对",
          }),
        ]);
      });
      const violations: string[] = [];
      try {
        await openSeededNote(window, mindId);
        const editor = frontMind(window).getByTestId("mind-editor");
        const before = await takeSnapshot(window, mindId);
        // Add column right while cursor is in the rewritten cell.
        await pointAndClick(window, editor.locator("td", { hasText: NEW_CELL }).first());
        await window.keyboard.press("ControlOrMeta+Alt+ArrowRight");
        const afterCol = await takeSnapshot(window, mindId);
        if (afterCol.visibleDomText.includes(OLD_CELL)) {
          violations.push(`Rule 2 (columnRight): exposed hidden cell original "${OLD_CELL}"`);
        }
        if (afterCol.claimChecks.length !== before.claimChecks.length) {
          violations.push("Rule 4 (columnRight): lost check mark in table");
        }
        await checkUndoRedoAndStored(window, mindId, before, afterCol, violations);
        record({
          id: "case-9",
          action: "table-column-right",
          content: "rewritten-cell+merged-cell+proposal-row-removed+check-mark",
          language: "zh-CN",
          passed: violations.length === 0,
          violations,
        });
      } catch (err) {
        record({
          id: "case-9",
          action: "table-column-right",
          content: "rewritten-cell+merged-cell+proposal-row-removed+check-mark",
          language: "zh-CN",
          passed: false,
          violations: [`Exception: ${String(err)}`],
        });
      } finally {
        await closeActiveTabAndDelete(window, mindId);
      }
    }

    // Case 10: Note tab moveDown + Question fold/unfold x proposal-rewritten-hidden + citation + footnote + check-mark
    {
      const OLD_T1 = "HIDDEN_TAB1_OLD";
      const NEW_T1 = "Visible tab 1 rewritten line.";
      const mindId = await seedNote(window, "Case 10 tabs and fold", (yDoc, blocks) => {
        const [q, a] = questionAndAnswerBlocks("What is the tide height?", [
          richAnnotatedParagraph(yDoc, {
            sentence: "Spring tides peak strongly at full moon.",
            boldWord: "strongly",
            commentWord: "tides",
            commentText: "Verify height.",
            documentId: doc.id,
            documentName: doc.name,
            contentHash: doc.contentHash,
            citationQuote: "Spring tides peak at new moon and full moon",
            footnoteText: "Outer pier reading.",
          }),
        ]);
        blocks.push([
          noteTabBlock("First tab"),
          rewrittenParagraph(yDoc, OLD_T1, NEW_T1),
          q,
          a,
          noteTabBlock("Second tab"),
          plainParagraph("Second tab body."),
        ]);
      });
      const violations: string[] = [];
      try {
        await openSeededNote(window, mindId);
        const editor = frontMind(window).getByTestId("mind-editor");
        const before = await takeSnapshot(window, mindId);
        // Fold and unfold Question -> must not lose Answer's citation/footnote/check or expose tab1 hidden text.
        const foldBtn = editor.locator(".question-fold").first();
        await foldBtn.click();
        const folded = await takeSnapshot(window, mindId);
        if (folded.visibleDomText.includes(OLD_T1)) {
          violations.push(`Rule 2 (Question fold): exposed hidden original "${OLD_T1}"`);
        }
        await foldBtn.click();
        const unfolded = await takeSnapshot(window, mindId);
        if (
          unfolded.citations.length !== before.citations.length ||
          unfolded.footnotes.length !== before.footnotes.length ||
          unfolded.claimChecks.length !== before.claimChecks.length
        ) {
          violations.push("Rule 1 (Question unfold): lost citation, footnote, or check mark");
        }
        if (unfolded.visibleDomText.includes(OLD_T1)) {
          violations.push(`Rule 2 (Question unfold): exposed hidden original "${OLD_T1}"`);
        }
        // Move First tab down via the outline panel's tab menu.
        const outline = window.getByTestId("outline");
        if (!(await outline.isVisible())) {
          await pointAndClick(window, window.getByTestId("outline-button"));
        }
        const firstTabRow = outline.getByTestId("note-tab").first();
        await expect(firstTabRow).toBeVisible();
        await firstTabRow.click({ button: "right" });
        const moveDown = window.getByTestId("noteTab.moveDown");
        await expect(moveDown).toBeVisible();
        const beforeMove = await takeSnapshot(window, mindId);
        await moveDown.click();
        const afterMove = await takeSnapshot(window, mindId);
        if (afterMove.visibleDomText.includes(OLD_T1)) {
          violations.push(`Rule 2 (noteTab.moveDown): exposed hidden original "${OLD_T1}"`);
        }
        if (!afterMove.proposals.some((p) => p.text.includes(OLD_T1))) {
          violations.push("Rule 2 (noteTab.moveDown): lost hidden Proposal original");
        }
        await checkUndoRedoAndStored(window, mindId, beforeMove, afterMove, violations);
        record({
          id: "case-10",
          action: "question-fold-unfold+noteTab-moveDown",
          content: "proposal-rewritten-hidden+citation+footnote+check-mark",
          language: "en",
          passed: violations.length === 0,
          violations,
        });
      } catch (err) {
        record({
          id: "case-10",
          action: "question-fold-unfold+noteTab-moveDown",
          content: "proposal-rewritten-hidden+citation+footnote+check-mark",
          language: "en",
          passed: false,
          violations: [`Exception: ${String(err)}`],
        });
      } finally {
        await closeActiveTabAndDelete(window, mindId);
      }
    }

    console.log("MATRIX_SUMMARY_START");
    for (const r of results) {
      console.log(
        `${r.id} (${r.action} x ${r.content} [${r.language}]): ${r.passed ? "PASS" : "FAIL"}${
          r.violations.length > 0 ? ` [${r.violations.join("; ")}]` : ""
        }`,
      );
      if (!r.passed && r.details) {
        console.log(`  details: ${JSON.stringify(r.details).slice(0, 300)}`);
      }
    }
    console.log("MATRIX_SUMMARY_END");
  } finally {
    await app.close();
    for (const dir of [dataDir, sources, home]) await removeDataFolder(dir);
  }
});
