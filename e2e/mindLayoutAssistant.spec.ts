import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type ElectronApplication, expect, type Locator, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { buildPdf } from "../tests/helpers/pdf";
import {
  addDocuments,
  addTideConnector,
  addToNote,
  askInAssistant,
  assistantAnswers,
  createDataFolder,
  dismissChatSetup,
  enterContent,
  launchApp,
  nameMind,
  newMind,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  showEveryCheckResult,
  sizeMind,
  slideSelect,
  useLocalChatModel,
} from "./app";

/** Three short pages: the line about spring tides is on page 2. */
const TIDES = buildPdf([
  { lines: ["Tides and the Moon", "The Moon raises two bulges of water on the Earth."] },
  { lines: ["Spring and neap tides", "Spring tides happen at new moon and at full moon."] },
  { lines: ["Tide tables", "Harbours publish the times of high water every year."] },
]);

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

async function useMockupSize(app: ElectronApplication, window: Page) {
  await setWindowSize(app, window, 1600, 900);
  await window.evaluate(() => document.fonts.ready.then(() => undefined));
}

async function screenshot(target: Page | Locator, name: string) {
  const path = test.info().outputPath(name);
  await target.screenshot({ path });
  await test.info().attach(name, { path, contentType: "image/png" });
}

async function expectMarksSettled(marks: Locator) {
  await expect
    .poll(() =>
      marks.evaluateAll((elements) =>
        elements.every(
          (element) =>
            element.getAttribute("data-check") !== "checking" &&
            element.getAnimations().length === 0,
        ),
      ),
    )
    .toBe(true);
}

async function box(locator: Locator) {
  const found = await locator.boundingBox();
  if (!found) throw new Error("The element isn't visible.");
  return found;
}

function textColumn(editor: Locator) {
  return editor.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    const left = Number.parseFloat(style.paddingLeft);
    const right = Number.parseFloat(style.paddingRight);
    return { x: rect.left + left, width: rect.width - left - right };
  });
}

function expectNear(actual: number, expected: number, tolerance: number, what: string) {
  expect
    .soft(
      Math.abs(actual - expected),
      `${what}: ${actual} should be within ${tolerance}px of ${expected}`,
    )
    .toBeLessThanOrEqual(tolerance);
}

/** A Skill with one tiny JavaScript script, which greets its first argument. */
async function importGreeterSkill(window: Page): Promise<void> {
  const folder = join(sources, "greeter");
  await mkdir(join(folder, "scripts"), { recursive: true });
  await writeFile(
    join(folder, "SKILL.md"),
    "---\nname: greeter\ndescription: Greets people. Use to say hello.\n---\n\nRun scripts/hello.js with the name.\n",
  );
  await writeFile(
    join(folder, "scripts", "hello.js"),
    'console.log("Hello, " + process.argv[2] + "!");\n',
  );
  await window.evaluate(async (path) => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    const check = await bridge.previewSkillImport(path);
    if (!check.ok) throw new Error(check.error.message);
    await bridge.importSkill(check.preview.importId);
  }, folder);
}

/** The choices, left to right in the order given, on one row, the last at the card's right edge. */
function expectOneRow(
  boxes: readonly { x: number; y: number; width: number }[],
  cardBox: { x: number; width: number },
  name: string,
) {
  for (const [at, choice] of boxes.entries()) {
    expectNear(choice.y, boxes[0]?.y ?? 0, 1, `${name}: choice ${at} on the first one's row`);
    if (at > 0) {
      const before = boxes[at - 1];
      expect(choice.x, `${name}: choice ${at} after the one before`).toBeGreaterThanOrEqual(
        (before?.x ?? 0) + (before?.width ?? 0) - 1,
      );
    }
  }
  const last = boxes.at(-1);
  expect(cardBox.x + cardBox.width - ((last?.x ?? 0) + (last?.width ?? 0))).toBeLessThan(24);
}

/** The text of every section of an approval card starts at the same x. */
async function expectOneTextEdge(card: Locator) {
  const starts = [
    card.locator(".approval-title-text"),
    card.locator(".approval-explanation").first(),
    card.locator(".approval-label"),
    card.locator(".approval-args dt").first(),
  ];
  const x = (await box(starts[0] as Locator)).x;
  for (const start of starts) expectNear((await box(start)).x, x, 1, "a section's text");
}

test("an approval card is a ruled block whose sections share one text edge, for a Tool and for a Skill script", async () => {
  const { app, window } = await launchApp(dataDir, { fakeChat: true, assistantPanel: true });
  await dismissChatSetup(window);
  await useLocalChatModel(window);
  await addTideConnector(window);
  await importGreeterSkill(window);
  await useMockupSize(app, window);

  await newMind(window);
  await nameMind(window, "Boat trips");
  await enterContent(window);
  await window.keyboard.type("Book the morning boat from Dover, and greet the harbour master.");
  await window.keyboard.press("Enter");
  await window.keyboard.press("ControlOrMeta+j");
  await window.keyboard.type("Please book_boat from Dover");
  await window.keyboard.press("Enter");

  // In the assistant, under its Answer.
  const answer = assistantAnswers(window).first();
  const card = answer.getByTestId("approval-card");
  await expect(card).toBeVisible({ timeout: 15_000 });
  await expect(answer.getByTestId("answer-writing")).toHaveText("Waiting for your approval");
  await expect(card.locator(".approval-title")).toHaveText("Tides wants to run book_boat");
  await expect(card.locator(".approval-title code")).toHaveText("book_boat");
  await expectOneTextEdge(card);
  // The choices sit in one row at the card's right edge, in the platform's order: Deny, Always
  // allow, then Allow once, the primary; each is inside the card and reachable.
  const choices = ["approval-deny", "approval-always-allow", "approval-allow-once"] as const;
  const cardBox = await box(card);
  const order = await card.evaluate((element) =>
    [...element.querySelectorAll<HTMLElement>(".approval-actions .approval-button")].map(
      (button) => button.dataset.testid ?? "",
    ),
  );
  expect(order).toEqual([...choices]);
  const boxes = await Promise.all(
    choices.map(async (each) => {
      const button = card.getByTestId(each);
      await expect(button).toBeVisible();
      await expect(button).toBeEnabled();
      return box(button);
    }),
  );
  for (const choice of boxes) {
    expect(choice.x).toBeGreaterThanOrEqual(cardBox.x - 0.5);
    expect(choice.x + choice.width).toBeLessThanOrEqual(cardBox.x + cardBox.width + 0.5);
    expect(choice.y).toBeGreaterThanOrEqual(cardBox.y - 0.5);
    expect(choice.y + choice.height).toBeLessThanOrEqual(cardBox.y + cardBox.height + 0.5);
  }
  expectOneRow(boxes, cardBox, "the Tool's choices");
  await screenshot(window, "approval.png");
  await screenshot(answer, "approval-card.png");
  await card.getByTestId("approval-deny").click();
  await expect(answer).toHaveAttribute("data-status", "done", { timeout: 15_000 });

  // A Skill script: the same three sections; "Always run" warns in the last one.
  await window.keyboard.press("ControlOrMeta+j");
  await window.keyboard.type("Run greeter scripts/hello.js for Calais");
  await window.keyboard.press("Enter");
  const second = assistantAnswers(window).nth(1);
  const scriptCard = second.getByTestId("approval-card");
  await expect(scriptCard).toBeVisible({ timeout: 15_000 });
  await expect(scriptCard.locator(".approval-title code")).toHaveText("scripts/hello.js");
  await expectOneTextEdge(scriptCard);
  await scriptCard.scrollIntoViewIfNeeded();
  await screenshot(second, "approval-script-card.png");
  await scriptCard.getByTestId("approval-always-run").click();
  await expect(scriptCard.getByTestId("always-run-warning")).toBeVisible();
  await screenshot(second, "approval-script-warning.png");
  await scriptCard.getByTestId("always-run-cancel").click();
  await scriptCard.getByTestId("approval-deny").click();
  await expect(second).toHaveAttribute("data-status", "done", { timeout: 15_000 });
  await app.close();
});

test("an approval card at 900 px in Chinese keeps one text edge and its choices in the card, Deny last", async () => {
  const { app, window } = await launchApp(dataDir, { fakeChat: true, assistantPanel: true });
  await dismissChatSetup(window);
  await useLocalChatModel(window);
  await addTideConnector(window);
  await setWindowSize(app, window, 900, 900);
  await setLanguage(window, "zh-CN");
  await newMind(window);
  await nameMind(window, "Boat trips");
  await enterContent(window);
  await window.keyboard.type("请从 Dover 订早班船。");
  await window.keyboard.press("Enter");
  await window.keyboard.press("ControlOrMeta+j");
  await window.keyboard.type("Please book_boat from Dover");
  await window.keyboard.press("Enter");

  const answer = assistantAnswers(window).first();
  const card = answer.getByTestId("approval-card");
  await expect(card).toBeVisible({ timeout: 15_000 });
  await expect(card.locator(".approval-title code")).toHaveText("book_boat");
  await expectOneTextEdge(card);
  const cardBox = await box(card);
  const choices = ["approval-deny", "approval-always-allow", "approval-allow-once"] as const;
  const order = await card.evaluate((element) =>
    [...element.querySelectorAll<HTMLElement>(".approval-actions .approval-button")].map(
      (button) => button.dataset.testid ?? "",
    ),
  );
  expect(order).toEqual([...choices]);
  const boxes = await Promise.all(choices.map(async (each) => box(card.getByTestId(each))));
  for (const choice of boxes) {
    expect(choice.x).toBeGreaterThanOrEqual(cardBox.x - 0.5);
    expect(choice.x + choice.width).toBeLessThanOrEqual(cardBox.x + cardBox.width + 0.5);
    expect(choice.y).toBeGreaterThanOrEqual(cardBox.y - 0.5);
    expect(choice.y + choice.height).toBeLessThanOrEqual(cardBox.y + cardBox.height + 0.5);
  }
  expectOneRow(boxes, cardBox, "the Tool's choices in Chinese at 900 px");
  await screenshot(answer, "approval-card-zh-900.png");
  await card.getByTestId("approval-deny").click();
  await app.close();
});

for (const language of ["en", "zh-CN"] as const) {
  test(`the margins narrow to 40px before they fold at 760px, where a sentence's mark moves into the text and both gutters stay 40px, with the composer under the text (${language})`, async () => {
    await writeFile(join(sources, "Tides.pdf"), TIDES);
    const { app, window } = await launchApp(dataDir, { fakeChat: true, assistantPanel: true });
    await dismissChatSetup(window);
    await useLocalChatModel(window);
    await window.evaluate(async (chosen) => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      await bridge.updateSettings({ user: { language: chosen } });
    }, language);
    await addDocuments(window, [join(sources, "Tides.pdf")]);
    await setWindowSize(app, window, 1440, 900);
    await newMind(window);
    await nameMind(window, "Tides");
    await enterContent(window);
    const editor = window.getByTestId("mind-editor");
    await window.keyboard.type("Spring tides follow the Moon.");
    await window.keyboard.press("Enter");
    // Asked in the assistant (#201), the Answer is added to the note with its Citation.
    await addToNote(
      window,
      await askInAssistant(window, "When do spring tides happen, and what makes them stronger?"),
    );
    await expect(editor.getByTestId("citation").first()).toBeVisible();
    // A sentence the Mind has checked has a mark in the margin, and so has the added sentence its
    // Answer's judgement settled (#2313).
    const first = editor.locator(":scope > p").first();
    await slideSelect(window, first, "Spring tides follow the Moon.");
    await pointAndClick(
      window,
      window.getByTestId("selection-menu").getByTestId("selection-action-check-against-documents"),
    );
    const card = window.getByTestId("card");
    const column = window.locator(".mind-column");
    const gutters = async () => {
      const [text, col] = [await textColumn(editor), await box(column)];
      return { left: text.x - col.x, right: col.x + col.width - (text.x + text.width) };
    };

    // A 1,440px window with the assistant docked at its default width: the checks stay in the margin.
    await expect(window.getByTestId("assistant")).toHaveAttribute("data-dock", "right");
    expect(await (await box(window.getByTestId("assistant"))).width).toBeCloseTo(320, 0);
    const marks = card.getByTestId("claim-mark");
    await expect(marks).toHaveCount(2);
    // Both ✓, which show with every result (#3358).
    await showEveryCheckResult(window);
    await expect(marks.first()).toBeVisible();
    await expectMarksSettled(marks);
    expect((await box(column)).width, "the Mind is under the old 900px fold").toBeLessThan(900);
    const wide = await gutters();
    expect.soft(wide.left, "the left margin holds the controls").toBeGreaterThanOrEqual(40);
    expect.soft(wide.right, "the right margin holds the checks").toBeGreaterThanOrEqual(40);

    // Narrowed, not folded, at 760px: both margins 40px, the mark still beside the text.
    await sizeMind(app, window, 760);
    const at760 = await gutters();
    expectNear(at760.left, 40, 1, "the left margin at 760px");
    expectNear(at760.right, 40, 1, "the right margin at 760px");
    await expect(marks.first()).toBeVisible();
    const mark = await box(marks.first());
    const text = await textColumn(editor);
    expect
      .soft(mark.x, "the mark's left edge is 8px after the measure")
      .toBeGreaterThanOrEqual(text.x + text.width + 8 - 2);
    expect.soft(mark.x + mark.width).toBeLessThanOrEqual(text.x + text.width + 40);

    // Folded under 760px: the mark moves into the text, at the sentence's end; both gutters stay 40px.
    await sizeMind(app, window, 650);
    await expect(marks.first()).toBeVisible();
    const foldedMark = await box(marks.first());
    const foldedText = await textColumn(editor);
    expect.soft(foldedMark.x, "the mark sits in the text").toBeGreaterThanOrEqual(foldedText.x);
    expect
      .soft(foldedMark.x + foldedMark.width, "the mark ends in the text")
      .toBeLessThanOrEqual(foldedText.x + foldedText.width);
    expect(
      await window.getByTestId("margin-checks").getByTestId("claim-mark").count(),
      "each sentence's mark is drawn once, in the text",
    ).toBe(2);
    const folded = await gutters();
    expectNear(folded.left, 40, 1, "the left gutter when folded");
    expectNear(folded.right, 40, 1, "the right gutter when folded");
    expectNear(folded.left, at760.left, 1, "the text edge across the fold");

    // The composer, drawn at the foot in a window this narrow, lines up with the text.
    await setWindowSize(app, window, 900, 900);
    await expect(window.getByTestId("assistant")).toHaveAttribute("data-dock", "bottom");
    const composer = await box(window.getByTestId("composer"));
    const edge = await textColumn(editor);
    const dock = await box(window.getByTestId("assistant"));
    expectNear(composer.x, edge.x, 1, "the composer's left edge");
    expectNear(composer.x - dock.x, 40, 1, "the composer's left gutter");
    expectNear(
      dock.x + dock.width - (composer.x + composer.width),
      40,
      1,
      "the composer's right gutter",
    );
    await screenshot(window, `folded-${language}.png`);
    await app.close();
  });
}
