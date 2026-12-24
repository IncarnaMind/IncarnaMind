import { readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import type { Editor } from "@tiptap/core";
import type { CoreBridge } from "../src/core/api";
import { type MessageKey, translate } from "../src/shared/i18n";
import { buildPdf } from "../tests/helpers/pdf";
import { pictureDeck } from "../tests/helpers/pptx";
import {
  addDocuments,
  checkNote,
  createDataFolder,
  dismissChatSetup,
  launchApp,
  markShownFor,
  motionSettled,
  newMind,
  openCardMenu,
  pointAndClick,
  pointAt,
  removeDataFolder,
  runCommandNamed,
  setLanguage,
  setWindowSize,
  showEveryCheckResult,
  tokenColor,
  useLocalChatModel,
} from "./app";
import { assertNoBuiltInChatModel } from "./ownAiStandIn";

/*
 * The check card shows one thing to decide, and the rest waits behind a click (#2869): one
 * verdict; the sentence once, with the part that needs a look marked in it; that part's reason and
 * one quote with its Location; the card's two buttons and its one ⋯; the parts that are fine
 * folded into one line at the foot, which Show opens in place and Hide folds; one "Checked by me"
 * that signs every Citation of the sentence; and how the check was made under About this check.
 * The checks are written into the page, so no model is involved.
 */

const SCREENSHOTS = process.env.INCARNAMIND_SCREENSHOTS;
const screenshot = async (window: Page, name: string) => {
  if (!SCREENSHOTS) return;
  await motionSettled(window);
  await window.screenshot({ path: join(SCREENSHOTS, `${name}.png`) });
};

const REPORT = buildPdf([
  { lines: ["Northwind Retail Q3 2026 results", "Underlying EBITDA was 96 million."] },
  { lines: ["Summary", "Underlying EBITDA: 96 million"] },
  { lines: ["Stores", "We continued to open new stores across the north of England."] },
]);

const WORDS = {
  en: {
    fact: "Underlying EBITDA was £96 million in the third quarter",
    stores: "the group opened 14 new stores",
    joined: (fact: string, stores: string) => `${fact}, and ${stores}.`,
    contradicted: "Underlying EBITDA was £118 million in the third quarter",
    says: "The Document gives £96 million, not £118 million.",
    long: "Across the north of England, through a quarter in which the weather was poor and footfall fell in most of its regions while its rivals closed shops,",
    quotes: [
      "Underlying EBITDA was £96 million, against £118 million a year earlier.",
      "Underlying EBITDA: £96 million",
      "We continued to open new stores across the north of England.",
    ],
    reason: "The Document says new stores opened this quarter, but gives no number.",
    page: (number: number) => `p. ${number}`,
    nothing: "Northwind Retail plans a listing in Singapore next spring.",
    refused: "The board met eleven times during the year.",
    tooMany: "Store staff numbers rose to 5,200 by September.",
    budget: "Cash conversion was 91% in the half.",
    court: "See Northwind v. Harbour Foods, 512 F.3d 101.",
    differs: "Underlying EBITDA was £90 million in the quarter.",
    single: "Underlying EBITDA was £96 million.",
    replaced: "Net debt fell to £40 million.",
    scan: "The interim dividend was 4.2p a share.",
    unsure: "£96",
    deck: ["Customer service in the fourth quarter", "Average wait by month, Q4"],
    waited: "Customers waited 42 seconds on average for an answer in Q4.",
    survey: "The energy survey counted 472 units across the four cold stores.",
  },
  "zh-CN": {
    fact: "第三季度基础 EBITDA 为 9,600 万英镑",
    stores: "公司同期新开了 14 家门店",
    joined: (fact: string, stores: string) => `${fact}，${stores}。`,
    contradicted: "第三季度基础 EBITDA 为 1.18 亿英镑",
    says: "文档写的是 9,600 万英镑，不是 1.18 亿英镑。",
    long: "在英格兰北部，这个季度天气不好，大部分地区的客流都在下降，竞争对手也在关店，",
    quotes: [
      "基础 EBITDA 为 9,600 万英镑，上年同期为 1.18 亿英镑。",
      "基础 EBITDA：9,600 万英镑",
      "本季度继续在英格兰北部开设新店。",
    ],
    reason: "文档提到本季度新开门店，但没有写数量。",
    page: (number: number) => `第 ${number} 页`,
    nothing: "北风零售计划明年春天在新加坡上市。",
    refused: "董事会全年开会十一次。",
    tooMany: "截至九月门店员工增至 5,200 人。",
    budget: "上半年现金转化率为 91%。",
    court: "参见 Northwind v. Harbour Foods, 512 F.3d 101。",
    differs: "本季度基础 EBITDA 为 9,000 万英镑。",
    single: "基础 EBITDA 为 9,600 万英镑。",
    replaced: "净债务降至 4,000 万英镑。",
    scan: "中期股息为每股 4.2 便士。",
    unsure: "9,600",
    deck: ["客服中心第四季度回顾", "第四季度客户平均等待时间（按月）"],
    waited: "第四季度客户平均等待 42 秒才有人接听。",
    survey: "The energy survey counted 472 units across the four cold stores.",
  },
} as const;

let dataDir: string;
let sources: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(sources);
});

const CHECKED_AT = "2026-11-14T09:30:00.000Z";

type Words = (typeof WORDS)[keyof typeof WORDS];

/** The report added, a Note open, and the window as wide as asked. */
async function launched(language: "en" | "zh-CN", width: number) {
  await writeFile(join(sources, "Northwind Retail Q3 2026 results.pdf"), REPORT);
  const { app, window } = await launchApp(dataDir);
  await dismissChatSetup(window);
  await assertNoBuiltInChatModel(window);
  await setLanguage(window, language);
  await setWindowSize(app, window, width, 900);
  await addDocuments(window, [join(sources, "Northwind Retail Q3 2026 results.pdf")]);
  const [report] = await window.evaluate(() =>
    (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.listDocuments(),
  );
  if (!report) throw new Error("The report wasn't added.");
  await newMind(window);
  const quote = (id: string, text: string, page: number) => ({
    id,
    passageId: `passage-${id}`,
    documentId: report.id,
    documentName: "Northwind Retail · Q3 2026 results",
    contentHash: report.contentHash,
    pageFrom: page,
    pageTo: page,
    location: null,
    quote: text,
    check: "found",
    checkReason: null,
  });
  return { app, window, quote };
}

const part = (
  text: string,
  words: string,
  verdict: string,
  evidence: object[],
  more: Record<string, unknown> = {},
) => {
  const start = text.indexOf(words);
  return {
    span: { start, end: start + words.length },
    kind: "fact",
    verdict,
    evidence,
    says: null,
    unsupported: null,
    calculation: null,
    reason: null,
    detail: null,
    versions: [],
    excluded: [],
    citedCaseUnchecked: false,
    citedCaseFound: false,
    providerId: "anthropic",
    modelId: "claude-haiku-5-5",
    checkedAt: CHECKED_AT,
    ...more,
  };
};

const claimCheck = (id: string, state: string, text: string, extra: Record<string, unknown>) => ({
  type: "claimCheck",
  attrs: {
    id,
    request: "check-1",
    action: "check-against-documents",
    state,
    text,
    evidence: null,
    says: null,
    unsupported: null,
    calculation: null,
    reason: null,
    detail: null,
    providerId: "anthropic",
    modelId: "claude-haiku-5-5",
    citedCaseUnchecked: false,
    citedCaseFound: false,
    scope: { folderId: null, widened: false },
    versions: [],
    excluded: [],
    checkedAt: CHECKED_AT,
    ...extra,
  },
});

async function write(window: Page, paragraphs: object[][]) {
  await window.getByTestId("mind-editor").evaluate(
    (dom, content) => {
      (dom as unknown as { editor: Editor }).editor.commands.setContent(content);
    },
    { type: "doc", content: paragraphs.map((content) => ({ type: "paragraph", content })) },
  );
}

/** The card's words a person sees: nothing a screen reader alone is told. */
const seen = (card: Locator) =>
  card.evaluate((element) => {
    const copy = element.cloneNode(true) as HTMLElement;
    for (const hidden of copy.querySelectorAll('.sr-only, [role="menu"], .claim-quote-menu'))
      hidden.remove();
    return copy.textContent ?? "";
  });

/** The title a person resting the pointer on the middle of `locator` is shown. */
const titleUnder = async (window: Page, locator: Locator) => {
  await pointAt(window, locator);
  return locator.evaluate((element) => {
    const { left, top, width, height } = element.getBoundingClientRect();
    const hit = document.elementFromPoint(left + width / 2, top + height / 2);
    return hit?.closest<HTMLElement>("[title]")?.title ?? null;
  });
};

const count = (text: string, words: string) => text.split(words).length - 1;

/** Nothing in the card reaches past its edge, and the card is inside the window. */
async function nothingClipped(window: Page, card: Locator) {
  const reach = await card.evaluate((element) => {
    const edge = element.getBoundingClientRect();
    return [...element.querySelectorAll<HTMLElement>("p, button, li, span")]
      .filter(
        (each) =>
          each.checkVisibility({ visibilityProperty: true }) &&
          !each.closest('[role="menu"], .sr-only'),
      )
      .map((each) => ({
        what: `${each.tagName} ${each.dataset.testid ?? each.className}`,
        over: each.getBoundingClientRect().right - edge.right,
        cut: each.scrollWidth - each.clientWidth,
        // A Document's name gives way first on its quote's Location line, whole in its title
        // (#3715).
        clamped:
          each.classList.contains("claim-card-sentence") ||
          (each.classList.contains("claim-source-name") && each.title === each.textContent),
      }))
      .filter(({ over, cut, clamped }) => over > 1 || (!clamped && cut > 1));
  });
  expect(reach).toEqual([]);
  const box = await card.boundingBox();
  if (!box) throw new Error("The card isn't laid out.");
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(await window.evaluate(() => globalThis.innerWidth));
}

/** The sentence of two parts, the second found nowhere, citing the first's Passage. */
async function twoParts(
  window: Page,
  words: Words,
  quote: (id: string, text: string, page: number) => object,
) {
  const text = words.joined(words.fact, words.stores);
  const [ebitda, summary, stores] = [
    quote("q-ebitda", words.quotes[0], 1),
    quote("q-summary", words.quotes[1], 2),
    quote("q-stores", words.quotes[2], 3),
  ];
  const mark = claimCheck("two-parts", "unsupported", text, {
    unsupported: { reason: null, covered: words.fact, uncovered: words.stores },
    parts: [
      part(text, words.fact, "supported", [ebitda, summary]),
      part(text, words.stores, "unsupported", [stores], {
        unsupported: { reason: words.reason, covered: null, uncovered: null, found: true },
      }),
    ],
  });
  const at = words.fact.length;
  await write(window, [
    [
      { type: "text", text: text.slice(0, at), marks: [mark] },
      { type: "citation", attrs: { ...ebitda, id: "cited-ebitda" } },
      { type: "text", text: text.slice(at), marks: [mark] },
    ],
  ]);
  return text;
}

for (const [language, width] of [
  ["en", 1440],
  ["zh-CN", 900],
] as const) {
  const t = (key: MessageKey, params?: Record<string, string | number>) =>
    translate(language, key, params);

  test(`a sentence in two parts, one unsupported: one verdict, the part marked, its reason and one quote, two buttons, one ⋯, the other part behind Show (${language}, ${width}px)`, async () => {
    test.setTimeout(180_000);
    const words = WORDS[language];
    const { app, window, quote } = await launched(language, width);
    const text = await twoParts(window, words, quote);
    const card = window.getByTestId("claim-card");
    await pointAndClick(window, window.getByTestId("claim-mark"));
    await expect(card).toHaveAttribute("data-check", "unsupported");
    await motionSettled(window);

    // One verdict line, at the top; no part repeats it.
    await expect(card.locator(".citation-badge")).toHaveCount(1);
    await expect(card.getByTestId("claim-badge")).toHaveText(t("claim.state.unsupported"));
    const rows = card.getByTestId("claim-part");
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).not.toContainText(t("claim.why.unsupported"));
    // The sentence once, its unsupported part marked in the verdict's colours, the rest in meta ink.
    await expect(card.getByTestId("claim-sentence")).toHaveText(`“${text}”`);
    const mark = card.getByTestId("claim-sentence-mark");
    await expect(mark).toHaveCount(1);
    await expect(mark).toHaveText(words.stores);
    await expect(mark).toHaveAttribute("data-tone", "unsupported");
    expect(await mark.evaluate((element) => getComputedStyle(element).boxShadow)).toContain("-2px");
    const shown = await seen(card);
    expect(count(shown, words.stores)).toBe(1);
    expect(count(shown, words.fact)).toBe(1);
    // Its reason in one sentence, and one quote with its Location.
    await expect(rows.first().getByTestId("claim-part-reason")).toHaveText(words.reason);
    const receipts = card.getByTestId("claim-part-receipt");
    await expect(receipts).toHaveCount(1);
    await expect(receipts.first().getByTestId("claim-part-citation")).toHaveText(words.quotes[2]);
    await expect(receipts.first().locator(".claim-quote-where")).toContainText(words.page(3));
    // Two buttons, the first two actions this card has had (a cited sentence whose part found a
    // nearest Passage: Fix the sentence, Remove the mark), and one ⋯.
    const buttons = card.locator(".citation-card-actions button");
    await expect(buttons).toHaveCount(2);
    expect(await buttons.evaluateAll((all) => all.map((each) => each.dataset.testid))).toEqual([
      "claim-fix",
      "claim-remove",
    ]);
    await expect(card.getByTestId("check-menu")).toHaveCount(1);
    // The supported part folds into one line at the foot.
    await expect(card.getByTestId("claim-parts-folded")).toHaveText(
      `${t("claim.parts.folded.one")} · ${t("opinions.show")}`,
    );
    // No status line: how it was checked is under ⋯.
    for (const line of ["claim-checked-in", "claim-checked-by", "claim-limit"])
      await expect(card.getByTestId(line)).toHaveCount(0);
    await nothingClipped(window, card);
    await screenshot(window, `simpler-two-parts-${language}-${width}`);

    // A screen reader is told each part's verdict and reason, in the sentence's order, folded or not.
    await expect(card.getByTestId("claim-parts-read").locator("li")).toHaveText([
      `“${words.fact}” · ${t("claim.state.supported")}`,
      `“${words.stores}” · ${t("claim.why.unsupported")} · ${words.reason}`,
    ]);

    // Show opens the supported part in place with each of its quotes, and Hide folds it, from the
    // keyboard, the focus staying on the control pressed.
    const show = card.getByTestId("claim-parts-show");
    await show.focus();
    for (const round of [1, 2]) {
      await window.keyboard.press("Enter");
      await expect(show).toBeFocused();
      await expect(show).toHaveText(t("claim.parts.hide"));
      await expect(rows).toHaveCount(2);
      await expect(receipts).toHaveCount(3);
      await expect(card.getByTestId("claim-parts-read").locator("li")).toHaveCount(2);
      // Marked in the sentence in its own colour while open; its words aren't written again.
      await expect(card.getByTestId("claim-sentence-mark")).toHaveCount(2);
      await expect(card.getByTestId("claim-sentence-mark").first()).toHaveAttribute(
        "data-tone",
        "found",
      );
      expect(count(await seen(card), words.fact)).toBe(1);
      // The quote it cites already carries its number; the other offers Add as Citation.
      await expect(rows.nth(1).getByTestId("claim-part-already-chip")).toHaveText("1");
      await expect(rows.nth(1).getByTestId("claim-part-add-citation")).toHaveText(
        t("claim.addAsCitation"),
      );
      if (round === 1) {
        await nothingClipped(window, card);
        await screenshot(window, `simpler-shown-${language}-${width}`);
      }
      await window.keyboard.press("Enter");
      await expect(show).toBeFocused();
      await expect(show).toHaveText(t("opinions.show"));
      await expect(rows).toHaveCount(1);
    }

    // One "Checked by me", a row of the ⋯ that ticks (#3715): it signs every Citation of the
    // sentence and opens the folded part in the same press; a second press takes it back.
    const signRow = async (ticked: boolean) => {
      const row = (await openCardMenu(window, card)).getByTestId("sign-off-toggle");
      await expect(row).toHaveText(t("signOff.action"));
      await expect(row).toHaveAttribute("aria-checked", String(ticked));
      return row;
    };
    await pointAndClick(window, await signRow(false));
    await expect(card.getByTestId("claim-signed")).toBeVisible();
    await expect(rows).toHaveCount(2);
    await expect(window.getByTestId("undo-line")).toContainText(
      t("signOff.addedCount", { count: 3 }),
    );
    await expect(card.getByTestId("sign-off-line")).toHaveCount(0);
    await screenshot(window, `simpler-signed-${language}-${width}`);
    await pointAndClick(window, await signRow(true));
    await expect(card.getByTestId("claim-signed")).toHaveCount(0);
    // A quote's own menu still signs it alone, and that quote says so.
    await pointAndClick(window, receipts.first(), { button: "right" });
    await pointAndClick(
      window,
      window.getByRole("menuitemcheckbox", { name: t("signOff.action") }),
    );
    await expect(receipts.first().getByTestId("sign-off-line")).toHaveAttribute(
      "data-state",
      "checked",
    );
    await expect(card.getByTestId("claim-signed")).toHaveCount(0);

    // About this check, under ⋯: where it looked, the model and the time; the arrow keys reach it.
    const menu = await openCardMenu(window, card);
    const about = menu.getByRole("group", { name: t("claim.about") });
    await expect(about.getByTestId("claim-checked-in")).toHaveText(
      t("claim.checkedIn", { scope: t("composer.scope.all") }),
    );
    await expect(about.getByTestId("claim-checked-by")).toContainText("Haiku");
    await window.keyboard.press("End");
    await expect(menu.getByTestId("claim-about-lines")).toBeFocused();
    await nothingClipped(window, card);
    await screenshot(window, `simpler-about-${language}-${width}`);
    await window.keyboard.press("Escape");
    await expect(menu).toBeHidden();
    await app.close();
  });

  test(`two parts that need a look are each marked, with their reasons, in the sentence's order; a long sentence keeps its mark in view (${language}, ${width}px)`, async () => {
    test.setTimeout(180_000);
    const words = WORDS[language];
    const { app, window, quote } = await launched(language, width);
    const text = words.joined(words.contradicted, words.stores);
    const long = `${words.long}${words.joined(words.fact, words.stores)}`;
    const both = claimCheck("both", "contradicted", text, {
      parts: [
        part(text, words.contradicted, "contradicted", [quote("q-ebitda", words.quotes[0], 1)], {
          says: words.says,
        }),
        part(text, words.stores, "unsupported", [quote("q-stores", words.quotes[2], 3)], {
          unsupported: { reason: words.reason, covered: null, uncovered: null, found: true },
        }),
      ],
    });
    const far = claimCheck("long", "unsupported", long, {
      parts: [
        part(long, words.fact, "supported", [quote("q-fact", words.quotes[0], 1)]),
        part(long, words.stores, "unsupported", [quote("q-far", words.quotes[2], 3)], {
          unsupported: { reason: words.reason, covered: null, uncovered: null, found: true },
        }),
      ],
    });
    await write(window, [
      [{ type: "text", text, marks: [both] }],
      [{ type: "text", text: long, marks: [far] }],
    ]);
    const card = window.getByTestId("claim-card");
    const marks = window.getByTestId("claim-mark");
    await expect(marks).toHaveCount(2);

    await pointAndClick(window, marks.first());
    // The verdict is the worst of them.
    await expect(card.getByTestId("claim-badge")).toHaveText(t("claim.state.contradicted"));
    const sentenceMarks = card.getByTestId("claim-sentence-mark");
    await expect(sentenceMarks).toHaveText([words.contradicted, words.stores]);
    expect(await sentenceMarks.evaluateAll((all) => all.map((each) => each.dataset.tone))).toEqual([
      "contradicted",
      "unsupported",
    ]);
    const rows = card.getByTestId("claim-part");
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(0).getByTestId("claim-part-reason")).toHaveText(words.says);
    await expect(rows.nth(1).getByTestId("claim-part-reason")).toHaveText(words.reason);
    await expect(card.getByTestId("claim-part-receipt")).toHaveCount(2);
    await expect(card.getByTestId("claim-parts-folded")).toHaveCount(0);
    await nothingClipped(window, card);
    await screenshot(window, `simpler-two-looks-${language}-${width}`);
    await window.keyboard.press("Escape");
    await expect(card).toHaveCount(0);

    // A long sentence: the two-line cut starts it later, after "…", so its mark stays in view.
    await pointAndClick(window, marks.nth(1));
    const sentence = card.getByTestId("claim-sentence");
    await expect(sentence).toContainText("…");
    // The card grows in from its mark: both edges are read once it is at rest, in one frame.
    await motionSettled(window);
    const edges = await sentence.evaluate((element) => {
      const mark = element.querySelector('[data-testid="claim-sentence-mark"]');
      return mark
        ? {
            line: element.getBoundingClientRect().bottom,
            marked: mark.getBoundingClientRect().bottom,
          }
        : null;
    });
    if (!edges) throw new Error("The sentence has no mark.");
    expect(edges.marked).toBeLessThanOrEqual(edges.line + 1);
    expect(
      await sentence.evaluate((element) => {
        const height = Number.parseFloat(getComputedStyle(element).lineHeight);
        return Math.round(element.getBoundingClientRect().height / height);
      }),
    ).toBeLessThanOrEqual(2);
    await screenshot(window, `simpler-long-${language}-${width}`);
    await app.close();
  });

  test(`a sentence whose every part is supported: the verdict, the sentence, one quote, its Location with its number and a count of more, and nothing else (${language}, ${width}px)`, async () => {
    test.setTimeout(180_000);
    const words = WORDS[language];
    const { app, window, quote } = await launched(language, width);
    const text = `${words.fact}${language === "en" ? "." : "。"}`;
    const ebitda = quote("q-ebitda", words.quotes[0], 1);
    const fine = claimCheck("fine", "supported", text, {
      parts: [
        part(text, words.fact, "supported", [ebitda, quote("q-summary", words.quotes[1], 2)]),
      ],
    });
    await write(window, [
      [
        { type: "text", text: text.slice(0, -1), marks: [fine] },
        { type: "citation", attrs: { ...ebitda, id: "cited-ebitda" } },
        { type: "text", text: text.slice(-1), marks: [fine] },
      ],
    ]);
    const card = window.getByTestId("claim-card");
    await markShownFor(window, window.getByTestId("claim-mark"));
    await pointAndClick(window, window.getByTestId("claim-mark"));
    await expect(card.getByTestId("claim-badge")).toHaveText(t("claim.state.supported"));
    // The sentence isn't repeated: the Note outlines it while its card is open (#3715).
    await expect(card.getByTestId("claim-sentence")).toHaveCount(0);
    const receipts = card.getByTestId("claim-part-receipt");
    await expect(receipts).toHaveCount(1);
    await expect(receipts.first().getByTestId("claim-part-already-chip")).toHaveText("1");
    const more = receipts.first().getByTestId("claim-part-more");
    await expect(more).toHaveText(t("claim.parts.more", { count: "1" }));
    // No part list, no status line, no button: one "Checked by me" for its Citations.
    await expect(card.getByTestId("claim-parts-folded")).toHaveCount(0);
    await expect(card.locator(".citation-card-actions")).toHaveCount(0);
    for (const line of ["claim-checked-in", "claim-checked-by", "claim-limit", "claim-reason"])
      await expect(card.getByTestId(line)).toHaveCount(0);
    await nothingClipped(window, card);
    await screenshot(window, `simpler-fine-${language}-${width}`);
    // The one "Checked by me" is a row of the card's ⋯ that ticks (#3715), not ticked yet.
    const sign = (await openCardMenu(window, card)).getByTestId("sign-off-toggle");
    await expect(sign).toHaveCount(1);
    await expect(sign).toHaveText(t("signOff.action"));
    await expect(sign).toHaveAttribute("aria-checked", "false");
    await window.keyboard.press("Escape");
    await expect(sign).toBeHidden();
    // The count opens the other quote, and folds it again, keeping the focus.
    await more.focus();
    await window.keyboard.press("Enter");
    await expect(receipts).toHaveCount(2);
    await expect(more).toBeFocused();
    await window.keyboard.press("Enter");
    await expect(receipts).toHaveCount(1);
    // Its limit is said where the check is explained: About this check. Its quote opens the page,
    // so its ⋯ holds About this check alone; a ✓ of one quote has Open the page there.
    const menu = await openCardMenu(window, card);
    await expect(menu.getByTestId("claim-limit")).toHaveText(t("claim.limit"));
    await expect(
      menu.locator('[role="menuitem"]:not([data-testid="claim-about-lines"])'),
    ).toHaveCount(0);
    await window.keyboard.press("Escape");
    await expect(menu).toBeHidden();
    await window.keyboard.press("Escape");
    await expect(card).toHaveCount(0);
    await app.close();
  });

  test(`every reason is one style, and a focus ring never covers or touches the text beside it (${language}, ${width}px)`, async () => {
    test.setTimeout(180_000);
    const words = WORDS[language];
    const { app, window, quote } = await launched(language, width);
    await twoParts(window, words, quote);
    const others = {
      nothing: claimCheck("nothing", "unsupported", words.nothing, {}),
      refused: claimCheck("refused", "not-checked", words.refused, { reason: "refused" }),
      tooMany: claimCheck("tooMany", "not-checked", words.tooMany, { reason: "too-many" }),
      budget: claimCheck("budget", "not-checked", words.budget, { reason: "read-budget" }),
      court: claimCheck("court", "unsupported", words.court, { citedCaseUnchecked: true }),
      differs: claimCheck("differs", "unsupported", words.differs, {
        evidence: quote("q-differs", words.quotes[0], 1),
      }),
      single: claimCheck("single", "supported", words.single, {
        evidence: quote("q-single", words.quotes[1], 2),
      }),
      replaced: claimCheck("replaced", "supported", words.replaced, {
        evidence: quote("q-newer", words.quotes[1], 2),
        replaced: [quote("q-older", words.quotes[0], 1)],
      }),
      scan: claimCheck("scan", "not-checked", words.scan, {
        reason: "unsure-word",
        detail: words.unsure,
        evidence: { ...quote("q-scan", words.quotes[0], 1), unsure: [words.unsure] },
      }),
    };
    await window.getByTestId("mind-editor").evaluate(
      (dom, paragraphs) => {
        const editor = (dom as unknown as { editor: Editor }).editor;
        editor.commands.insertContentAt(
          editor.state.doc.content.size,
          paragraphs.map((content) => ({ type: "paragraph", content })),
        );
      },
      Object.entries(others).map(([, mark]) => [
        { type: "text", text: mark.attrs.text, marks: [mark] },
      ]),
    );
    const card = window.getByTestId("claim-card");
    // Each card opens from the keyboard, with the caret in its sentence: a Supported sentence
    // shows no mark by default, and the pointer never rests over another sentence's mark.
    const open = async (words: string) => {
      await window.getByTestId("mind-editor").evaluate((dom, sentence) => {
        const editor = (dom as unknown as { editor: Editor }).editor;
        let at = -1;
        editor.state.doc.descendants((node, pos) => {
          if (at < 0 && node.isText && node.text?.includes(sentence)) at = pos + 1;
        });
        editor.chain().focus().setTextSelection(at).scrollIntoView().run();
      }, words);
      await window.keyboard.press("ControlOrMeta+Shift+K");
      await expect(card).toBeVisible();
      await expect.poll(() => card.getAttribute("aria-label")).toContain(words.slice(0, 12));
      await motionSettled(window);
    };
    const close = async () => {
      await window.keyboard.press("Escape");
      await expect(card).toHaveCount(0);
    };
    const style = (locator: Locator) =>
      locator.evaluate((element) => {
        const { fontSize, color } = getComputedStyle(element);
        return { fontSize, color };
      });
    /** How far the control's focus ring keeps from the nearest text a person sees beside it. */
    const ringRoom = (locator: Locator) =>
      locator.evaluate((element) => {
        (element as HTMLElement).focus({ focusVisible: true } as FocusOptions);
        const ring = getComputedStyle(element);
        const grow = Number.parseFloat(ring.outlineOffset) + Number.parseFloat(ring.outlineWidth);
        const box = element.getBoundingClientRect();
        const card = element.closest('[data-testid="claim-card"]');
        if (!card) return null;
        const walker = document.createTreeWalker(card, NodeFilter.SHOW_TEXT);
        let room = Number.POSITIVE_INFINITY;
        let nearest = "";
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          const parent = node.parentElement;
          if (!parent || element.contains(node) || !node.textContent?.trim()) continue;
          if (
            parent.closest(".sr-only, [role='menu'], .claim-quote-menu") ||
            !parent.checkVisibility({ visibilityProperty: true })
          )
            continue;
          // A separator's dot is drawn in the gap before its part and clipped where the part
          // starts a line (MetaLine): there no one sees it.
          const part = parent.classList.contains("meta-dot") ? parent.parentElement : null;
          const row = part?.parentElement;
          if (part && row) {
            const start =
              row.getBoundingClientRect().left +
              Number.parseFloat(getComputedStyle(row).paddingLeft);
            if (part.getBoundingClientRect().left - start < 1) continue;
          }
          // From the first to the last character a person sees, the spaces around a separator's
          // dot being no ink; and each line one em tall about its middle, as a fallback font's
          // taller box around a curly quote is no ink either. A dot alone is its middle: a
          // fallback font sets it in a full-width box.
          const words = node.textContent ?? "";
          const range = document.createRange();
          range.setStart(node, words.search(/\S/));
          range.setEnd(node, words.trimEnd().length);
          const em = Number.parseFloat(getComputedStyle(parent).fontSize);
          const dot = words.trim() === "·";
          for (const line of Array.from(range.getClientRects())) {
            const middle = (line.top + line.bottom) / 2;
            const centre = (line.left + line.right) / 2;
            const left = dot ? centre - em * 0.15 : line.left;
            const right = dot ? centre + em * 0.15 : line.right;
            const across = Math.max(box.left - grow - right, left - box.right - grow);
            const down = Math.max(
              box.top - grow - (middle + em / 2),
              middle - em / 2 - box.bottom - grow,
            );
            if (Math.max(across, down) < room) {
              room = Math.max(across, down);
              nearest = words.trim();
            }
          }
        }
        return { shown: element.matches(":focus-visible"), room, nearest };
      });

    // The reason of a part, of a court decision, of a stopped read and of what a Passage says
    // otherwise: the card's own size, in its secondary ink. What is wrong with a whole sentence is
    // the line under its verdict, larger and in ink, and where no passage was found is a quiet
    // line of its own (#3715).
    await open(words.fact);
    const reason = await style(card.getByTestId("claim-part-reason"));
    const quoted = await ringRoom(card.getByTestId("claim-part-citation"));
    expect(quoted?.shown).toBe(true);
    expect(quoted?.room, `a part's quote, nearest "${quoted?.nearest}"`).toBeGreaterThan(0);
    const partSource = card.getByTestId("claim-part-source");
    const accentColor = await tokenColor(window, "--color-accent");
    await expect
      .poll(() => partSource.evaluate((el) => getComputedStyle(el).color))
      .toBe(accentColor);
    await pointAt(window, card.getByTestId("claim-part-citation"));
    await expect
      .poll(() => partSource.evaluate((el) => getComputedStyle(el).textDecorationLine))
      .toContain("underline");
    // The button lies over the source line, whose name may be cut: its title says the name whole.
    expect(await titleUnder(window, partSource)).toBe(
      `${t("citation.open.page")} · ${await partSource.getAttribute("title")}`,
    );
    await pointAt(window, partSource);
    await expect
      .poll(() => partSource.evaluate((el) => getComputedStyle(el).textDecorationLine))
      .toContain("underline");
    await close();
    const problem = { fontSize: "14px", color: await tokenColor(window, "--color-ink") };
    const quiet = { fontSize: "12px", color: await tokenColor(window, "--color-ink-meta") };
    const lines: [keyof typeof others, string, string | null, typeof reason][] = [
      ["refused", "claim-reason", null, problem],
      ["nothing", "claim-nothing", null, quiet],
      ["court", "claim-court-decision", null, reason],
      ["tooMany", "claim-reason", "claim-check-now", problem],
      ["budget", "claim-read-stopped", null, reason],
      ["differs", "claim-differs", "claim-open-quote", reason],
    ];
    for (const [id, line, control, expected] of lines) {
      await open(others[id].attrs.text);
      expect(await style(card.getByTestId(line)), `${id}'s reason`).toEqual(expected);
      if (control) {
        const room = await ringRoom(card.getByTestId(control));
        expect(room?.shown).toBe(true);
        expect(room?.room, `${id}: ${control}'s ring, nearest "${room?.nearest}"`).toBeGreaterThan(
          0,
        );
      }
      await screenshot(window, `simpler-reason-${id}-${language}-${width}`);
      await close();
    }

    // A ✓ of one quote, not in parts: no button, Open the page first under its ⋯, and the source
    // line under the clickable quote reads in the link colour, underlines when hovering either the
    // quote or the source line, and opens the source on click (#4933).
    await open(words.single);
    await expect(card.locator(".citation-card-actions button")).toHaveCount(0);
    const linkColor = await tokenColor(window, "--color-accent");
    const quoteSource = card.getByTestId("claim-source");
    const quotePlace = card.locator(".claim-source-place-text");
    const quoteButton = card.getByTestId("claim-open-quote");
    await expect
      .poll(() => quoteSource.evaluate((el) => getComputedStyle(el).color))
      .toBe(linkColor);
    await expect
      .poll(() => quotePlace.evaluate((el) => getComputedStyle(el).color))
      .toBe(linkColor);
    await window.mouse.move(0, 0);
    await expect
      .poll(() => quoteSource.evaluate((el) => getComputedStyle(el).textDecorationLine))
      .toBe("none");
    await pointAt(window, quoteButton);
    await expect
      .poll(() => quoteSource.evaluate((el) => getComputedStyle(el).textDecorationLine))
      .toContain("underline");
    await expect
      .poll(() => quotePlace.evaluate((el) => getComputedStyle(el).textDecorationLine))
      .toContain("underline");
    await pointAt(window, quoteSource);
    await expect
      .poll(() => quoteSource.evaluate((el) => getComputedStyle(el).textDecorationLine))
      .toContain("underline");
    await expect
      .poll(() => quotePlace.evaluate((el) => getComputedStyle(el).textDecorationLine))
      .toContain("underline");
    // The button lies over the source line, whose name may be cut: its title says the name whole.
    expect(await titleUnder(window, quoteSource)).toBe(
      `${t("citation.open.page")} · ${await quoteSource.getAttribute("title")}`,
    );
    const menu = await openCardMenu(window, card);
    await expect(menu.getByRole("menuitem").first()).toHaveAttribute("data-testid", "claim-open");
    await window.keyboard.press("Escape");
    await expect(menu).toBeHidden();
    await close();

    // An older quote kept on the card says its Document whole too.
    await open(words.replaced);
    const older = card.getByTestId("claim-replaced-source");
    expect(await titleUnder(window, older)).toBe(
      `${t("citation.open.page")} · ${await older.getAttribute("title")}`,
    );
    await close();

    // A word the scan may have misread says so under the pointer, and still opens the source.
    await open(words.scan);
    const unsure = card.getByTestId("citation-unsure-word");
    await expect(unsure).toHaveText([words.unsure]);
    expect(await titleUnder(window, unsure)).toBe(t("citation.scan.unsureWord"));
    const scanSource = card.getByTestId("claim-source");
    expect(await titleUnder(window, scanSource)).toBe(
      `${t("citation.open.page")} · ${await scanSource.getAttribute("title")}`,
    );
    await pointAndClick(window, unsure);
    await expect(window.getByTestId("viewer")).toBeVisible();
    await app.close();
  });
}

for (const language of ["en", "zh-CN"] as const) {
  const t = (key: MessageKey) => translate(language, key);

  // protects=each way on from a result works at the press: the slide with the picture no check read opens, Cut takes the unsupported part out from the card and from ⌘K with one Undo each, a result with no reason is checked again, a scanner's own text opens its page and the working unfolds (#332); fails_when=a press changes nothing, opens another place, or Undo leaves half of it; no_claim=the verdicts, which are written into the page.
  test(`the card's quieter ways on do what they say (${language}, 1024px)`, async () => {
    test.setTimeout(180_000);
    const words = WORDS[language];
    const scan = readFileSync(join(__dirname, "../tests/fixtures/scans/en-clean.jpg"));
    const files = ["Northwind Retail.pdf", "Customer service.pptx", "Energy survey.pdf"].map(
      (name) => join(sources, name),
    );
    const [report = "", deck = "", survey = ""] = files;
    await writeFile(report, REPORT);
    await writeFile(deck, pictureDeck(words.deck));
    // Under 100 characters a page counts as a scan still to be read, not as a scanner's own text.
    const surveyLines = [
      "Energy survey 2025, carried out for the depot by the site engineers.",
      words.survey,
      "Every meter was read twice, in January and again in July of the year.",
    ];
    await writeFile(survey, buildPdf([{ scan, invisibleText: true, lines: surveyLines }]));
    const { app, window } = await launchApp(dataDir, { fakeChat: true });
    await dismissChatSetup(window);
    await useLocalChatModel(window);
    await setLanguage(window, language);
    await setWindowSize(app, window, 1024, 768);
    await addDocuments(window, files);
    const documents = await window.evaluate(() =>
      (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.listDocuments(),
    );
    const quote = (id: string, name: string, text: string) => {
      const of = documents.find((each) => each.name === name);
      if (!of) throw new Error(`${name} wasn't added.`);
      return {
        id,
        passageId: `passage-${id}`,
        documentId: of.id,
        documentName: name,
        contentHash: of.contentHash,
        pageFrom: 1,
        pageTo: 1,
        location: null,
        quote: text,
        check: "found",
        checkReason: null,
      };
    };
    const card = window.getByTestId("claim-card");
    const editor = window.getByTestId("mind-editor");
    const mark = window.getByTestId("claim-mark");

    // Nothing backs the sentence, and the slide that may is named: Open shows it.
    await newMind(window);
    await write(window, [[{ type: "text", text: words.waited }]]);
    await checkNote(window);
    await expect(mark).toHaveAttribute("data-check", "unsupported", { timeout: 30_000 });
    await pointAndClick(window, mark);
    await screenshot(window, `ways-on-picture-${language}`);
    await pointAndClick(window, card.getByTestId("claim-picture-open"));
    const viewer = window.getByTestId("viewer");
    await expect(viewer.getByTestId("viewer-slide").nth(1)).toBeInViewport();

    // Cut takes out the part the Citation doesn't back, from the card and from ⌘K.
    await newMind(window);
    const text = words.joined(words.fact, words.stores);
    const cited = quote("q-cut", "Northwind Retail", "Underlying EBITDA was 96 million.");
    const partly = claimCheck("cut", "unsupported", text, {
      unsupported: { reason: null, covered: words.fact, uncovered: words.stores },
    });
    await write(window, [
      [
        { type: "text", text: words.fact, marks: [partly] },
        { type: "citation", attrs: cited },
        { type: "text", text: text.slice(words.fact.length), marks: [partly] },
      ],
    ]);
    await pointAndClick(window, mark);
    await expect(card.getByTestId("claim-cut")).toHaveText(t("claim.cutUnsupported"));
    await screenshot(window, `ways-on-cut-${language}`);
    await pointAndClick(window, card.getByTestId("claim-cut"));
    await expect(editor).not.toContainText(words.stores);
    await expect(editor).toContainText(words.fact);
    await expect(editor.getByTestId("citation")).toHaveCount(1);
    await window.keyboard.press("ControlOrMeta+z");
    await expect(editor).toContainText(words.stores);
    await expect(mark).toHaveAttribute("data-check", "unsupported");
    await pointAndClick(window, mark);
    await window.keyboard.press("Escape");
    await expect(card).toHaveCount(0);
    await runCommandNamed(window, "check.cutUnsupported", "claim.cutUnsupported");
    await expect(editor).not.toContainText(words.stores);
    await window.keyboard.press("ControlOrMeta+z");
    await expect(editor).toContainText(words.stores);

    // A result that gives no reason says so, and checks the sentence again.
    const bare = claimCheck("bare", "unsupported", `${words.fact}.`, {});
    await write(window, [
      [
        { type: "text", text: words.fact, marks: [bare] },
        { type: "citation", attrs: quote("q-bare", "Northwind Retail", "Underlying EBITDA") },
        { type: "text", text: ".", marks: [bare] },
      ],
    ]);
    await pointAndClick(window, mark);
    await expect(card.getByTestId("claim-no-reason")).toContainText(
      t("claim.unsupported.noReason"),
    );
    await screenshot(window, `ways-on-no-reason-${language}`);
    await pointAndClick(window, card.getByTestId("claim-no-reason-check"));
    await expect(mark).not.toHaveAttribute("data-claim", "bare", { timeout: 30_000 });
    // No AI is connected here, so the check ends with nothing to say.
    await expect(mark).toHaveAttribute("data-check", "not-checked", { timeout: 30_000 });
    await window.keyboard.press("Escape");
    await expect(card).toHaveCount(0);

    // A quote of a scanner's own text opens its page, and how the figure was worked out unfolds.
    const surveyed = quote("q-survey", "Energy survey", words.survey);
    await write(window, [
      [
        {
          type: "text",
          text: words.survey,
          marks: [
            claimCheck("survey", "supported", words.survey, {
              evidence: surveyed,
              parts: [
                {
                  span: { start: 0, end: words.survey.length },
                  kind: "fact",
                  verdict: "supported",
                  reason: null,
                  evidence: [surveyed],
                  says: null,
                  unsupported: null,
                  calculation: null,
                  detail: null,
                  versions: [],
                  excluded: [],
                  citedCaseUnchecked: false,
                  citedCaseFound: false,
                  working: {
                    title: "Units",
                    code: "print(4 * 118)",
                    rows: [{ citation: surveyed, range: "A2:A5", count: 4 }],
                    ranAt: CHECKED_AT,
                  },
                },
              ],
            }),
          ],
        },
      ],
    ]);
    await showEveryCheckResult(window);
    await pointAndClick(window, mark);
    const working = card.getByTestId("claim-working");
    await expect(working.locator("code")).toBeHidden();
    await pointAndClick(window, working.locator("summary"));
    await expect(working.locator("code")).toHaveText("print(4 * 118)");
    await expect(working).toContainText("A2:A5");
    await screenshot(window, `ways-on-working-${language}`);
    await pointAndClick(window, card.getByTestId("scanners-text-open"));
    await expect(
      window.getByTestId("viewer").locator("[data-quote-highlight]").first(),
    ).toBeVisible();
    await app.close();
  });
}
