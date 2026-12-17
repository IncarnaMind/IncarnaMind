/**
 * Where a waiting change's card stands (#4111), at 1440, 1100 and 900 wide with the Note's input
 * grown to its tallest, for a change at the top of the page, one taller than the page, one at the
 * Note's end and one that adds a table: never over the input nor the change's first line, and over
 * none of its words unless the change fills the page. Beside the text it is never wider than the
 * room there is, and scrolling or typing doesn't make it jump back and forth between two places.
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

/** The User's own AI stand-in connected, and a long Note open, with a way to propose to it. */
async function openHarbourLog(window: Page) {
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
  const propose = async (...changes: { paragraph: string; text: string }[]) => {
    await writeOwnAiScenario(scenarioDir, { mode: "propose-existing", changes });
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
  return { editor, input, growInput, propose };
}

test("a waiting change's card stays clear of its words and the Note's input", async () => {
  test.setTimeout(600_000);
  const { app, window } = await launchWithOwnAi(dataDir, {
    home: homeDir,
    extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
  });
  try {
    const { editor, input, growInput, propose } = await openHarbourLog(window);
    for (const each of WINDOWS) {
      await setWindowSize(app, window, each.width, 900);
      await setLanguage(window, each.language);
      const askBox = window
        .locator('[data-testid="tab-group"][data-focused] [data-testid="note-ask-box"]')
        .first();

      for (const change of CASES) {
        const where = `${each.width} ${each.language} ${change.name}`;
        await propose(change);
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

        const page = await boxOf(window.locator(".mind-tab-page:visible").first());
        const text = await boxOf(frontMind(window).locator(".mind-editor-frame").first());
        const beside = (await boxOf(bar)).x >= boxRight(text);
        // A change that fills the page in the column leaves no clear place: its card docks above
        // the input over the change's last lines that show, its first line and the input clear.
        const fills = change.name === "taller" && !beside;
        const measure = async (inputSize: string) => {
          const card = await boxOf(bar);
          const lines = await changeLines(window);
          const inputBox = await boxOf(askBox);
          // The words that show: those the input covers are already out of sight.
          const shown = lines
            .filter((line) => line.y < inputBox.y)
            .map((line) => ({ ...line, height: Math.min(boxBottom(line), inputBox.y) - line.y }));
          const first = [...shown].sort((a, b) => a.y - b.y)[0];
          const overWords = shown.reduce((sum, line) => sum + overlap(card, line), 0);
          const overInput = overlap(card, inputBox);
          const at = `${where}, input ${inputSize}`;
          console.log(
            `change-bar ${at}: card ${Math.round(card.x)},${Math.round(card.y)} ${Math.round(card.width)}x${Math.round(card.height)}; words ${Math.round(first?.y ?? 0)} to ${Math.round(Math.max(...lines.map((line) => boxBottom(line))))}; input from ${Math.round(inputBox.y)}; over words ${Math.round(overWords)}; over input ${Math.round(overInput)}; ${beside ? `beside, room ${Math.round(boxRight(page) - card.x)}` : "in the column"}`,
          );
          await window.screenshot({
            path: test
              .info()
              .outputPath(
                `4111-${each.language}-${each.width}-${change.name}${inputSize === "at its tallest" ? "" : "-input-one-line"}.png`,
              ),
          });
          expect
            .soft(boxBottom(card) > page.y && card.y < boxBottom(page), `${at}: card on the page`)
            .toBe(true);
          expect.soft(overInput, `${at}: over the Note's input`).toBe(0);
          if (first) expect.soft(overlap(card, first), `${at}: over its first line`).toBe(0);
          if (!fills) expect.soft(overWords, `${at}: over its change's words`).toBe(0);
          if (beside) {
            expect
              .soft(boxRight(card), `${at}: wider than the room beside the text`)
              .toBeLessThanOrEqual(boxRight(page) + 1);
          } else {
            expect
              .soft(card.width, `${at}: wider than the text column`)
              .toBeLessThanOrEqual(text.width + 1);
          }
        };
        await measure("at its tallest");
        if (fills) {
          await pointAndClick(window, input);
          await input.fill("Line 1");
          await window.waitForTimeout(400);
          await measure("at one line");
          await growInput();
          await window.waitForTimeout(400);
        }

        // Scrolling a little each way: no back and forth, and inside a change that fills the
        // page the card doesn't move.
        const sides: string[] = [];
        const tops = new Set<number>();
        for (const delta of [40, 40, 40, 40, -40, -40, -40, -40]) {
          await window.mouse.move(page.x + page.width / 2, page.y + page.height / 3);
          await window.mouse.wheel(0, delta);
          await window.waitForTimeout(150);
          if (!(await bar.isVisible())) continue;
          sides.push(await placeOf(window));
          tops.add(Math.round((await boxOf(bar)).y));
        }
        console.log(
          `change-bar ${where}: while scrolling ${sides.join(" ")}, at ${[...tops].join(" ")}`,
        );
        expect.soft(backAndForth(sides), `${where}: back and forth while scrolling`).toEqual([]);
        if (fills) expect.soft([...tops], `${where}: moved while scrolling inside`).toHaveLength(1);

        if (fills) {
          // Its last line in view with room under it, the card goes under that line.
          await editor.evaluate((board) => {
            const scroller = board.closest<HTMLElement>(".mind-scroller");
            const rects = [...board.querySelectorAll("[data-proposal-id]")].flatMap((part) => [
              ...part.getClientRects(),
            ]);
            if (!scroller || rects.length === 0) return;
            const last = Math.max(...rects.map((rect) => rect.bottom));
            const view = scroller.getBoundingClientRect();
            scroller.scrollTop += last - (view.top + view.height * 0.3);
          });
          await window.waitForTimeout(400);
          const last = Math.max(...(await changeLines(window)).map((line) => boxBottom(line)));
          const card = await boxOf(bar);
          console.log(
            `change-bar ${where}, last line in view: ${await placeOf(window)} at ${Math.round(card.y)}, last line ends ${Math.round(last)}`,
          );
          expect.soft(await placeOf(window), `${where}: under its last line`).toBe("under");
          expect.soft(card.y, `${where}: under its last line`).toBeGreaterThanOrEqual(last - 1);
        }

        await pointAndClick(window, window.getByTestId("change-reject").first());
        await expect(parts).toHaveCount(0);
      }

      // Typing in the Note below a waiting change doesn't move its card from its change.
      await propose({ paragraph: "¶6", text: "Tide tables now come out every week." });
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

test("at the smallest window, a card docked over a change that fills the page leaves the bulk bar's controls a click", async () => {
  test.setTimeout(180_000);
  const { app, window } = await launchWithOwnAi(dataDir, {
    home: homeDir,
    extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
  });
  try {
    const { editor, growInput, propose } = await openHarbourLog(window);
    await setWindowSize(app, window, 900, 560);
    await setLanguage(window, "en");
    await propose(
      { paragraph: "¶10", text: LONG },
      { paragraph: "¶end+", text: LONG.replaceAll("long rewrite", "closing note") },
    );
    await editor.evaluate((board) => {
      const scroller = board.closest<HTMLElement>(".mind-scroller");
      const first = [...board.querySelectorAll("[data-proposal-id]")].find(
        (part) => part.getClientRects().length > 0,
      );
      if (!scroller || !first) return;
      scroller.scrollTop +=
        first.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 24;
    });
    await window.waitForTimeout(400);
    const firstLine = (await changeLines(window)).sort((a, b) => a.y - b.y)[0];
    if (firstLine) await window.mouse.click(firstLine.x + 4, firstLine.y + firstLine.height / 2);
    const bar = window.getByTestId("change-bar");
    await expect(bar).toBeVisible();
    const foot = window.getByTestId("changes-foot-bar");
    await expect(foot).toBeVisible();
    await window.waitForTimeout(400);
    const unreachable = await foot.evaluate((footBar) =>
      [...footBar.querySelectorAll("button")]
        .filter((button) => button.getBoundingClientRect().width > 0)
        .filter((button) => {
          const at = button.getBoundingClientRect();
          const hit = document.elementFromPoint(at.left + at.width / 2, at.top + at.height / 2);
          return !button.contains(hit);
        })
        .map((button) => button.textContent?.trim() ?? ""),
    );
    const card = await boxOf(bar);
    const footTop = (await boxOf(foot)).y;
    // Too short a page for the card under the change's first line: it docks above the bulk bar all
    // the same, over that line.
    console.log(
      `change-bar 900x560 two changes: card ${Math.round(card.x)},${Math.round(card.y)} ${Math.round(card.width)}x${Math.round(card.height)}; bulk bar from ${Math.round(footTop)}; first line ${firstLine ? `${Math.round(firstLine.y)} to ${Math.round(boxBottom(firstLine))}` : "not shown"}; out of reach: ${unreachable.join(", ") || "none"}`,
    );
    await window.screenshot({ path: test.info().outputPath("4111-en-900x560-two-changes.png") });
    expect.soft(unreachable, "900 x 560: bulk controls under the card").toEqual([]);
    expect.soft(boxBottom(card), "900 x 560: over the bulk bar").toBeLessThanOrEqual(footTop);

    // The long change at the Note's end, its card open: scrolled to the end, its last line shows
    // whole above the docked card.
    const toEnd = () =>
      editor.evaluate((board) => {
        const scroller = board.closest<HTMLElement>(".mind-scroller");
        if (scroller) scroller.scrollTop = scroller.scrollHeight;
      });
    for (const height of [560, 900]) {
      await setWindowSize(app, window, 900, height);
      await growInput();
      await toEnd();
      await window.waitForTimeout(400);
      const closing = editor.getByText("Line 70 of the closing note", { exact: false });
      await pointAndClick(window, closing);
      await expect(bar).toBeVisible();
      await toEnd();
      await window.waitForTimeout(400);
      const docked = await boxOf(bar);
      const last = (await changeLines(window)).sort((a, b) => boxBottom(b) - boxBottom(a))[0];
      console.log(
        `change-bar 900x${height} the Note's end: ${await placeOf(window)}, card ${Math.round(docked.y)} to ${Math.round(boxBottom(docked))}; last line ${last ? `${Math.round(last.y)} to ${Math.round(boxBottom(last))}` : "not shown"}`,
      );
      await window.screenshot({
        path: test.info().outputPath(`4111-en-900x${height}-the-notes-end.png`),
      });
      expect.soft(last, `900 x ${height}: the last line shows`).toBeDefined();
      if (height === 900) {
        expect.soft(await placeOf(window), "900 x 900: under the last line").toBe("under");
      }
      if (last) {
        expect
          .soft(boxBottom(last), `900 x ${height}: the last line under the card`)
          .toBeLessThanOrEqual(docked.y);
      }
    }
  } finally {
    await app.close();
  }
});
