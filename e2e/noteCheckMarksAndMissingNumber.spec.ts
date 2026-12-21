import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import type { Editor } from "@tiptap/core";
import { type CoreBridge, MISSING_NUMBER_NODE } from "../src/core/api";
import { translate } from "../src/shared/i18n";
import { buildPdf } from "../tests/helpers/pdf";
import {
  acceptPlainTextKeys,
  addDocuments,
  checkNote,
  createDataFolder,
  dismissChatSetup,
  leaveText,
  motionSettled,
  newMind,
  pointAndClick,
  pointAt,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "./app";
import {
  askNoteOwnAi,
  connectOwnAiStandIn,
  launchWithOwnAi,
  writeOwnAiScenario,
} from "./ownAiStandIn";

/*
 * Check-mark placement during edits and the missing-number mark in a Note (#4670, replacing
 * marksDuringEdit and missingNumber):
 * - An edit from the Note's own box that rewrites four of five checked paragraphs keeps every check
 *   mark beside a visible line of its own sentence — never above the first block — at 1,440 and
 *   900 px while waiting, after Reject all, after Accept all (four needing a re-check), and after
 *   Undo + Reject all, in English and Simplified Chinese.
 * - A missing-number mark in a sentence, list item, and table cell reads "[number missing]" /
 *   "[缺少数字]" in softer ink, opens the shared tooltip on hover and on click selection, can be
 *   replaced by typing, and returns on Undo, in English (1,440 px) and Chinese (900 px).
 */

const TIDES = buildPdf([
  {
    lines: [
      "Spring and neap tides",
      "Spring tides happen at new moon and at full moon, as the tide tables say.",
    ],
  },
  {
    lines: [
      "Harbour times",
      "Harbours publish the times of high water every 12 months in the local press.",
    ],
  },
  {
    lines: [
      "Ferry timetable",
      "The ferry runs twice a day in summer across the harbour to the island.",
    ],
  },
  { lines: ["Storm warning", "Storms can raise the water by a metre along the harbour wall."] },
  { lines: ["Tides and the Moon", "The Moon raises two bulges of water on the Earth."] },
]);

const SENTENCES = [
  "Spring tides happen at new moon and at full moon, as the tide tables say.",
  "Harbours publish the times of high water every 12 months in the local press.",
  "The ferry runs twice a day in summer across the harbour to the island.",
  "Storms can raise the water by a metre along the harbour wall.",
  "The Moon raises two bulges of water on the Earth.",
];

const CITED_UP_TO = ["at full moon", "every 12 months", "in summer", "by a metre", "on the Earth."];

const REWRITTEN = [
  "Gulls wheel over the quay at dawn.",
  "Boats rest on the mud at low water.",
  "Gulls circle buoy 2.",
  "Gulls circle buoy 3.",
];

let dataDir: string;
let sources: string;
let scenarioDir: string;

test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await createDataFolder();
  scenarioDir = await createDataFolder();
});

test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(sources);
  await removeDataFolder(scenarioDir);
});

async function box(locator: Locator) {
  const found = await locator.boundingBox();
  if (!found) throw new Error("The element isn't visible.");
  return found;
}

const settle = async (window: Page) => {
  await motionSettled(window);
  await window.waitForFunction(() =>
    document.getAnimations().every((animation) => animation.playState !== "running"),
  );
  await window.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );
};

const paragraphsOf = (editor: Locator) => editor.locator(":scope > p");

const claimOf = (paragraph: Locator) =>
  paragraph.locator("[data-claim-check]").first().getAttribute("data-claim-check");

const textLines = (target: Locator, claim: string | null) =>
  target.evaluate((element, id) => {
    const paragraph =
      id === null
        ? element
        : element.querySelector(`[data-claim-check="${CSS.escape(id)}"]`)?.closest("p");
    if (!paragraph) return [];
    const range = document.createRange();
    range.selectNodeContents(paragraph);
    return [...range.getClientRects()]
      .filter((rect) => rect.width > 1 && rect.height > 1)
      .map((rect) => ({ top: rect.top, bottom: rect.bottom }));
  }, claim);

async function expectMarksBesideLines(window: Page, editor: Locator) {
  const first = await box(paragraphsOf(editor).first());
  const marks = window.getByTestId("margin-checks").getByTestId("claim-mark");
  const found = await marks.all();
  expect(found.length, "the Note keeps a mark to place").toBeGreaterThan(0);
  for (const [at, mark] of found.entries()) {
    const rect = await box(mark);
    const id = await mark.getAttribute("data-claim");
    const lines = id === null ? [] : await textLines(editor, id);
    expect
      .soft(rect.y, `mark ${at + 1} sits above the first block`)
      .toBeGreaterThanOrEqual(first.y - 2);
    expect
      .soft(
        lines.some((line) => rect.y >= line.top - 2 && rect.y <= line.bottom + 2),
        `mark ${at + 1} stands beside a line of its own sentence`,
      )
      .toBe(true);
  }
}

async function expectControlMark(window: Page, editor: Locator) {
  const paragraph = paragraphsOf(editor).nth(4);
  const id = await claimOf(paragraph);
  expect(id, "the fifth sentence keeps its check").toBeTruthy();
  const mark = window.getByTestId("margin-checks").locator(`[data-claim="${id}"]`);
  await expect(mark, "the unchanged sentence keeps its mark").toHaveCount(1);
  const rect = await box(mark);
  const lines = await textLines(paragraph, null);
  expect
    .soft(
      lines.some((line) => rect.y >= line.top - 2 && rect.y <= line.bottom + 2),
      "the unchanged sentence's mark is level with a line of its sentence",
    )
    .toBe(true);
}

for (const language of ["en", "zh-CN"] as const) {
  test(`an edit that rewrites four paragraphs keeps every mark beside a line, never above the first block, at 1,440 and 900 px (${language})`, async () => {
    test.setTimeout(240_000);
    await writeFile(join(sources, "Tides.pdf"), TIDES);
    const { app, window } = await launchWithOwnAi(dataDir, {
      extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
    });
    try {
      await dismissChatSetup(window);
      await acceptPlainTextKeys(window);
      await connectOwnAiStandIn(window);
      await setLanguage(window, language);
      await setWindowSize(app, window, 1440, 900);
      await addDocuments(window, [join(sources, "Tides.pdf")]);
      const [tides] = await window.evaluate(() =>
        (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.listDocuments(),
      );
      const cite = (page: number, quote: string) => ({
        type: "citation",
        attrs: {
          passageId: `passage-${page}`,
          documentId: tides?.id,
          documentName: "Tides",
          contentHash: tides?.contentHash,
          pageFrom: page,
          pageTo: page,
          location: null,
          quote,
          check: "found",
          checkReason: null,
        },
      });
      const citedSentence = (sentence: string, upTo: string, page: number) => {
        const end = sentence.indexOf(upTo) + upTo.length;
        if (end < upTo.length) throw new Error(`“${upTo}” isn't in “${sentence}”.`);
        const content: object[] = [
          { type: "text", text: sentence.slice(0, end) },
          cite(page, SENTENCES[page - 1] ?? ""),
        ];
        const rest = sentence.slice(end);
        if (rest !== "") content.push({ type: "text", text: rest });
        return { type: "paragraph", content };
      };

      await newMind(window);
      const editor = window.getByTestId("mind-editor");
      await editor.evaluate(
        (dom, content) => {
          (dom as unknown as { editor: Editor }).editor.commands.insertContentAt(0, content);
        },
        SENTENCES.map((sentence, at) => citedSentence(sentence, CITED_UP_TO[at] ?? "", at + 1)),
      );
      const paragraphs = paragraphsOf(editor);
      await expect(paragraphs.nth(4)).toContainText(SENTENCES[4] ?? "");

      await checkNote(window);
      const marks = window.getByTestId("margin-checks").getByTestId("claim-mark");
      await expect(marks).toHaveCount(5, { timeout: 60_000 });
      await expect(window.getByTestId("note-check-stop")).toHaveCount(0, { timeout: 60_000 });
      await expect(window.locator('[data-testid="claim-mark"][data-check="checking"]')).toHaveCount(
        0,
        { timeout: 60_000 },
      );
      await settle(window);
      await expectMarksBesideLines(window, editor);

      const rewriteScenario = {
        mode: "propose-existing",
        changes: REWRITTEN.map((text, index) => ({ paragraph: `¶${index + 1}`, text })),
        lang: language === "zh-CN" ? "zh" : "en",
      };
      const askRewrite = async () => {
        await writeOwnAiScenario(scenarioDir, rewriteScenario);
        await askNoteOwnAi(
          window,
          language === "en" ? "Rewrite the first four paragraphs" : "改写前四段",
        );
      };

      // Four paragraphs rewritten via a typed request in the Note's own box.
      await askRewrite();
      const footBar = window.getByTestId("changes-foot-bar");
      await expect(footBar.getByTestId("proposals-accept-all")).toBeVisible({ timeout: 30_000 });
      await expect(paragraphs.nth(0).locator("ins.proposal-insert")).toHaveText(REWRITTEN[0] ?? "");
      await settle(window);

      // While waiting at 1,440 and 900 px: all 5 marks stay beside their own sentences.
      const rechecks = window.locator('[data-testid="claim-mark"][data-check="needs-recheck"]');
      await expect(marks, "every checked sentence keeps a mark while the edit waits").toHaveCount(
        5,
      );
      await expectMarksBesideLines(window, editor);
      await expectControlMark(window, editor);

      await setWindowSize(app, window, 900, 900);
      await settle(window);
      await expect(marks).toHaveCount(5);
      await expectMarksBesideLines(window, editor);
      await expectControlMark(window, editor);

      // Reject all restores the old sentences with their five checks.
      await pointAndClick(window, footBar.getByTestId("proposals-reject-all"));
      await expect(footBar).toHaveCount(0, { timeout: 30_000 });
      await settle(window);
      await expect(marks).toHaveCount(5);
      await expect(rechecks).toHaveCount(0);
      await expectMarksBesideLines(window, editor);
      await expectControlMark(window, editor);

      // Asked again and accepted: four checks need a re-check beside the new words, at both widths.
      await askRewrite();
      await expect(footBar.getByTestId("proposals-accept-all")).toBeVisible({ timeout: 30_000 });
      await settle(window);
      await pointAndClick(window, footBar.getByTestId("proposals-accept-all"));
      await expect(paragraphs.nth(0)).toHaveText(REWRITTEN[0] ?? "", { timeout: 30_000 });
      await expect(paragraphs.nth(4)).toContainText(SENTENCES[4] ?? "");
      await expect(footBar).toHaveCount(0);
      await settle(window);
      await expect(marks, "every check keeps a mark after Apply").toHaveCount(5);
      await expect(rechecks, "four checks need a re-check after Apply").toHaveCount(4);
      await expectMarksBesideLines(window, editor);
      await expectControlMark(window, editor);

      await setWindowSize(app, window, 1440, 900);
      await settle(window);
      await expect(marks).toHaveCount(5);
      await expect(rechecks).toHaveCount(4);
      await expectMarksBesideLines(window, editor);
      await expectControlMark(window, editor);

      // Undo restores waiting changes, and Reject all restores the original five sentences & marks.
      await leaveText(window);
      await window.keyboard.press("ControlOrMeta+z");
      await expect(footBar).toBeVisible({ timeout: 30_000 });
      await pointAndClick(window, footBar.getByTestId("proposals-reject-all"));
      await expect(paragraphs.nth(0)).toContainText(
        "Spring tides happen at new moon and at full moon",
        { timeout: 30_000 },
      );
      await expect(paragraphs.nth(0)).not.toContainText(REWRITTEN[0] ?? "");
      await settle(window);
      await expect(marks).toHaveCount(5);
      await expect(rechecks).toHaveCount(0);
      await expectMarksBesideLines(window, editor);
      await expectControlMark(window, editor);
    } finally {
      await app.close();
    }
  });
}

for (const [language, width] of [
  ["en", 1440],
  ["zh-CN", 900],
] as const) {
  test(`a missing-number mark in a sentence, list item, and table cell shows its tip, replaces on typing, and returns on Undo (${language}, ${width}px)`, async () => {
    test.setTimeout(120_000);
    const t = (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) =>
      translate(language, key, params);
    const { app, window } = await launchWithOwnAi(dataDir);
    try {
      await setWindowSize(app, window, width, 900);
      await dismissChatSetup(window);
      await setLanguage(window, language);
      await newMind(window);

      const editor = window.getByTestId("mind-editor");
      await editor.evaluate((dom, missingType) => {
        (dom as unknown as { editor: Editor }).editor.commands.setContent([
          {
            type: "paragraph",
            content: [
              { type: "text", text: "Revenue growth reached " },
              { type: missingType },
              { type: "text", text: " this year." },
            ],
          },
          {
            type: "bulletList",
            content: [
              {
                type: "listItem",
                content: [
                  {
                    type: "paragraph",
                    content: [{ type: "text", text: "Operating margin: " }, { type: missingType }],
                  },
                ],
              },
            ],
          },
          {
            type: "table",
            content: [
              {
                type: "tableRow",
                content: [
                  {
                    type: "tableHeader",
                    content: [{ type: "paragraph", content: [{ type: "text", text: "Metric" }] }],
                  },
                  {
                    type: "tableHeader",
                    content: [{ type: "paragraph", content: [{ type: "text", text: "Value" }] }],
                  },
                ],
              },
              {
                type: "tableRow",
                content: [
                  {
                    type: "tableCell",
                    content: [{ type: "paragraph", content: [{ type: "text", text: "Net" }] }],
                  },
                  {
                    type: "tableCell",
                    content: [
                      {
                        type: "paragraph",
                        content: [{ type: missingType }],
                      },
                    ],
                  },
                ],
              },
            ],
          },
        ]);
      }, MISSING_NUMBER_NODE);

      const marks = editor.getByTestId("missing-number");
      await expect(marks).toHaveCount(3);
      await expect(marks).toHaveText(Array(3).fill(t("missingNumber.words")));
      await expect(editor.locator("p").first().getByTestId("missing-number")).toHaveCount(1);
      await expect(editor.locator("li").getByTestId("missing-number")).toHaveCount(1);
      await expect(editor.locator("td").getByTestId("missing-number")).toHaveCount(1);

      const [markInk, textInk] = await Promise.all([
        marks.first().evaluate((element) => getComputedStyle(element).color),
        editor
          .locator("p")
          .first()
          .evaluate((element) => getComputedStyle(element).color),
      ]);
      expect(markInk).not.toBe(textInk);

      // Hover opens the shared tip; moving away closes it.
      const tip = window.getByRole("tooltip").filter({ hasText: t("missingNumber.tip") });
      await pointAt(window, marks.first());
      await expect(tip).toBeVisible();
      await window.mouse.move(5, 5);
      await expect(tip).toHaveCount(0);

      // Clicking selects it and opens the tip at once; typing replaces it; Undo brings it back.
      await pointAndClick(window, marks.nth(1));
      await expect(tip).toBeVisible();
      await window.keyboard.type("4,120");
      await expect(marks).toHaveCount(2);
      await expect(editor.locator("li")).toContainText("4,120");
      await window.keyboard.press("ControlOrMeta+z");
      await expect(marks).toHaveCount(3);
    } finally {
      await app.close();
    }
  });
}
