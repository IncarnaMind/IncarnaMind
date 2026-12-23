import { realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { paragraph, wordFile } from "../tests/helpers/word";
import { openAll, openDocumentFromAll, showAllAs } from "./all";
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

/*
 * A report checked before its sources change (#5027), in English and Chinese. Set
 * INCARNAMIND_SCREENSHOTS to a folder to also save screenshots.
 */

const SCREENSHOTS = process.env.INCARNAMIND_SCREENSHOTS;

const SHOP = {
  en: {
    names: { prices: "Prices", newer: "Prices v2", terms: "Terms", report: "Report" },
    lamp: (price: number) => `The Kestrel lamp costs ${price} euros.`,
    list: ["brass bell", "canvas sail", "copper kettle", "oak barrel", "signal flag"].map(
      (item, at) => `A ${item} from the shop on the pier costs ${at + 11} euros.`,
    ),
    delivery: "Delivery takes 14 days.",
    returns: "Goods can be sent back within a month.",
    dates: ["3 December", "10 December"],
    checked: "Checked",
    again: "1 to check again",
    home: /^Check 1 sentence in “\s*Report\s*” again$/,
    added: /“Prices v2” added since these checks/,
    look: /1 needs a look/,
  },
  "zh-CN": {
    names: { prices: "价格表", newer: "价格表 2026-12", terms: "条款", report: "报告" },
    lamp: (price: number) => `红隼灯的价格是${price}欧元。`,
    list: ["黄铜船钟", "帆布船帆", "紫铜水壶", "橡木酒桶", "信号旗帜"].map(
      (item, at) => `码头商店出售的${item}价格是${at + 11}欧元。`,
    ),
    delivery: "交货需要14天。",
    returns: "货物可在一个月内退回。",
    dates: ["12月3日", "12月10日"],
    checked: "已核对",
    again: "1 处待重新核对",
    home: /^重新核对“\s*报告\s*”中的 1 处$/,
    added: /核对后新增了“价格表 2026-12”/,
    look: /需要留意 1 处/,
  },
} as const;

const word = (lines: readonly string[], footer?: string) =>
  wordFile({
    body: lines.map((line) => paragraph(line)).join(""),
    ...(footer && {
      footers: { rIdF1: paragraph(footer) },
      sectPr: '<w:footerReference w:type="default" r:id="rIdF1"/>',
    }),
  });

let folders: string[];
test.beforeEach(async () => {
  folders = await Promise.all(Array.from({ length: 4 }, () => createDataFolder()));
});
test.afterEach(async () => {
  await Promise.all(folders.map(removeDataFolder));
});

for (const language of ["en", "zh-CN"] as const) {
  test(`a checked report says when a source changed or a newer list joined it, and one press asks only that (${language})`, async () => {
    test.setTimeout(150_000);
    const { names, lamp, list, delivery, returns, dates, ...says } = SHOP[language];
    const [dataDir = "", linked = "", bin = "", scenario = ""] = folders;
    const sources = await realpath(linked);
    const save = (name: string, file: Buffer) => writeFile(join(sources, `${name}.docx`), file);
    const answers = (price: number) =>
      writeOwnAiCheckConfig(scenario, {
        truth: [
          {
            match: lamp(120),
            verdict: price === 120 ? "supported" : "contradicted",
            sourceQuote: lamp(price),
          },
          { match: delivery, verdict: "supported", sourceQuote: delivery },
        ],
      });
    await save(names.prices, word([lamp(120), ...list], dates[0]));
    await save(names.terms, word([delivery]));
    await save(names.report, word([lamp(120), delivery]));
    await answers(120);
    const { app, window } = await launchApp(dataDir, {
      ownAi: await installOwnAiDriverShim(bin),
      extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenario },
    });
    const screenshot = async (name: string) => {
      await motionSettled(window);
      if (SCREENSHOTS)
        await window.screenshot({
          path: join(SCREENSHOTS, `source-changes-${name}-${language}.png`),
        });
    };
    const versions = () =>
      window.evaluate(async () =>
        (await (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.listDocuments())
          .filter(({ status }) => status === "ready")
          .map(({ contentHash }) => contentHash)
          .sort()
          .join(),
      );
    /** Saves a file in the Linked folder and waits until the app has read it. */
    const saved = async (name: string, file: Buffer) => {
      const before = await versions();
      const count = before.split(",").length;
      await save(name, file);
      await expect
        .poll(
          async () => {
            const now = await versions();
            return now !== before && now.split(",").length >= count;
          },
          { timeout: 30_000 },
        )
        .toBe(true);
    };
    const check = window.getByTestId("file-check").getByTestId("note-check");
    const row = window
      .getByTestId("all-row")
      .filter({ has: window.getByText(names.report, { exact: true }) })
      .getByTestId("all-check-cell");
    try {
      await dismissChatSetup(window);
      await setWindowSize(app, window, 1440, 900);
      await setLanguage(window, language);
      await connectOwnAiStandIn(window);
      await window.evaluate(
        (path) =>
          (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.addLinkedFolder(path),
        sources,
      );
      await openDocumentFromAll(window, names.report);
      await pointAndClick(window, check);
      await expect(check).toHaveText(says.checked, { timeout: 40_000 });

      await saved(names.prices, word([lamp(120), ...list], dates[1]));
      await openAll(window);
      await showAllAs(window, "list");
      await expect(row).toHaveText(says.checked);

      await saved(names.terms, word([delivery, returns]));
      await expect(row).toHaveText(says.again);
      await screenshot("all");
      await window.getByTestId("sidebar-home").click();
      const next = window.getByTestId("home-next-step");
      await expect(next).toHaveText(says.home);
      await pointAndClick(window, next);
      await expect(check).toHaveText(says.checked, { timeout: 40_000 });

      await answers(118);
      await saved(names.newer, word([lamp(118), ...list], dates[1]));
      const card = window.getByTestId("file-check-card");
      if (!(await card.isVisible())) await pointAndClick(window, check);
      await expect(card).toContainText(says.added);
      await screenshot("card");
      await pointAndClick(window, card.getByTestId("checks-added-check"));
      await expect(check).toHaveText(says.look, { timeout: 40_000 });
      await expect(card.getByTestId("checks-added-check")).toHaveCount(0);
    } finally {
      await app.close();
    }
  });
}
