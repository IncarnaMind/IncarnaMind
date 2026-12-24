/**
 * The Passages a table's row comes with (#5150): the file that names the row before one that only
 * shares its running number and its quantity, in a Word file and in a workbook.
 */
import { beforeAll, expect, test } from "vitest";
import type { Language } from "../../src/core/language";
import { buildAgentShim } from "../helpers/agents";
import { checkedFilesCore } from "../helpers/checkedFiles";
import { addAndProcess, writeSourceFile } from "../helpers/documents";
import { xlsxOf } from "../helpers/office";
import { paragraph, table, wordFile } from "../helpers/word";

beforeAll(async () => {
  await buildAgentShim();
}, 60_000);

const CASES = {
  en: {
    goods: ["Oak wall shelf", "Beech worktop", "Coat rail", "Noticeboard", "Door hook", "Fitting"],
    head: ["No.", "Item", "Quantity", "Unit", "Unit price", "Amount"],
    unit: "each",
    title: "Quotation for the new library room",
    intro: "Thank you for your request of 18 December 2026. We offer Northgate School:",
    prices: "Price list 2026",
    priceHead: ["Item", "Unit", "Unit price, excluding VAT"],
    hours: "Time sheet November 2026",
    hoursHead: ["No.", "Work for Northgate School", "Quantity", "Unit", "Hours"],
    work: "Library room drawings",
    others: {
      "Request from Northgate School.md": (list: string) =>
        `Request for a quotation of 18 December 2026\n\nPlease quote Northgate School for the new library room:\n\n${list}\n`,
      "Frame contract Northgate School.md": () =>
        "Frame contract of Northgate School. A quotation for the library room is valid for 30 days. Unit prices exclude VAT. A quantity of 12 or more is delivered at once.\n",
      "Minutes of the library room.md": () =>
        "Northgate School, library room, 18 December 2026. Item 5 on the list: 60 seats. Quantity, unit price and amount follow in the quotation.\n",
    },
  },
  "zh-CN": {
    goods: ["橡木墙架", "榉木台面", "衣帽架", "布告板", "门钩", "安装"],
    head: ["序号", "名称", "数量", "单位", "单价（元）", "金额（元）"],
    unit: "个",
    title: "新图书室报价单",
    intro: "感谢贵校2026年12月18日的询价。现向北门小学报价如下：",
    prices: "2026年价目表",
    priceHead: ["名称", "单位", "不含税单价（元）"],
    hours: "2026年11月工时表",
    hoursHead: ["序号", "北门小学工作", "数量", "单位", "工时"],
    work: "图书室图纸",
    others: {
      "北门小学询价邮件.md": (list: string) =>
        `2026年12月18日询价\n\n请为北门小学新图书室报价：\n\n${list}\n`,
      "北门小学框架合同.md": () =>
        "北门小学框架合同。图书室报价单有效期为30天。单价不含税。数量满12个的一次送达。\n",
      "图书室会议纪要.md": () =>
        "北门小学图书室，2026年12月18日。清单序号5：60个座位。数量、单价和金额见报价单。\n",
    },
  },
} as const;
const PRICES = [385, 1450, 420, 275, 32, 3200];
const QUANTITIES = [24, 6, 12, 18, 60, 4];

const money = (amount: number) => amount.toLocaleString("en-US", { minimumFractionDigits: 2 });

// protects=a row is checked with the price list that names its item, which writes 32 and 1450 for its 32.00 and 1,450.00 (#5150); fails_when=files that share its number, its quantity or the words around the table take that place, or come first
test.each(
  (["en", "zh-CN"] as const).flatMap((language: Language) =>
    (["Word", "workbook"] as const).map((kind) => [language, kind] as const),
  ),
)(
  "each row comes with the price list that names it (%s, %s)",
  async (language, kind) => {
    const words = CASES[language];
    const { core, files, coast, checked, asked } = await checkedFilesCore(
      "The harbour opens at six.",
      () => "not found",
    );
    const list = words.goods.map((name, at) => `- ${name}: ${QUANTITIES[at]}`).join("\n");
    const sources = {
      ...Object.fromEntries(
        Object.entries(words.others).map(([name, textOf]) => [name, textOf(list)]),
      ),
      [`${words.prices}.xlsx`]: xlsxOf([
        {
          name: "2026",
          rows: [
            [...words.priceHead],
            ...words.goods.map((name, at) => [name, words.unit, PRICES[at] ?? 0]),
          ],
        },
      ]),
      [`${words.hours}.xlsx`]: xlsxOf([
        {
          name: "11",
          rows: [
            [...words.hoursHead],
            ...QUANTITIES.map((quantity, at) => [at + 1, words.work, quantity, words.unit, 8]),
          ],
        },
      ]),
    };
    for (const [name, content] of Object.entries(sources)) {
      const [added] = await addAndProcess(core, [await writeSourceFile(files, name, content)]);
      if (added) await core.assignDocumentGroup(added.id, coast.id);
    }
    // The running numbers of the workbook are text, as an export writes them.
    const rows = words.goods.map((name, at) => {
      const [price = 0, quantity = 0] = [PRICES[at], QUANTITIES[at]];
      return [String(at + 1), name, quantity, words.unit, price, price * quantity] as const;
    });
    const bill =
      kind === "workbook"
        ? xlsxOf([{ name: words.title, rows: [[...words.head], ...rows.map((row) => [...row])] }])
        : wordFile({
            body: [
              paragraph(words.title, { style: "Heading1" }),
              paragraph(words.intro),
              table([
                [...words.head],
                ...rows.map(([number, name, quantity, unit, price, amount]) => [
                  number,
                  name,
                  String(quantity),
                  unit,
                  money(price),
                  money(amount),
                ]),
              ]),
            ].join(""),
          });
    await checked(
      await writeSourceFile(files, `Bill.${kind === "workbook" ? "xlsx" : "docx"}`, bill),
    );
    const askedOf = (at: number) =>
      kind === "workbook"
        ? asked.given.filter(({ cell }) => cell?.endsWith(`!E${at + 2}`)).map(({ text }) => text)
        : asked.sentences.filter((text) => text.startsWith(`${at + 1} — ${words.goods[at]}`));
    for (const [at, name] of words.goods.entries()) {
      const [text = ""] = askedOf(at);
      const documents = asked.documents[text] ?? [];
      expect(documents, name).toContain(words.prices);
      expect(documents.indexOf(words.prices), name).toBeLessThan(2);
      expect(documents.slice(0, 2), name).not.toContain(words.hours);
    }
    await core.close();
  },
  90_000,
);
