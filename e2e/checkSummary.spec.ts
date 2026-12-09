import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { Editor } from "@tiptap/core";
import type { CoreBridge } from "../src/core/api";
import { translate } from "../src/shared/i18n";
import { buildPdf } from "../tests/helpers/pdf";
import {
  addDocuments,
  checkCard,
  createDataFolder,
  dismissChatSetup,
  launchApp,
  newMind,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "./app";
import { assertNoBuiltInChatModel, connectOwnAiStandIn } from "./ownAiStandIn";

/*
 * The card counts sentences, each once, by its one state (#2831): what needs a look, what is
 * supported and what isn't checked, each a row a click moves to (#2313), and no row of Citations.
 * "All supported" shows only when nothing is left, at the card's head, its line counting the
 * sentences in place of a supported row (#3840). A sentence not checked keeps a quiet ring on the
 * page and opens from the card's row for it or from ⇧⌘K too. The checks are written into the
 * page, so no model is involved.
 */

const TIDES = buildPdf([
  { lines: ["Harbour times", "Harbours publish the times of high water every 12 months."] },
]);

const WORDS = {
  en: {
    label: "Checks",
    allChecked: "All supported",
    supported: "4 supported",
    fourChecked: "4 sentences checked",
    allSupported: "2 sentences checked",
    lookOnly: "2 supported",
    twoLook: "2 need a look",
    needLookRow: "1 needs a look",
    toCheck: "1 not checked yet",
    cantCheck: "1 can’t be checked",
    sentences: {
      cited: "Harbours publish the times of high water every 12 months.",
      uncited: [
        "Spring tides rise twice a day.",
        "Gulls fly inland at dawn.",
        "The pier opens at six.",
      ],
      contradicted: "The agreement says the facilities end in 2027.",
      notFound: "Ferries run twice a day.",
      notChecked: "The model was not able to check this one.",
      cantCheck: "The lease is held inside a separate folder.",
      unsupported: "Staff may work from home two days a week.",
      allChecked: "The lighthouse lights every night.",
    },
  },
  "zh-CN": {
    label: "核对结果",
    allChecked: "全部有依据",
    supported: "4 句有依据",
    fourChecked: "核对 4 句",
    allSupported: "核对 2 句",
    lookOnly: "2 句有依据",
    twoLook: "2 句需要留意",
    needLookRow: "1 句需要留意",
    toCheck: "1 句未核对",
    cantCheck: "1 句无法核对",
    sentences: {
      cited: "港口每 12 个月公布一次高潮时间。",
      uncited: ["春潮每天涨两次。", "海鸥天亮时飞往内陆。", "码头六点开门。"],
      contradicted: "协议规定这些贷款在 2027 年到期。",
      notFound: "渡轮每天开两班。",
      notChecked: "模型这次没能核对这一句。",
      cantCheck: "这份租约存放在单独的文件夹里。",
      unsupported: "员工每周可以在家办公两天。",
      allChecked: "岸边的灯塔每晚亮起。",
    },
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

const checked = (id: string, state: string, text: string, extra: Record<string, unknown> = {}) => ({
  type: "text",
  text,
  marks: [
    {
      type: "claimCheck",
      attrs: {
        id,
        request: "check-1",
        action: "check-against-documents",
        state,
        text,
        scope: { folderId: null, widened: false },
        versions: [],
        excluded: [],
        checkedAt: "2026-10-22T09:00:00.000Z",
        ...extra,
      },
    },
  ],
});
const paragraph = (...content: object[]) => ({ type: "paragraph", content });
const passageOf = (document: { id?: string; contentHash?: string } | undefined) => ({
  passageId: "passage-1",
  documentId: document?.id,
  documentName: "Tides",
  contentHash: document?.contentHash,
  pageFrom: 1,
  pageTo: 1,
  location: null,
  quote: "Harbours publish the times of high water every 12 months.",
  check: "found",
  checkReason: null,
});

for (const language of ["en", "zh-CN"] as const) {
  const words = WORDS[language];
  const { sentences } = words;
  test(`the card's summary names what is left, in its rows' words, and says everything checked only then (${language})`, async () => {
    test.setTimeout(180_000);
    await writeFile(join(sources, "Tides.pdf"), TIDES);
    const { app, window } = await launchApp(dataDir);
    await dismissChatSetup(window);
    await assertNoBuiltInChatModel(window);
    await setLanguage(window, language);
    await setWindowSize(app, window, 900, 900);
    await addDocuments(window, [join(sources, "Tides.pdf")]);
    const [tides] = await window.evaluate(() =>
      (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.listDocuments(),
    );
    const passage = passageOf(tides);
    const citation = (attrs: Record<string, unknown>) => ({
      type: "citation",
      attrs: { ...passage, ...attrs },
    });

    await newMind(window);
    const editor = window.getByTestId("mind-editor");
    const insert = (content: object[]) =>
      editor.evaluate((dom, nodes) => {
        (dom as unknown as { editor: Editor }).editor.commands.insertContentAt(
          (dom as unknown as { editor: Editor }).editor.state.doc.content.size,
          nodes,
        );
      }, content);
    // A note from an Answer: one sentence that cites, three that don't (#1941).
    await insert([
      paragraph(
        checked("check-1", "supported", sentences.cited, { evidence: passage }),
        citation({}),
      ),
      paragraph(checked("check-2", "supported", sentences.uncited[0] ?? "", { evidence: passage })),
      paragraph(checked("check-3", "supported", sentences.uncited[1] ?? "", { evidence: passage })),
      paragraph(checked("check-4", "supported", sentences.uncited[2] ?? "", { evidence: passage })),
    ]);
    const card = await checkCard(window);
    // One noun, sentence, from the head through the rows: four supported, cited or not, counted
    // once on the line under All supported, and a supported sentence with no Citation counts as
    // done (#2831, #3840).
    await expect(card).toHaveAccessibleName(words.label);
    const head = card.getByTestId("check-card-head");
    await expect(head).toHaveAttribute("data-stage", "clean");
    await expect(head).toContainText(words.allChecked);
    await expect(card.getByTestId("check-card-line")).toContainText(words.fourChecked);
    await expect(card.getByTestId("mind-health").getByTestId("health-supported")).toHaveCount(0);
    await expect(card.getByTestId("health-noCitation")).toHaveCount(0);
    await expect(card.getByTestId("health-found")).toHaveCount(0);

    // A contradicted sentence and one whose Citation isn't found each need a look, in one row.
    await insert([
      paragraph(
        checked("check-5", "contradicted", sentences.contradicted, {
          evidence: passage,
          says: "The agreement says the facilities end on 14 February 2029.",
        }),
      ),
      paragraph(
        checked("check-6", "supported", sentences.notFound, { evidence: passage }),
        citation({ check: "not-found", checkReason: "quote-not-on-pages" }),
      ),
    ]);
    await expect(card.getByTestId("health-look")).toContainText(words.twoLook);
    await expect(card.getByTestId("health-supported")).toContainText(words.supported);
    await expect(head).toHaveAttribute("data-stage", "done");

    // A claim no check covers yet is named in "not checked yet", apart from one a check can't settle (#3270).
    await insert([
      paragraph(checked("check-7", "not-checked", sentences.notChecked, { reason: "refused" })),
      paragraph(checked("check-8", "not-checked", sentences.cantCheck, { reason: "kept-inside" })),
    ]);
    await expect(card.getByTestId("health-supported")).toContainText(words.supported);
    // Each count shows once in the card: waiting and uncheckable sit in their own rows (#2313, #3270).
    await expect(card.getByTestId("health-toCheck")).toContainText(words.toCheck);
    await expect(card.getByText(words.toCheck, { exact: true })).toHaveCount(1);
    await expect(card.getByTestId("health-cantCheck")).toContainText(words.cantCheck);
    await expect(card.getByText(words.cantCheck, { exact: true })).toHaveCount(1);
    // On the page it keeps the quiet grey ring, so it never looks like a Supported one (#3358).
    const ring = window.locator('[data-testid="claim-mark"][data-claim="check-7"]');
    await expect(ring).toBeVisible();
    await expect(ring.locator("svg")).toHaveCount(1);

    // Its card still opens from the card's row for the claims not checked yet.
    await pointAndClick(window, card.getByTestId("health-toCheck"));
    const claimCard = window.getByTestId("claim-card");
    await expect(claimCard).toHaveAttribute("data-check", "not-checked");
    await expect.poll(() => claimCard.getAttribute("aria-label")).toContain(sentences.notChecked);
    await window.keyboard.press("Escape");
    await expect(claimCard).toHaveCount(0);

    // And from ⇧⌘K, with the cursor in its sentence.
    const line = editor.locator(":scope > p").filter({ hasText: sentences.notChecked });
    await pointAndClick(window, line);
    await expect(editor).toBeFocused();
    await window.keyboard.press("ControlOrMeta+Shift+KeyK");
    await expect(claimCard).toHaveAttribute("data-check", "not-checked");
    await expect.poll(() => claimCard.getAttribute("aria-label")).toContain(sentences.notChecked);
    await window.keyboard.press("Escape");
    await expect(claimCard).toHaveCount(0);

    // The rows hold at the widest window too.
    await setWindowSize(app, window, 1600, 900);
    const wide = await checkCard(window);
    await expect(wide.getByTestId("health-supported")).toContainText(words.supported);
    const box = await wide.boundingBox();
    expect(box).not.toBeNull();
    if (box) {
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(1600);
    }
    await window.keyboard.press("Escape");
    await expect(wide).toHaveCount(0);

    // All supported, and only then: every claim holds and every one cites.
    await newMind(window);
    const clean = window.getByTestId("mind-editor");
    await clean.evaluate(
      (dom, content) => {
        (dom as unknown as { editor: Editor }).editor.commands.insertContentAt(0, content);
      },
      [
        paragraph(
          checked("clean-1", "supported", sentences.cited, { evidence: passage }),
          citation({}),
        ),
        paragraph(
          checked("clean-2", "supported", sentences.allChecked, { evidence: passage }),
          citation({}),
        ),
      ],
    );
    const allCard = await checkCard(window);
    await expect(allCard.getByTestId("check-card-head")).toContainText(words.allChecked);
    await expect(allCard.getByTestId("check-card-line")).toContainText(words.allSupported);
    await expect(allCard.getByTestId("mind-health").getByTestId("health-supported")).toHaveCount(0);
    await window.keyboard.press("Escape");
    await expect(allCard).toHaveCount(0);

    // A Needs a look with everything else checked: one row each.
    await newMind(window);
    const looking = window.getByTestId("mind-editor");
    await looking.evaluate(
      (dom, content) => {
        (dom as unknown as { editor: Editor }).editor.commands.insertContentAt(0, content);
      },
      [
        paragraph(
          checked("look-1", "supported", sentences.cited, { evidence: passage }),
          citation({}),
        ),
        paragraph(
          checked("look-2", "supported", sentences.allChecked, { evidence: passage }),
          citation({}),
        ),
        paragraph(checked("look-3", "unsupported", sentences.unsupported)),
      ],
    );
    const looked = await checkCard(window);
    await expect(looked.getByTestId("health-supported")).toContainText(words.lookOnly);
    await expect(looked.getByTestId("health-look")).toContainText(words.needLookRow);
    await expect(looked.getByTestId("check-card-head")).toHaveAttribute("data-stage", "done");
    await app.close();
  });
}

test("Check again on a Note whose checks keep no time says nothing changed, with Check every sentence again; a writer's own view keeps the card from saying All supported (#3756, #3840)", async () => {
  test.setTimeout(180_000);
  await writeFile(join(sources, "Tides.pdf"), TIDES);
  const { app, window } = await launchApp(dataDir);
  await dismissChatSetup(window);
  await assertNoBuiltInChatModel(window);
  await setWindowSize(app, window, 1440, 900);
  await addDocuments(window, [join(sources, "Tides.pdf")]);
  const [tides] = await window.evaluate(() =>
    (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.listDocuments(),
  );
  const passage = passageOf(tides);
  const cited = WORDS.en.sentences.cited;
  const insert = (content: object[]) =>
    window.getByTestId("mind-editor").evaluate((dom, nodes) => {
      (dom as unknown as { editor: Editor }).editor.commands.insertContentAt(0, nodes);
    }, content);

  // A check kept from before checks kept their time: the plan names no time to say "since".
  await newMind(window);
  await insert([
    paragraph(checked("old-1", "supported", cited, { evidence: passage, checkedAt: "" }), {
      type: "citation",
      attrs: { ...passage },
    }),
  ]);
  for (const language of ["en", "zh-CN"] as const) {
    await setLanguage(window, language);
    const card = await checkCard(window);
    // The card's one Check is its quiet Check again, once the Note is checked; nothing changed
    // says so in its place, with no time.
    await expect(
      card.getByRole("button", { name: translate(language, "mindCheck.command"), exact: true }),
    ).toHaveCount(0);
    const again = card.getByTestId("check-card-again");
    await expect(again).toHaveAccessibleName(translate(language, "claim.checkAgain"));
    await pointAndClick(window, again);
    const unchanged = card.getByTestId("mind-check-unchanged");
    await expect(unchanged).toContainText(language === "en" ? "Nothing changed" : "没有改动");
    await expect(unchanged).not.toContainText(language === "en" ? "since" : "起");
    await expect(unchanged.getByTestId("mind-check-every")).toHaveText(
      language === "en" ? "Check every sentence again" : "重新核对每一句",
    );
    await expect(again).toHaveCount(0);
    await window.keyboard.press("Escape");
    await expect(card).toHaveCount(0);
  }

  // Supported, and a writer's own view: everything is checked, but not all of it is supported.
  await setLanguage(window, "en");
  await newMind(window);
  await insert([
    paragraph(checked("view-1", "supported", cited, { evidence: passage }), {
      type: "citation",
      attrs: { ...passage },
    }),
    paragraph(
      checked("view-2", "unsupported", "The harbour office should open on Sundays.", {
        unsupported: { word: "own-view" },
      }),
    ),
  ]);
  for (const language of ["en", "zh-CN"] as const) {
    await setLanguage(window, language);
    const card = await checkCard(window);
    await expect(card.getByTestId("health-ownViews")).toBeVisible();
    await expect(card.getByTestId("check-card-head")).toHaveAttribute("data-stage", "done");
    await expect(card.getByTestId("check-card-head")).toContainText(
      language === "en" ? "Check done" : "核对完成",
    );
    await window.keyboard.press("Escape");
    await expect(card).toHaveCount(0);
  }
  await app.close();
});

test("the card keeps one height as a result lands, its body taking what it needs", async () => {
  test.setTimeout(120_000);
  await writeFile(join(sources, "Tides.pdf"), TIDES);
  const { app, window } = await launchApp(dataDir);
  await dismissChatSetup(window);
  await connectOwnAiStandIn(window);
  await setWindowSize(app, window, 900, 900);
  await addDocuments(window, [join(sources, "Tides.pdf")]);
  const [tides] = await window.evaluate(() =>
    (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.listDocuments(),
  );
  await newMind(window);
  const editor = window.getByTestId("mind-editor");
  const write = (state: string, extra: Record<string, unknown> = {}) =>
    editor.evaluate(
      (dom, content) => {
        (dom as unknown as { editor: Editor }).editor.commands.setContent(content);
      },
      [
        paragraph(
          checked("check-8", "supported", "Spring tides happen at new and full moon.", {
            evidence: passageOf(tides),
          }),
        ),
        paragraph(
          checked("check-9", state, "Harbours publish the times of high water every 6 months.", {
            evidence: passageOf(tides),
            ...extra,
          }),
        ),
      ],
    );

  // No line is reserved empty at rest: the card takes its first paint's height (#2313), with a
  // result in it, for its head alone is its title. A sentence being checked makes its head say so,
  // with no row repeating it (#3840).
  await write("checking");
  const card = await checkCard(window);
  await expect(card.getByTestId("check-card-head")).toHaveAttribute("data-stage", "checking");
  await expect(card.getByTestId("health-checking")).toHaveCount(0);
  await expect(card.getByTestId("health-supported")).toContainText("1 supported");
  const body = card.locator(".check-card-body");
  const running = await card.boundingBox();
  const runningBody = await body.boundingBox();
  await expect(card.getByTestId("check-card-foot")).toHaveCount(0);

  await write("contradicted", {
    says: "The agreement says the facilities end on 14 February 2029.",
  });
  // The result lands in the same card: its top and its body keep the place and height they opened
  // with, so nothing in it jumps; the body holds what the result needs and scrolls if that is more
  // (#2313). The one thing added is the card's foot under the body: the fix the check found, where
  // the card's own Check used to stand (#3794), and the quiet Check again (#3840).
  await expect(card.getByTestId("health-look")).toContainText("1 needs a look");
  const foot = card.getByTestId("check-card-foot");
  await expect(foot.getByTestId("check-card-again")).toBeVisible();
  const done = await card.boundingBox();
  const doneBody = await body.boundingBox();
  const footBox = await foot.boundingBox();
  if (!running || !runningBody || !done || !doneBody || !footBox)
    throw new Error("The card, its body or its foot isn't drawn.");
  expect(done.y).toBeCloseTo(running.y, 0);
  expect(doneBody.y).toBeCloseTo(runningBody.y, 0);
  expect(doneBody.height).toBeCloseTo(runningBody.height, 0);
  expect(footBox.y).toBeGreaterThanOrEqual(doneBody.y + doneBody.height - 0.5);
  await expect(body).toHaveCount(1);
  expect(await body.evaluate((element) => getComputedStyle(element).overflowY)).toBe("auto");
  await app.close();
});
