import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { Editor } from "@tiptap/core";
import * as Y from "yjs";
import {
  BLOCK_ID_ATTRIBUTE,
  CITATION_NODE,
  CLAIM_CHECK_MARK,
  COMMENT_MARK,
  type CoreBridge,
  type Document,
  FOOTNOTE_NODE,
  GENERATED_MARK,
  MIND_COMMENTS_FIELD,
  MIND_CONTENT_FIELD,
  MIND_PROPOSAL_REQUESTS_FIELD,
  PROPOSAL_ATTRIBUTE,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
  WORD_CHANGE_ID,
} from "../src/core/api";
import { markKeyOf } from "../src/shared/markKeys";
import { targetHash } from "../src/shared/proposals";
import { openFromAllByKey } from "./all";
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
  slideSelect,
  wordsBox,
} from "./app";

const COPY_DRAG_KEY = process.platform === "darwin" ? "Alt" : "Control";

interface LanguageCase {
  language: "en" | "zh-CN";
  docName: string;
  docBody: string;
  rewriteOld: string;
  rewriteNew: string;
  wordsBefore: string;
  wordsOld: string;
  wordsNew: string;
  wordsAfter: string;
  addedBlock: string;
  removedBlock: string;
  wordTrackOld: string;
  wordTrackNew: string;
  clearSentence: string;
  clearBold: string;
  clearComment: string;
  clearSelect: string;
  footnoteBody: string;
}

const CASES: readonly LanguageCase[] = [
  {
    language: "en",
    docName: "Harbour Report",
    docBody: "Spring tides peak at new moon along the outer pier.",
    rewriteOld: "OLD_REWRITE_DRAFT_EN",
    rewriteNew: "Autumn ferry schedule published.",
    wordsBefore: "Harbour ",
    wordsOld: "old_berth",
    wordsNew: "new_berth",
    wordsAfter: " opens Monday.",
    addedBlock: "Added supplementary berth note.",
    removedBlock: "REMOVED_BLOCK_EN",
    wordTrackOld: "WORD_OLD_EN",
    wordTrackNew: "word_final_en",
    clearSentence: "Spring tides peak strongly at full moon.",
    clearBold: "strongly",
    clearComment: "peak",
    clearSelect: "tides peak strongly",
    footnoteBody: "Measured at outer pier.",
  },
  {
    language: "zh-CN",
    docName: "潮汐报告",
    docBody: "大潮出现在新月前后，外港码头潮差最大。",
    rewriteOld: "旧版隐藏草案ZH",
    rewriteNew: "新版秋季渡轮时刻表已发布。",
    wordsBefore: "外港",
    wordsOld: "旧泊位",
    wordsNew: "新泊位",
    wordsAfter: "将于周一启用。",
    addedBlock: "新增补充泊位说明。",
    removedBlock: "已删除整段ZH",
    wordTrackOld: "修订旧词ZH",
    wordTrackNew: "修订新词ZH",
    clearSentence: "大潮在满月前后明显升高。",
    clearBold: "明显",
    clearComment: "满月",
    clearSelect: "满月前后明显",
    footnoteBody: "外港实测数据。",
  },
];

function setRequest(doc: Y.Doc, request: string, wordChange = false): void {
  doc.getMap(MIND_PROPOSAL_REQUESTS_FIELD).set(
    request,
    wordChange
      ? { source: "word-change", author: "Reviewer", date: "2026-12-08T12:00:00.000Z" }
      : {
          source: "edit-with-ai",
          action: "instruction",
          reason: "Clarify wording",
          createdAt: "2026-12-08T12:00:00.000Z",
        },
  );
}

function plainParagraph(text: string): Y.XmlElement {
  const p = new Y.XmlElement("paragraph");
  p.setAttribute(BLOCK_ID_ATTRIBUTE, randomUUID());
  if (text) {
    const t = new Y.XmlText();
    t.insert(0, text);
    p.insert(0, [t]);
  }
  return p;
}

function rewrittenParagraph(
  doc: Y.Doc,
  oldText: string,
  newText: string,
  addedCitation?: { documentId: string; documentName: string; quote: string },
): Y.XmlElement {
  const id = `prop-${randomUUID()}`;
  const request = `req-${randomUUID()}`;
  setRequest(doc, request);
  const ref = { id, request, target: targetHash(oldText) };
  const p = new Y.XmlElement("paragraph");
  p.setAttribute(BLOCK_ID_ATTRIBUTE, randomUUID());
  const t = new Y.XmlText();
  t.insert(0, oldText, { [markKeyOf(PROPOSAL_DELETE_MARK, id)]: ref });
  t.insert(oldText.length, newText, {
    [markKeyOf(PROPOSAL_INSERT_MARK, id)]: ref,
    [GENERATED_MARK]: {},
  });
  const children: (Y.XmlText | Y.XmlElement)[] = [t];
  if (addedCitation) {
    const cite = new Y.XmlElement(CITATION_NODE);
    cite.setAttribute("id", randomUUID());
    cite.setAttribute("documentId", addedCitation.documentId);
    cite.setAttribute("documentName", addedCitation.documentName);
    cite.setAttribute("quote", addedCitation.quote);
    cite.setAttribute("check", "found");
    cite.setAttribute(PROPOSAL_ATTRIBUTE, { id, request, kind: "insert" } as unknown as string);
    children.push(cite);
  }
  p.insert(0, children);
  return p;
}

function wordsChangedParagraph(
  doc: Y.Doc,
  before: string,
  oldWord: string,
  newWord: string,
  after: string,
  wordChange = false,
): Y.XmlElement {
  const id = `${wordChange ? WORD_CHANGE_ID : "prop-"}${randomUUID()}`;
  const request = `req-${randomUUID()}`;
  setRequest(doc, request, wordChange);
  const ref = { id, request, target: targetHash(oldWord) };
  const p = new Y.XmlElement("paragraph");
  p.setAttribute(BLOCK_ID_ATTRIBUTE, randomUUID());
  const t = new Y.XmlText();
  t.insert(0, `${before}${after}`);
  t.insert(before.length, oldWord, { [markKeyOf(PROPOSAL_DELETE_MARK, id)]: ref });
  t.insert(before.length + oldWord.length, newWord, {
    [markKeyOf(PROPOSAL_INSERT_MARK, id)]: ref,
    ...(wordChange ? {} : { [GENERATED_MARK]: {} }),
  });
  p.insert(0, [t]);
  return p;
}

function blockProposalParagraph(doc: Y.Doc, text: string, kind: "insert" | "delete"): Y.XmlElement {
  const id = `prop-${randomUUID()}`;
  const request = `req-${randomUUID()}`;
  setRequest(doc, request);
  const p = new Y.XmlElement("paragraph");
  p.setAttribute(BLOCK_ID_ATTRIBUTE, randomUUID());
  p.setAttribute(PROPOSAL_ATTRIBUTE, {
    id,
    request,
    kind,
    target: targetHash(kind === "delete" ? text : ""),
  } as unknown as string);
  const t = new Y.XmlText();
  t.insert(0, text, kind === "insert" ? { [GENERATED_MARK]: {} } : {});
  p.insert(0, [t]);
  return p;
}

async function seedNote(
  window: Page,
  title: string,
  build: (doc: Y.Doc, blocks: Y.XmlFragment) => void,
): Promise<string> {
  const doc = new Y.Doc();
  build(doc, doc.getXmlFragment(MIND_CONTENT_FIELD));
  const bytes = Array.from(Y.encodeStateAsUpdate(doc));
  doc.destroy();
  return window.evaluate(
    async ({ name, update }) => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const mind = await core.createMind({ title: name });
      await core.applyMindUpdate(mind.id, new Uint8Array(update));
      await core.closeMind(mind.id);
      return mind.id;
    },
    { name: title, update: bytes },
  );
}

async function openAndClean(window: Page, mindId: string) {
  await openFromAllByKey(window, `mind:${mindId}`);
  const editor = frontMind(window).getByTestId("mind-editor");
  await expect(editor).toBeVisible();
  return editor;
}

async function closeAndDelete(window: Page, mindId: string): Promise<void> {
  await window.keyboard.press("ControlOrMeta+w");
  await window.waitForTimeout(80);
  await window.evaluate(async (id) => {
    const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    await core.deleteMind(id);
  }, mindId);
}

async function inspectBlock(editor: ReturnType<Page["getByTestId"]>, index: number) {
  return editor.evaluate((dom, at) => {
    const ed = (dom as unknown as { editor?: Editor }).editor;
    if (!ed) throw new Error("missing editor");
    const node = ed.state.doc.child(at);
    const marks: { text: string; types: string[] }[] = [];
    let citations = 0;
    let proposalAttrs = 0;
    node.descendants((child) => {
      if (child.attrs.proposal != null) proposalAttrs++;
      if (child.type.name === "citation") citations++;
      if (child.isText && child.text) {
        marks.push({ text: child.text, types: child.marks.map((m) => m.type.name) });
      }
    });
    return {
      text: node.textContent,
      marks,
      citations,
      proposalAttrs: proposalAttrs + (node.attrs.proposal != null ? 1 : 0),
    };
  }, index);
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

for (const cfg of CASES) {
  test(`copy, cut, copy-drag and clear formatting keep screen text and non-formatting marks (${cfg.language})`, async () => {
    test.setTimeout(180_000);
    const { app, window } = await launchApp(dataDir, { home });
    try {
      await setWindowSize(app, window, 1500, 900);
      await dismissChatSetup(window);
      await setLanguage(window, cfg.language);

      const sourcePath = join(sources, `${cfg.docName}.txt`);
      await writeFile(sourcePath, cfg.docBody);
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

      // 1. Copy & paste within a Note: rewritten paragraph (hidden original) + single changed words + struck-only selection
      {
        const mindId = await seedNote(window, `SameNote-${cfg.language}`, (yDoc, blocks) => {
          blocks.push([
            rewrittenParagraph(yDoc, cfg.rewriteOld, cfg.rewriteNew, {
              documentId: doc.id,
              documentName: doc.name,
              quote: cfg.docBody,
            }),
            wordsChangedParagraph(
              yDoc,
              cfg.wordsBefore,
              cfg.wordsOld,
              cfg.wordsNew,
              cfg.wordsAfter,
            ),
            plainParagraph(""),
            plainParagraph(""),
            plainParagraph(""),
          ]);
        });
        try {
          const editor = await openAndClean(window, mindId);
          // 1a. Copy rewritten paragraph visible text and paste into paragraph 2
          await slideSelect(window, editor.locator(":scope > p").nth(0), cfg.rewriteNew);
          await window.keyboard.press("ControlOrMeta+c");
          await pointAndClick(window, editor.locator(":scope > p").nth(2));
          await window.keyboard.press("ControlOrMeta+v");
          await expect
            .poll(() => inspectBlock(editor, 2))
            .toMatchObject({
              text: cfg.rewriteNew,
              proposalAttrs: 0,
            });
          const pastedRewrite = await inspectBlock(editor, 2);
          expect(pastedRewrite.text).not.toContain(cfg.rewriteOld);
          expect(pastedRewrite.marks.some((m) => m.types.includes(GENERATED_MARK))).toBe(true);
          expect(
            pastedRewrite.marks.some(
              (m) =>
                m.types.includes(PROPOSAL_INSERT_MARK) || m.types.includes(PROPOSAL_DELETE_MARK),
            ),
          ).toBe(false);

          // 1b. Copy across single changed words and paste into paragraph 3
          await slideSelect(window, editor.locator(":scope > p").nth(1), cfg.wordsBefore.trim(), {
            line: editor.locator(":scope > p").nth(1),
            words: cfg.wordsAfter.trim(),
          });
          await window.keyboard.press("ControlOrMeta+c");
          await pointAndClick(window, editor.locator(":scope > p").nth(3));
          await window.keyboard.press("ControlOrMeta+v");
          const expectedWords = `${cfg.wordsBefore}${cfg.wordsNew}${cfg.wordsAfter}`;
          await expect.poll(async () => (await inspectBlock(editor, 3)).text).toBe(expectedWords);
          const pastedWords = await inspectBlock(editor, 3);
          expect(pastedWords.text).not.toContain(cfg.wordsOld);
          expect(
            pastedWords.marks.some(
              (m) => m.text.includes(cfg.wordsNew) && m.types.includes(GENERATED_MARK),
            ),
          ).toBe(true);
          expect(
            pastedWords.marks.some(
              (m) =>
                m.types.includes(PROPOSAL_INSERT_MARK) || m.types.includes(PROPOSAL_DELETE_MARK),
            ),
          ).toBe(false);

          // 1c. Copy ONLY the shown struck words -> copies those struck words as plain text
          await slideSelect(window, editor.locator(":scope > p").nth(1), cfg.wordsOld);
          await window.keyboard.press("ControlOrMeta+c");
          await pointAndClick(window, editor.locator(":scope > p").nth(4));
          await window.keyboard.press("ControlOrMeta+v");
          await expect.poll(async () => (await inspectBlock(editor, 4)).text).toBe(cfg.wordsOld);
          const pastedStruck = await inspectBlock(editor, 4);
          expect(
            pastedStruck.marks.some(
              (m) =>
                m.types.includes(PROPOSAL_DELETE_MARK) || m.types.includes(PROPOSAL_INSERT_MARK),
            ),
          ).toBe(false);

          // 1d. Paste into a plain text field (Find bar) -> plain text matches rich text
          await window.keyboard.press("ControlOrMeta+a");
          await window.keyboard.press("ControlOrMeta+c");
          await window.keyboard.press("ControlOrMeta+f");
          const findField = window.getByTestId("find-field");
          await expect(findField).toBeVisible();
          await findField.fill("");
          await window.keyboard.press("ControlOrMeta+v");
          const pastedPlain = await findField.inputValue();
          expect(pastedPlain).toContain(cfg.rewriteNew);
          expect(pastedPlain).toContain(cfg.wordsNew);
          expect(pastedPlain).not.toContain(cfg.rewriteOld);
          await window.getByTestId("find-close").click();
        } finally {
          await closeAndDelete(window, mindId);
        }
      }

      // 2. Copy & paste into another Note (rewritten + words-changed + added/removed blocks + Word tracked change + added Citation)
      {
        const srcId = await seedNote(window, `SrcNote-${cfg.language}`, (yDoc, blocks) => {
          blocks.push([
            rewrittenParagraph(yDoc, cfg.rewriteOld, cfg.rewriteNew, {
              documentId: doc.id,
              documentName: doc.name,
              quote: cfg.docBody,
            }),
            wordsChangedParagraph(
              yDoc,
              cfg.wordsBefore,
              cfg.wordsOld,
              cfg.wordsNew,
              cfg.wordsAfter,
            ),
            blockProposalParagraph(yDoc, cfg.addedBlock, "insert"),
            blockProposalParagraph(yDoc, cfg.removedBlock, "delete"),
            wordsChangedParagraph(yDoc, "", cfg.wordTrackOld, cfg.wordTrackNew, ".", true),
          ]);
        });
        const dstId = await seedNote(window, `DstNote-${cfg.language}`, (_yDoc, blocks) => {
          blocks.push([plainParagraph("")]);
        });
        try {
          const srcEditor = await openAndClean(window, srcId);
          await pointAndClick(window, srcEditor.locator(":scope > p").first());
          await window.keyboard.press("ControlOrMeta+a");
          await window.keyboard.press("ControlOrMeta+c");

          const dstEditor = await openAndClean(window, dstId);
          await pointAndClick(window, dstEditor.locator(":scope > p").first());
          await window.keyboard.press("ControlOrMeta+v");

          await expect(dstEditor).toContainText(cfg.rewriteNew);
          await expect(dstEditor).toContainText(cfg.wordsNew);
          await expect(dstEditor).toContainText(cfg.addedBlock);
          await expect(dstEditor).toContainText(cfg.wordTrackNew);
          await expect(dstEditor).not.toContainText(cfg.rewriteOld);
          await expect(dstEditor).not.toContainText(cfg.wordsOld);
          await expect(dstEditor).not.toContainText(cfg.removedBlock);
          await expect(dstEditor).not.toContainText(cfg.wordTrackOld);
          await expect(dstEditor.getByTestId("citation")).toHaveCount(1);

          const dstSummary = await dstEditor.evaluate((dom) => {
            const ed = (dom as unknown as { editor?: Editor }).editor;
            if (!ed) throw new Error("missing editor");
            let proposalMarks = 0;
            let proposalAttrs = 0;
            let aiMarkedText = "";
            let wordTrackedHasAi = false;
            ed.state.doc.descendants((node) => {
              if (node.attrs.proposal != null) proposalAttrs++;
              if (node.isText && node.text) {
                for (const m of node.marks) {
                  if (m.type.name === "proposalInsert" || m.type.name === "proposalDelete") {
                    proposalMarks++;
                  }
                  if (m.type.name === "generated") {
                    aiMarkedText += node.text;
                    if (node.text.includes("word_final_en") || node.text.includes("修订新词ZH")) {
                      wordTrackedHasAi = true;
                    }
                  }
                }
              }
            });
            return { proposalMarks, proposalAttrs, aiMarkedText, wordTrackedHasAi };
          });
          expect(dstSummary.proposalMarks).toBe(0);
          expect(dstSummary.proposalAttrs).toBe(0);
          expect(dstSummary.aiMarkedText).toContain(cfg.rewriteNew);
          expect(dstSummary.aiMarkedText).toContain(cfg.addedBlock);
          expect(dstSummary.wordTrackedHasAi).toBe(false);
        } finally {
          await closeAndDelete(window, dstId);
          await closeAndDelete(window, srcId);
        }
      }

      // 3. Cut & paste (rewritten paragraph and single changed words)
      {
        const srcId = await seedNote(window, `CutSrc-${cfg.language}`, (yDoc, blocks) => {
          blocks.push([
            rewrittenParagraph(yDoc, cfg.rewriteOld, cfg.rewriteNew),
            wordsChangedParagraph(
              yDoc,
              cfg.wordsBefore,
              cfg.wordsOld,
              cfg.wordsNew,
              cfg.wordsAfter,
            ),
          ]);
        });
        const dstId = await seedNote(window, `CutDst-${cfg.language}`, (_yDoc, blocks) => {
          blocks.push([plainParagraph("")]);
        });
        try {
          const srcEditor = await openAndClean(window, srcId);
          await pointAndClick(window, srcEditor.locator(":scope > p").first());
          await window.keyboard.press("ControlOrMeta+a");
          await window.keyboard.press("ControlOrMeta+x");

          const dstEditor = await openAndClean(window, dstId);
          await pointAndClick(window, dstEditor.locator(":scope > p").first());
          await window.keyboard.press("ControlOrMeta+v");
          await expect(dstEditor).toContainText(cfg.rewriteNew);
          await expect(dstEditor).toContainText(cfg.wordsNew);
          await expect(dstEditor).not.toContainText(cfg.rewriteOld);
          await expect(dstEditor).not.toContainText(cfg.wordsOld);
        } finally {
          await closeAndDelete(window, dstId);
          await closeAndDelete(window, srcId);
        }
      }

      // 4. Copying drag (BlockHandle copy-drag with copy key pressed before AND during drag,
      //    copy key released mid-drag becomes a plain move keeping the waiting change, plus text selection copy-drag)
      {
        const mindId = await seedNote(window, `CopyDrag-${cfg.language}`, (yDoc, blocks) => {
          blocks.push([
            plainParagraph("Top anchor."),
            rewrittenParagraph(yDoc, cfg.rewriteOld, cfg.rewriteNew),
            wordsChangedParagraph(
              yDoc,
              cfg.wordsBefore,
              cfg.wordsOld,
              cfg.wordsNew,
              cfg.wordsAfter,
            ),
            plainParagraph("Bottom anchor."),
          ]);
        });
        try {
          const editor = await openAndClean(window, mindId);
          const dragBlockHandle = async (
            source: ReturnType<Page["locator"]>,
            target: ReturnType<Page["locator"]>,
            mode: "before" | "during" | "release-during",
          ) => {
            const sourceBox = await source.boundingBox();
            const targetBox = await target.boundingBox();
            if (!sourceBox || !targetBox) throw new Error("missing drag boxes");
            await window.mouse.move(sourceBox.x + 12, sourceBox.y + sourceBox.height / 2, {
              steps: 6,
            });
            const handle = window.getByTestId("block-menu");
            await expect(handle).toBeVisible();
            await expect
              .poll(async () => {
                const box = await handle.boundingBox();
                return box ? Math.abs(box.y - sourceBox.y) : 999;
              })
              .toBeLessThan(24);
            const grip = await handle.boundingBox();
            if (!grip) throw new Error("missing handle box");
            const gx = grip.x + grip.width / 2;
            const gy = grip.y + grip.height / 2;
            const midY = (gy + targetBox.y + 4) / 2;
            await window.mouse.move(gx, gy, { steps: 8 });
            if (mode === "before" || mode === "release-during") {
              await window.keyboard.down(COPY_DRAG_KEY);
            }
            await window.mouse.down();
            await window.mouse.move(gx, midY, { steps: 6 });
            if (mode === "during") await window.keyboard.down(COPY_DRAG_KEY);
            if (mode === "release-during") await window.keyboard.up(COPY_DRAG_KEY);
            await window.mouse.move(gx, targetBox.y + 4, { steps: 6 });
            await window.mouse.up();
            if (mode === "before" || mode === "during") {
              await window.keyboard.up(COPY_DRAG_KEY);
            }
          };

          // 4a. Copy key pressed BEFORE dragstart on Block handle -> drops NEW (AI-marked, no OLD, no proposal marks), source stays waiting.
          await expect(editor.locator(":scope > p")).toHaveCount(4);
          await dragBlockHandle(
            editor.locator(":scope > p").nth(1),
            editor.locator(":scope > p").first(),
            "before",
          );
          await expect(editor.locator(":scope > p")).toHaveCount(5);
          await expect.poll(async () => (await inspectBlock(editor, 0)).text).toBe(cfg.rewriteNew);
          const draggedBefore = await inspectBlock(editor, 0);
          expect(draggedBefore.text).not.toContain(cfg.rewriteOld);
          expect(draggedBefore.marks.some((m) => m.types.includes(GENERATED_MARK))).toBe(true);
          expect(
            draggedBefore.marks.some(
              (m) =>
                m.types.includes(PROPOSAL_INSERT_MARK) || m.types.includes(PROPOSAL_DELETE_MARK),
            ),
          ).toBe(false);
          await expect(editor.locator("p.change-rewritten")).toHaveCount(1);
          await expect(editor.locator("p.change-rewritten del.proposal-delete")).toBeHidden();

          // 4b. Copy key pressed DURING the drag on Block handle -> also drops NEW (AI-marked, no OLD, no proposal marks), source stays waiting.
          await dragBlockHandle(
            editor.locator("p.change-rewritten").first(),
            editor.locator(":scope > p").first(),
            "during",
          );
          await expect(editor.locator(":scope > p")).toHaveCount(6);
          await expect.poll(async () => (await inspectBlock(editor, 0)).text).toBe(cfg.rewriteNew);
          const draggedDuring = await inspectBlock(editor, 0);
          expect(draggedDuring.text).not.toContain(cfg.rewriteOld);
          expect(draggedDuring.marks.some((m) => m.types.includes(GENERATED_MARK))).toBe(true);
          expect(
            draggedDuring.marks.some(
              (m) =>
                m.types.includes(PROPOSAL_INSERT_MARK) || m.types.includes(PROPOSAL_DELETE_MARK),
            ),
          ).toBe(false);
          await expect(editor.locator("p.change-rewritten")).toHaveCount(1);
          await expect(editor.locator("p.change-rewritten del.proposal-delete")).toBeHidden();

          // 4c. Copy key pressed BEFORE dragstart and RELEASED DURING drag -> plain move keeps the waiting change and hidden original intact.
          await editor.evaluate((dom) => {
            const log: { ctrlKey: boolean; altKey: boolean }[] = [];
            (dom as unknown as { __dropLog?: typeof log }).__dropLog = log;
            dom.addEventListener(
              "drop",
              (ev) => {
                const de = ev as DragEvent;
                log.push({ ctrlKey: de.ctrlKey, altKey: de.altKey });
              },
              { capture: true, once: true },
            );
          });
          await dragBlockHandle(
            editor.locator("p.change-rewritten").first(),
            editor.locator(":scope > p").first(),
            "release-during",
          );
          const afterRelease = await editor.evaluate((dom) => ({
            dropLog: (dom as unknown as { __dropLog?: unknown[] }).__dropLog ?? [],
            paragraphs: Array.from(dom.querySelectorAll(":scope > p")).map((p) => ({
              cls: p.className,
              text: p.textContent,
            })),
          }));
          expect(afterRelease.paragraphs, JSON.stringify(afterRelease)).toHaveLength(6);
          await expect(
            editor.locator(":scope > p").first(),
            JSON.stringify(afterRelease),
          ).toHaveClass(/change-rewritten/);
          await expect(editor.locator("p.change-rewritten")).toHaveCount(1);
          await expect(editor.locator("p.change-rewritten del.proposal-delete")).toBeHidden();

          // 4d. Text selection copying drag from single changed words paragraph into bottom anchor.
          const wordsP = editor.locator(":scope > p").nth(4);
          const bottomP = editor.locator(":scope > p").nth(5);
          await slideSelect(window, wordsP, cfg.wordsBefore.trim(), {
            line: wordsP,
            words: cfg.wordsNew,
          });
          const fromBox = await wordsBox(wordsP, cfg.wordsNew);
          const toBox = await wordsBox(bottomP, "anchor.");
          await window.keyboard.down(COPY_DRAG_KEY);
          await window.mouse.move((fromBox.left + fromBox.right) / 2, fromBox.y);
          await window.mouse.down();
          await window.mouse.move(toBox.end.x, toBox.end.y, { steps: 12 });
          await window.mouse.up();
          await window.keyboard.up(COPY_DRAG_KEY);

          await expect
            .poll(async () => (await inspectBlock(editor, 5)).text)
            .toContain(cfg.wordsNew);
          const bottomInfo = await inspectBlock(editor, 5);
          expect(bottomInfo.text).not.toContain(cfg.wordsOld);
          expect(
            bottomInfo.marks.some(
              (m) =>
                m.types.includes(PROPOSAL_INSERT_MARK) || m.types.includes(PROPOSAL_DELETE_MARK),
            ),
          ).toBe(false);
        } finally {
          await closeAndDelete(window, mindId);
        }
      }

      // 5. Clear formatting preserves Check mark, Comment, Citation, Footnote while stripping Bold/Link/Highlight
      {
        const mindId = await seedNote(window, `ClearFmt-${cfg.language}`, (yDoc, blocks) => {
          const commentId = randomUUID();
          yDoc.getMap(MIND_COMMENTS_FIELD).set(commentId, {
            id: commentId,
            author: "Reviewer",
            createdAt: "2026-12-08T12:00:00.000Z",
            text: "Verify source",
            resolvedAt: null,
            replies: [],
          });
          const check = {
            id: randomUUID(),
            request: "check-1",
            action: "check-against-documents",
            state: "supported",
            text: cfg.clearSentence,
            scope: { folderId: null, widened: false },
            versions: [],
            excluded: [],
            checkedAt: "2026-12-08T12:00:00.000Z",
          };
          const p = new Y.XmlElement("paragraph");
          p.setAttribute(BLOCK_ID_ATTRIBUTE, randomUUID());
          const t = new Y.XmlText();
          t.insert(0, cfg.clearSentence, { [CLAIM_CHECK_MARK]: check });
          const boldAt = cfg.clearSentence.indexOf(cfg.clearBold);
          t.format(boldAt, cfg.clearBold.length, { bold: {}, highlight: {} });
          const commentAt = cfg.clearSentence.indexOf(cfg.clearComment);
          t.format(commentAt, cfg.clearComment.length, {
            [markKeyOf(COMMENT_MARK, commentId)]: { id: commentId },
          });
          const cite = new Y.XmlElement(CITATION_NODE);
          cite.setAttribute("id", randomUUID());
          cite.setAttribute("documentId", doc.id);
          cite.setAttribute("documentName", doc.name);
          cite.setAttribute("quote", cfg.docBody);
          cite.setAttribute("check", "found");
          const fn = new Y.XmlElement(FOOTNOTE_NODE);
          fn.setAttribute(BLOCK_ID_ATTRIBUTE, randomUUID());
          const ft = new Y.XmlText();
          ft.insert(0, cfg.footnoteBody);
          fn.insert(0, [ft]);
          p.insert(0, [t, cite, fn]);
          blocks.push([p]);
        });
        try {
          const editor = await openAndClean(window, mindId);
          await slideSelect(window, editor.locator(":scope > p").first(), cfg.clearSelect);
          const clearBtn = window.getByTestId("format-clear");
          await expect(clearBtn).toBeVisible();
          await pointAndClick(window, clearBtn);

          const afterClear = await editor.evaluate((dom) => {
            const ed = (dom as unknown as { editor?: Editor }).editor;
            if (!ed) throw new Error("missing editor");
            let checkedText = "";
            let commentText = "";
            let boldCount = 0;
            let highlightCount = 0;
            let citations = 0;
            let footnotes = 0;
            ed.state.doc.descendants((node) => {
              if (node.type.name === "citation") citations++;
              if (node.type.name === "footnote") footnotes++;
              if (node.isText && node.text) {
                for (const m of node.marks) {
                  if (m.type.name === "claimCheck") checkedText += node.text;
                  if (m.type.name === "comment") commentText += node.text;
                  if (m.type.name === "bold") boldCount++;
                  if (m.type.name === "highlight") highlightCount++;
                }
              }
            });
            return { checkedText, commentText, boldCount, highlightCount, citations, footnotes };
          });
          expect(afterClear.boldCount).toBe(0);
          expect(afterClear.highlightCount).toBe(0);
          expect(afterClear.checkedText).toBe(cfg.clearSentence);
          expect(afterClear.commentText).toBe(cfg.clearComment);
          expect(afterClear.citations).toBe(1);
          expect(afterClear.footnotes).toBe(1);

          // One Undo restores Bold & Highlight.
          await window.keyboard.press("ControlOrMeta+z");
          await expect
            .poll(async () =>
              (await inspectBlock(editor, 0)).marks.some((m) => m.types.includes("bold")),
            )
            .toBe(true);
        } finally {
          await closeAndDelete(window, mindId);
        }
      }
    } finally {
      await app.close();
    }
  });
}
