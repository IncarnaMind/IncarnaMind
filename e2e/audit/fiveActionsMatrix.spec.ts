import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import type { Editor } from "@tiptap/core";
import type { CoreBridge, Document } from "../../src/core/api";
import { openFromAllByKey } from "../all";
import {
  addDocuments,
  createDataFolder,
  dismissChatSetup,
  frontMind,
  launchApp,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  wordsBox,
} from "../app";
import {
  buildContentSpecs,
  type ContentSpec,
  type DocRef,
  type EditorSnapshot,
  type Lang,
  plainParagraph,
  readStoredYjsText,
  seedMatrixNote,
  snapshotEditor,
  stopUndoCapturing,
} from "./fiveActionsFixtures";

const COPY_DRAG_KEY = process.platform === "darwin" ? "Alt" : "Control";

interface Violation {
  lang: Lang;
  content: string;
  action: string;
  rule: string;
  detail: string;
}

async function openNote(window: Page, mindId: string): Promise<Locator> {
  await openFromAllByKey(window, `mind:${mindId}`);
  const editor = frontMind(window).getByTestId("mind-editor");
  await expect(editor).toBeVisible();
  return editor;
}

async function closeAndDelete(window: Page, mindId: string): Promise<void> {
  await window.keyboard.press("ControlOrMeta+w");
  await window.waitForTimeout(60);
  await window.evaluate(async (id) => {
    const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    await core.deleteMind(id);
  }, mindId);
}

/** Selects blocks [1 .. 1 + count - 1] (everything between top anchor and bottom anchor). */
async function selectTargetBlocks(
  editor: Locator,
  spec: ContentSpec,
  forToolbar = false,
): Promise<void> {
  await editor.evaluate(
    (dom, { count, toolbar }) => {
      const ed = (dom as unknown as { editor?: Editor }).editor;
      if (!ed) throw new Error("missing editor");
      const doc = ed.state.doc;
      const from = doc.child(0).nodeSize;
      let to = from;
      for (let i = 1; i <= count && i < doc.childCount; i++) {
        to += doc.child(i).nodeSize;
      }
      const first = doc.child(1);
      ed.view.focus();
      if (count === 1 && first.isTextblock) {
        ed.chain()
          .focus()
          .setTextSelection({ from: from + 1, to: to - 1 })
          .run();
      } else if (count === 1 && first.isAtom) {
        ed.chain().focus().setNodeSelection(from).run();
      } else if (count === 1 && first.type.name === "table" && !toolbar) {
        // Select the whole table block (same as selecting across its rows/cells).
        ed.chain().focus().setNodeSelection(from).run();
      } else if (count === 1 && first.type.name === "table" && toolbar) {
        // Select the text inside the first cell so the selection toolbar opens.
        let textFrom = -1;
        let textTo = -1;
        doc.nodesBetween(from, to, (node, pos) => {
          if (textFrom >= 0) return false;
          if (node.isTextblock && node.content.size > 0) {
            textFrom = pos + 1;
            textTo = pos + 1 + node.content.size;
            return false;
          }
          return true;
        });
        if (textFrom >= 0) {
          ed.chain().focus().setTextSelection({ from: textFrom, to: textTo }).run();
        }
      } else if (first.isAtom) {
        // Multiple consecutive atom blocks (e.g. picture changed): span from end of top anchor to start of bottom anchor.
        ed.chain()
          .focus()
          .setTextSelection({ from: from - 1, to: to + 1 })
          .run();
      } else {
        ed.chain()
          .focus()
          .setTextSelection({ from: from + 1, to: to - 1 })
          .run();
      }
    },
    { count: spec.targetBlockCount, toolbar: forToolbar },
  );
}

/** Places caret at the end of the last paragraph (Bottom anchor) and opens a fresh line. */
async function moveToBottomNewLine(window: Page, editor: Locator): Promise<void> {
  await editor.evaluate((dom) => {
    const ed = (dom as unknown as { editor?: Editor }).editor;
    if (!ed) throw new Error("missing editor");
    const end = ed.state.doc.content.size - 1;
    ed.commands.setTextSelection(end);
    ed.view.focus();
  });
  await window.keyboard.press("Enter");
}

function normalizeText(s: string): string {
  return s.replace(/\s+/g, "");
}

async function checkScreenMatchesStored(
  window: Page,
  mindId: string,
  screenSnap: EditorSnapshot,
  violations: Violation[],
  ctx: { lang: Lang; content: string; action: string },
): Promise<void> {
  // Wait briefly for debounced Yjs update to flush to core.
  await window.waitForTimeout(120);
  const stored = await readStoredYjsText(window, mindId);
  const screenNorm = normalizeText(screenSnap.fullText);
  const storedNorm = normalizeText(stored);
  if (screenNorm !== storedNorm) {
    violations.push({
      ...ctx,
      rule: "R3-screen-vs-stored",
      detail: `screen="${screenNorm.slice(0, 120)}" != stored="${storedNorm.slice(0, 120)}"`,
    });
  }
}

async function checkUndoRedo(
  window: Page,
  editor: Locator,
  before: EditorSnapshot,
  after: EditorSnapshot,
  violations: Violation[],
  ctx: { lang: Lang; content: string; action: string },
): Promise<void> {
  await window.keyboard.press("ControlOrMeta+z");
  await window.waitForTimeout(100);
  const afterUndo = await snapshotEditor(editor);
  if (afterUndo.canonicalJson !== before.canonicalJson) {
    violations.push({
      ...ctx,
      rule: "R5-undo",
      detail: `1 Undo did not match before (before blocks=${before.blockCount} text="${before.fullText.slice(0, 80)}", undo blocks=${afterUndo.blockCount} text="${afterUndo.fullText.slice(0, 80)}")`,
    });
    return;
  }
  await window.keyboard.press("ControlOrMeta+Shift+z");
  await window.waitForTimeout(100);
  const afterRedo = await snapshotEditor(editor);
  if (afterRedo.canonicalJson !== after.canonicalJson) {
    violations.push({
      ...ctx,
      rule: "R5-redo",
      detail: `1 Redo did not match after (after blocks=${after.blockCount} text="${after.fullText.slice(0, 80)}", redo blocks=${afterRedo.blockCount} text="${afterRedo.fullText.slice(0, 80)}")`,
    });
  }
}

function checkCopyResult(
  dstSnap: EditorSnapshot,
  spec: ContentSpec,
  violations: Violation[],
  ctx: { lang: Lang; content: string; action: string },
): void {
  // Rule 2: No hidden tokens in copy, and no Proposal marks/attrs copied (no twin decision cards).
  for (const hidden of spec.hiddenTokens) {
    if (dstSnap.richTokens.includes(hidden) || dstSnap.fullText.includes(hidden)) {
      violations.push({
        ...ctx,
        rule: "R2-hidden-exposed",
        detail: `Copy exposed hidden token "${hidden}" in "${dstSnap.richTokens.slice(0, 140)}"`,
      });
    }
  }
  if (dstSnap.proposalMarkCount > 0 || dstSnap.proposalAttrCount > 0) {
    violations.push({
      ...ctx,
      rule: "R2-proposal-marks-copied",
      detail: `Copy kept proposalMarkCount=${dstSnap.proposalMarkCount} proposalAttrCount=${dstSnap.proposalAttrCount}`,
    });
  }
  // Rule 1: Expected visible tokens and node types preserved in copy.
  for (const tok of spec.expectedCopyTokens) {
    if (!dstSnap.richTokens.includes(tok)) {
      violations.push({
        ...ctx,
        rule: "R1-missing-token",
        detail: `Copy lost expected token "${tok}"; got "${dstSnap.richTokens.slice(0, 140)}"`,
      });
    }
  }
  if (spec.expectedCopyNodes) {
    for (const [nodeName, minCount] of Object.entries(spec.expectedCopyNodes)) {
      const actual = dstSnap.nodeCounts[nodeName] ?? 0;
      if (actual < minCount) {
        violations.push({
          ...ctx,
          rule: "R1-missing-node",
          detail: `Copy lost node "${nodeName}" (expected >= ${minCount}, got ${actual})`,
        });
      }
    }
  }
  if (spec.kind === "merged-cell") {
    if (dstSnap.colspanMax < 2 || dstSnap.rowspanMax < 2) {
      violations.push({
        ...ctx,
        rule: "R1-merged-span-lost",
        detail: `Copy lost merged cell spans (colspanMax=${dstSnap.colspanMax}, rowspanMax=${dstSnap.rowspanMax})`,
      });
    }
  }
  // Rule 4: Check mark never bleeds onto unchecked words in destination.
  if (spec.checkSentence && dstSnap.claimCheckText.length > 0) {
    if (dstSnap.claimCheckText !== spec.checkSentence) {
      violations.push({
        ...ctx,
        rule: "R4-check-mark-bleed",
        detail: `Destination claimCheckText="${dstSnap.claimCheckText}" != "${spec.checkSentence}"`,
      });
    }
  }
}

async function checkAcceptAndRefuse(
  window: Page,
  editor: Locator,
  spec: ContentSpec,
  violations: Violation[],
  ctx: { lang: Lang; content: string; action: string },
): Promise<void> {
  if (
    !spec.hasProposal ||
    !spec.dragWords ||
    spec.hiddenTokens.length === 0 ||
    spec.targetBlockCount !== 1
  ) {
    return;
  }
  const oldTok = spec.hiddenTokens[0];
  const newTok = spec.dragWords;
  if (!oldTok || !newTok) return;
  const focusProposal = async () => {
    const visibleProp = editor
      .locator("ins.proposal-insert:visible, del.proposal-delete:visible")
      .first();
    await pointAndClick(window, visibleProp);
  };
  await focusProposal();
  const rejectBtn = frontMind(window).getByTestId("change-reject").first();
  if (
    !(await rejectBtn.waitFor({ state: "visible", timeout: 2500 }).then(
      () => true,
      () => false,
    ))
  ) {
    violations.push({
      ...ctx,
      rule: "R2-refuse-unreachable",
      detail: "Change card Reject button did not appear after action",
    });
    return;
  }
  await stopUndoCapturing(editor);
  await pointAndClick(window, rejectBtn);
  await window.waitForTimeout(120);
  const afterRefuse = await snapshotEditor(editor);
  if (!afterRefuse.fullText.includes(oldTok) || afterRefuse.fullText.includes(newTok)) {
    violations.push({
      ...ctx,
      rule: "R2-refuse-wrong-words",
      detail: `Refuse gave "${afterRefuse.fullText.slice(0, 120)}" (expected "${oldTok}", without "${newTok}")`,
    });
    return;
  }
  // Undo Refuse so we can also prove Accept gives the new words without the old ones.
  await window.keyboard.press("ControlOrMeta+z");
  await window.waitForTimeout(120);
  await focusProposal();
  const acceptBtn = frontMind(window).getByTestId("change-accept").first();
  if (
    !(await acceptBtn.waitFor({ state: "visible", timeout: 2500 }).then(
      () => true,
      () => false,
    ))
  ) {
    violations.push({
      ...ctx,
      rule: "R2-accept-unreachable",
      detail: "Change card Accept button did not appear after Undo of Refuse",
    });
    return;
  }
  await pointAndClick(window, acceptBtn);
  await window.waitForTimeout(120);
  const afterAccept = await snapshotEditor(editor);
  if (!afterAccept.fullText.includes(newTok) || afterAccept.fullText.includes(oldTok)) {
    violations.push({
      ...ctx,
      rule: "R2-accept-wrong-words",
      detail: `Accept gave "${afterAccept.fullText.slice(0, 120)}" (expected "${newTok}", without "${oldTok}")`,
    });
  }
}

async function prepareSpec(
  window: Page,
  docRef: DocRef,
  spec: ContentSpec,
  tag: string,
): Promise<{ mindId: string; editor: Locator }> {
  const mindId = await seedMatrixNote(window, `M-${tag}-${spec.kind}`, (yDoc, blocks) => {
    spec.build(yDoc, blocks, docRef);
  });
  const editor = await openNote(window, mindId);
  if (spec.openOriginalToggle) {
    const toggle = editor.locator("[data-change-original]").first();
    if (await toggle.isVisible()) {
      await pointAndClick(window, toggle);
      await window.waitForTimeout(80);
    }
  }
  return { mindId, editor };
}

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

test("5-action x 20-content matrix (copy, cut, paste, drag selection, clear formatting) in EN and ZH", async ({
  browserName: _browserName,
}, testInfo) => {
  test.setTimeout(540_000);
  const violations: Violation[] = [];
  const counts = { cellsRun: 0, passed: 0, failed: 0 };

  const recordCell = (beforeLen: number) => {
    counts.cellsRun++;
    if (violations.length === beforeLen) counts.passed++;
    else counts.failed++;
  };

  let launched = await launchApp(dataDir, { home });
  try {
    let { app, window } = launched;
    await setWindowSize(app, window, 1280, 860);
    await dismissChatSetup(window);

    for (const lang of ["en", "zh-CN"] as const) {
      await setLanguage(window, lang);
      const docName = lang === "zh-CN" ? "潮汐报告" : "Harbour Report";
      const docBody =
        lang === "zh-CN"
          ? "大潮出现在新月前后，外港码头潮差 2400 毫米。"
          : "Spring tides peak at 2400 mm at new moon along the outer pier.";
      const docPath = join(sources, `${docName}.txt`);
      await writeFile(docPath, `${docName}\n\n${docBody}\n`);
      await addDocuments(window, [docPath]);
      const docs = await window.evaluate(() =>
        (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.listDocuments(),
      );
      const doc = docs.find((d: Document) => d.name === docName);
      if (!doc) throw new Error(`Missing seeded doc ${docName}`);
      const docRef: DocRef = { id: doc.id, name: doc.name, quote: docBody };

      const specs = buildContentSpecs(lang);
      for (const spec of specs) {
        // 1. Copy + Paste into ANOTHER Note
        {
          const startV = violations.length;
          const ctx = { lang, content: spec.kind, action: "copy-paste-other" };
          const { mindId: srcId, editor: srcEditor } = await prepareSpec(
            window,
            docRef,
            spec,
            `cpO-${lang}`,
          );
          const dstId = await seedMatrixNote(window, `Dst-${lang}-${spec.kind}`, (_y, b) => {
            b.push([plainParagraph("")]);
          });
          try {
            const srcBefore = await snapshotEditor(srcEditor);
            await selectTargetBlocks(srcEditor, spec);
            await window.keyboard.press("ControlOrMeta+c");
            await window.waitForTimeout(80);
            const srcAfter = await snapshotEditor(srcEditor);
            if (srcAfter.canonicalJson !== srcBefore.canonicalJson) {
              violations.push({
                ...ctx,
                rule: "R1-copy-mutated-source",
                detail: "Copy modified source Note",
              });
            }

            const dstEditor = await openNote(window, dstId);
            const dstBefore = await snapshotEditor(dstEditor);
            await stopUndoCapturing(dstEditor);
            await dstEditor.evaluate((dom) => {
              const ed = (dom as unknown as { editor?: Editor }).editor;
              ed?.commands.setTextSelection(1);
              ed?.view.focus();
            });
            await window.keyboard.press("ControlOrMeta+v");
            await window.waitForTimeout(120);
            const dstAfter = await snapshotEditor(dstEditor);
            checkCopyResult(dstAfter, spec, violations, ctx);
            await checkScreenMatchesStored(window, dstId, dstAfter, violations, ctx);
            await checkUndoRedo(window, dstEditor, dstBefore, dstAfter, violations, ctx);
          } catch (err) {
            violations.push({ ...ctx, rule: "CRASH", detail: String(err) });
          } finally {
            await closeAndDelete(window, dstId);
            await closeAndDelete(window, srcId);
          }
          recordCell(startV);
        }

        // 2. Copy + Paste within the SAME Note
        {
          const startV = violations.length;
          const ctx = { lang, content: spec.kind, action: "copy-paste-same" };
          const { mindId, editor } = await prepareSpec(window, docRef, spec, `cpS-${lang}`);
          try {
            await selectTargetBlocks(editor, spec);
            await window.keyboard.press("ControlOrMeta+c");
            await window.waitForTimeout(80);
            await moveToBottomNewLine(window, editor);
            await stopUndoCapturing(editor);
            const before = await snapshotEditor(editor);
            await window.keyboard.press("ControlOrMeta+v");
            await window.waitForTimeout(120);
            const after = await snapshotEditor(editor);
            // Pasted portion only: inspect everything from block `before.blockCount - 1` onward.
            if (after.canonicalJson === before.canonicalJson) {
              violations.push({
                ...ctx,
                rule: "R1-paste-no-op",
                detail: "Same-Note paste made no change to the Note",
              });
            } else {
              // No duplicate proposal marks/attrs added by same-Note paste.
              if (
                after.proposalMarkCount > before.proposalMarkCount ||
                after.proposalAttrCount > before.proposalAttrCount
              ) {
                violations.push({
                  ...ctx,
                  rule: "R2-proposal-marks-copied",
                  detail: `Same-Note paste increased proposal marks/attrs (${before.proposalMarkCount}/${before.proposalAttrCount} -> ${after.proposalMarkCount}/${after.proposalAttrCount})`,
                });
              }
              if (spec.hasHiddenOriginal && after.hiddenDelVisibleCount > 0) {
                violations.push({
                  ...ctx,
                  rule: "R2-hidden-exposed",
                  detail: `Hidden original became visible (${after.hiddenDelVisibleCount})`,
                });
              }
              await checkScreenMatchesStored(window, mindId, after, violations, ctx);
              await checkUndoRedo(window, editor, before, after, violations, ctx);
            }
          } catch (err) {
            violations.push({ ...ctx, rule: "CRASH", detail: String(err) });
          } finally {
            await closeAndDelete(window, mindId);
          }
          recordCell(startV);
        }

        // 3. Cut + Undo/Redo + Paste into same Note
        {
          const startV = violations.length;
          const ctx = { lang, content: spec.kind, action: "cut" };
          const { mindId, editor } = await prepareSpec(window, docRef, spec, `cut-${lang}`);
          try {
            await selectTargetBlocks(editor, spec);
            await stopUndoCapturing(editor);
            const before = await snapshotEditor(editor);
            await window.keyboard.press("ControlOrMeta+x");
            await window.waitForTimeout(120);
            const afterCut = await snapshotEditor(editor);
            if (spec.hasHiddenOriginal && afterCut.hiddenDelVisibleCount > 0) {
              violations.push({
                ...ctx,
                rule: "R2-hidden-exposed",
                detail: `Cut exposed hidden original (${afterCut.hiddenDelVisibleCount} visible)`,
              });
            }
            // For a single-block collapsed rewrite, cutting its visible selection must keep the hidden original intact.
            if (
              spec.hasHiddenOriginal &&
              spec.targetBlockCount === 1 &&
              !afterCut.fullText.includes(spec.hiddenTokens[0] ?? "")
            ) {
              violations.push({
                ...ctx,
                rule: "R1-hidden-lost-on-cut",
                detail: `Cut deleted hidden original "${spec.hiddenTokens[0]}"`,
              });
            }
            await checkScreenMatchesStored(window, mindId, afterCut, violations, ctx);
            await checkUndoRedo(window, editor, before, afterCut, violations, ctx);

            // Also verify what Cut placed on the clipboard by pasting into a clean Note.
            const dstId = await seedMatrixNote(window, `CutDst-${lang}-${spec.kind}`, (_y, b) => {
              b.push([plainParagraph("")]);
            });
            try {
              const dstEditor = await openNote(window, dstId);
              await dstEditor.evaluate((dom) => {
                const ed = (dom as unknown as { editor?: Editor }).editor;
                ed?.commands.setTextSelection(1);
                ed?.view.focus();
              });
              await window.keyboard.press("ControlOrMeta+v");
              await window.waitForTimeout(120);
              const dstSnap = await snapshotEditor(dstEditor);
              checkCopyResult(dstSnap, spec, violations, {
                lang,
                content: spec.kind,
                action: "cut-paste-other",
              });
            } finally {
              await closeAndDelete(window, dstId);
            }
          } catch (err) {
            violations.push({ ...ctx, rule: "CRASH", detail: String(err) });
          } finally {
            await closeAndDelete(window, mindId);
          }
          recordCell(startV);
        }

        // 4. Dragging a selection (plain move AND copying drag) for inline-selectable content
        if (spec.selectionMode === "inline" && spec.dragWords) {
          for (const copyDrag of [false, true]) {
            const startV = violations.length;
            const action = copyDrag ? "drag-copy" : "drag-move";
            const ctx = { lang, content: spec.kind, action };
            const { mindId, editor } = await prepareSpec(window, docRef, spec, `${action}-${lang}`);
            try {
              const targetP = editor.locator(":scope > p").nth(1);
              const bottomP = editor.locator(":scope > p").last();
              await selectTargetBlocks(editor, spec);
              await stopUndoCapturing(editor);
              const before = await snapshotEditor(editor);

              const fromBox = await wordsBox(targetP, spec.dragWords);
              const toBox = await wordsBox(bottomP, lang === "zh-CN" ? "锚点。" : "anchor.");
              const startX = (fromBox.left + fromBox.right) / 2;
              await window.mouse.move(startX, fromBox.y);
              await window.mouse.down();
              await window.evaluate(() => new Promise((done) => setTimeout(done, 220)));
              await window.mouse.move(startX + 10, fromBox.y + 10, { steps: 4 });
              if (copyDrag) await window.keyboard.down(COPY_DRAG_KEY);
              await window.mouse.move(toBox.end.x, toBox.end.y, { steps: 10 });
              await window.mouse.up();
              if (copyDrag) await window.keyboard.up(COPY_DRAG_KEY);
              await window.waitForTimeout(120);

              const after = await snapshotEditor(editor);
              if (after.canonicalJson === before.canonicalJson) {
                violations.push({
                  ...ctx,
                  rule: "R1-drag-no-op",
                  detail: `Drag (${action}) produced no change`,
                });
              } else {
                const lastBlockText = await editor.evaluate((dom) => {
                  const ed = (dom as unknown as { editor?: Editor }).editor;
                  return ed?.state.doc.lastChild?.textContent ?? "";
                });
                const lastBlockPropMarks = await editor.evaluate((dom) => {
                  const ed = (dom as unknown as { editor?: Editor }).editor;
                  let count = 0;
                  ed?.state.doc.lastChild?.descendants((n) => {
                    if (n.attrs.proposal != null) count++;
                    for (const m of n.marks) {
                      if (m.type.name === "proposalInsert" || m.type.name === "proposalDelete") {
                        count++;
                      }
                    }
                  });
                  return count;
                });
                for (const hidden of spec.hiddenTokens) {
                  // On a copying drag, removed words (hidden or struck) must never be copied.
                  // On a move drag, only hidden originals must never be moved into visible text;
                  // shown struck words move along with their waiting change.
                  if ((copyDrag || spec.hasHiddenOriginal) && lastBlockText.includes(hidden)) {
                    violations.push({
                      ...ctx,
                      rule: "R2-hidden-exposed",
                      detail: `Drag dropped hidden token "${hidden}" into destination "${lastBlockText}"`,
                    });
                  }
                }
                if (copyDrag && lastBlockPropMarks > 0) {
                  violations.push({
                    ...ctx,
                    rule: "R2-proposal-marks-copied",
                    detail: `Copy-drag left ${lastBlockPropMarks} proposal marks/attrs in destination`,
                  });
                }
                if (spec.hasHiddenOriginal && after.hiddenDelVisibleCount > 0) {
                  violations.push({
                    ...ctx,
                    rule: "R2-hidden-exposed",
                    detail: `Hidden original became visible after ${action}`,
                  });
                }
                if (spec.checkSentence && copyDrag) {
                  const dstCheck = await editor.evaluate((dom) => {
                    const ed = (dom as unknown as { editor?: Editor }).editor;
                    let text = "";
                    ed?.state.doc.lastChild?.descendants((n) => {
                      if (n.isText && n.text && n.marks.some((m) => m.type.name === "claimCheck")) {
                        text += n.text;
                      }
                    });
                    return text;
                  });
                  if (dstCheck.includes(lang === "zh-CN" ? "底部锚点" : "Bottom anchor")) {
                    violations.push({
                      ...ctx,
                      rule: "R4-check-mark-bleed",
                      detail: `Check mark bled onto destination anchor: "${dstCheck}"`,
                    });
                  }
                }
                await checkScreenMatchesStored(window, mindId, after, violations, ctx);
                await checkUndoRedo(window, editor, before, after, violations, ctx);
                if (!copyDrag) {
                  await checkAcceptAndRefuse(window, editor, spec, violations, ctx);
                }
              }
            } catch (err) {
              violations.push({ ...ctx, rule: "CRASH", detail: String(err) });
            } finally {
              await closeAndDelete(window, mindId);
            }
            recordCell(startV);
          }
        }

        // 5. Clear formatting (selection toolbar button `format-clear`)
        if (spec.supportsClearToolbar) {
          const startV = violations.length;
          const ctx = { lang, content: spec.kind, action: "clear-formatting" };
          const { mindId, editor } = await prepareSpec(window, docRef, spec, `clr-${lang}`);
          try {
            await pointAndClick(window, editor.locator(":scope > p").first());
            await selectTargetBlocks(editor, spec, true);
            await stopUndoCapturing(editor);
            const before = await snapshotEditor(editor);
            const clearBtn = window.getByTestId("format-clear");
            const shown = await clearBtn.waitFor({ state: "visible", timeout: 3000 }).then(
              () => true,
              () => false,
            );
            if (!shown) {
              violations.push({
                ...ctx,
                rule: "R1-toolbar-missing",
                detail: "Selection toolbar format-clear button did not appear",
              });
            } else {
              await pointAndClick(window, clearBtn);
              await window.waitForTimeout(120);
              const after = await snapshotEditor(editor);
              if (spec.hasBold && after.boldCount > 0) {
                violations.push({
                  ...ctx,
                  rule: "R1-bold-not-cleared",
                  detail: `Clear formatting left boldCount=${after.boldCount}`,
                });
              }
              if (spec.checkSentence && after.claimCheckText !== spec.checkSentence) {
                violations.push({
                  ...ctx,
                  rule: "R4-check-mark-lost",
                  detail: `Clear formatting changed claimCheckText from "${spec.checkSentence}" to "${after.claimCheckText}"`,
                });
              }
              if (spec.commentText && after.commentText !== spec.commentText) {
                violations.push({
                  ...ctx,
                  rule: "R1-comment-lost",
                  detail: `Clear formatting changed commentText from "${spec.commentText}" to "${after.commentText}"`,
                });
              }
              if (spec.expectWordRun && after.wordRunCount < before.wordRunCount) {
                violations.push({
                  ...ctx,
                  rule: "R1-word-run-lost",
                  detail: `Clear formatting stripped wordRun (${before.wordRunCount} -> ${after.wordRunCount})`,
                });
              }
              if (spec.hasProposal) {
                if (
                  after.proposalMarkCount !== before.proposalMarkCount ||
                  after.proposalAttrCount !== before.proposalAttrCount
                ) {
                  violations.push({
                    ...ctx,
                    rule: "R2-proposal-lost-on-clear",
                    detail: `Clear formatting altered Proposal marks/attrs (${before.proposalMarkCount}/${before.proposalAttrCount} -> ${after.proposalMarkCount}/${after.proposalAttrCount})`,
                  });
                }
              }
              if (spec.hasHiddenOriginal && after.hiddenDelVisibleCount > 0) {
                violations.push({
                  ...ctx,
                  rule: "R2-hidden-exposed",
                  detail: "Clear formatting exposed hidden original",
                });
              }
              if (spec.expectedCopyNodes) {
                for (const [nodeName, minCount] of Object.entries(spec.expectedCopyNodes)) {
                  const actual = after.nodeCounts[nodeName] ?? 0;
                  if (actual < minCount) {
                    violations.push({
                      ...ctx,
                      rule: "R1-missing-node",
                      detail: `Clear formatting lost node "${nodeName}" (expected >= ${minCount}, got ${actual})`,
                    });
                  }
                }
              }
              await checkScreenMatchesStored(window, mindId, after, violations, ctx);
              if (after.canonicalJson !== before.canonicalJson) {
                await checkUndoRedo(window, editor, before, after, violations, ctx);
              }
              await checkAcceptAndRefuse(window, editor, spec, violations, ctx);
            }
          } catch (err) {
            violations.push({ ...ctx, rule: "CRASH", detail: String(err) });
          } finally {
            await closeAndDelete(window, mindId);
          }
          recordCell(startV);
        }
      }
    }

    // 6. Restart persistence check (Rule 5): edit a multi-block Note, close app, relaunch, verify identical state.
    {
      const startV = violations.length;
      const ctx = { lang: "en" as Lang, content: "multi-block", action: "restart-persistence" };
      await setLanguage(window, "en");
      const docs = await window.evaluate(() =>
        (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.listDocuments(),
      );
      const doc = docs.find((d: Document) => d.name === "Harbour Report");
      if (!doc) throw new Error("Missing Harbour Report for restart check");
      const docRef: DocRef = {
        id: doc.id,
        name: doc.name,
        quote: "Spring tides peak at 2400 mm at new moon along the outer pier.",
      };
      const multi = buildContentSpecs("en").find((s) => s.kind === "multi-block");
      if (!multi) throw new Error("Missing multi-block spec");
      const { mindId, editor } = await prepareSpec(window, docRef, multi, "restart");
      await selectTargetBlocks(editor, multi);
      await window.keyboard.press("ControlOrMeta+c");
      await window.waitForTimeout(80);
      await moveToBottomNewLine(window, editor);
      await window.keyboard.press("ControlOrMeta+v");
      await window.waitForTimeout(250);
      const beforeRestart = await snapshotEditor(editor);

      await app.close();
      launched = await launchApp(dataDir, { home });
      app = launched.app;
      window = launched.window;
      await setWindowSize(app, window, 1280, 860);
      const reopened = await openNote(window, mindId);
      const afterRestart = await snapshotEditor(reopened);
      if (afterRestart.canonicalJson !== beforeRestart.canonicalJson) {
        violations.push({
          ...ctx,
          rule: "R5-restart-mismatch",
          detail: `After restart state differed (before blocks=${beforeRestart.blockCount}, after blocks=${afterRestart.blockCount})`,
        });
      }
      if (afterRestart.hiddenDelVisibleCount > 0) {
        violations.push({
          ...ctx,
          rule: "R2-hidden-exposed-after-restart",
          detail: `Hidden original visible after restart (${afterRestart.hiddenDelVisibleCount})`,
        });
      }
      recordCell(startV);
    }

    const reportPath = testInfo.outputPath(`five-actions-matrix-${process.platform}.json`);
    await writeFile(
      reportPath,
      JSON.stringify({ platform: process.platform, counts, violations }, null, 2),
    );
    await testInfo.attach("five-actions-matrix", {
      path: reportPath,
      contentType: "application/json",
    });

    console.log(
      `\n=== FIVE-ACTIONS MATRIX (${process.platform}) ===\n` +
        `Cells run: ${counts.cellsRun}, Passed: ${counts.passed}, Failed: ${counts.failed}, Total violations: ${violations.length}\n` +
        violations
          .map((v) => `- [${v.lang}] ${v.action} x ${v.content} | ${v.rule}: ${v.detail}`)
          .join("\n"),
    );
    expect(violations, `Matrix found ${violations.length} rule violation(s)`).toEqual([]);
  } finally {
    await launched.app.close().catch(() => {});
  }
});
