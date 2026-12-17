/**
 * Where a waiting change's card stands (#4111): never over the words of its change nor over the
 * Note's input grown to its tallest, at 1440, 1100 and 900 wide, for a change at the top of the
 * page, one taller than the page, one at the Note's end and one that adds a table. Beside the
 * text it is never wider than the room there is, and scrolling or typing doesn't make it jump
 * back and forth between two places.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { expect, type Page, test } from "@playwright/test";
import { type AgentLaunch, ALL_SHARED_ID, type CoreBridge } from "../src/core/api";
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
} from "./app";
import { connectOwnAiStandIn, launchWithOwnAi } from "./ownAiStandIn";

let dataDir: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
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

async function connectAgent(window: Page): Promise<AgentLaunch> {
  return window.evaluate(async (allShared) => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    await bridge.setAgentsEnabled(true);
    const connected = await bridge.connectAgent({
      name: "Research assistant",
      client: "other",
      folderIds: [allShared],
      propose: true,
    });
    return connected.launch;
  }, ALL_SHARED_ID);
}

/** Every line of the waiting change that shows on the page, one box per line. */
const changeLines = (window: Page) =>
  frontMind(window)
    .getByTestId("mind-editor")
    .evaluate((editor) => {
      const page = editor.closest(".mind-tab-page")?.getBoundingClientRect();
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

test("a waiting change's card stays clear of its words and the Note's input", async () => {
  test.setTimeout(400_000);
  const { app, window } = await launchWithOwnAi(dataDir);
  try {
    await acceptPlainTextKeys(window);
    await dismissChatSetup(window);
    await connectOwnAiStandIn(window);
    const launch = await connectAgent(window);
    await mindWrittenBefore(window, "Harbour log", [
      { heading: "Harbour log" },
      ...Array.from({ length: PARAGRAPHS }, (_, at) => ({
        note: `Paragraph ${at + 1}. The harbour office posts the tide tables by the quay, and the pilots read them before each sailing out past the breakwater.`,
      })),
    ]);
    await openFromAll(window, "Harbour log", false);
    const editor = frontMind(window).getByTestId("mind-editor");
    await expect(editor).toContainText(`Paragraph ${PARAGRAPHS}.`);
    const mindId = (await frontMind(window).getAttribute("data-mind-id")) ?? "";
    const agent = new Client({ name: "change-bar-place", version: "1.0.0" });
    await agent.connect(new StdioClientTransport({ ...launch, stderr: "pipe" }));
    try {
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
      // An agent's change to a Note not in front waits for the User; the Note is opened after.
      const propose = async (paragraph: string, text: string) => {
        await pointAndClick(window, window.getByRole("tab").first());
        await expect(editor).toHaveCount(0);
        const read = (
          await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } })
        ).structuredContent as { version: string };
        const res = (
          await agent.callTool({
            name: "propose_changes",
            arguments: { mindId, version: read.version, changes: [{ paragraph, text }] },
          })
        ).structuredContent as { status: string };
        expect(res.status).toBe("waiting");
        await pointAndClick(window, window.getByRole("tab", { name: /Harbour log/ }).first());
        await expect(editor).toContainText("Paragraph 1.");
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
            const page = board.closest(".mind-tab-page");
            if (scroll === "bottom" && page) page.scrollTop = page.scrollHeight;
            else block?.scrollIntoView({ block: scroll === "top" ? "start" : "center" });
          }, change.scroll);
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
          const overWords = lines.reduce((sum, line) => sum + overlap(card, line), 0);
          const overInput = overlap(card, input);
          const wordsReachInput = lines.some((line) => boxBottom(line) > input.y - card.height);
          const beside = card.x >= boxRight(text);
          console.log(
            `change-bar ${where}: card ${Math.round(card.x)},${Math.round(card.y)} ${Math.round(card.width)}x${Math.round(card.height)}; over words ${Math.round(overWords)}; over input ${Math.round(overInput)}; ${beside ? `beside, room ${Math.round(boxRight(page) - card.x)}` : "in the column"}`,
          );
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
            if (!(await bar.isVisible())) continue;
            const now = await boxOf(bar);
            const shown = await changeLines(window);
            const top = Math.min(...shown.map((line) => line.y));
            const bottom = Math.max(...shown.map((line) => boxBottom(line)));
            sides.push(
              now.x >= boxRight(text)
                ? "beside"
                : now.y >= bottom - 1
                  ? "under"
                  : now.y < top
                    ? "above"
                    : "over",
            );
          }
          const flips = sides.filter(
            (side, at) => at > 1 && side === sides[at - 2] && side !== sides[at - 1],
          );
          console.log(`change-bar ${where}: while scrolling ${sides.join(" ")}`);
          expect.soft(flips, `${where}: back and forth while scrolling`).toEqual([]);

          await pointAndClick(window, window.getByTestId("change-reject").first());
          await expect(parts).toHaveCount(0);
        }

        // Typing in the Note below a waiting change doesn't move its card.
        await propose("¶6", "Tide tables now come out every week.");
        await editor.evaluate((board) =>
          board.querySelector("[data-proposal-id]")?.scrollIntoView({ block: "center" }),
        );
        const bar = window.getByTestId("change-bar");
        if (!(await bar.isVisible())) {
          const line = (await changeLines(window))[0];
          if (line) await window.mouse.click(line.x + 4, line.y + line.height / 2);
        }
        await expect(bar).toBeVisible();
        await pointAndClick(window, editor.getByText("Paragraph 9.", { exact: false }));
        await window.keyboard.press("End");
        const places = new Set<string>();
        for (const letter of "tides") {
          await window.keyboard.type(letter);
          await window.waitForTimeout(120);
          if (!(await bar.isVisible())) continue;
          const now = await boxOf(bar);
          places.add(`${Math.round(now.x)},${Math.round(now.y)}`);
        }
        console.log(`change-bar ${each.width} ${each.language} typing: ${[...places].join(" ")}`);
        expect
          .soft(places.size, `${each.width} ${each.language}: moved while typing`)
          .toBeLessThanOrEqual(1);
        const reject = window.getByTestId("change-reject").first();
        if (!(await reject.isVisible())) {
          const line = (await changeLines(window))[0];
          if (line) await window.mouse.click(line.x + 4, line.y + line.height / 2);
        }
        await pointAndClick(window, reject);
        await expect(editor.locator("[data-proposal-id]")).toHaveCount(0);
      }
    } finally {
      await agent.close();
    }
  } finally {
    await app.close();
  }
});
