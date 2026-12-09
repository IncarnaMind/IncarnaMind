import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { type AgentLaunch, ALL_SHARED_ID, type CoreBridge } from "../src/core/api";
import { translate } from "../src/shared/i18n";
import {
  acceptPlainTextKeys,
  clickEndOf,
  createDataFolder,
  dismissChatSetup,
  frontMind,
  launchApp,
  newMind,
  pointAndClick,
  removeDataFolder,
  slideSelect,
} from "./app";
import { assertNoBuiltInChatModel } from "./ownAiStandIn";

/*
 * AI text (#95, #4256): what the User's own AI writes into a Note stays in the Answer's ink
 * until the User types over it or marks it as theirs (⌘K Mark as mine), and Undo takes that back.
 * What the User types in it, an input method's text included, is theirs alone.
 */

const SCREENSHOTS = process.env.INCARNAMIND_SCREENSHOTS;
const screenshot = async (window: Page, name: string) => {
  if (SCREENSHOTS) await window.screenshot({ path: join(SCREENSHOTS, `${name}.png`) });
};

/** DESIGN.md: the User's writing in `ink`, AI text in `ink-answer`. */
const INK = "rgb(23, 25, 28)";
const AI_INK = "rgb(59, 64, 72)";

let dataDir: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
});

const setLanguage = (window: Page, language: "en" | "zh-CN") =>
  window.evaluate(
    (value) =>
      (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.updateSettings({
        user: { language: value },
      }),
    language,
  );

/** How the text holding `words` is drawn, and whether it is AI text. */
function inkOf(line: Locator, words: string): Promise<{ color: string; ai: boolean }> {
  return line.evaluate((element, wanted) => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const parent = node.parentElement;
      if (!parent || !node.textContent?.includes(wanted)) continue;
      return {
        color: getComputedStyle(parent).color,
        ai: parent.closest(".generated-text") !== null,
      };
    }
    throw new Error(`"${wanted}" isn't in the line.`);
  }, words);
}

const MINE = { color: INK, ai: false };
const AI = { color: AI_INK, ai: true };

async function connectMcp(window: Page): Promise<AgentLaunch> {
  return window.evaluate(async (allShared) => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    await bridge.setAgentsEnabled(true);
    const connected = await bridge.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [allShared],
      propose: true,
    });
    return connected.launch;
  }, ALL_SHARED_ID);
}

/** A Note with a line of the User's, then AI-written paragraphs and code added via MCP `propose_changes`. */
async function mindWithOwnAiText(window: Page) {
  const launch = await connectMcp(window);
  await newMind(window);
  const editor = frontMind(window).getByTestId("mind-editor");
  await editor.click();
  await window.keyboard.type("My own line.");
  const mindId = (await frontMind(window).getAttribute("data-mind-id")) ?? "";

  const agent = new Client({ name: "ai-text-test", version: "1.0.0" });
  await agent.connect(new StdioClientTransport({ ...launch, stderr: "pipe" }));
  try {
    const read = (await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } }))
      .structuredContent as { version: string };
    const proposed = (
      await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId,
          version: read.version,
          changes: [
            {
              paragraph: "¶1+",
              text: [
                "This is a scripted Answer to: How do tides work?",
                "",
                "```ts",
                "const springTide = true;",
                "```",
                "",
                "That is all.",
              ].join("\n"),
            },
          ],
        },
      })
    ).structuredContent as { status: string };
    expect(proposed.status).toBe("applied");
  } finally {
    await agent.close();
  }

  const own = editor.locator(":scope > p").first();
  const line = editor.locator(":scope > p").nth(1);
  await expect(line).toHaveText("This is a scripted Answer to: How do tides work?");
  return { editor, own, line };
}

/** Runs a selection command from the command palette (sidebar Search keeps the editor's selection). */
async function runSelectionCommand(window: Page, id: string, label: string): Promise<void> {
  await pointAndClick(window, window.getByTestId("sidebar-search"));
  await expect(window.getByTestId("palette-search")).toBeFocused();
  await window.keyboard.type(label);
  const item = window.getByTestId("palette").locator(`[data-key="command:${id}"]`);
  await expect(item).toContainText(label);
  await pointAndClick(window, item);
}

test("AI-written text in a Note stays AI text until typed over or marked as mine via ⌘K, with Undo", async () => {
  const { app, window } = await launchApp(dataDir);
  try {
    await acceptPlainTextKeys(window);
    await dismissChatSetup(window);
    await assertNoBuiltInChatModel(window);
    const { editor, own, line } = await mindWithOwnAiText(window);
    expect(await inkOf(own, "My own line.")).toEqual(MINE);
    expect(await inkOf(line, "Answer to")).toEqual(AI);
    // Its code is AI text too.
    await expect(editor.locator("pre .generated-text")).not.toHaveCount(0);
    await screenshot(window, "ai-text-en");

    // Typed inside it, and over words of it: only what was typed is the User's.
    await slideSelect(window, line, "Answer");
    await window.keyboard.press("ArrowLeft");
    await window.keyboard.type("short ");
    await slideSelect(window, line, "tides work");
    await window.keyboard.type("seas turn");
    await expect(line).toHaveText("This is a scripted short Answer to: How do seas turn?");
    expect(await inkOf(line, "short ")).toEqual(MINE);
    expect(await inkOf(line, "seas turn")).toEqual(MINE);
    expect(await inkOf(line, "Answer to")).toEqual(AI);
    await screenshot(window, "ai-text-typed-en");

    // Mark as mine via the command palette; Undo takes it back.
    await slideSelect(window, line, "Answer to");
    await runSelectionCommand(window, "edit.markAsMine", translate("en", "editor.ai.markAsMine"));
    await expect.poll(() => inkOf(line, "Answer to")).toEqual(MINE);
    await expect(window.getByTestId("undo-line")).toContainText("Marked as yours");
    await screenshot(window, "marked-as-mine-en");
    await window.keyboard.press("ControlOrMeta+z");
    await expect.poll(() => inkOf(line, "Answer to")).toEqual(AI);

    // By keyboard: selected with Shift+ArrowLeft and marked as mine via the command palette.
    const last = editor.locator(":scope > p", { hasText: "That is all." });
    await clickEndOf(window, last);
    for (let index = 0; index < "all.".length; index++) {
      await window.keyboard.press("Shift+ArrowLeft");
    }
    await runSelectionCommand(window, "edit.markAsMine", translate("en", "editor.ai.markAsMine"));
    await expect.poll(() => inkOf(last, "all.")).toEqual(MINE);
    expect(await inkOf(last, "That is ")).toEqual(AI);

    // In Chinese, via the command palette.
    await setLanguage(window, "zh-CN");
    await slideSelect(window, line, "scripted");
    await runSelectionCommand(
      window,
      "edit.markAsMine",
      translate("zh-CN", "editor.ai.markAsMine"),
    );
    await expect(window.getByTestId("undo-line")).toContainText("已标为你写的");
    await expect.poll(() => inkOf(line, "scripted")).toEqual(MINE);
  } finally {
    await app.close();
  }
});

test("what an input method writes inside AI text, or over a selection of it, is the User's", async () => {
  const { app, window } = await launchApp(dataDir);
  try {
    await acceptPlainTextKeys(window);
    await dismissChatSetup(window);
    await assertNoBuiltInChatModel(window);
    const { line } = await mindWithOwnAiText(window);
    const session = await window.context().newCDPSession(window);
    try {
      // At a cursor inside a word's run.
      await slideSelect(window, line, "Answer");
      await window.keyboard.press("ArrowLeft");
      await session.send("Input.imeSetComposition", {
        text: "chao",
        selectionStart: 4,
        selectionEnd: 4,
      });
      await session.send("Input.insertText", { text: "潮汐" });
      // Over selected words of it.
      await slideSelect(window, line, "tides work");
      await session.send("Input.imeSetComposition", {
        text: "hai",
        selectionStart: 3,
        selectionEnd: 3,
      });
      await session.send("Input.insertText", { text: "海浪" });
    } finally {
      await session.detach();
    }
    await expect(line).toHaveText("This is a scripted 潮汐Answer to: How do 海浪?");
    expect(await inkOf(line, "潮汐")).toEqual(MINE);
    expect(await inkOf(line, "海浪")).toEqual(MINE);
    expect(await inkOf(line, "Answer to")).toEqual(AI);
  } finally {
    await app.close();
  }
});
