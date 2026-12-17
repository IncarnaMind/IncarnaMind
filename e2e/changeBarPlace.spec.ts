/**
 * Where a waiting change's card stands (#4111): never over the words of its change nor over the
 * Note's input grown to its tallest, at 1440, 1100 and 900 wide, for a change at the top of the
 * page, one taller than the page, one at the Note's end and one that adds a table. Beside the
 * text it is never wider than the room there is, and scrolling or typing doesn't make it jump
 * back and forth between two places.
 */
import { expect, type Page, test } from "@playwright/test";
import { openFromAll } from "./all";
import {
  acceptPlainTextKeys,
  type Box,
  boxBottom,
  boxOf,
  boxRight,
  createDataFolder,
  dismissChatSetup,
  frontMind,
  mindWrittenBefore,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  slideSelect,
} from "./app";
import {
  askNoteOwnAi,
  connectOwnAiStandIn,
  launchWithOwnAi,
  writeOwnAiScenario,
} from "./ownAiStandIn";

let dataDir: string;
let homeDir: string;
let scenarioDir: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  homeDir = await createDataFolder();
  scenarioDir = await createDataFolder();
});
test.afterEach(async () => {
  for (const each of [dataDir, homeDir, scenarioDir]) await removeDataFolder(each);
});

const PARAGRAPHS = 40;
const LONG = Array.from(
  { length: 70 },
  (_, at) => `Line ${at + 1} of the long rewrite keeps the tide tables for every berth.`,
).join(" ");

/** The four waiting changes, each with where it is scrolled to before its card is measured. */
const CASES = [
  { name: "top", paragraph: "¶6", text: "Tide tables now come out every week.", scroll: "top" },
  { name: "taller", paragraph: "¶10", text: LONG, scroll: "top" },
  { name: "end", paragraph: "¶end+", text: "The pilots meet on Fridays.", scroll: "bottom" },
  {
    name: "table",
    paragraph: "¶20+",
    text: "| Tide | Phase |\n| --- | --- |\n| Spring | New moon |\n| Neap | Quarter moon |",
    scroll: "center",
  },
] as const;

const WINDOWS = [
  { width: 1440, language: "en" },
  { width: 1100, language: "en" },
  { width: 900, language: "en" },
  { width: 1440, language: "zh-CN" },
  { width: 900, language: "zh-CN" },
] as const;

const overlap = (a: Box, b: Box) =>
  Math.max(0, Math.min(boxRight(a), boxRight(b)) - Math.max(a.x, b.x)) *
  Math.max(0, Math.min(boxBottom(a), boxBottom(b)) - Math.max(a.y, b.y));

/** Every line of the waiting change that shows on the page, one box per line. */
const changeLines = (window: Page) =>
  frontMind(window)
    .getByTestId("mind-editor")
    .evaluate((editor) => {
      const page = editor.closest(".mind-scroller")?.getBoundingClientRect();
      const lines: { x: number; y: number; width: number; height: number }[] = [];
      for (const part of editor.querySelectorAll("[data-proposal-id]")) {
        for (const rect of part.getClientRects()) {
          if (rect.width < 1 || rect.height < 1) continue;
          if (page && (rect.bottom <= page.top || rect.top >= page.bottom)) continue;
          lines.push({ x: rect.x, y: rect.y, width: rect.width, height: rect.height });
        }
      }
      return lines;
    });

/** Where the shown card is: beside the text, or under or above its change in the column. */
const placeOf = (window: Page) =>
  window
    .getByTestId("change-bar")
    .evaluate(
      (bar) => bar.closest<HTMLElement>('[data-testid="change-card"]')?.dataset.place ?? "beside",
    );

/** Each place the card left and then came straight back to. */
const backAndForth = (places: readonly string[]) =>
  places.filter((place, at) => at > 1 && place === places[at - 2] && place !== places[at - 1]);

test("a waiting change's card stays clear of its words and the Note's input", async () => {
  test.setTimeout(400_000);
  const { app, window } = await launchWithOwnAi(dataDir, {
    home: homeDir,
    extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
  });
  try {
    await acceptPlainTextKeys(window);
    await dismissChatSetup(window);
    await connectOwnAiStandIn(window);
    await mindWrittenBefore(window, "Harbour log", [
      { heading: "Harbour log" },
      ...Array.from({ length: PARAGRAPHS }, (_, at) => ({
        note: `Paragraph ${at + 1}. The harbour office posts the tide tables by the quay, and the pilots read them before each sailing out past the breakwater.`,
      })),
    ]);
    await openFromAll(window, "Harbour log", false);
    const editor = frontMind(window).getByTestId("mind-editor");
    await expect(editor).toContainText(`Paragraph ${PARAGRAPHS}.`);
    const input = window
      .locator('[data-testid="tab-group"][data-focused] [data-testid="note-ask-input"]')
      .first();
    /** The Note's input grown to its tallest: lines go in until it stops growing. */
    const growInput = async () => {
      await pointAndClick(window, input);
      await input.fill("");
      let tall = 0;
      for (let line = 0; line < 30; line += 1) {
        await window.keyboard.type(`Line ${line + 1}`);
        await window.keyboard.press("Shift+Enter");
        const now = (await boxOf(input)).height;
        if (line > 3 && now === tall) break;
        tall = now;
      }
    };
    // Asked with words selected, a change outside them waits for the User's answer.
    const propose = async (paragraph: string, text: string) => {
      await writeOwnAiScenario(scenarioDir, {
        mode: "propose-existing",
        changes: [{ paragraph, text }],
      });
      await editor.evaluate((board) => board.closest(".mind-scroller")?.scrollTo({ top: 0 }));
      await pointAndClick(window, editor.getByText("Paragraph 3.", { exact: false }));
      await window.waitForTimeout(600);
      await slideSelect(window, editor.locator("p", { hasText: "Paragraph 1." }), "Paragraph 1");
      await window.waitForTimeout(400);
      await askNoteOwnAi(window, "Change the log");
      await expect(editor.locator("[data-proposal-id]").first()).toBeAttached({
        timeout: 20_000,
      });
      await expect(window.getByTestId("note-ask-stop")).toHaveCount(0, { timeout: 15_000 });
      await growInput();
    };

    for (const each of WINDOWS) {
      await setWindowSize(app, window, each.width, 900);
      await setLanguage(window, each.language);
      const askBox = window
        .locator('[data-testid="tab-group"][data-focused] [data-testid="note-ask-box"]')
        .first();

      for (const change of CASES) {
        const where = `${each.width} ${each.language} ${change.name}`;
        await propose(change.paragraph, change.text);
        const parts = editor.locator("[data-proposal-id]");
        await expect(parts.first()).toBeAttached();
        await editor.evaluate((board, scroll) => {
          const first = board.querySelector("[data-proposal-id]");
          const block = first?.closest("p, table, h1, h2, h3, li, div[data-type]") ?? first;
          const scroller = board.closest<HTMLElement>(".mind-scroller");
          if (!scroller || !block) return;
          const view = scroller.getBoundingClientRect();
          const at = block.getBoundingClientRect();
          if (scroll === "bottom") scroller.scrollTop = scroller.scrollHeight;
          else if (scroll === "top") scroller.scrollTop += at.top - view.top - 24;
          else scroller.scrollTop += at.top + at.height / 2 - (view.top + view.height / 2);
        }, change.scroll);
        await window.waitForTimeout(600);
        const bar = window.getByTestId("change-bar");
        if (!(await bar.isVisible())) {
          const lines = await changeLines(window);
          const line = lines[0];
          if (line) await window.mouse.click(line.x + 4, line.y + line.height / 2);
        }
        await expect(bar).toBeVisible();
        await window.waitForTimeout(500);

        const card = await boxOf(bar);
        const lines = await changeLines(window);
        const input = await boxOf(askBox);
        const page = await boxOf(window.locator(".mind-tab-page:visible").first());
        const text = await boxOf(frontMind(window).locator(".mind-editor-frame").first());
        // The words that show: those the input covers are already out of sight.
        const shown = lines.filter((line) => line.y < input.y);
        const overWords = shown.reduce(
          (sum, line) =>
            sum + overlap(card, { ...line, height: Math.min(boxBottom(line), input.y) - line.y }),
          0,
        );
        const overInput = overlap(card, input);
        const wordsReachInput = lines.some((line) => boxBottom(line) > input.y - card.height);
        const beside = card.x >= boxRight(text);
        const wordsTop = Math.min(...lines.map((line) => line.y));
        const wordsBottom = Math.max(...lines.map((line) => boxBottom(line)));
        console.log(
          `change-bar ${where}: card ${Math.round(card.x)},${Math.round(card.y)} ${Math.round(card.width)}x${Math.round(card.height)}; words ${Math.round(wordsTop)} to ${Math.round(wordsBottom)}; input from ${Math.round(input.y)}; over words ${Math.round(overWords)}; over input ${Math.round(overInput)}; ${beside ? `beside, room ${Math.round(boxRight(page) - card.x)}` : "in the column"}`,
        );
        expect
          .soft(
            boxBottom(card) > page.y && card.y < boxBottom(page),
            `${where}: card on the page with its change`,
          )
          .toBe(true);
        await window.screenshot({
          path: test.info().outputPath(`4111-${each.language}-${each.width}-${change.name}.png`),
        });
        expect.soft(overWords, `${where}: over its change's words`).toBe(0);
        if (!wordsReachInput) {
          expect.soft(overInput, `${where}: over the Note's input`).toBe(0);
        }
        if (beside) {
          expect
            .soft(boxRight(card), `${where}: wider than the room beside the text`)
            .toBeLessThanOrEqual(boxRight(page) + 1);
        } else {
          expect
            .soft(card.width, `${where}: wider than the text column`)
            .toBeLessThanOrEqual(text.width + 1);
        }

        // Scrolling a little each way, the card follows its change: no back and forth.
        const sides: string[] = [];
        for (const delta of [40, 40, 40, 40, -40, -40, -40, -40]) {
          await window.mouse.move(page.x + page.width / 2, page.y + page.height / 3);
          await window.mouse.wheel(0, delta);
          await window.waitForTimeout(150);
          if (await bar.isVisible()) sides.push(await placeOf(window));
        }
        console.log(`change-bar ${where}: while scrolling ${sides.join(" ")}`);
        expect.soft(backAndForth(sides), `${where}: back and forth while scrolling`).toEqual([]);

        await pointAndClick(window, window.getByTestId("change-reject").first());
        await expect(parts).toHaveCount(0);
      }

      // Typing in the Note below a waiting change doesn't move its card from its change.
      await propose("¶6", "Tide tables now come out every week.");
      const bar = window.getByTestId("change-bar");
      /** The change scrolled to the middle of the page, and its card shown. */
      const showCard = async () => {
        await editor.evaluate((board) => {
          const first = [...board.querySelectorAll("[data-proposal-id]")].find(
            (part) => part.getClientRects().length > 0,
          );
          const scroller = board.closest<HTMLElement>(".mind-scroller");
          if (!first || !scroller) return;
          const view = scroller.getBoundingClientRect();
          const at = first.getBoundingClientRect();
          scroller.scrollTop += at.top - (view.top + view.height / 3);
        });
        await window.waitForTimeout(300);
        if (!(await bar.isVisible())) {
          const line = (await changeLines(window))[0];
          if (line) await window.mouse.click(line.x + 4, line.y + line.height / 2);
        }
        await expect(bar).toBeVisible();
      };
      await showCard();
      await pointAndClick(window, editor.getByText("Paragraph 9.", { exact: false }));
      await window.keyboard.press("End");
      const places = new Set<string>();
      for (const letter of "tides") {
        await window.keyboard.type(letter);
        await window.waitForTimeout(120);
        if (!(await bar.isVisible())) continue;
        const now = await boxOf(bar);
        const from = await editor.evaluate((board) =>
          Math.min(
            ...[...board.querySelectorAll("[data-proposal-id]")].flatMap((part) =>
              [...part.getClientRects()].map((rect) => rect.top),
            ),
          ),
        );
        places.add(`${Math.round(now.x)},${Math.round(now.y - from)}`);
      }
      console.log(`change-bar ${each.width} ${each.language} typing: ${[...places].join(" ")}`);
      expect
        .soft(places.size, `${each.width} ${each.language}: moved while typing`)
        .toBeLessThanOrEqual(1);

      // Typing in the Note's input, which grows under the card, doesn't flip it either.
      await showCard();
      await pointAndClick(window, input);
      await input.fill("");
      const kinds: string[] = [];
      for (let at = 0; at < 8; at += 1) {
        await window.keyboard.type(`Line ${at + 1}`);
        await window.keyboard.press("Shift+Enter");
        await window.waitForTimeout(120);
        if (await bar.isVisible()) kinds.push(await placeOf(window));
      }
      console.log(
        `change-bar ${each.width} ${each.language} typing in the input: ${kinds.join(" ")}`,
      );
      expect
        .soft(
          backAndForth(kinds),
          `${each.width} ${each.language}: flips while typing in the input`,
        )
        .toEqual([]);
      await showCard();
      await pointAndClick(window, window.getByTestId("change-reject").first());
      await expect(editor.locator("[data-proposal-id]")).toHaveCount(0);
    }
  } finally {
    await app.close();
  }
});
