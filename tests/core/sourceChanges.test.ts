/** What a checked file says once a Document its results rest on changes, or a newer one joins it. */
import { beforeAll, describe, expect, test } from "vitest";
import type { Language } from "../../src/core/language";
import { chooseHomeNextStep } from "../../src/renderer/src/homeNextStep";
import { buildAgentShim } from "../helpers/agents";
import { changingSources, wordOf } from "../helpers/changingSources";

beforeAll(buildAgentShim, 60_000);

const LANGUAGES = ["en", "zh-CN"] as const satisfies readonly Language[];

const ITEMS = {
  en: ["brass bell", "canvas sail", "copper kettle", "oak barrel", "signal flag", "wool blanket"],
  "zh-CN": ["黄铜船钟", "帆布船帆", "紫铜水壶", "橡木酒桶", "信号旗帜", "羊毛毯子"],
} as const;

const SHOP = {
  en: {
    prices: "Prices.docx",
    newer: "Prices v2.docx",
    list: (lamp: number) => [
      "Price list of the harbour shop.",
      `The Kestrel lamp costs ${lamp} euros.`,
      "The Heron rope costs 45 euros.",
      ...ITEMS.en.map((item, at) => `A ${item} from the shop on the pier costs ${at + 11} euros.`),
    ],
    terms: ["Terms of delivery.", "Delivery takes 14 days."],
    lamp: "The Kestrel lamp costs 120 euros.",
    rope: "The Heron rope costs 40 euros.",
    delivery: "Delivery takes 14 days.",
    opening: "The shop opens at 9 on Sundays.",
  },
  "zh-CN": {
    prices: "价格表.docx",
    newer: "价格表 2026-12.docx",
    list: (lamp: number) => [
      "港口商店价格表。",
      `红隼灯的价格是${lamp}欧元。`,
      "苍鹭绳的价格是45欧元。",
      ...ITEMS["zh-CN"].map((item, at) => `码头商店出售的${item}价格是${at + 11}欧元。`),
    ],
    terms: ["交货条款。", "交货需要14天。"],
    lamp: "红隼灯的价格是120欧元。",
    rope: "苍鹭绳的价格是40欧元。",
    delivery: "交货需要14天。",
    opening: "商店周日9点开门。",
  },
} as const;

const REPORT = "Report.docx";

async function checkedReport(language: (typeof LANGUAGES)[number]) {
  const shop = SHOP[language];
  const report = [shop.lamp, shop.rope, shop.delivery, shop.opening];
  const folder = await changingSources({
    [shop.prices]: wordOf(shop.list(120)),
    "Terms.docx": wordOf(shop.terms),
  });
  await folder.save(REPORT, wordOf(report));
  await folder.press(await folder.file(REPORT));
  const { row, results } = await folder.shown(REPORT);
  expect(results).toEqual({
    [shop.lamp]: "supported",
    [shop.rope]: "contradicted",
    [shop.delivery]: "supported",
    [shop.opening]: "unsupported",
  });
  expect(row).toMatchObject({ kind: "checked", look: 2 });
  expect(row?.outdated).toBeUndefined();
  const { documentId } = await folder.file(REPORT);
  /** What the card's line rests on: names by whether they were added or changed, by the line they could change. */
  const since = async () => {
    const [state] = await folder.core.checkStates([{ kind: "file", documentId }]);
    if (!state?.targetId) throw new Error("Never checked.");
    const names = new Map((await folder.core.listDocuments()).map(({ id, name }) => [id, name]));
    const found = await folder.core.documentsAddedSinceChecks(state.targetId);
    const { textOf } = await folder.shown(REPORT);
    return Object.fromEntries(
      found.map(({ checkId, documentIds, changed = [] }) => [
        textOf(checkId),
        {
          added: documentIds.map((id) => names.get(id)),
          changed: changed.map((id) => names.get(id)),
        },
      ]),
    );
  };
  return { ...folder, shop, documentId, since };
}

describe.each(LANGUAGES)("A report checked before its price list changed (%s)", (language) => {
  test("All and Home count what is out of date apart from what needs a look, and one press asks only that", async () => {
    const { shop, save, shown, press, file, documentId } = await checkedReport(language);
    await save(shop.prices, wordOf(shop.list(118)));

    const { row, state } = await shown(REPORT);
    // The contradicted line needed a look and still does, out of date or not: it isn't counted twice.
    expect(row).toMatchObject({ kind: "checked", look: 2, outdated: 1 });
    expect(state?.kind).toBe("needs-look");
    if (!row) throw new Error("No row.");
    const step = (look: number) =>
      chooseHomeNextStep({
        note: null,
        file: { documentId, name: "Report", at: "", state: { ...row, look } },
      } as Parameters<typeof chooseHomeNextStep>[0]);
    expect(step(2)).toMatchObject({ kind: "look", count: 2 });
    expect(step(0)).toMatchObject({ kind: "check", count: 1, again: true });

    const asked = await press(await file(REPORT));
    expect([...asked].sort()).toEqual([shop.lamp, shop.rope].sort());
    const after = await shown(REPORT);
    expect(after.results[shop.lamp]).toBe("contradicted");
    expect(after.row).toMatchObject({ look: 3 });
    expect(after.row?.outdated).toBeUndefined();
  });

  test("a newer list beside the old one is named, asks what rests on the old, and shows both figures", async () => {
    const { shop, save, shown, press, file, since, core, document } = await checkedReport(language);
    expect(await since()).toEqual({});
    await save(shop.newer, wordOf(shop.list(118)));
    const added = { added: [(await document(shop.newer)).name], changed: [] };
    expect(await since()).toEqual({
      [shop.lamp]: added,
      [shop.rope]: added,
      [shop.opening]: added,
    });

    expect(await press(await file(REPORT))).toEqual([]);
    const asked = await press(await file(REPORT), { added: true });
    expect([...asked].sort()).toEqual([shop.lamp, shop.rope, shop.opening].sort());
    const after = await shown(REPORT);
    expect(after.results[shop.lamp]).toBe("contradicted");
    expect(after.results[shop.delivery]).toBe("supported");
    const ids = [(await document(shop.prices)).id, (await document(shop.newer)).id];
    expect(after.restsOn(shop.lamp)).toEqual(expect.arrayContaining(ids));
    expect(await since()).toEqual({});
    expect(await core.checkStates([await file(REPORT)])).toMatchObject([{ look: 3 }]);
  });

  test("an unlike file asks only what no Document backed", async () => {
    const { shop, save, press, file, since } = await checkedReport(language);
    await save("Hours.docx", wordOf([shop.opening]));
    expect(await since()).toEqual({ [shop.opening]: { added: ["Hours"], changed: [] } });
    expect(await press(await file(REPORT), { added: true })).toEqual([shop.opening]);
  });

  test("a line not found is asked again once a source's new version may say it", async () => {
    const { shop, save, shown, press, file, since } = await checkedReport(language);
    await save("Terms.docx", wordOf([...shop.terms, shop.opening]));
    expect(await since()).toEqual({ [shop.opening]: { added: [], changed: ["Terms"] } });
    const asked = await press(await file(REPORT), { added: true });
    expect([...asked].sort()).toEqual([shop.delivery, shop.opening].sort());
    expect((await shown(REPORT)).results[shop.opening]).toBe("supported");
    expect(await since()).toEqual({});
  });
});
