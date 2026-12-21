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

/** How `words` is marked in `line`: its ink, whether it is AI text, and whether it carries a Proposal mark. */
function proposalInkOf(
  line: Locator,
  words: string,
): Promise<{ color: string; ai: boolean; proposal: boolean }> {
  return line.evaluate((element, wanted) => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const parent = node.parentElement;
      if (!parent || !node.textContent?.includes(wanted)) continue;
      return {
        color: getComputedStyle(parent).color,
        ai: parent.closest(".generated-text") !== null,
        proposal: parent.closest("ins.proposal-insert, del.proposal-delete") !== null,
      };
    }
    throw new Error(`"${wanted}" isn't in the line.`);
  }, words);
}

/**
 * Whether the page's caret, where the input method draws its candidates, sits right after
 * `composing` on the same line.
 */
function caretAfterComposition(line: Locator, composing: string): Promise<boolean> {
  return line.evaluate((element, wanted) => {
    const selection = getSelection();
    const node = selection?.focusNode;
    if (!selection || !node || !element.contains(node)) return false;
    const before = (node.textContent ?? "").slice(0, selection.focusOffset);
    if (!before.endsWith(wanted)) return false;
    const last = document.createRange();
    last.setStart(node, selection.focusOffset - 1);
    last.setEnd(node, selection.focusOffset);
    const caret = selection.getRangeAt(0).getBoundingClientRect();
    const letter = last.getBoundingClientRect();
    return Math.abs(caret.left - letter.right) < 2 && Math.abs(caret.top - letter.top) < 4;
  }, composing);
}

// protects=real multi-step Chinese IME composition ("ni hao" -> "你好") at the end, start, and middle of a pending insert and right after a pending delete is never cut off, carries no Proposal or AI mark from its first letter, keeps the caret right after it, appears once, and stays when the change is rejected; fails_when=stripping marks mid-composition breaks IME or composed characters inherit Proposal marks and vanish on Reject
test("multi-step Chinese IME composition at every pending Proposal edge stays once with no Proposal mark and survives Reject", async () => {
  const { app, window } = await launchApp(dataDir);
  try {
    await acceptPlainTextKeys(window);
    await dismissChatSetup(window);
    await assertNoBuiltInChatModel(window);
    const launch = await connectMcp(window);
    await newMind(window);
    const editor = frontMind(window).getByTestId("mind-editor");
    await editor.click();

    const anchorOriginal =
      "The harbour office publishes the full weekly tide timetable every Monday morning and posts updated coastal weather bulletins along the quay for visiting vessels and local fishing crews.";
    const anchorRewrite =
      "Port officials issue revised marine schedules on Tuesday afternoons and broadcast storm advisories across every berth for arriving tankers and regional survey boats.";

    const initialLines = [
      "Tides rise twice a day.",
      "Tides rise twice a day.",
      "Tides rise twice a day.",
      "Ships wait, very early, near the pier each dawn along the outer harbour wall.",
      anchorOriginal,
    ];
    for (let i = 0; i < initialLines.length; i++) {
      await window.keyboard.type(initialLines[i] ?? "");
      if (i < initialLines.length - 1) await window.keyboard.press("Enter");
    }
    await expect(editor.locator(":scope > p")).toHaveText(initialLines);
    const mindId = (await frontMind(window).getAttribute("data-mind-id")) ?? "";

    const agent = new Client({ name: "ai-text-ime-proposal", version: "1.0.0" });
    await agent.connect(new StdioClientTransport({ ...launch, stderr: "pipe" }));
    const session = await window.context().newCDPSession(window);
    try {
      const proposeWaiting = async (changes: { paragraph: string; text: string }[]) => {
        const read = (
          await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } })
        ).structuredContent as { version: string };
        const res = (
          await agent.callTool({
            name: "propose_changes",
            arguments: {
              mindId,
              version: read.version,
              changes: [...changes, { paragraph: "¶5", text: anchorRewrite }],
            },
          })
        ).structuredContent as { status: string };
        expect(res.status).toBe("waiting");
      };

      const composeNiHao = async (line: Locator) => {
        for (const step of ["n", "ni", "ni ", "ni h", "ni hao"]) {
          await session.send("Input.imeSetComposition", {
            text: step,
            selectionStart: step.length,
            selectionEnd: step.length,
          });
        }
        await expect(line).toContainText("ni hao");
        const midText = (await line.textContent()) ?? "";
        expect((midText.match(/ni/g) ?? []).length).toBe(1);
        expect(await proposalInkOf(line, "ni hao")).toMatchObject({ ai: false, proposal: false });
        expect(await caretAfterComposition(line, "ni hao")).toBe(true);
        await session.send("Input.insertText", { text: "你好" });
        await expect(line).toContainText("你好");
        await expect(line).not.toContainText("ni hao");
        const afterText = (await line.textContent()) ?? "";
        expect((afterText.match(/你好/g) ?? []).length).toBe(1);
        await expect
          .poll(() => proposalInkOf(line, "你好"))
          .toEqual({ color: INK, ai: false, proposal: false });
      };

      const rejectAll = async () => {
        const pending = editor.locator("ins.proposal-insert, del.proposal-delete, [data-proposal]");
        for (let tries = 0; tries < 4; tries++) {
          if ((await pending.count()) === 0) break;
          const reject = window.getByTestId("change-reject").first();
          if (!(await reject.isVisible())) await pointAndClick(window, pending.first());
          await expect(reject).toBeVisible();
          await pointAndClick(window, reject);
        }
        await expect(pending).toHaveCount(0);
      };

      // 1. End of a pending insert.
      await proposeWaiting([{ paragraph: "¶1", text: "Tides rise and fall two times a day." }]);
      const p1 = editor.locator(":scope > p").nth(0);
      const ins1 = p1.locator("ins.proposal-insert");
      await expect(ins1).toHaveText("and fall two times");
      await slideSelect(window, ins1, "two times");
      await window.keyboard.press("ArrowRight");
      await composeNiHao(p1);
      await rejectAll();
      await expect(p1).toHaveText("Tides rise twice你好 a day.");

      // 2. Start of a pending insert.
      await proposeWaiting([{ paragraph: "¶2", text: "Tides rise and fall two times a day." }]);
      const p2 = editor.locator(":scope > p").nth(1);
      const ins2 = p2.locator("ins.proposal-insert");
      await expect(ins2).toHaveText("and fall two times");
      await slideSelect(window, ins2, "and fall");
      await window.keyboard.press("ArrowLeft");
      await composeNiHao(p2);
      await rejectAll();
      await expect(p2).toHaveText("Tides rise twice你好 a day.");

      // 3. Middle of a pending insert.
      await proposeWaiting([{ paragraph: "¶3", text: "Tides rise and fall two times a day." }]);
      const p3 = editor.locator(":scope > p").nth(2);
      const ins3 = p3.locator("ins.proposal-insert");
      await expect(ins3).toHaveText("and fall two times");
      await slideSelect(window, ins3, "two times");
      await window.keyboard.press("ArrowLeft");
      await composeNiHao(p3);
      await rejectAll();
      await expect(p3).toHaveText("Tides rise twice你好 a day.");

      // 4. Right after a pending delete.
      await proposeWaiting([
        {
          paragraph: "¶4",
          text: "Ships wait near the pier each dawn along the outer harbour wall.",
        },
      ]);
      const p4 = editor.locator(":scope > p").nth(3);
      const del4 = p4.locator("del.proposal-delete");
      await expect(del4).toHaveText(", very early,");
      await expect(p4.locator("ins.proposal-insert")).toHaveCount(0);
      await slideSelect(window, del4, ", very early,");
      await window.keyboard.press("ArrowRight");
      await composeNiHao(p4);
      await rejectAll();
      await expect(p4).toHaveText(
        "Ships wait, very early,你好 near the pier each dawn along the outer harbour wall.",
      );
    } finally {
      await session.detach();
      await agent.close();
    }
  } finally {
    await app.close();
  }
});
