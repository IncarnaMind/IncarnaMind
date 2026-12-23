import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { translate } from "../src/shared/i18n";
import { xlsxOf } from "../tests/helpers/office";
import { buildPdf } from "../tests/helpers/pdf";
import {
  createDataFolder,
  dismissChatSetup,
  launchApp,
  motionSettled,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "./app";
import { connectOwnAiStandIn, installOwnAiDriverShim, writeOwnAiCheckConfig } from "./ownAiStandIn";

const SCREENSHOTS = process.env.INCARNAMIND_SCREENSHOTS;
const screenshot = async (window: Page, name: string) => {
  if (!SCREENSHOTS) return;
  await motionSettled(window);
  await window.screenshot({ path: join(SCREENSHOTS, `${name}.png`) });
};

const CASES = [
  {
    language: "en",
    left: [
      "The ferry carried 412,000 passengers in",
      "2025. The pier opened in March and the",
      "council moved its office there in April.",
      "Two new berths were added in the summer",
      "and the toll stayed the same all year.",
    ],
    right: [
      "The harbour has 14 pilots, two of them",
      "hired this year. Every freight van used",
      "the north ramp while the south one was",
      "closed. Dredging took 42% of the annual",
      "capital spend, and the council paid for the",
    ],
    next: ["rest from its reserves.", "Work ended in May."],
    wrongLeft: "412,000 passengers",
    wrongRight: "14 pilots",
    over: "Dredging took",
    first: "Dredging took 42% of the annual capital spend, and the council paid for the",
    rest: "rest from its reserves.",
    rows: ["Pilots", "Passengers"],
    notRead: "Not read: page 3 · 1 picture not looked at",
  },
  {
    language: "zh-CN",
    left: [
      "2025年渡轮共运送旅客41.2万人次，码头于",
      "三月开放，市政府在四月把办公室迁到了那里。",
      "夏季新增了两个泊位，过路费全年保持不变，",
      "候船大厅也在同一时间完成了维修和重新布置。",
    ],
    right: [
      "港口现有引航员14名，其中两名是今年聘用的。",
      "南侧坡道关闭期间，所有货车都使用北侧坡道。",
      "疏浚工程占全年资本支出的42%，其余的部分由",
      "市政府从储备资金中支付，并在年底之前向居民",
    ],
    next: ["公布了全部费用。", "工程于五月结束。"],
    wrongLeft: "41.2万人次",
    wrongRight: "引航员14名",
    over: "疏浚工程占",
    first: "疏浚工程占全年资本支出的42%，其余的部分由市政府从储备资金中支付，并在年底之前向居民",
    rest: "公布了全部费用。",
    rows: ["引航员", "旅客"],
    notRead: "未读取：第 3 页 · 1 张图片未查看",
  },
] as const;

const folders: string[] = [];
const folder = async () => {
  folders.push(await createDataFolder());
  return folders.at(-1) ?? "";
};
test.afterEach(async () => {
  await Promise.all(folders.splice(0).map(removeDataFolder));
});

for (const words of CASES) {
  // protects=#4992: PDFs added with one workbook let the User pick which file to check, a PDF's mark stands at its sentence's own column, a sentence over a page's end has one mark, on its first page, and is washed on both, and the card names a page with no text and goes to it; fails_when=the workbook is guessed, a right column's mark stands at the page's left edge, the sentence has no mark or two, or the page isn't named or reached
  test(`a PDF's results stand where its sentences are (${words.language})`, async () => {
    test.setTimeout(120_000);
    const { language } = words;
    if (SCREENSHOTS) await mkdir(SCREENSHOTS, { recursive: true });
    const [dataDir, files, bin, scenario] = [
      await folder(),
      await folder(),
      await folder(),
      await folder(),
    ];
    const column = (lines: readonly string[], x: number, top = 720) =>
      lines.map((text, index) => ({ text, x, y: top - index * 15 }));
    await writeFile(
      join(files, "Harbour report.pdf"),
      buildPdf([
        { placed: [...column(words.left, 72), ...column(words.right, 330)] },
        { placed: column(words.next, 72), image: true },
        { image: true },
      ]),
    );
    await writeFile(
      join(files, "Harbour figures.xlsx"),
      xlsxOf([
        {
          name: "2025",
          rows: [
            ["", "2025"],
            [words.rows[0], 11],
            [words.rows[1], 214_000],
          ],
        },
      ]),
    );
    await writeOwnAiCheckConfig(scenario, {
      truth: [
        ...[words.wrongLeft, words.wrongRight, words.over].map((match) => ({
          match,
          verdict: "not found" as const,
        })),
        { match: "", verdict: "nothing to check" },
      ],
    });
    const { app, window } = await launchApp(dataDir, {
      ownAi: await installOwnAiDriverShim(bin),
      extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenario },
    });
    try {
      await dismissChatSetup(window);
      await setWindowSize(app, window, 1440, 900);
      await setLanguage(window, language);
      await connectOwnAiStandIn(window);
      await window
        .getByTestId("add-documents-input")
        .setInputFiles(
          ["Harbour report.pdf", "Harbour figures.xlsx"].map((name) => join(files, name)),
        );
      const pick = translate(language, "undo.checkOneAdded");
      const empty = window.getByTestId("mind-none-open");
      await expect(empty.getByRole("heading")).toHaveText(
        translate(language, "mind.noneOpen.checkOne.title"),
      );
      const line = window.getByTestId("undo-line");
      await expect(line.getByRole("button", { name: pick })).toBeVisible();
      await expect(line.getByTestId("check-added-document")).toHaveCount(0);
      await screenshot(window, `${language}-added`);
      await pointAndClick(window, empty.getByRole("button", { name: pick }));
      const items = empty.getByRole("menuitem");
      await expect(items).toHaveText([/Harbour (report|figures)/, /Harbour (report|figures)/]);
      await screenshot(window, `${language}-menu`);
      await pointAndClick(window, items.filter({ hasText: "Harbour report" }));

      const button = window.getByTestId("file-check").getByTestId("note-check");
      await expect(button).toHaveAttribute("data-state", "look", { timeout: 60_000 });
      const card = window.getByTestId("file-check-card");
      await expect(card).toBeVisible();
      const row = card.getByTestId("file-unread-places");
      await expect(row).toHaveText(words.notRead);
      await screenshot(window, `${language}-card`);
      const last = window.locator('[data-page-number="3"]').first();
      await pointAndClick(window, row);
      await expect(last).toBeInViewport({ ratio: 0.5 });

      await window.keyboard.press("Escape");
      const page = window.locator('[data-page-number="1"]').first();
      await page.evaluate((element) => element.scrollIntoView({ block: "start" }));
      const marks = window.locator('.file-check-marks [data-testid="claim-mark"]');
      await expect(marks).toHaveCount(3);
      const placeOf = (text: string) =>
        window.evaluate((start) => {
          const washed = [...document.querySelectorAll<HTMLElement>("mark[data-file-check]")];
          const own = washed.filter((each) => {
            const same = washed.filter((one) => one.dataset.fileCheck === each.dataset.fileCheck);
            return same
              .map((one) => one.textContent)
              .join("")
              .replaceAll(/\s/g, "")
              .includes(start.replaceAll(/\s/g, ""));
          });
          const at = own[0]?.dataset.fileCheck;
          const mark = document.querySelector(`.file-check-marks [data-claim="${at}"]`);
          const pages = own.map((each) => ({
            page: each.closest<HTMLElement>("[data-page-number]")?.dataset.pageNumber,
            text: each.textContent ?? "",
          }));
          const box = document.querySelector('[data-page-number="1"]')?.getBoundingClientRect();
          const markBox = mark?.getBoundingClientRect();
          if (!box || !markBox) throw new Error(`No mark for ${start}`);
          return {
            across: (markBox.left - box.left) / box.width,
            down: (markBox.top - box.top) / box.height,
            pages,
          };
        }, text);
      const left = await placeOf(words.wrongLeft);
      const right = await placeOf(words.wrongRight);
      expect(left.across).toBeLessThan(0.05);
      // The right column begins at 330 of the page's 612 points.
      expect(right.across).toBeGreaterThan(0.46);
      expect(right.across).toBeLessThan(330 / 612);
      const over = await placeOf(words.over);
      expect(over.across).toBeGreaterThan(0.46);
      expect(over.down).toBeLessThan(0.3);
      const wordsOn = (number: string) =>
        over.pages
          .filter((each) => each.page === number)
          .map((each) => each.text)
          .join("")
          .replaceAll(/\s/g, "");
      expect(wordsOn("1")).toBe(words.first.replaceAll(/\s/g, ""));
      expect(wordsOn("2")).toBe(words.rest.replaceAll(/\s/g, ""));
      await screenshot(window, `${language}-marks`);
    } finally {
      await app.close();
    }
  });
}
