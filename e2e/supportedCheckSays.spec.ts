import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import type { Editor } from "@tiptap/core";
import type { CoreBridge } from "../src/core/api";
import { translate } from "../src/shared/i18n";
import { parseCsv } from "../tests/helpers/csv";
import { buildPdf } from "../tests/helpers/pdf";
import {
  addDocuments,
  createDataFolder,
  dismissChatSetup,
  interceptOpenPath,
  launchApp,
  markShownFor,
  motionSettled,
  nameMind,
  newMind,
  openExportMore,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  useOutputLocation,
} from "./app";
import { assertNoBuiltInChatModel } from "./ownAiStandIn";

/*
 * A supported mark with a confirmed `replaced` quote from an older dated Document (#4376) shows
 * its explanation above the supporting quote and each replaced quote in a muted "Replaced" /
 * "已被替代" row below, opening its Passage on click, and prints both in the exported check
 * record. A supported mark without confirmed `replaced` shows no explanation even when one is
 * stored. Set INCARNAMIND_SCREENSHOTS to a folder to capture whole-window stills in English and
 * Simplified Chinese, light and dark.
 */

const SCREENSHOTS = process.env.INCARNAMIND_SCREENSHOTS;
const CHECKED_AT = "2026-11-14T09:30:00.000Z";

const AMENDMENT_PDF = buildPdf([
  {
    lines: [
      "June 2026 Amendment",
      "Berth 4 upgrade budget is revised to £2.8 million, superseding the 2025 estimate.",
      "Harbour pilotage runs 24 hours a day year-round.",
      "Group gross margin was 38.6% in the third quarter.",
    ],
  },
]);

const ESTIMATE_PDF = buildPdf([
  {
    lines: ["2025 Budget Estimate", "The 2025 estimate put Berth 4 upgrade costs at £2.4 million."],
  },
]);

const COPY = {
  en: {
    noteTitle: "Harbour budget",
    docName: "June 2026 Amendment",
    oldDocName: "2025 Estimate",
    replacedSentence: "The Berth 4 upgrade budget is £2.8 million.",
    replacedQuote:
      "Berth 4 upgrade budget is revised to £2.8 million, superseding the 2025 estimate.",
    oldQuote: "The 2025 estimate put Berth 4 upgrade costs at £2.4 million.",
    replacedSays: "The June 2026 amendment replaces the 2025 estimate of £2.4 million.",
    plainSentence: "Harbour pilotage operates around the clock.",
    plainQuote: "Harbour pilotage runs 24 hours a day year-round.",
    plainRestatingSays: "The amendment confirms harbour pilotage operates 24 hours a day.",
    contradictedSentence: "Group gross margin was 36.8% in the third quarter.",
    contradictedQuote: "Group gross margin was 38.6% in the third quarter.",
    contradictedSays: "The amendment states gross margin was 38.6%, not 36.8%.",
    exportEntry: "Export check record",
    csvFile: "Check record – Harbour budget.csv",
    colKind: "Kind",
    kindSentence: "Sentence",
    kindPassage: "Passage",
    colSentence: "Sentence",
    colResult: "Result",
    colDocument: "Document",
    colSays: "What it says",
    supported: translate("en", "claim.state.supported"),
    replacedLabel: translate("en", "claim.group.replaced"),
    contradicted: translate("en", "claim.state.contradicted"),
    contradictedCsv: translate("en", "claim.why.contradicted"),
    vaultName: "Secret",
    keptInside: translate("en", "citation.reason.kept-inside", { folder: "Secret" }),
    documentRemoved: translate("en", "citation.reason.document-removed"),
  },
  "zh-CN": {
    noteTitle: "港区预算",
    docName: "2026 年 6 月修订案",
    oldDocName: "2025 年预算",
    replacedSentence: "4 号泊位升级预算为 280 万英镑。",
    replacedQuote: "4 号泊位升级预算调整为 280 万英镑，取代 2025 年预算。",
    oldQuote: "2025 年预算将 4 号泊位升级费用估算为 240 万英镑。",
    replacedSays: "2026 年 6 月修订案替代了 2025 年 240 万英镑的预算。",
    plainSentence: "港区引航全年全天候运行。",
    plainQuote: "港区引航全年 24 小时运行。",
    plainRestatingSays: "文档确认港区引航全年 24 小时运行。",
    contradictedSentence: "第三季度集团毛利率为 36.8%。",
    contradictedQuote: "第三季度集团毛利率为 38.6%。",
    contradictedSays: "修订案写的是毛利率 38.6%，不是 36.8%。",
    exportEntry: "导出核对记录",
    csvFile: "核对记录 – 港区预算.csv",
    colKind: "类型",
    kindSentence: "句子",
    kindPassage: "段落",
    colSentence: "句子",
    colResult: "核对结果",
    colDocument: "文档",
    colSays: "文档所述",
    supported: translate("zh-CN", "claim.state.supported"),
    replacedLabel: translate("zh-CN", "claim.group.replaced"),
    contradicted: translate("zh-CN", "claim.state.contradicted"),
    contradictedCsv: translate("zh-CN", "claim.why.contradicted"),
    vaultName: "机密文件夹",
    keptInside: translate("zh-CN", "citation.reason.kept-inside", { folder: "机密文件夹" }),
    documentRemoved: translate("zh-CN", "citation.reason.document-removed"),
  },
} as const;

let dataDir: string;
let sources: string;
let out: string;

test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await createDataFolder();
  out = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(sources);
  await removeDataFolder(out);
});

async function setTheme(window: Page, appearance: "light" | "dark") {
  await window.evaluate(async (mode) => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    await bridge.updateSettings({ device: { appearance: mode } });
  }, appearance);
  await expect(window.locator("html")).toHaveAttribute("data-theme", appearance);
}

async function screenshot(window: Page, name: string) {
  if (!SCREENSHOTS) return;
  await motionSettled(window);
  await window.screenshot({ path: join(SCREENSHOTS, `${name}.png`) });
}

async function cardMetrics(card: Locator) {
  const says = card.getByTestId("claim-says");
  const quote = card.getByTestId("claim-quote");
  const [saysBox, quoteBox, style] = await Promise.all([
    says.boundingBox(),
    quote.boundingBox(),
    says.evaluate((el) => {
      const s = getComputedStyle(el);
      return { fontSize: s.fontSize, lineHeight: s.lineHeight, color: s.color };
    }),
  ]);
  return { saysBox, quoteBox, style };
}

for (const language of ["en", "zh-CN"] as const) {
  test(`supported mark with replaced quote shows explanation and Replaced row on card and record, while supported without replaced shows no line (${language})`, async () => {
    const copy = COPY[language];
    const amendPath = join(sources, `${copy.docName}.pdf`);
    const oldPath = join(sources, `${copy.oldDocName}.pdf`);
    await writeFile(amendPath, AMENDMENT_PDF);
    await writeFile(oldPath, ESTIMATE_PDF);
    const { app, window } = await launchApp(dataDir);
    await useOutputLocation(window, out);
    try {
      await dismissChatSetup(window);
      await assertNoBuiltInChatModel(window);
      await setLanguage(window, language);
      await setWindowSize(app, window, 1280, 860);
      await addDocuments(window, [amendPath, oldPath]);
      const docs = await window.evaluate(() =>
        (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.listDocuments(),
      );
      const doc = docs.find((d) => d.name.includes(copy.docName));
      const oldDoc = docs.find((d) => d.name.includes(copy.oldDocName));
      if (!doc || !oldDoc) throw new Error("Documents were not added.");

      await newMind(window);
      await nameMind(window, copy.noteTitle);

      const citeFor = (target: typeof doc, id: string, documentName: string, quote: string) => ({
        id,
        passageId: `passage-${id}`,
        documentId: target.id,
        documentName,
        contentHash: target.contentHash,
        pageFrom: 1,
        pageTo: 1,
        location: null,
        quote,
        check: "found",
        checkReason: null,
      });

      const makeMark = (
        id: string,
        state: "supported" | "contradicted",
        text: string,
        quote: string,
        says: string | null,
        replaced?: ReturnType<typeof citeFor>[],
      ) => ({
        type: "claimCheck",
        attrs: {
          id,
          request: "check-4376",
          action: "check-against-documents",
          state,
          text,
          evidence: citeFor(doc, id, copy.docName, quote),
          ...(replaced ? { replaced } : {}),
          says,
          unsupported: null,
          calculation: null,
          reason: null,
          detail: null,
          providerId: null,
          modelId: "claude-sonnet-5-5",
          agent: "Claude Code",
          citedCaseUnchecked: false,
          citedCaseFound: false,
          scope: { folderId: null, widened: false },
          versions: [{ documentId: doc.id, contentHash: doc.contentHash }],
          excluded: [],
          checkedAt: CHECKED_AT,
        },
      });

      await window.getByTestId("mind-editor").evaluate(
        (dom, content) => {
          (dom as unknown as { editor: Editor }).editor.commands.setContent(content);
        },
        {
          type: "doc",
          content: [
            {
              type: "paragraph",
              content: [
                {
                  type: "text",
                  text: copy.replacedSentence,
                  marks: [
                    makeMark(
                      "sup-with-replaced",
                      "supported",
                      copy.replacedSentence,
                      copy.replacedQuote,
                      copy.replacedSays,
                      [citeFor(oldDoc, "old-2025", copy.oldDocName, copy.oldQuote)],
                    ),
                  ],
                },
              ],
            },
            {
              type: "paragraph",
              content: [
                {
                  type: "text",
                  text: copy.plainSentence,
                  marks: [
                    makeMark(
                      "sup-plain",
                      "supported",
                      copy.plainSentence,
                      copy.plainQuote,
                      copy.plainRestatingSays,
                    ),
                  ],
                },
              ],
            },
            {
              type: "paragraph",
              content: [
                {
                  type: "text",
                  text: copy.contradictedSentence,
                  marks: [
                    makeMark(
                      "contra",
                      "contradicted",
                      copy.contradictedSentence,
                      copy.contradictedQuote,
                      copy.contradictedSays,
                    ),
                  ],
                },
              ],
            },
          ],
        },
      );

      const marks = window.getByTestId("claim-mark");
      await expect(marks).toHaveCount(3);
      const replacedMark = marks.nth(0);
      const plainMark = marks.nth(1);
      const contradictedMark = marks.nth(2);

      const card = window.getByTestId("claim-card");

      for (const theme of ["light", "dark"] as const) {
        await setTheme(window, theme);

        // 1. Supported mark with confirmed replaced quote
        await markShownFor(window, replacedMark);
        await pointAndClick(window, replacedMark);
        await expect(card).toBeVisible();
        await expect(card.getByTestId("claim-badge")).toHaveText(copy.supported);
        await expect(card.getByTestId("claim-says")).toHaveText(copy.replacedSays);
        await expect(card.getByTestId("claim-replaced-label")).toHaveText(copy.replacedLabel);
        await expect(card.getByTestId("claim-replaced-quote")).toContainText(copy.oldQuote);
        await expect(card.getByTestId("claim-replaced-source")).toContainText(copy.oldDocName);
        const supportedMetrics = await cardMetrics(card);
        const replacedBox = await card.getByTestId("claim-replaced-group").boundingBox();
        expect(supportedMetrics.saysBox).not.toBeNull();
        expect(supportedMetrics.quoteBox).not.toBeNull();
        expect(replacedBox).not.toBeNull();
        if (supportedMetrics.saysBox && supportedMetrics.quoteBox && replacedBox) {
          expect(supportedMetrics.saysBox.y).toBeLessThan(supportedMetrics.quoteBox.y);
          expect(supportedMetrics.quoteBox.y).toBeLessThan(replacedBox.y);
        }
        await screenshot(window, `supported-with-replaced-${language}-${theme}`);
        await window.keyboard.press("Escape");
        await expect(card).toBeHidden();

        // 2. Plain supported mark (stored restating says, no replaced -> no line)
        await markShownFor(window, plainMark);
        await pointAndClick(window, plainMark);
        await expect(card).toBeVisible();
        await expect(card.getByTestId("claim-badge")).toHaveText(copy.supported);
        await expect(card.getByTestId("claim-says")).toHaveCount(0);
        await expect(card.getByTestId("claim-replaced-group")).toHaveCount(0);
        await expect(card.getByTestId("claim-quote")).toContainText(copy.plainQuote);
        await screenshot(window, `supported-plain-${language}-${theme}`);
        await window.keyboard.press("Escape");
        await expect(card).toBeHidden();

        // 3. Contradicted mark (nearest control of the same kind)
        await markShownFor(window, contradictedMark);
        await pointAndClick(window, contradictedMark);
        await expect(card).toBeVisible();
        await expect(card.getByTestId("claim-badge")).toHaveText(copy.contradicted);
        await expect(card.getByTestId("claim-says")).toHaveText(copy.contradictedSays);
        const contradictedMetrics = await cardMetrics(card);
        expect(supportedMetrics.style).toEqual(contradictedMetrics.style);
        await screenshot(window, `contradicted-${language}-${theme}`);
        await window.keyboard.press("Escape");
        await expect(card).toBeHidden();
      }

      // 4. Clicking the replaced quote opens its Passage in the document viewer
      await setTheme(window, "light");
      await markShownFor(window, replacedMark);
      await pointAndClick(window, replacedMark);
      await expect(card).toBeVisible();
      await pointAndClick(window, card.getByTestId("claim-replaced-open-quote"));
      await expect(window.getByTestId("viewer-title")).toHaveText(copy.oldDocName);

      // 5. Exported check record carries What it says and the Replaced Passage row only for the
      // supported mark with confirmed replaced evidence.
      await interceptOpenPath(app);
      await openExportMore(window);
      await pointAndClick(window, window.getByRole("menuitem", { name: copy.exportEntry }));
      const csvPath = join(out, copy.csvFile);
      await expect
        .poll(async () => {
          try {
            return await readFile(csvPath, "utf8");
          } catch {
            return "";
          }
        })
        .toContain(copy.replacedSays);

      const csv = await readFile(csvPath, "utf8");
      const lines = parseCsv(csv);
      const headerAt = lines.findIndex((row) => row[0] === copy.colKind);
      expect(headerAt).toBeGreaterThan(-1);
      const header = lines[headerAt] ?? [];
      const allRows = lines
        .slice(headerAt + 1)
        .map((row) => Object.fromEntries(header.map((col, i) => [col, row[i] ?? ""])));
      const sentenceRows = allRows.filter((row) => row[copy.colKind] === copy.kindSentence);

      const rowFor = (sentence: string) =>
        sentenceRows.find((r) => r[copy.colSentence] === sentence);
      expect(rowFor(copy.replacedSentence)?.[copy.colResult]).toBe(copy.supported);
      expect(rowFor(copy.replacedSentence)?.[copy.colSays]).toBe(copy.replacedSays);
      const replacedPassage = allRows.find(
        (r) =>
          r[copy.colKind] === copy.kindPassage &&
          r[copy.colSentence] === copy.replacedSentence &&
          r[copy.colResult] === copy.replacedLabel,
      );
      expect(replacedPassage?.[copy.colDocument]).toContain(copy.oldDocName);

      expect(rowFor(copy.plainSentence)?.[copy.colResult]).toBe(copy.supported);
      expect(rowFor(copy.plainSentence)?.[copy.colSays]).toBe("");
      expect(rowFor(copy.contradictedSentence)?.[copy.colResult]).toBe(copy.contradictedCsv);
      expect(rowFor(copy.contradictedSentence)?.[copy.colSays]).toBe(copy.contradictedSays);
    } finally {
      await app.close();
    }
  });

  test(`walled and deleted Document cards match Contradicted and ADR-0012 (${language})`, async () => {
    const copy = COPY[language];
    const amendPath = join(sources, `${copy.docName}.pdf`);
    const oldPath = join(sources, `${copy.oldDocName}.pdf`);
    await writeFile(amendPath, AMENDMENT_PDF);
    await writeFile(oldPath, ESTIMATE_PDF);
    const { app, window } = await launchApp(dataDir);
    await useOutputLocation(window, out);
    try {
      await dismissChatSetup(window);
      await assertNoBuiltInChatModel(window);
      await setLanguage(window, language);
      await addDocuments(window, [amendPath, oldPath]);
      const docs = await window.evaluate(() =>
        (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.listDocuments(),
      );
      const doc = docs.find((d) => d.name.includes(copy.docName));
      const oldDoc = docs.find((d) => d.name.includes(copy.oldDocName));
      if (!doc || !oldDoc) throw new Error("Documents were not added.");

      const vault = await window.evaluate(async (name) => {
        const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        return bridge.createLibraryGroup({ name, description: "", keepInside: true });
      }, copy.vaultName);

      await newMind(window);
      await nameMind(window, copy.noteTitle);

      const citeFor = (target: typeof doc, id: string, documentName: string, quote: string) => ({
        id,
        passageId: `passage-${id}`,
        documentId: target.id,
        documentName,
        contentHash: target.contentHash,
        pageFrom: 1,
        pageTo: 1,
        location: null,
        quote,
        check: "found",
        checkReason: null,
      });

      const makeMark = (
        id: string,
        state: "supported" | "contradicted",
        text: string,
        quote: string,
        says: string | null,
        replaced?: ReturnType<typeof citeFor>[],
      ) => ({
        type: "claimCheck",
        attrs: {
          id,
          request: "check-4376-wall",
          action: "check-against-documents",
          state,
          text,
          evidence: citeFor(doc, id, copy.docName, quote),
          ...(replaced ? { replaced } : {}),
          says,
          unsupported: null,
          calculation: null,
          reason: null,
          detail: null,
          providerId: null,
          modelId: "claude-sonnet-5-5",
          agent: "Claude Code",
          citedCaseUnchecked: false,
          citedCaseFound: false,
          scope: { folderId: null, widened: false },
          versions: [{ documentId: doc.id, contentHash: doc.contentHash }],
          excluded: [],
          checkedAt: CHECKED_AT,
        },
      });

      await window.getByTestId("mind-editor").evaluate(
        (dom, content) => {
          (dom as unknown as { editor: Editor }).editor.commands.setContent(content);
        },
        {
          type: "doc",
          content: [
            {
              type: "paragraph",
              content: [
                {
                  type: "text",
                  text: copy.replacedSentence,
                  marks: [
                    makeMark(
                      "sup-with-replaced",
                      "supported",
                      copy.replacedSentence,
                      copy.replacedQuote,
                      copy.replacedSays,
                      [citeFor(oldDoc, "old-2025", copy.oldDocName, copy.oldQuote)],
                    ),
                  ],
                },
              ],
            },
            {
              type: "paragraph",
              content: [
                {
                  type: "text",
                  text: copy.contradictedSentence,
                  marks: [
                    makeMark(
                      "contra",
                      "contradicted",
                      copy.contradictedSentence,
                      copy.contradictedQuote,
                      copy.contradictedSays,
                    ),
                  ],
                },
              ],
            },
          ],
        },
      );

      const marks = window.getByTestId("claim-mark");
      await expect(marks).toHaveCount(2);
      const replacedMark = marks.nth(0);
      const contradictedMark = marks.nth(1);
      const card = window.getByTestId("claim-card");

      const viewports: readonly { width: number; height: number }[] = SCREENSHOTS
        ? [
            { width: 1440, height: 900 },
            { width: 900, height: 720 },
          ]
        : [{ width: 1280, height: 860 }];
      const themes: readonly ("light" | "dark")[] = SCREENSHOTS ? ["light", "dark"] : ["light"];

      // Item 4: Replaced Document kept inside walled Folder, supporting Document open.
      await window.evaluate(
        async ({ docId, groupId }) => {
          const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
          await bridge.assignDocumentGroup(docId, groupId);
        },
        { docId: oldDoc.id, groupId: vault.id },
      );
      for (const vp of viewports) {
        await setWindowSize(app, window, vp.width, vp.height);
        for (const theme of themes) {
          await setTheme(window, theme);
          await markShownFor(window, replacedMark);
          await pointAndClick(window, replacedMark);
          await expect(card).toBeVisible();
          await expect(card.getByTestId("claim-says")).toHaveText(copy.replacedSays);
          await expect(card.getByTestId("claim-replaced-quote")).toContainText(copy.oldQuote);
          await expect(card.getByTestId("claim-kept-inside")).toHaveText(copy.keptInside);
          await expect(card.getByTestId("claim-replaced-open-quote")).toBeVisible();
          await screenshot(window, `replaced-walled-${language}-${theme}-${vp.width}`);
          await window.keyboard.press("Escape");
          await expect(card).toBeHidden();
        }
      }
      // Still openable on click.
      await setTheme(window, "light");
      await markShownFor(window, replacedMark);
      await pointAndClick(window, replacedMark);
      await pointAndClick(window, card.getByTestId("claim-replaced-open-quote"));
      await expect(window.getByTestId("viewer-title")).toHaveText(copy.oldDocName);

      // Item 6: Supporting Document kept inside walled Folder, replaced Document open (Supported + Contradicted).
      await window.evaluate(
        async ({ supId, oldId, groupId }) => {
          const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
          await bridge.assignDocumentGroup(oldId, null);
          await bridge.assignDocumentGroup(supId, groupId);
        },
        { supId: doc.id, oldId: oldDoc.id, groupId: vault.id },
      );
      for (const vp of viewports) {
        await setWindowSize(app, window, vp.width, vp.height);
        for (const theme of themes) {
          await setTheme(window, theme);
          await markShownFor(window, replacedMark);
          await pointAndClick(window, replacedMark);
          await expect(card).toBeVisible();
          await expect(card.getByTestId("claim-says")).toHaveText(copy.replacedSays);
          await expect(card.getByTestId("claim-quote")).toContainText(copy.replacedQuote);
          await expect(card.getByTestId("claim-kept-inside")).toHaveText(copy.keptInside);
          await expect(card.getByTestId("claim-open-quote")).toBeVisible();
          await screenshot(window, `supporting-walled-${language}-${theme}-${vp.width}`);
          await window.keyboard.press("Escape");
          await expect(card).toBeHidden();

          await markShownFor(window, contradictedMark);
          await pointAndClick(window, contradictedMark);
          await expect(card).toBeVisible();
          await expect(card.getByTestId("claim-says")).toHaveText(copy.contradictedSays);
          await expect(card.getByTestId("claim-quote")).toContainText(copy.contradictedQuote);
          await expect(card.getByTestId("claim-kept-inside")).toHaveText(copy.keptInside);
          await expect(card.getByTestId("claim-open-quote")).toBeVisible();
          await screenshot(window, `contradicted-walled-${language}-${theme}-${vp.width}`);
          await window.keyboard.press("Escape");
          await expect(card).toBeHidden();
        }
      }

      // Item 5: Replaced Document deleted, supporting Document live.
      await window.evaluate(
        async ({ supId, oldId }) => {
          const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
          await bridge.assignDocumentGroup(supId, null);
          await bridge.deleteDocument(oldId);
        },
        { supId: doc.id, oldId: oldDoc.id },
      );
      for (const vp of viewports) {
        await setWindowSize(app, window, vp.width, vp.height);
        for (const theme of themes) {
          await setTheme(window, theme);
          await markShownFor(window, replacedMark);
          await pointAndClick(window, replacedMark);
          await expect(card).toBeVisible();
          await expect(card.getByTestId("claim-badge")).toHaveText(copy.supported);
          await expect(card.getByTestId("claim-says")).toHaveText(copy.replacedSays);
          await expect(card.getByTestId("claim-replaced-quote")).toContainText(copy.oldQuote);
          await expect(card.getByTestId("claim-replaced-open-quote")).toHaveCount(0);
          await expect(card.getByTestId("claim-replaced-deleted")).toHaveText(copy.documentRemoved);
          await screenshot(window, `replaced-deleted-${language}-${theme}-${vp.width}`);
          await window.keyboard.press("Escape");
          await expect(card).toBeHidden();
        }
      }
    } finally {
      await app.close();
    }
  });

  test(`a checked sentence names its other Citation kept inside (${language})`, async (_fixtures, testInfo) => {
    const copy = COPY[language];
    const openPath = join(sources, `${copy.docName}.pdf`);
    const keptPath = join(sources, `${copy.oldDocName}.pdf`);
    await writeFile(openPath, AMENDMENT_PDF);
    await writeFile(keptPath, ESTIMATE_PDF);
    const { app, window } = await launchApp(dataDir);
    try {
      await dismissChatSetup(window);
      await assertNoBuiltInChatModel(window);
      await setLanguage(window, language);
      await setWindowSize(app, window, 900, 800);
      await addDocuments(window, [openPath, keptPath]);
      const docs = await window.evaluate(() =>
        (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.listDocuments(),
      );
      const open = docs.find((doc) => doc.name.includes(copy.docName));
      const kept = docs.find((doc) => doc.name.includes(copy.oldDocName));
      if (!open || !kept) throw new Error("Documents were not added.");
      await window.evaluate(
        async ({ docId, name }) => {
          const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
          const folder = await bridge.createLibraryGroup({
            name,
            description: "",
            keepInside: true,
          });
          await bridge.assignDocumentGroup(docId, folder.id);
        },
        { docId: kept.id, name: copy.vaultName },
      );
      await newMind(window);
      await nameMind(window, copy.noteTitle);
      const citation = (doc: typeof open, quote: string) => ({
        passageId: `passage-${doc.id}`,
        documentId: doc.id,
        documentName: doc.name,
        contentHash: doc.contentHash,
        location: null,
        quote,
        check: "found",
        checkReason: null,
      });
      const openCitation = citation(open, copy.replacedQuote);
      const keptCitation = citation(kept, copy.oldQuote);
      await window.getByTestId("mind-editor").evaluate(
        (dom, data) => {
          (dom as unknown as { editor: Editor }).editor.commands.setContent({
            type: "doc",
            content: [
              {
                type: "paragraph",
                content: [
                  {
                    type: "text",
                    text: data.sentence,
                    marks: [
                      {
                        type: "claimCheck",
                        attrs: {
                          id: "mixed-kept-citation",
                          request: "mixed-kept-citation",
                          action: "check-against-documents",
                          state: "supported",
                          text: data.sentence,
                          evidence: data.open,
                          says: null,
                          unsupported: null,
                          calculation: null,
                          reason: null,
                          detail: null,
                          providerId: null,
                          modelId: "claude-sonnet-5-5",
                          agent: "Claude Code",
                          citedCaseUnchecked: false,
                          citedCaseFound: false,
                          scope: { folderId: null, widened: false },
                          versions: [
                            {
                              documentId: data.open.documentId,
                              contentHash: data.open.contentHash,
                            },
                          ],
                          excluded: [],
                          checkedAt: data.checkedAt,
                        },
                      },
                    ],
                  },
                  { type: "citation", attrs: data.open },
                  { type: "citation", attrs: data.kept },
                ],
              },
            ],
          });
        },
        {
          sentence: copy.replacedSentence,
          open: openCitation,
          kept: keptCitation,
          checkedAt: CHECKED_AT,
        },
      );
      const mark = window.getByTestId("claim-mark").first();
      await markShownFor(window, mark);
      await pointAndClick(window, mark);
      const card = window.getByTestId("claim-card");
      await expect(card).toBeVisible();
      await expect(card.getByTestId("claim-cited-kept-inside")).toHaveText(kept.name);
      await expect(card.getByTestId("claim-kept-inside")).toHaveText(copy.keptInside);
      if (language === "en") {
        await motionSettled(window);
        await testInfo.attach("mixed-citation-kept-inside", {
          body: await window.screenshot(),
          contentType: "image/png",
        });
      }
    } finally {
      await app.close();
    }
  });
}
