import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { paragraph, run, wordFile } from "../tests/helpers/word";
import {
  createDataFolder,
  dismissChatSetup,
  importWordFile,
  launchApp,
  motionSettled,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "./app";
import { assertNoBuiltInChatModel } from "./ownAiStandIn";

const SCREENSHOTS = process.env.INCARNAMIND_SCREENSHOTS;

let dataDir: string;
let home: string;
let files: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  home = await createDataFolder();
  files = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(home);
  await removeDataFolder(files);
});

async function setTheme(window: Page, appearance: "light" | "dark") {
  await window.evaluate(async (mode) => {
    const bridge = (
      globalThis as unknown as {
        incarnamind: {
          updateSettings(input: { device: { appearance: "light" | "dark" } }): Promise<unknown>;
        };
      }
    ).incarnamind;
    await bridge.updateSettings({ device: { appearance: mode } });
  }, appearance);
  await expect(window.locator("html")).toHaveAttribute("data-theme", appearance);
}

const listPara = (numId: number, ilvl: number, text: string) =>
  `<w:p><w:pPr><w:numPr><w:ilvl w:val="${ilvl}"/><w:numId w:val="${numId}"/></w:numPr></w:pPr>${run(text)}</w:p>`;

function chineseContractBytes(): Buffer {
  const numbering =
    '<w:abstractNum w:abstractNumId="0">' +
    '<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="chineseCountingThousand"/><w:lvlText w:val="第%1条"/><w:lvlJc w:val="left"/></w:lvl>' +
    '<w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="chineseCountingThousand"/><w:lvlText w:val="（%2）"/><w:lvlJc w:val="left"/></w:lvl>' +
    "</w:abstractNum>" +
    '<w:abstractNum w:abstractNumId="1">' +
    '<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="chineseCountingThousand"/><w:lvlText w:val="第%1条"/><w:lvlJc w:val="left"/></w:lvl>' +
    '<w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="chineseCountingThousand"/><w:lvlText w:val="第%1条（%2）"/><w:lvlJc w:val="left"/></w:lvl>' +
    "</w:abstractNum>" +
    '<w:abstractNum w:abstractNumId="2">' +
    '<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1、"/><w:lvlJc w:val="left"/></w:lvl>' +
    "</w:abstractNum>" +
    '<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>' +
    '<w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num>' +
    '<w:num w:numId="3"><w:abstractNumId w:val="2"/></w:num>';

  const body = [
    paragraph("技术服务合作协议", { style: "Title" }),
    paragraph("本协议由甲方与乙方于二〇二六年签署，双方就年度技术顾问服务达成如下条款："),
    listPara(1, 0, "服务范围与交付标准"),
    listPara(1, 1, "乙方应按季度提交系统巡检报告及优化建议。"),
    listPara(1, 1, "所有交付成果须经甲方书面确认后生效。"),
    listPara(1, 0, "费用与结算方式"),
    listPara(1, 1, "年度服务费总额为人民币陆拾万元整（含税）。"),
    paragraph("补充细则："),
    listPara(2, 0, "保密与知识产权"),
    listPara(2, 1, "双方对履约期间知悉的商业秘密负有保密义务。"),
    listPara(2, 1, "保密期限自本协议终止之日起延续三年。"),
    paragraph("附件清单："),
    listPara(3, 0, "项目里程碑与验收标准表"),
    listPara(3, 0, "服务级别协议（SLA）"),
  ].join("");

  return wordFile({ body, numbering });
}

test("9 pt white-shaded numbered list renders at the file's spacing and Chinese contract draws Word list labels (#1037)", async () => {
  const { app, window } = await launchApp(dataDir, { home });
  try {
    await assertNoBuiltInChatModel(window);
    await setWindowSize(app, window, 1440, 900);
    await dismissChatSetup(window);

    // Part 1: 9 pt white-shaded numbered list keeps the file's tight line height, not 17px/28px.
    const shadedStyles =
      '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:rPr><w:sz w:val="24"/><w:szCs w:val="24"/></w:rPr></w:style>' +
      '<w:style w:type="paragraph" w:styleId="CompactClause"><w:name w:val="Compact Clause"/><w:basedOn w:val="Normal"/>' +
      '<w:pPr><w:spacing w:line="220" w:lineRule="exact" w:after="0"/></w:pPr></w:style>';
    const shadedNum =
      '<w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/><w:lvlJc w:val="left"/></w:lvl></w:abstractNum>' +
      '<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>';
    const shadedBody =
      paragraph("Standard body paragraph at twelve point.") +
      `<w:p><w:pPr><w:pStyle w:val="CompactClause"/><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr>` +
      `<w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="18"/><w:szCs w:val="18"/><w:shd w:val="clear" w:fill="FFFFFF"/></w:rPr>` +
      `<w:t>Nine point shaded clause.</w:t></w:r></w:p>`;
    await importWordFile(
      app,
      window,
      files,
      "Shaded clauses.docx",
      wordFile({ body: shadedBody, styles: shadedStyles, numbering: shadedNum }),
    );

    const editor = window.getByTestId("mind-editor");
    const shadedPara = editor.locator("p", { hasText: "Nine point shaded clause." });
    await expect(shadedPara).toBeVisible();
    const metrics = await shadedPara.evaluate((element) => {
      const style = getComputedStyle(element);
      const span = element.querySelector("[data-word-run]");
      return {
        fontSize: Number.parseFloat(style.fontSize),
        lineHeight: Number.parseFloat(style.lineHeight),
        hasLook: element.hasAttribute("data-word-look"),
        runBg: span ? getComputedStyle(span).backgroundColor : "",
      };
    });
    expect(metrics.hasLook).toBe(true);
    // 9 pt scaled relative to 12 pt body (~13px font, ~16px line-height), strictly below app's 17px/28px.
    expect(metrics.fontSize).toBeLessThan(15);
    expect(metrics.lineHeight).toBeLessThan(20);
    expect(metrics.runBg).toBe("rgb(255, 255, 255)");

    // Part 2: Chinese contract with "第一条", "（一）", "第一条（二）", "1、".
    await setLanguage(window, "zh-CN");
    await importWordFile(app, window, files, "技术服务合作协议.docx", chineseContractBytes());

    const markers = editor.locator("ol[data-id] > li > p[data-marker]");
    await expect(markers).toHaveCount(10);
    const drawn = await markers.evaluateAll((nodes) =>
      nodes.map((node) => node.getAttribute("data-marker")),
    );
    expect(drawn).toEqual([
      "第一条",
      "（一）",
      "（二）",
      "第二条",
      "（一）",
      "第一条",
      "第一条（一）",
      "第一条（二）",
      "1、",
      "2、",
    ]);

    // Check that wide markers reserve room and never clip off the left edge of the editor.
    const editorLeft = await editor.evaluate((el) => el.getBoundingClientRect().left);
    const wideItem = editor
      .locator("li", { hasText: "保密期限自本协议终止之日起延续三年。" })
      .last();
    const itemBox = await wideItem.evaluate((el) => ({
      left: el.getBoundingClientRect().left,
      room: getComputedStyle(el).getPropertyValue("--marker-room").trim(),
    }));
    expect(itemBox.left).toBeGreaterThanOrEqual(editorLeft);
    expect(Number.parseFloat(itemBox.room)).toBeGreaterThan(0);

    if (SCREENSHOTS) {
      await mkdir(SCREENSHOTS, { recursive: true });
      for (const theme of ["light", "dark"] as const) {
        await setTheme(window, theme);
        for (const width of [1100, 1600] as const) {
          await setWindowSize(app, window, width, 900);
          await motionSettled(window);
          await window.screenshot({
            path: join(SCREENSHOTS, `word-lists-zh-${width}-${theme}.png`),
          });
        }
      }
      await setTheme(window, "light");
    }
  } finally {
    await app.close();
  }
});
