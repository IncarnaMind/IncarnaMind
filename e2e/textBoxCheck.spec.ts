import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { translate } from "../src/shared/i18n";
import { paragraph, table, wordFile } from "../tests/helpers/word";
import { openDocumentFromAll } from "./all";
import {
  addDocuments,
  createDataFolder,
  dismissChatSetup,
  frontMind,
  launchApp,
  noteCheck,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "./app";
import { connectOwnAiStandIn, installOwnAiDriverShim, writeOwnAiCheckConfig } from "./ownAiStandIn";

/*
 * Check on a Word file whose findings stand in a box, a table of one cell (#4967), with a table of
 * two columns in it (#4978). The scripted stand-in for Claude Code checks; no model, no key.
 */

const CASES = [
  {
    language: "en",
    heading: "Key findings",
    box: [
      "The ferry carried 412,000 passengers in 2025.",
      "Dredging took 42% of annual capital spend.",
      "Two new piers open in 2027.",
    ],
    rows: [
      ["Spring", "120"],
      ["Summer", "142"],
    ],
    source: [
      "The ferry carried 214,000 passengers in 2025.",
      "Dredging took 42% of annual capital spend.",
      "Two new piers open in 2027.",
      "Spring trips: 120.",
      "Summer trips: 160.",
    ],
  },
  {
    language: "zh-CN",
    heading: "主要结论",
    box: [
      "2025年渡轮共运送旅客41.2万人次。",
      "疏浚占年度资本支出的42%。",
      "2027年将新开两座码头。",
    ],
    rows: [
      ["春季", "120"],
      ["夏季", "142"],
    ],
    source: [
      "2025年渡轮共运送旅客21.4万人次。",
      "疏浚占年度资本支出的42%。",
      "2027年将新开两座码头。",
      "春季航次：120。",
      "夏季航次：160。",
    ],
  },
] as const;

const folders: string[] = [];
const folder = async () => {
  folders.push(await createDataFolder());
  return folders.at(-1) ?? "";
};
test.afterEach(async () => {
  for (const each of folders.splice(0)) await removeDataFolder(each);
});

for (const { language, heading, box, rows, source } of CASES) {
  // protects=a wrong figure in a box of a Word file is found and marked on the page, no sentence of the box or row of the table in it stays "not checked yet", and the Note made from the file keeps the results (#4967, #4978); fails_when=Check passes the box or its table over, the mark isn't on its words, or a result is lost in the Note
  test(`the text in a box is checked sentence by sentence, and a table in it row by row (${language})`, async () => {
    test.setTimeout(120_000);
    const [dataDir, files, bin, scenario] = [
      await folder(),
      await folder(),
      await folder(),
      await folder(),
    ];
    await writeOwnAiCheckConfig(scenario, {
      truth: [
        { match: box[0], verdict: "contradicted", sourceQuote: source[0] },
        { match: box[1], verdict: "supported", sourceQuote: source[1] },
        { match: box[2], verdict: "supported", sourceQuote: source[2] },
        { match: rows[0][1], verdict: "supported", sourceQuote: source[3] },
        { match: rows[1][1], verdict: "contradicted", sourceQuote: source[4] },
        { match: "", verdict: "nothing to check" },
      ],
    });
    await writeFile(join(files, "Harbour facts.md"), source.join("\n\n"));
    await writeFile(
      join(files, "Harbour report.docx"),
      wordFile({
        body: [
          paragraph("Harbour", { style: "Heading1" }),
          table([
            [
              paragraph(heading, { style: "Heading2" }) +
                paragraph(`${box[0]} ${box[1]}`) +
                paragraph(box[2]) +
                table(rows) +
                paragraph(""),
            ],
          ]),
          paragraph(""),
        ].join(""),
      }),
    );
    const { app, window } = await launchApp(dataDir, {
      ownAi: await installOwnAiDriverShim(bin),
      extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenario },
    });
    try {
      await dismissChatSetup(window);
      await setWindowSize(app, window, 1440, 900);
      await setLanguage(window, language);
      await connectOwnAiStandIn(window);
      await addDocuments(window, [
        join(files, "Harbour facts.md"),
        join(files, "Harbour report.docx"),
      ]);
      await openDocumentFromAll(window, "Harbour report");
      const button = window.getByTestId("file-check").getByTestId("note-check");
      await pointAndClick(window, button);
      await expect(button).toHaveAttribute("data-state", "look", { timeout: 30_000 });
      const count = (await button.getAttribute("title")) ?? "";

      const card = window.getByTestId("file-check-card");
      await expect(card).toBeVisible();
      await expect(card).toContainText(translate(language, "checks.row.supported", { count: "3" }));
      await expect(card).not.toContainText(
        translate(language, "checks.row.notChecked", { count: "" }).trim(),
      );
      const wrong = window.locator("td mark[data-file-check].claim-wash");
      await expect(wrong).toHaveText([box[0], rows[1][0]]);

      await pointAndClick(window, window.getByTestId("file-check-edit-as-note"));
      const note = frontMind(window);
      await expect(note.getByTestId("mind-editor")).toContainText(box[2]);
      await expect(noteCheck(window)).toHaveAttribute("title", count);
      const kept = (check: string) =>
        note.locator(`[data-testid="claim-mark"][data-check="${check}"]`);
      await expect(kept("contradicted")).toHaveCount(2);
      await expect(kept("supported")).toHaveCount(3);
    } finally {
      await app.close();
    }
  });
}
