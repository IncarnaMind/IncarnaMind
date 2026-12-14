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
 * A supported mark carrying an explanation (for example why an older dated Document was set aside,
 * #4376) shows it on its check card in the same typography and slot as a contradicted mark's
 * explanation, and prints it in the exported check record. A supported mark with no explanation
 * looks as it does today. Set INCARNAMIND_SCREENSHOTS to a folder to capture whole-window stills
 * in English and Simplified Chinese, light and dark.
 */

const SCREENSHOTS = process.env.INCARNAMIND_SCREENSHOTS;
const CHECKED_AT = "2026-11-14T09:30:00.000Z";

const REPORT = buildPdf([
  {
    lines: [
      "June 2026 Amendment",
      "Berth 4 upgrade budget is revised to £2.8 million, superseding the 2025 estimate.",
      "Harbour pilotage runs 24 hours a day year-round.",
      "Group gross margin was 38.6% in the third quarter.",
    ],
  },
]);

const COPY = {
  en: {
    noteTitle: "Harbour budget",
    docName: "June 2026 Amendment",
    replacedSentence: "The Berth 4 upgrade budget is £2.8 million.",
    replacedQuote:
      "Berth 4 upgrade budget is revised to £2.8 million, superseding the 2025 estimate.",
    replacedSays: "Replaced by the June 2026 amendment.",
    plainSentence: "Harbour pilotage operates around the clock.",
    plainQuote: "Harbour pilotage runs 24 hours a day year-round.",
    contradictedSentence: "Group gross margin was 36.8% in the third quarter.",
    contradictedQuote: "Group gross margin was 38.6% in the third quarter.",
    contradictedSays: "The amendment states gross margin was 38.6%, not 36.8%.",
    exportEntry: "Export check record",
    csvFile: "Check record – Harbour budget.csv",
    colKind: "Kind",
    kindSentence: "Sentence",
    colSentence: "Sentence",
    colResult: "Result",
    colSays: "What it says",
    supported: translate("en", "claim.state.supported"),
    contradicted: translate("en", "claim.state.contradicted"),
    contradictedCsv: translate("en", "claim.why.contradicted"),
  },
  "zh-CN": {
    noteTitle: "港区预算",
    docName: "2026 年 6 月修订案",
    replacedSentence: "4 号泊位升级预算为 280 万英镑。",
    replacedQuote: "4 号泊位升级预算调整为 280 万英镑，取代 2025 年预算。",
    replacedSays: "已被 2026 年 6 月修订案替代。",
    plainSentence: "港区引航全年全天候运行。",
    plainQuote: "港区引航全年 24 小时运行。",
    contradictedSentence: "第三季度集团毛利率为 36.8%。",
    contradictedQuote: "第三季度集团毛利率为 38.6%。",
    contradictedSays: "修订案写的是毛利率 38.6%，不是 36.8%。",
    exportEntry: "导出核对记录",
    csvFile: "核对记录 – 港区预算.csv",
    colKind: "类型",
    kindSentence: "句子",
    colSentence: "句子",
    colResult: "核对结果",
    colSays: "文档所述",
    supported: translate("zh-CN", "claim.state.supported"),
    contradicted: translate("zh-CN", "claim.state.contradicted"),
    contradictedCsv: translate("zh-CN", "claim.why.contradicted"),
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
  test(`supported mark shows its explanation on the card and in the check record, while a plain supported mark looks unchanged (${language})`, async () => {
    const copy = COPY[language];
    await writeFile(join(sources, "June 2026 Amendment.pdf"), REPORT);
    const { app, window } = await launchApp(dataDir);
    await useOutputLocation(window, out);
    try {
      await dismissChatSetup(window);
      await assertNoBuiltInChatModel(window);
      await setLanguage(window, language);
      await setWindowSize(app, window, 1280, 860);
      await addDocuments(window, [join(sources, "June 2026 Amendment.pdf")]);
      const [doc] = await window.evaluate(() =>
        (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.listDocuments(),
      );
      if (!doc) throw new Error("Document was not added.");

      await newMind(window);
      await nameMind(window, copy.noteTitle);

      const evidence = (id: string, quote: string) => ({
        id,
        passageId: `passage-${id}`,
        documentId: doc.id,
        documentName: copy.docName,
        contentHash: doc.contentHash,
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
      ) => ({
        type: "claimCheck",
        attrs: {
          id,
          request: "check-4376",
          action: "check-against-documents",
          state,
          text,
          evidence: evidence(id, quote),
          says,
          unsupported: null,
          calculation: null,
          reason: null,
          detail: null,
          providerId: "anthropic",
          modelId: "claude-sonnet-5-5",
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
                      "sup-with-says",
                      "supported",
                      copy.replacedSentence,
                      copy.replacedQuote,
                      copy.replacedSays,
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
                    makeMark("sup-plain", "supported", copy.plainSentence, copy.plainQuote, null),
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

        // 1. Supported mark with explanation
        await markShownFor(window, replacedMark);
        await pointAndClick(window, replacedMark);
        await expect(card).toBeVisible();
        await expect(card.getByTestId("claim-badge")).toHaveText(copy.supported);
        await expect(card.getByTestId("claim-says")).toHaveText(copy.replacedSays);
        const supportedMetrics = await cardMetrics(card);
        expect(supportedMetrics.saysBox).not.toBeNull();
        expect(supportedMetrics.quoteBox).not.toBeNull();
        if (supportedMetrics.saysBox && supportedMetrics.quoteBox) {
          expect(supportedMetrics.saysBox.y).toBeLessThan(supportedMetrics.quoteBox.y);
        }
        await screenshot(window, `supported-with-says-${language}-${theme}`);
        await window.keyboard.press("Escape");
        await expect(card).toBeHidden();

        // 2. Supported mark with no explanation
        await markShownFor(window, plainMark);
        await pointAndClick(window, plainMark);
        await expect(card).toBeVisible();
        await expect(card.getByTestId("claim-badge")).toHaveText(copy.supported);
        await expect(card.getByTestId("claim-says")).toHaveCount(0);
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

      // 4. Exported check record carries the explanation for the supported mark with says,
      // and leaves it empty for the plain supported mark.
      await setTheme(window, "light");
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
      const rows = lines
        .slice(headerAt + 1)
        .filter((row) => row[0] === copy.kindSentence)
        .map((row) => Object.fromEntries(header.map((col, i) => [col, row[i] ?? ""])));

      const rowFor = (sentence: string) => rows.find((r) => r[copy.colSentence] === sentence);
      expect(rowFor(copy.replacedSentence)?.[copy.colResult]).toBe(copy.supported);
      expect(rowFor(copy.replacedSentence)?.[copy.colSays]).toBe(copy.replacedSays);
      expect(rowFor(copy.plainSentence)?.[copy.colResult]).toBe(copy.supported);
      expect(rowFor(copy.plainSentence)?.[copy.colSays]).toBe("");
      expect(rowFor(copy.contradictedSentence)?.[copy.colResult]).toBe(copy.contradictedCsv);
      expect(rowFor(copy.contradictedSentence)?.[copy.colSays]).toBe(copy.contradictedSays);
    } finally {
      await app.close();
    }
  });
}
