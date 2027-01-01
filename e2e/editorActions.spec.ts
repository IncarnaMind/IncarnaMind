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
  chartableTableBlock,
  chartBlock,
  deleteNote,
  nestedListBlock,
  noteTabBlock,
  pictureBlock,
  plainParagraph,
  questionAndAnswerBlocks,
  rewrittenBlock,
  rewrittenParagraph,
  richAnnotatedParagraph,
  seedNote,
  tableWithMergedAndProposal,
  wordBlockNode,
  wordsChangedParagraph,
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

test("editor action matrix across Proposals, annotations, tables, tabs, fold, and restart", async () => {
  test.setTimeout(480_000);
  const { app, window } = await launchApp(dataDir, { home });
  const results: CaseResult[] = [];
  const record = (entry: CaseResult) => results.push(entry);
  let restartMindId = "";
  let restartExpectedBlocks: string[] = [];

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

    // 1. Block handle drag-move x proposal-rewritten-hidden (EN)
    {
      const OLD = "HIDDEN_DRAG_OLD";
      const NEW = "Dragged rewritten paragraph.";
      const mindId = await seedNote(window, "Case 1 drag move EN", (yDoc, blocks) => {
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
        await checkAcceptAndRefuse(window, mindId, NEW, OLD, violations, "drag-move EN");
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

    // 2. Block handle drag-move x proposal-rewritten-hidden + words-changed (ZH)
    {
      const OLD = "隐藏旧版中文段落";
      const NEW = "新版潮汐安排已确认。";
      const mindId = await seedNote(window, "Case 2 drag move ZH", (yDoc, blocks) => {
        blocks.push([
          plainParagraph("顶部锚点段落。"),
          rewrittenParagraph(yDoc, OLD, NEW),
          wordsChangedParagraph(yDoc, "港务局预计", "周三", "周四", "完成维护。"),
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
          violations.push(`Rule 2: hidden ZH original "${OLD}" exposed after drag move`);
        }
        if (!after.visibleDomText.includes(NEW)) {
          violations.push(`Rule 1: ZH text "${NEW}" lost after drag move`);
        }
        await checkAcceptAndRefuse(window, mindId, NEW, OLD, violations, "drag-move ZH");
        await checkUndoRedoAndStored(window, mindId, before, after, violations);
        record({
          id: "case-2",
          action: "block-handle-drag-move",
          content: "proposal-rewritten-hidden+words-changed",
          language: "zh-CN",
          passed: violations.length === 0,
          violations,
        });
      } catch (err) {
        record({
          id: "case-2",
          action: "block-handle-drag-move",
          content: "proposal-rewritten-hidden+words-changed",
          language: "zh-CN",
          passed: false,
          violations: [`Exception: ${String(err)}`],
        });
      } finally {
        await closeActiveTabAndDelete(window, mindId);
      }
    }

    // 3. Block handle drag-move x rich annotations (citation, check, footnote, comment, chip) + picture + chart + wordBlock
    {
      const mindId = await seedNote(window, "Case 3 drag rich blocks", (yDoc, blocks) => {
        blocks.push([
          plainParagraph("Top anchor."),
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
            includeChip: true,
          }),
          pictureBlock("Harbour diagram", "Outer pier sketch"),
          chartBlock("Quarterly Ships"),
          wordBlockNode("Kept Word diagram"),
        ]);
      });
      const violations: string[] = [];
      try {
        await openSeededNote(window, mindId);
        const editor = frontMind(window).getByTestId("mind-editor");
        const before = await takeSnapshot(window, mindId);
        await dragBlock(
          window,
          editor.locator(":scope > p").nth(1),
          editor.locator(":scope > p").first(),
        );
        const after = await takeSnapshot(window, mindId);
        if (
          after.citations.length !== before.citations.length ||
          after.footnotes.length !== before.footnotes.length ||
          after.claimChecks.length !== before.claimChecks.length ||
          after.comments.length !== before.comments.length
        ) {
          violations.push(
            "Rule 1/4: dragging rich block lost citation, footnote, check, or comment",
          );
        }
        await checkUndoRedoAndStored(window, mindId, before, after, violations);
        record({
          id: "case-3",
          action: "block-handle-drag-move",
          content: "rich-annotated+picture+chart+word-block",
          language: "en",
          passed: violations.length === 0,
          violations,
        });
      } catch (err) {
        record({
          id: "case-3",
          action: "block-handle-drag-move",
          content: "rich-annotated+picture+chart+word-block",
          language: "en",
          passed: false,
          violations: [`Exception: ${String(err)}`],
        });
      } finally {
        await closeActiveTabAndDelete(window, mindId);
      }
    }

    // 4. Block menu Delete (single) + multi-block Cmd+Shift+Backspace x rewritten + added + removed + rich sibling
    {
      const OLD = "HIDDEN_DEL_OLD";
      const NEW = "Block to delete via menu.";
      const mindId = await seedNote(window, "Case 4 block delete", (yDoc, blocks) => {
        blocks.push([
          richAnnotatedParagraph(yDoc, {
            sentence: "Spring tides peak strongly at full moon.",
            boldWord: "strongly",
            commentWord: "tides",
            commentText: "Check gauge.",
            documentId: doc.id,
            documentName: doc.name,
            contentHash: doc.contentHash,
            citationQuote: "Spring tides peak at new moon and full moon",
            footnoteText: "Outer pier.",
          }),
          rewrittenParagraph(yDoc, OLD, NEW),
          blockProposalParagraph(yDoc, "Added line to delete.", "insert"),
          blockProposalParagraph(yDoc, "Removed line to delete.", "delete"),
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
        if (
          after.citations.length !== before.citations.length ||
          after.footnotes.length !== before.footnotes.length ||
          after.claimChecks.length !== before.claimChecks.length
        ) {
          violations.push("Rule 1: sibling annotations changed on single block delete");
        }
        await checkUndoRedoAndStored(window, mindId, before, after, violations);
        record({
          id: "case-4",
          action: "block-menu-delete",
          content: "proposal-rewritten-hidden+added+removed+rich-sibling",
          language: "en",
          passed: violations.length === 0,
          violations,
        });
      } catch (err) {
        record({
          id: "case-4",
          action: "block-menu-delete",
          content: "proposal-rewritten-hidden+added+removed+rich-sibling",
          language: "en",
          passed: false,
          violations: [`Exception: ${String(err)}`],
        });
      } finally {
        await closeActiveTabAndDelete(window, mindId);
      }
    }

    // 5. Block menu Include in Question context x proposal-rewritten-hidden (ZH)
    {
      const OLD = "隐藏语境开关原文";
      const NEW = "语境开关测试段落。";
      const mindId = await seedNote(window, "Case 5 include in context ZH", (yDoc, blocks) => {
        blocks.push([rewrittenParagraph(yDoc, OLD, NEW)]);
      });
      const violations: string[] = [];
      try {
        await openSeededNote(window, mindId);
        const editor = frontMind(window).getByTestId("mind-editor");
        const before = await takeSnapshot(window, mindId);
        await (await slideToHandle(window, editor.locator("p.change-rewritten").first())).click();
        await expect(window.getByTestId("block-actions")).toBeVisible();
        await window.getByTestId("block.includeInContext").click();
        await expect(window.getByTestId("block-actions")).toBeHidden();
        const after = await takeSnapshot(window, mindId);
        if (after.visibleDomText.includes(OLD)) {
          violations.push(`Rule 2: includeInContext exposed hidden "${OLD}"`);
        }
        await checkUndoRedoAndStored(window, mindId, before, after, violations);
        record({
          id: "case-5",
          action: "block-include-in-context",
          content: "proposal-rewritten-hidden",
          language: "zh-CN",
          passed: violations.length === 0,
          violations,
        });
      } catch (err) {
        record({
          id: "case-5",
          action: "block-include-in-context",
          content: "proposal-rewritten-hidden",
          language: "zh-CN",
          passed: false,
          violations: [`Exception: ${String(err)}`],
        });
      } finally {
        await closeActiveTabAndDelete(window, mindId);
      }
    }

    // 6. Turn into (Heading 2, Bullet list, Quote, Text) x removed block + AI added + Word added + rewritten-hidden
    {
      const REMOVED = "Removed block turned into heading.";
      const ADDED = "Added block turned into heading.";
      const WORD_ADDED = "Word added block turned into quote.";
      const mindId = await seedNote(window, "Case 6 turn into proposals", (yDoc, blocks) => {
        blocks.push([
          blockProposalParagraph(yDoc, REMOVED, "delete", { proposalId: "prop-rm-6" }),
          blockProposalParagraph(yDoc, ADDED, "insert", { proposalId: "prop-add-6" }),
          blockProposalParagraph(yDoc, WORD_ADDED, "insert", {
            proposalId: "word:add-6",
            wordChange: true,
          }),
        ]);
      });
      const violations: string[] = [];
      try {
        await openSeededNote(window, mindId);
        const editor = frontMind(window).getByTestId("mind-editor");
        const before = await takeSnapshot(window, mindId);
        await pointAndClick(window, editor.locator("p", { hasText: REMOVED }).first());
        await setSelectionInEditor(window, { from: 1, to: 1 + REMOVED.length });
        await expect(window.getByTestId("selection-menu")).toBeVisible();
        await window.getByTestId("selection-turn-into").click();
        await window.getByTestId("turn-into-heading-2").click();
        const afterRm = await takeSnapshot(window, mindId);
        const rmProp = afterRm.proposals.find((p) => p.id === "prop-rm-6");
        if (rmProp?.kind !== "block-delete") {
          violations.push("Rule 2 (Turn into Heading 2 on removed block): dropped delete Proposal");
        }
        await checkUndoRedoAndStored(window, mindId, before, afterRm, violations);
        // Turn Word-added block into Quote -> must keep insert Proposal.
        const beforeWord = await takeSnapshot(window, mindId);
        const wordRange = await editor.evaluate((dom) => {
          const ed = (
            dom as unknown as {
              editor?: { state: { doc: { child(i: number): { nodeSize: number } } } };
            }
          ).editor;
          if (!ed) throw new Error("missing editor");
          const start = ed.state.doc.child(0).nodeSize + ed.state.doc.child(1).nodeSize + 1;
          return { from: start, to: start + ed.state.doc.child(2).nodeSize - 2 };
        });
        await setSelectionInEditor(window, wordRange);
        await expect(window.getByTestId("selection-menu")).toBeVisible();
        await window.getByTestId("selection-turn-into").click();
        await window.getByTestId("turn-into-quote").click();
        const afterWord = await takeSnapshot(window, mindId);
        if (!afterWord.proposals.some((p) => p.id === "word:add-6" && p.kind === "block-insert")) {
          violations.push("Rule 2 (Turn into Quote on Word added block): dropped insert Proposal");
        }
        await checkUndoRedoAndStored(window, mindId, beforeWord, afterWord, violations);
        record({
          id: "case-6",
          action: "turn-into(heading-2,quote)",
          content: "proposal-removed-block+proposal-added-block+word-change-added",
          language: "en",
          passed: violations.length === 0,
          violations,
        });
      } catch (err) {
        record({
          id: "case-6",
          action: "turn-into(heading-2,quote)",
          content: "proposal-removed-block+proposal-added-block+word-change-added",
          language: "en",
          passed: false,
          violations: [`Exception: ${String(err)}`],
        });
      } finally {
        await closeActiveTabAndDelete(window, mindId);
      }
    }

    // 7. Turn into (Heading 2, Bullet list) x multi-block rewritten-hidden + rich-annotated (ZH)
    {
      const OLD = "隐藏中文转换原文";
      const NEW = "多段转换第一段。";
      const mindId = await seedNote(window, "Case 7 turn into multi ZH", (yDoc, blocks) => {
        blocks.push([
          rewrittenParagraph(yDoc, OLD, NEW),
          richAnnotatedParagraph(yDoc, {
            sentence: "大潮出现在新月前后。",
            boldWord: "新月",
            commentWord: "大潮",
            commentText: "核实潮汐时间。",
            documentId: doc.id,
            documentName: doc.name,
            contentHash: doc.contentHash,
            citationQuote: "Spring tides peak at new moon and full moon",
            footnoteText: "外堤实测。",
          }),
        ]);
      });
      const violations: string[] = [];
      try {
        await openSeededNote(window, mindId);
        const editor = frontMind(window).getByTestId("mind-editor");
        const before = await takeSnapshot(window, mindId);
        const multiRange = await editor.evaluate((dom) => {
          const ed = (
            dom as unknown as {
              editor?: { state: { doc: { content: { size: number } } } };
            }
          ).editor;
          if (!ed) throw new Error("missing editor");
          return { from: 1 + "隐藏中文转换原文".length, to: ed.state.doc.content.size - 1 };
        });
        await pointAndClick(window, editor.locator("p.change-rewritten").first());
        await setSelectionInEditor(window, multiRange);
        await expect(window.getByTestId("selection-menu")).toBeVisible();
        await window.getByTestId("selection-turn-into").click();
        await window.getByTestId("turn-into-bullet-list").click();
        const after = await takeSnapshot(window, mindId);
        if (after.visibleDomText.includes(OLD)) {
          violations.push(`Rule 2 (multi Turn into Bullet list ZH): exposed "${OLD}"`);
        }
        if (
          after.citations.length !== before.citations.length ||
          after.footnotes.length !== before.footnotes.length ||
          after.claimChecks.length !== before.claimChecks.length
        ) {
          violations.push("Rule 1/4: multi Turn into Bullet list lost annotations");
        }
        await checkUndoRedoAndStored(window, mindId, before, after, violations);
        record({
          id: "case-7",
          action: "turn-into-bullet-list(multi-block)",
          content: "proposal-rewritten-hidden+rich-annotated",
          language: "zh-CN",
          passed: violations.length === 0,
          violations,
        });
      } catch (err) {
        record({
          id: "case-7",
          action: "turn-into-bullet-list(multi-block)",
          content: "proposal-rewritten-hidden+rich-annotated",
          language: "zh-CN",
          passed: false,
          violations: [`Exception: ${String(err)}`],
        });
      } finally {
        await closeActiveTabAndDelete(window, mindId);
      }
    }

    // 8. Selection menu Insert Page break at visual start of proposal-rewritten-hidden
    {
      const OLD = "HIDDEN_PAGEBREAK_OLD";
      const NEW = "Visible line after page break.";
      const mindId = await seedNote(window, "Case 8 page break menu", (yDoc, blocks) => {
        blocks.push([plainParagraph("Intro."), rewrittenParagraph(yDoc, OLD, NEW)]);
      });
      const violations: string[] = [];
      try {
        await openSeededNote(window, mindId);
        const editor = frontMind(window).getByTestId("mind-editor");
        const before = await takeSnapshot(window, mindId);
        const range = await editor.evaluate((dom) => {
          const ed = (
            dom as unknown as {
              editor?: { state: { doc: { child(i: number): { nodeSize: number } } } };
            }
          ).editor;
          if (!ed) throw new Error("missing editor");
          const visStart = ed.state.doc.child(0).nodeSize + 1 + "HIDDEN_PAGEBREAK_OLD".length;
          return { from: visStart, to: visStart + 7 };
        });
        await pointAndClick(window, editor.locator("p.change-rewritten").first());
        await setSelectionInEditor(window, range);
        await expect(window.getByTestId("selection-menu")).toBeVisible();
        await window.getByTestId("format-page-break").click();
        const after = await takeSnapshot(window, mindId);
        if (after.visibleDomText.includes(OLD)) {
          violations.push(`Rule 2 (Page break at visual start): exposed hidden "${OLD}"`);
        }
        if (!after.visibleDomText.includes(NEW)) {
          violations.push(`Rule 1 (Page break): lost visible text "${NEW}"`);
        }
        await checkAcceptAndRefuse(window, mindId, NEW, OLD, violations, "after Page break");
        await checkUndoRedoAndStored(window, mindId, before, after, violations);
        record({
          id: "case-8",
          action: "selection-page-break",
          content: "proposal-rewritten-hidden",
          language: "en",
          passed: violations.length === 0,
          violations,
        });
      } catch (err) {
        record({
          id: "case-8",
          action: "selection-page-break",
          content: "proposal-rewritten-hidden",
          language: "en",
          passed: false,
          violations: [`Exception: ${String(err)}`],
        });
      } finally {
        await closeActiveTabAndDelete(window, mindId);
      }
    }

    // 9. Find pre-fill (Cmd+F with rewritten paragraph selected) + Find & Replace all (EN)
    {
      const OLD = "HIDDEN_FIND_OLD";
      const NEW = "The harbour ferry departs at dawn.";
      const mindId = await seedNote(window, "Case 9 find prefill and replace", (yDoc, blocks) => {
        blocks.push([
          plainParagraph("The ferry departs on time."),
          rewrittenParagraph(yDoc, OLD, NEW),
        ]);
      });
      const violations: string[] = [];
      try {
        await openSeededNote(window, mindId);
        const editor = frontMind(window).getByTestId("mind-editor");
        const before = await takeSnapshot(window, mindId);
        // Select whole rewritten paragraph (including hidden start) and open Find -> field must NOT contain OLD.
        const p1Range = await editor.evaluate((dom) => {
          const ed = (
            dom as unknown as {
              editor?: { state: { doc: { child(i: number): { nodeSize: number } } } };
            }
          ).editor;
          if (!ed) throw new Error("missing editor");
          const s = ed.state.doc.child(0).nodeSize + 1;
          return { from: s, to: s + ed.state.doc.child(1).nodeSize - 2 };
        });
        await pointAndClick(window, editor.locator("p.change-rewritten").first());
        await setSelectionInEditor(window, p1Range);
        await window.keyboard.press("ControlOrMeta+f");
        const prefill = await window.getByTestId("find-field").inputValue();
        if (prefill.includes(OLD)) {
          violations.push(
            `Rule 2 (Find pre-fill): exposed hidden original "${OLD}" in "${prefill}"`,
          );
        }
        await window.keyboard.press("Escape");

        await window.keyboard.press("ControlOrMeta+Alt+f");
        await window.getByTestId("find-field").fill("HIDDEN_FIND");
        const hiddenCount = await window.getByTestId("find-count").textContent();
        if (hiddenCount?.includes("of 1")) {
          violations.push(`Rule 2: Find matched hidden original (${hiddenCount})`);
        }
        await window.getByTestId("find-field").fill("ferry");
        await window.getByTestId("replace-field").fill("boat");
        await window.getByTestId("replace-all").click();
        await window.keyboard.press("Escape");
        const after = await takeSnapshot(window, mindId);
        if (after.visibleOrdinaryText.includes(OLD)) {
          violations.push(`Rule 2: Find & Replace turned hidden "${OLD}" into ordinary text`);
        }
        if (!after.visibleOrdinaryText.includes("The harbour boat departs at dawn.")) {
          violations.push("Rule 1: Replace did not update visible text");
        }
        await checkAcceptAndRefuse(
          window,
          mindId,
          "The harbour boat departs at dawn.",
          OLD,
          violations,
          "Find & Replace EN",
        );
        await checkUndoRedoAndStored(window, mindId, before, after, violations);
        record({
          id: "case-9",
          action: "find-prefill+replace-all",
          content: "proposal-rewritten-hidden",
          language: "en",
          passed: violations.length === 0,
          violations,
        });
      } catch (err) {
        record({
          id: "case-9",
          action: "find-prefill+replace-all",
          content: "proposal-rewritten-hidden",
          language: "en",
          passed: false,
          violations: [`Exception: ${String(err)}`],
        });
      } finally {
        await closeActiveTabAndDelete(window, mindId);
      }
    }

    // 10. Outline panel + Chart from table below rewritten heading (verify neither shows OLD_H or .change-hidden heading)
    {
      const OLD_H = "OLD_OUTLINE_HEADING";
      const NEW_H = "Harbour Traffic";
      const REMOVED_H = "HIDDEN_SECTION_SUBHEADING";
      const mindId = await seedNote(window, "Case 10 outline and chart title", (yDoc, blocks) => {
        const req = "req-sec-10";
        blocks.push([
          rewrittenBlock(yDoc, OLD_H, NEW_H, {
            nodeName: "heading",
            level: 2,
            proposalId: "sec-h-10",
            request: req,
          }),
          blockProposalParagraph(yDoc, REMOVED_H, "delete", {
            nodeName: "heading",
            level: 3,
            proposalId: "sec-del-10",
            request: req,
          }),
          rewrittenParagraph(yDoc, "OLD_BODY_10", "Visible body 10.", {
            proposalId: "sec-b-10",
            request: req,
          }),
          rewrittenBlock(yDoc, "OLD_TBL_H", "Berth Counts", {
            nodeName: "heading",
            level: 2,
            proposalId: "tbl-h-10",
          }),
          chartableTableBlock(),
        ]);
      });
      const violations: string[] = [];
      try {
        await openSeededNote(window, mindId);
        const outline = window.getByTestId("outline");
        if (!(await outline.isVisible())) {
          await pointAndClick(window, window.getByTestId("outline-button"));
        }
        await expect(outline).toBeVisible();
        const outlineText = (await outline.textContent()) ?? "";
        if (outlineText.includes(OLD_H) || outlineText.includes("OLD_TBL_H")) {
          violations.push(`Rule 2 (Outline): exposed hidden heading in "${outlineText}"`);
        }
        if (outlineText.includes(REMOVED_H)) {
          violations.push(`Rule 2 (Outline): listed hidden removed heading "${REMOVED_H}"`);
        }
        if (!outlineText.includes(NEW_H) || !outlineText.includes("Berth Counts")) {
          violations.push(`Rule 1 (Outline): missing visible headings in "${outlineText}"`);
        }

        // Create chart from table below rewritten heading -> chart title must be "Berth Counts", never "OLD_TBL_HBerth Counts".
        const editor = frontMind(window).getByTestId("mind-editor");
        const beforeChart = await takeSnapshot(window, mindId);
        await (await slideToHandle(window, editor.locator("table").first())).click();
        await expect(window.getByTestId("block-actions")).toBeVisible();
        await window.getByTestId("block-actions").getByTestId("chart.fromTable").click();
        const afterChart = await takeSnapshot(window, mindId);
        const chartText = (await editor.locator(".chart-block").first().textContent()) ?? "";
        if (chartText.includes("OLD_TBL_H")) {
          violations.push(`Rule 2 (Chart from table): exposed hidden heading in "${chartText}"`);
        }
        if (!chartText.includes("Berth Counts")) {
          violations.push(`Rule 1 (Chart from table): missing visible title in "${chartText}"`);
        }
        await checkUndoRedoAndStored(window, mindId, beforeChart, afterChart, violations);
        record({
          id: "case-10",
          action: "outline-panel+chart-from-table",
          content: "proposal-rewritten-heading+hidden-removed-heading",
          language: "en",
          passed: violations.length === 0,
          violations,
        });
      } catch (err) {
        record({
          id: "case-10",
          action: "outline-panel+chart-from-table",
          content: "proposal-rewritten-heading+hidden-removed-heading",
          language: "en",
          passed: false,
          violations: [`Exception: ${String(err)}`],
        });
      } finally {
        await closeActiveTabAndDelete(window, mindId);
      }
    }

    // 11. Selection toolbar marks (Bold, Italic, Link) + Footnote insert + Comment draft x rewritten-hidden + rich-annotated
    {
      const OLD = "HIDDEN_TOOLBAR_OLD";
      const NEW = "Toolbar formatted line.";
      const mindId = await seedNote(
        window,
        "Case 11 toolbar marks and footnote",
        (yDoc, blocks) => {
          blocks.push([
            rewrittenParagraph(yDoc, OLD, NEW),
            richAnnotatedParagraph(yDoc, {
              sentence: "Spring tides peak strongly at full moon.",
              boldWord: "strongly",
              commentWord: "tides",
              commentText: "Existing comment.",
              documentId: doc.id,
              documentName: doc.name,
              contentHash: doc.contentHash,
              citationQuote: "Spring tides peak at new moon and full moon",
              footnoteText: "Existing footnote.",
            }),
          ]);
        },
      );
      const violations: string[] = [];
      try {
        await openSeededNote(window, mindId);
        const editor = frontMind(window).getByTestId("mind-editor");
        const before = await takeSnapshot(window, mindId);
        await pointAndClick(window, editor.locator("p.change-rewritten").first());
        await setSelectionInEditor(window, {
          from: 1 + OLD.length,
          to: 1 + OLD.length + NEW.length,
        });
        await expect(window.getByTestId("selection-menu")).toBeVisible();
        await window.getByTestId("format-bold").click();
        const afterBold = await takeSnapshot(window, mindId);
        if (afterBold.visibleDomText.includes(OLD)) {
          violations.push(`Rule 2 (Bold): exposed hidden "${OLD}"`);
        }
        await checkUndoRedoAndStored(window, mindId, before, afterBold, violations);
        // Also add a footnote via selection toolbar on the visible rewritten text.
        const beforeFn = await takeSnapshot(window, mindId);
        await setSelectionInEditor(window, {
          from: 1 + OLD.length,
          to: 1 + OLD.length + NEW.length,
        });
        await expect(window.getByTestId("selection-menu")).toBeVisible();
        await window.getByTestId("format-footnote").click();
        await window.keyboard.press("Escape");
        const afterFn = await takeSnapshot(window, mindId);
        // Adding a User footnote turns the paragraph into a mixed change: struck waiting-change
        // text is expected, while hidden text as ordinary text is forbidden.
        if (afterFn.visibleOrdinaryText.includes(OLD)) {
          violations.push(`Rule 2 (Footnote): exposed hidden "${OLD}" as ordinary text`);
        }
        if (afterFn.footnotes.length !== beforeFn.footnotes.length + 1) {
          violations.push("Rule 1 (Footnote): did not insert footnote");
        }
        await checkAcceptAndRefuse(window, mindId, NEW, OLD, violations, "Footnote");
        await checkUndoRedoAndStored(window, mindId, beforeFn, afterFn, violations);
        record({
          id: "case-11",
          action: "selection-bold+footnote+rich-sibling",
          content: "proposal-rewritten-hidden+rich-annotated",
          language: "en",
          passed: violations.length === 0,
          violations,
        });
      } catch (err) {
        record({
          id: "case-11",
          action: "selection-bold+rich-sibling",
          content: "proposal-rewritten-hidden+rich-annotated",
          language: "en",
          passed: false,
          violations: [`Exception: ${String(err)}`],
        });
      } finally {
        await closeActiveTabAndDelete(window, mindId);
      }
    }

    // 12. Paragraph format (Align right, Indent) x nested-list + rewritten-hidden (ZH)
    {
      const OLD_NEST = "隐藏嵌套列表旧项";
      const NEW_NEST = "新版嵌套列表条目。";
      const mindId = await seedNote(window, "Case 12 nested list format ZH", (yDoc, blocks) => {
        blocks.push([
          rewrittenParagraph(yDoc, "隐藏对齐旧段", "右对齐测试段落。"),
          nestedListBlock(yDoc, "外层列表项。", OLD_NEST, NEW_NEST),
        ]);
      });
      const violations: string[] = [];
      try {
        await setLanguage(window, "zh-CN");
        await openSeededNote(window, mindId);
        const editor = frontMind(window).getByTestId("mind-editor");
        const before = await takeSnapshot(window, mindId);
        await pointAndClick(window, editor.locator("p.change-rewritten").first());
        await setSelectionInEditor(window, {
          from: 1 + "隐藏对齐旧段".length,
          to: 1 + "隐藏对齐旧段".length + 4,
        });
        await expect(window.getByTestId("selection-menu")).toBeVisible();
        await window.getByTestId("format-aa").click();
        await expect(window.getByTestId("format-align-right")).toBeVisible();
        await window.getByTestId("format-align-right").click();
        await window.keyboard.press("Escape");
        const after = await takeSnapshot(window, mindId);
        if (
          after.visibleDomText.includes("隐藏对齐旧段") ||
          after.visibleDomText.includes(OLD_NEST)
        ) {
          violations.push("Rule 2 (Align right ZH): exposed hidden original");
        }
        await checkUndoRedoAndStored(window, mindId, before, after, violations);
        record({
          id: "case-12",
          action: "format-align-right",
          content: "proposal-rewritten-hidden+nested-list",
          language: "zh-CN",
          passed: violations.length === 0,
          violations,
        });
      } catch (err) {
        record({
          id: "case-12",
          action: "format-align-right",
          content: "proposal-rewritten-hidden+nested-list",
          language: "zh-CN",
          passed: false,
          violations: [`Exception: ${String(err)}`],
        });
      } finally {
        await setLanguage(window, "en");
        await closeActiveTabAndDelete(window, mindId);
      }
    }

    // 13. Table actions (rowBelow, rowAbove, columnRight, columnLeft, headerRow, deleteRow, deleteColumn) x merged + rewritten cell + removed row + check mark (ZH)
    {
      const OLD_CELL = "隐藏单元格旧文";
      const NEW_CELL = "泊位甲新版";
      const mindId = await seedNote(window, "Case 13 table actions ZH", (yDoc, blocks) => {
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
        for (const [label, shortcut] of [
          ["rowBelow", "ControlOrMeta+Alt+ArrowDown"],
          ["rowAbove", "ControlOrMeta+Alt+ArrowUp"],
          ["columnRight", "ControlOrMeta+Alt+ArrowRight"],
          ["columnLeft", "ControlOrMeta+Alt+ArrowLeft"],
        ] as const) {
          const before = await takeSnapshot(window, mindId);
          await pointAndClick(window, editor.locator("td", { hasText: NEW_CELL }).first());
          await window.keyboard.press(shortcut);
          const after = await takeSnapshot(window, mindId);
          if (after.visibleDomText.includes(OLD_CELL)) {
            violations.push(`Rule 2 (${label}): exposed hidden cell original "${OLD_CELL}"`);
          }
          if (after.claimChecks.length !== before.claimChecks.length) {
            violations.push(`Rule 4 (${label}): lost check mark in table`);
          }
          await checkUndoRedoAndStored(window, mindId, before, after, violations);
          await editor.focus();
          await window.keyboard.press("ControlOrMeta+z");
        }
        for (const cmdId of [
          "table.headerRow",
          "table.deleteRow",
          "table.deleteColumn",
          "table.delete",
        ] as const) {
          const before = await takeSnapshot(window, mindId);
          await pointAndClick(window, editor.locator("td", { hasText: NEW_CELL }).first());
          await (await slideToHandle(window, editor.locator("table").first())).click();
          const menu = window.getByTestId("block-actions");
          await expect(menu).toBeVisible();
          await menu.getByTestId(cmdId).click();
          await expect(menu).toBeHidden();
          const after = await takeSnapshot(window, mindId);
          if (after.visibleDomText.includes(OLD_CELL)) {
            violations.push(`Rule 2 (${cmdId}): exposed hidden cell original "${OLD_CELL}"`);
          }
          await checkUndoRedoAndStored(window, mindId, before, after, violations);
          await editor.focus();
          await window.keyboard.press("ControlOrMeta+z");
        }
        record({
          id: "case-13",
          action: "table-rows-columns-header-delete",
          content: "rewritten-cell+merged-cell+proposal-row-removed+check-mark",
          language: "zh-CN",
          passed: violations.length === 0,
          violations,
        });
      } catch (err) {
        record({
          id: "case-13",
          action: "table-rows-and-columns",
          content: "rewritten-cell+merged-cell+proposal-row-removed+check-mark",
          language: "zh-CN",
          passed: false,
          violations: [`Exception: ${String(err)}`],
        });
      } finally {
        await closeActiveTabAndDelete(window, mindId);
      }
    }

    // 14. Question fold/unfold + delete folded Question + Note tabs (moveDown, delete, Undo) x rewritten + rich annotations
    {
      const OLD_T1 = "HIDDEN_TAB1_OLD";
      const NEW_T1 = "Visible tab 1 rewritten line.";
      const mindId = await seedNote(window, "Case 14 fold and note tabs", (yDoc, blocks) => {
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
        const foldBtn = editor.locator(".question-fold").first();
        await foldBtn.click();
        const folded = await takeSnapshot(window, mindId);
        if (folded.visibleDomText.includes(OLD_T1)) {
          violations.push(`Rule 2 (Question fold): exposed hidden "${OLD_T1}"`);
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
          violations.push(`Rule 2 (noteTab.moveDown): exposed hidden "${OLD_T1}"`);
        }
        if (!afterMove.proposals.some((p) => p.text.includes(OLD_T1))) {
          violations.push("Rule 2 (noteTab.moveDown): lost hidden Proposal original");
        }
        await checkUndoRedoAndStored(window, mindId, beforeMove, afterMove, violations);
        // Delete the tab holding the hidden Proposal -> no leftover text or Proposal, and 1 Undo brings it back.
        const beforeDelTab = await takeSnapshot(window, mindId);
        const movedFirstTab = outline
          .getByTestId("note-tab")
          .filter({ hasText: "First tab" })
          .first();
        await movedFirstTab.click({ button: "right" });
        const delTab = window.getByTestId("noteTab.delete");
        await expect(delTab).toBeVisible();
        await delTab.click();
        const afterDelTab = await takeSnapshot(window, mindId);
        if (
          afterDelTab.visibleDomText.includes(OLD_T1) ||
          afterDelTab.visibleDomText.includes(NEW_T1)
        ) {
          violations.push("Rule 1/2 (noteTab.delete): deleted tab content still present");
        }
        await checkUndoRedoAndStored(window, mindId, beforeDelTab, afterDelTab, violations);
        record({
          id: "case-14",
          action: "question-fold-unfold+noteTab-moveDown-delete",
          content: "proposal-rewritten-hidden+citation+footnote+check-mark",
          language: "en",
          passed: violations.length === 0,
          violations,
        });
      } catch (err) {
        record({
          id: "case-14",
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

    // 15. Rule 5 restart persistence check: drag-move + Turn into + Page break survive a full app restart
    {
      const OLD = "HIDDEN_RESTART_OLD";
      const NEW = "Restart persisted rewritten line.";
      const RM = "Restart removed block as heading.";
      restartMindId = await seedNote(window, "Case 15 restart persistence", (yDoc, blocks) => {
        blocks.push([
          plainParagraph("Top anchor."),
          rewrittenParagraph(yDoc, OLD, NEW),
          blockProposalParagraph(yDoc, RM, "delete", { proposalId: "prop-restart-rm" }),
        ]);
      });
      await openSeededNote(window, restartMindId);
      const editor = frontMind(window).getByTestId("mind-editor");
      await dragBlock(
        window,
        editor.locator("p.change-rewritten").first(),
        editor.locator(":scope > p").first(),
      );
      await pointAndClick(window, editor.locator("p", { hasText: RM }).first());
      const rmRange = await editor.evaluate((dom) => {
        const ed = (
          dom as unknown as {
            editor?: { state: { doc: { child(i: number): { nodeSize: number } } } };
          }
        ).editor;
        if (!ed) throw new Error("missing editor");
        const start = ed.state.doc.child(0).nodeSize + ed.state.doc.child(1).nodeSize + 1;
        return { from: start, to: start + ed.state.doc.child(2).nodeSize - 2 };
      });
      await setSelectionInEditor(window, rmRange);
      await expect(window.getByTestId("selection-menu")).toBeVisible();
      await window.getByTestId("selection-turn-into").click();
      await window.getByTestId("turn-into-heading-2").click();
      const beforeRestart = await takeSnapshot(window, restartMindId);
      restartExpectedBlocks = beforeRestart.visibleBlocks;
    }
  } finally {
    await app.close();
  }

  // Relaunch in the same dataDir/home to verify Rule 5 restart persistence.
  const { app: app2, window: window2 } = await launchApp(dataDir, { home });
  try {
    await setWindowSize(app2, window2, 1500, 900);
    await dismissChatSetup(window2);
    await openSeededNote(window2, restartMindId);
    const afterRestart = await takeSnapshot(window2, restartMindId);
    const violations: string[] = [];
    if (afterRestart.visibleDomText.includes("HIDDEN_RESTART_OLD")) {
      violations.push("Rule 2/5 (after restart): hidden original exposed");
    }
    if (JSON.stringify(afterRestart.visibleBlocks) !== JSON.stringify(restartExpectedBlocks)) {
      violations.push(
        `Rule 5 (after restart): visible blocks changed (${JSON.stringify(restartExpectedBlocks)} -> ${JSON.stringify(afterRestart.visibleBlocks)})`,
      );
    }
    if (
      !afterRestart.proposals.some((p) => p.id === "prop-restart-rm" && p.kind === "block-delete")
    ) {
      violations.push("Rule 2/5 (after restart): turned removed block lost delete Proposal");
    }
    record({
      id: "case-15",
      action: "restart-persistence(drag+turn-into)",
      content: "proposal-rewritten-hidden+proposal-removed-block",
      language: "en",
      passed: violations.length === 0,
      violations,
    });
  } finally {
    await app2.close();
  }

  console.log("MATRIX_SUMMARY_START");
  for (const r of results) {
    console.log(
      `${r.id} (${r.action} x ${r.content} [${r.language}]): ${r.passed ? "PASS" : "FAIL"}${
        r.violations.length > 0 ? ` [${r.violations.join("; ")}]` : ""
      }`,
    );
  }
  console.log("MATRIX_SUMMARY_END");
  const failed = results.filter((r) => !r.passed);
  expect(failed, failed.map((r) => `${r.id}: ${r.violations.join("; ")}`).join("\n")).toEqual([]);
});
