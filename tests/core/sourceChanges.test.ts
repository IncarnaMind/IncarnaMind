/** What a checked file says once a Document its results rest on changes, or a newer one joins it. */
import { beforeAll, describe, expect, test } from "vitest";
import type { Language } from "../../src/core/language";
import { closedFor, closedKeys, sinceWords } from "../../src/renderer/src/addedDocuments";
import { checkWords } from "../../src/renderer/src/components/all/itemWords";
import { checkButtonOf } from "../../src/renderer/src/editor/checkButtonState";
import { askedAgain, checkAgainOffer } from "../../src/renderer/src/editor/checkCardStage";
import { chooseHomeNextStep } from "../../src/renderer/src/homeNextStep";
import { type MessageKey, type MessageParams, translate } from "../../src/shared/i18n";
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

  test("a second plain press beside Check again on the line leaves that run all it was asked", async () => {
    const { shop, save, core, press, file } = await checkedReport(language);
    await save(shop.newer, wordOf(shop.list(118)));
    const item = await file(REPORT);
    const run = press(item, { added: true });
    await core.checkItem({ item });
    expect([...(await run)].sort()).toEqual([shop.lamp, shop.rope, shop.opening].sort());
  });

  test("Check again on the line asks all of it also right after a check was stopped", async () => {
    const { shop, save, core, file, since } = await checkedReport(language);
    await save(shop.newer, wordOf(shop.list(118)));
    const item = await file(REPORT);
    await core.checkItem({ item });
    await core.stopItemCheck(item);
    await core.checkItem({ item, added: true });
    await expect.poll(since, { timeout: 30_000 }).toEqual({});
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

  test("with every result out of date it says how many to check again, on All and on the button, never as if unchecked", async () => {
    const { shop, folder } = { shop: SHOP[language], folder: await smallReport(language) };
    await folder.save(shop.prices, wordOf(shop.list(118)));
    const { row, state } = await folder.shown(REPORT);
    const t = (key: MessageKey, params?: MessageParams) => translate(language, key, params);
    const words = {
      en: ["1 to check again", "Check again"],
      "zh-CN": ["1 处待重新核对", "重新核对"],
    };
    const all = checkWords({} as Parameters<typeof checkWords>[0], row, t);
    const button = checkButtonOf(
      {
        state,
        running: null,
        asked: null,
        waiting: false,
        justChecked: false,
        wholeCheck: false,
      },
      t,
      language,
    );
    expect([all?.text, button?.words]).toEqual(words[language]);
    expect(button?.tone).toBe("neutral");
    const stage = { kind: "partly-checked", at: null, edited: 0, sentences: 1 } as const;
    expect(checkAgainOffer(stage, false, 1, null, askedAgain(state))).toEqual({ again: 1 });
  });
});

async function smallReport(language: (typeof LANGUAGES)[number]) {
  const shop = SHOP[language];
  const folder = await changingSources({
    [shop.prices]: wordOf(shop.list(120)),
    "Terms.docx": wordOf(shop.terms),
  });
  await folder.save(REPORT, wordOf([shop.lamp]));
  await folder.press(await folder.file(REPORT));
  return folder;
}

test("the card's line stays closed for a Document as it reads, and opens once it reads otherwise", () => {
  const at = (contentHash: string, readAlike?: string[]) => [
    { id: "a", contentHash, ...(readAlike && { readAlike }) },
  ];
  const added = { added: ["a"], changed: [], pictures: [] };
  const changed = { added: [], changed: ["a"], pictures: [] };
  const pictures = { added: [], changed: [], pictures: ["a"] };
  const closed = new Set(closedKeys(added, at("one") as Parameters<typeof closedKeys>[1]));
  const isClosed = (
    since: Parameters<typeof closedFor>[0],
    now: ReturnType<typeof at>,
    keys: ReadonlySet<string> = closed,
  ) => closedFor(since, now as Parameters<typeof closedFor>[1], keys);
  for (const since of [added, changed, pictures]) {
    expect(isClosed(since, at("one"))).toBe(true);
    expect(isClosed(since, at("two", ["one"]))).toBe(true);
    expect(isClosed(since, at("two"))).toBe(false);
  }
  // As the release before kept it: by id for one added.
  expect(isClosed(added, at("two"), new Set(["a"]))).toBe(true);
  expect(isClosed(changed, at("two"), new Set(["a"]))).toBe(false);
});

test("the card's line names one Document, and counts several by what became of them", () => {
  const documents = [
    { id: "a", name: "Prices v2" },
    { id: "b", name: "Terms" },
  ];
  const says = (language: Language, added: string[], changed: string[], pictures: string[] = []) =>
    sinceWords(
      { added, changed, pictures },
      documents,
      (key, params) => translate(language, key, params),
      language,
    );
  expect([
    says("en", ["a"], []),
    says("en", [], ["b"]),
    says("en", ["a", "b"], []),
    says("en", ["a"], ["b"]),
    says("zh-CN", ["a"], []),
    says("zh-CN", [], ["b"]),
    says("zh-CN", ["a"], ["b"]),
    says("en", [], [], ["b"]),
    says("en", [], [], ["a", "b"]),
    says("en", ["a"], [], ["b"]),
    says("zh-CN", [], [], ["b"]),
  ]).toEqual([
    "“Prices v2” added since these checks",
    "“Terms” changed since these checks",
    "2 Documents added since these checks",
    "2 Documents added or changed since these checks",
    "核对后新增了“Prices v2”",
    "核对后“Terms”有更新",
    "核对之后有 2 个文档新增或更新",
    "Pictures in “Terms” read since these checks",
    "Pictures in 2 Documents read since these checks",
    "2 Documents added or changed since these checks",
    "核对后识别了“Terms”中图片的文字",
  ]);
});
