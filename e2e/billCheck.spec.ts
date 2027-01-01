import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Locator, test } from "@playwright/test";
import { translate } from "../src/shared/i18n";
import { paragraph, table, wordFile } from "../tests/helpers/word";
import { openDocumentFromAll } from "./all";
import {
  addDocuments,
  checkCard,
  createDataFolder,
  dismissChatSetup,
  frontMind,
  launchApp,
  markShownFor,
  motionSettled,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "./app";
import { connectOwnAiStandIn, installOwnAiDriverShim, writeOwnAiCheckConfig } from "./ownAiStandIn";

/*
 * A quotation checked before it is sent (#5150). The scripted stand-in for Claude Code checks; no
 * model, no key.
 */

const CASES = [
  {
    language: "en",
    prices:
      "Price list 2026. Shelf: 38.50 each. Locker: 58.00 each. Chair: 19.80 each. VAT is 20%.",
    intro: "Thank you for your request. Our prices are below.",
    items: ["Shelf", "Locker", "Chair"],
    head: ["Item", "Quantity", "Unit price", "Amount"],
    totals: ["Subtotal", "VAT at 20%", "Total including VAT"],
    amount: "Total in words: five thousand three hundred and thirty-five pounds and twenty pence.",
    adds: "3 add up",
    line: "The rows above add to 4,446.00",
  },
  {
    language: "zh-CN",
    prices:
      "2026 年价目表。墙架每个 38.50 元。储物柜每个 58.00 元。椅子每把 19.80 元。增值税税率为 20%。",
    intro: "感谢询价，报价如下。",
    items: ["墙架", "储物柜", "椅子"],
    head: ["名称", "数量", "单价", "金额"],
    totals: ["小计", "增值税 20%", "价税合计"],
    amount: "金额大写：人民币伍仟叁佰叁拾伍元贰角整。",
    adds: "3 句计算无误",
    line: "上面各行相加为 4,446.00",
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

const LINES = [
  ["24", "38.50", "924.00"],
  ["30", "58.00", "1,740.00"],
  ["90", "19.80", "1,782.00"],
];

for (const words of CASES) {
  const { language } = words;
  // protects=a right quotation's totals, tax and total in words are counted as adding up, quietly and with their working, in the file and in the Note made from it, and a price corrected there asks for a new check of all that rests on it; fails_when=right totals are counted as needing a look because no Document holds them, or stay marked as checked under a changed price
  test(`a quotation whose figures add up, and a price corrected in it (${language})`, async () => {
    test.setTimeout(150_000);
    const [dataDir, files, bin, scenario] = [
      await folder(),
      await folder(),
      await folder(),
      await folder(),
    ];
    await writeOwnAiCheckConfig(scenario, {
      figuresMeant: true,
      truth: [
        ...[...words.items, words.totals[1]].map((match) => ({ match, verdict: "supported" })),
        ...[words.intro, words.head[0]].map((match) => ({ match, verdict: "nothing to check" })),
        { match: "", verdict: "not found" },
      ],
    });
    const [prices, quotation] = [join(files, "Price list.md"), join(files, "Quotation.docx")];
    await writeFile(prices, words.prices);
    const [subtotal, tax, total] = words.totals;
    await writeFile(
      quotation,
      wordFile({
        body: [
          paragraph(words.intro),
          table([
            [...words.head],
            ...LINES.map((line, at) => [words.items[at] ?? "", ...line]),
            [subtotal, "", "", "4,446.00"],
            [tax, "", "", "889.20"],
            [total, "", "", "5,335.20"],
          ]),
          paragraph(words.amount),
        ].join(""),
      }),
    );
    const { app, window } = await launchApp(dataDir, {
      ownAi: await installOwnAiDriverShim(bin),
      extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenario },
    });
    const still = async (shot: string) => {
      await motionSettled(window);
      await window.screenshot({ path: test.info().outputPath(`${shot}.png`) });
    };
    const claim = window.getByTestId("claim-card");
    const addsUp = (marks: Locator) =>
      marks.locator('[data-testid="claim-mark"][data-check="works-out"]');
    const opened = async (mark: Locator) => {
      await pointAndClick(window, mark);
      await expect(claim).toContainText(translate(language, "claim.state.works-out"));
      await expect(claim).toContainText(words.line);
      await expect(claim).toContainText(`${subtotal} | 4,446.00`);
    };
    try {
      await dismissChatSetup(window);
      await setWindowSize(app, window, 1440, 900);
      await setLanguage(window, language);
      await connectOwnAiStandIn(window);
      await addDocuments(window, [prices, quotation]);
      await openDocumentFromAll(window, "Quotation");

      await pointAndClick(window, window.getByTestId("file-check").getByTestId("note-check"));
      const card = window.getByTestId("file-check-card");
      const adds = card.getByTestId("file-health-worksOut");
      await expect(adds).toHaveText(words.adds, { timeout: 60_000 });
      await expect(card.getByTestId("file-health-look")).toHaveCount(0);
      await still("file-card");
      const inFile = addsUp(window.getByTestId("file-check-marks"));
      await expect(inFile).toHaveCount(3);
      await expect(inFile.first()).toHaveAttribute("data-quiet");
      await pointAndClick(window, card.getByTestId("file-every-result"));
      await expect(inFile.first()).not.toHaveAttribute("data-quiet");
      await window.keyboard.press("Escape");
      await opened(inFile.first());
      await still("file-total");

      await window.keyboard.press("Escape");
      await pointAndClick(window, window.getByTestId("file-check").getByTestId("note-check"));
      await pointAndClick(window, window.getByTestId("file-check-edit-as-note"));
      const editor = frontMind(window).getByTestId("mind-editor");
      await expect(editor.getByText(subtotal, { exact: true })).toHaveCount(1);
      const inNote = (await checkCard(window)).getByTestId("health-worksOut");
      await expect(inNote).toBeVisible();
      await window.keyboard.press("Escape");
      await expect(window.getByTestId("check-card")).toHaveCount(0);
      await expect(window.getByTestId("note-head-badge").getByTestId("note-check")).toBeFocused();
      const subtotalMark = addsUp(frontMind(window)).first();
      await markShownFor(window, subtotalMark);
      await opened(subtotalMark);
      await still("note-total");

      await window.keyboard.press("Escape");
      await expect(claim).toBeHidden();
      const price = editor.getByText("58.00", { exact: true });
      const { width = 0, height = 0 } = (await price.boundingBox()) ?? {};
      await price.click({ position: { x: width - 1, y: height / 2 } });
      for (const _ of "58.00") await window.keyboard.press("Backspace");
      await window.keyboard.type("64.00");
      await expect(editor.getByText("64.00", { exact: true })).toHaveCount(1);
      // The line itself, the three figures under it and the amount in words.
      await expect(
        frontMind(window).locator('[data-testid="claim-mark"][data-check="needs-recheck"]'),
      ).toHaveCount(5);
      await expect(addsUp(frontMind(window))).toHaveCount(0);
      await still("price-corrected");
    } finally {
      await app.close();
    }
  });
}
