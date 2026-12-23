import { realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { clause, numberedWord } from "../tests/helpers/numberedWord";
import {
  addDocuments,
  coreOf,
  createDataFolder,
  dismissChatSetup,
  expectReadyDocuments,
  launchApp,
  openDocumentAt,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "./app";

/**
 * A quote and a highlight of clauses that Word numbers by itself are drawn on those clauses in the
 * viewer, where the page draws the numbers and holds none of their characters (#5023).
 */

const CASES = [
  {
    language: "en",
    name: "Agreement.docx",
    body: [
      clause("Payment", 1, 0, "Heading1"),
      clause("The Customer shall pay each invoice within 30 days.", 1, 1),
      clause("The Supplier may charge interest at 4% a year.", 1, 1),
      clause("Term", 1, 0, "Heading1"),
      clause("This agreement runs for three years.", 1, 1),
    ],
    quote: "1.1 The Customer shall pay each invoice within 30 days. 1.2 The Supplier may charge",
    drawn: ["The Customer shall pay each invoice within 30 days.", "The Supplier may charge"],
    marked: ["This agreement runs for three years."],
    selected: "2.1 This agreement runs for three years.",
  },
  {
    language: "zh-CN",
    name: "框架协议.docx",
    body: [
      clause("付款方式", 2, 0, "Heading1"),
      clause("甲方应在验收后30日内支付合同总价的60%。", 2, 1),
      clause("逾期付款的，按年利率4%计收利息。", 2, 1),
      clause("合同期限", 2, 0, "Heading1"),
      clause("本合同有效期为三年。", 2, 1),
    ],
    quote: "（一）甲方应在验收后30日内支付合同总价的60%。（二）逾期付款的",
    drawn: ["甲方应在验收后30日内支付合同总价的60%。", "逾期付款的"],
    marked: ["本合同有效期为三年。"],
    selected: "（一）本合同有效期为三年。",
  },
] as const;

for (const each of CASES) {
  test(`clauses quoted with their numbers are drawn on their words (${each.language})`, async () => {
    const dataDir = await createDataFolder();
    const sources = await realpath(await createDataFolder());
    try {
      const path = join(sources, each.name);
      await writeFile(path, numberedWord(each.body));
      const { app, window } = await launchApp(dataDir);
      await setWindowSize(app, window, 1440, 900);
      await dismissChatSetup(window);
      if (each.language !== "en") await setLanguage(window, each.language);
      await addDocuments(window, [path]);
      await expectReadyDocuments(window, 1);
      const cited = await (await coreOf(window)).evaluate(
        async (core, { quote, selected }) => {
          const [document] = await core.listDocuments();
          if (!document) throw new Error("The file wasn't added.");
          const documentId = document.id;
          await core.createAnnotation({
            documentId,
            parts: [{ unit: null, text: selected }],
            colour: "yellow",
          });
          return {
            documentId,
            citation: await core.citeSelection({
              documentId,
              parts: [{ unit: null, text: quote }],
            }),
          };
        },
        { quote: each.quote, selected: each.selected },
      );
      expect(cited.citation).toMatchObject({ check: "found", pageFrom: 1 });
      await openDocumentAt(window, {
        documentId: cited.documentId,
        pageFrom: 1,
        pageTo: 1,
        quote: cited.citation.quote,
      });
      const viewer = window.getByTestId("viewer");
      await expect(viewer.locator("[data-quote-highlight]")).toHaveText([...each.drawn]);
      await expect(viewer.locator("mark[data-annotation-id]")).toHaveText([...each.marked]);
      const shots = process.env.INCARNAMIND_SCREENSHOTS;
      if (shots)
        await window.screenshot({ path: join(shots, `numbered-word-${each.language}.png`) });
    } finally {
      await removeDataFolder(dataDir);
      await removeDataFolder(sources);
    }
  });
}
