import { chmod, mkdir, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { expect, type Page, test } from "@playwright/test";
import type { AgentLaunch, CoreBridge } from "../src/core/api";
import { SHOW_AGENT_CONNECTION } from "../src/shared/agentConnection";
import {
  acceptPlainTextKeys,
  catchCopies,
  checkCard,
  copied,
  createDataFolder,
  dismissChatSetup,
  expectReadyDocuments,
  frontMind,
  launchApp,
  motionSettled,
  pathsOpened,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  urlsOpened,
} from "./app";

test.skip(!SHOW_AGENT_CONNECTION, "Your AI is hidden while SHOW_AGENT_CONNECTION is false.");
test.skip(process.platform === "win32", "The stand-in for Claude Code starts from a shell script.");

/*
 * A check card's fix in the Note's own conversation (#3896): with no model set up and Claude Code
 * running here, the card's "Ask Claude Code to fix it" sends the sentence, what the check found
 * and its quote as a request of the Note's conversation, as if typed in its input. The card
 * closes, the sentence's mark says it is being fixed, the request shows in the conversation, and
 * the change is written in place with Undo; Fix all goes the same way. Nothing opens, nothing is
 * copied, and no request waits for the AI to read it. A Node script stands in for `claude`.
 */

let dataDir: string;
let sources: string;
let home: string;
let bin: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await realpath(await createDataFolder());
  home = await realpath(await createDataFolder());
  bin = await realpath(await createDataFolder());
  await writeFile(
    join(bin, "claude"),
    `#!/bin/sh\nexec "${process.execPath}" "${join(__dirname, "fixtures", "fakeClaudeCode.mjs")}" "$@"\n`,
  );
  await chmod(join(bin, "claude"), 0o755);
});
test.afterEach(async () => {
  for (const folder of [dataDir, sources, home, bin]) await removeDataFolder(folder);
});

async function shot(window: Page, name: string) {
  const folder = process.env.INCARNAMIND_SCREENSHOTS;
  if (!folder) return;
  await mkdir(folder, { recursive: true });
  await motionSettled(window);
  await window.screenshot({ path: join(folder, `${name}.png`), animations: "disabled" });
}

const CASES = {
  en: {
    summary:
      "# Tallow Sound Ferries: 2025 annual summary\n\nIn 2025 the company ran 2,816 crossings. Fuel cost £310,000 over the year, up from £284,000 in 2024.\n",
    title: "Ferry report for the board",
    crossings: "Tallow Sound Ferries ran 2,816 crossings in 2025.",
    fuel: "Fuel cost doubled over the year.",
    booking: "The board approved a new booking system for 2026.",
    fixedFuel: "Fuel cost rose from £284,000 to £310,000 over the year.",
    fixedBooking: "The board discussed a new booking system.",
    quote: "Fuel cost £310,000 over the year, up from £284,000 in 2024.",
    ask: "Ask Claude Code to fix it",
    fixing: "Claude Code is fixing this sentence…",
    askAll: "Ask Claude Code to fix 2",
    request: (fuel: string, quote: string) =>
      `This sentence in my note is contradicted by my Documents. Correct it from my Documents, taking out whatever they don’t say, and change nothing else:\n\n“${fuel}”\n\nMy Documents say: “${quote}”`,
    requestAll: (fuel: string, quote: string, booking: string) =>
      `These 2 sentences in my note need a look. Correct each from my Documents, taking out whatever they don’t say, and change nothing else:\n\n1. This sentence is contradicted by my Documents: “${fuel}”\n\nMy Documents say: “${quote}”\n2. This sentence isn’t found in my Documents: “${booking}”`,
    undo: "Undo",
    reply: "Fixed it from your Documents.",
    why: { fuel: "£310,000 against £284,000 is not double.", booking: "No Document says so." },
  },
  "zh-CN": {
    summary:
      "# 塔洛海峡渡轮：2025 年度摘要\n\n2025 年公司共运营 2,816 个航次。全年燃料成本为 31 万英镑，2024 年为 28.4 万英镑。\n",
    title: "给董事会的渡轮报告",
    crossings: "塔洛海峡渡轮在 2025 年运营了 2,816 个航次。",
    fuel: "全年燃料成本翻了一番。",
    booking: "董事会批准了 2026 年的新订票系统。",
    fixedFuel: "全年燃料成本从 28.4 万英镑增至 31 万英镑。",
    fixedBooking: "董事会讨论了新的订票系统。",
    quote: "全年燃料成本为 31 万英镑，2024 年为 28.4 万英镑。",
    ask: "交给 Claude Code 修改",
    fixing: "Claude Code 正在修改这句话…",
    askAll: "交给 Claude Code 修改这 2 句",
    request: (fuel: string, quote: string) =>
      `我笔记里的这句话与我的文档矛盾。请根据我的文档改正它，删去文档里没有的内容，其他内容不要改动：\n\n“${fuel}”\n\n我的文档写的是：“${quote}”`,
    requestAll: (fuel: string, quote: string, booking: string) =>
      `我笔记里有 2 句需要留意。请根据我的文档逐句改正，删去文档里没有的内容，其他内容不要改动：\n\n1. 这句话与我的文档矛盾：“${fuel}”\n\n我的文档写的是：“${quote}”\n2. 这句话在我的文档中找不到：“${booking}”`,
    undo: "撤销",
    reply: "已改正。",
    why: { fuel: "31 万英镑对 28.4 万英镑，不是翻了一番。", booking: "没有文档这样写。" },
  },
} as const;

/** The summary in a Folder Claude Code reads and may propose changes to. */
async function connected(
  window: Page,
  summary: string,
): Promise<{ documentId: string; launch: AgentLaunch }> {
  const path = join(sources, "Annual summary 2025.md");
  await writeFile(path, summary);
  const made = await window.evaluate(async (path) => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    const folder = await bridge.createLibraryGroup({ name: "Tallow Sound", description: "" });
    const {
      documents: [added],
    } = await bridge.addDocuments([path], { groupId: folder.id });
    await bridge.setAgentsEnabled(true);
    const claude = await bridge.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [folder.id],
      propose: true,
    });
    return { documentId: added?.id ?? "", launch: claude.launch };
  }, path);
  await expectReadyDocuments(window, 1);
  return made;
}

/**
 * The Note Claude Code wrote and checked itself, over its connection: the fuel sentence
 * contradicted by the summary's quote, the booking sentence not found, the crossings supported.
 */
async function writtenAndChecked(
  launch: AgentLaunch,
  documentId: string,
  words: (typeof CASES)[keyof typeof CASES],
): Promise<string> {
  const agent = new Client({ name: "test-agent", version: "1.0.0" });
  await agent.connect(new StdioClientTransport({ ...launch, stderr: "pipe" }));
  try {
    const made = await agent.callTool({
      name: "create_mind",
      arguments: {
        title: words.title,
        markdown: `${words.crossings} ${words.fuel}\n\n${words.booking}`,
      },
    });
    const { mindId } = made.structuredContent as { mindId: string };
    const read = (await agent.callTool({ name: "read_passages", arguments: { documentId } }))
      .structuredContent as { passages: { passageId: string; text: string }[] };
    const passage = read.passages.find((each) => each.text.includes(words.quote));
    const crossing =
      words.summary
        .split("\n")
        .at(-2)
        ?.split(/(?<=[.。])\s*/)[0] ?? "";
    const cited = (
      await agent.callTool({
        name: "cite",
        arguments: {
          citations: [
            { passageId: passage?.passageId, quote: words.quote },
            { passageId: passage?.passageId, quote: crossing },
          ],
        },
      })
    ).structuredContent as { citations: { cite: string | null }[] };
    const [fuelCite, crossingCite] = cited.citations.map((each) =>
      each.cite?.startsWith("[cite:") ? each.cite : `[cite:${each.cite}]`,
    );
    const { task, sentences } = (
      await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } })
    ).structuredContent as { task: string; sentences: { n: number; text: string }[] };
    const n = (text: string) => sentences.find((each) => each.text === text)?.n;
    await agent.callTool({
      name: "report_check",
      arguments: {
        mindId,
        task,
        results: [
          { n: n(words.crossings), verdict: "supported", cites: [crossingCite] },
          {
            n: n(words.fuel),
            verdict: "contradicted",
            cites: [fuelCite],
            otherwise: [fuelCite],
            explanation: words.why.fuel,
          },
          { n: n(words.booking), verdict: "not found", explanation: words.why.booking },
        ],
      },
    });
    return mindId;
  } finally {
    await agent.close();
  }
}

for (const language of ["en", "zh-CN"] as const) {
  test(`a check card's fix goes into the Note's own conversation and is written in place, as Fix all is, with nothing opened (${language})`, async () => {
    const words = CASES[language];
    const { app, window } = await launchApp(dataDir, {
      home,
      ownAi: join(bin, "claude"),
      extraEnv: { INCARNAMIND_TEST_OWN_AI_MODE_FILE: join(bin, "mode") },
    });
    await acceptPlainTextKeys(window);
    try {
      await dismissChatSetup(window);
      await catchCopies(window);
      await setWindowSize(app, window, 1440, 900);
      if (language !== "en") await setLanguage(window, language);
      const { documentId, launch } = await connected(window, words.summary);
      const mindId = await writtenAndChecked(launch, documentId, words);
      await pointAndClick(
        window,
        window.locator(`[data-testid="mind-tab"][data-mind-id="${mindId}"]`),
      );
      await expect(frontMind(window)).toHaveAttribute("data-mind-id", mindId);
      const box = window.locator(
        '[data-testid="tab-group"][data-focused] [data-testid="note-ask"]',
      );
      await expect(box.getByTestId("note-ask-input")).toBeVisible();

      // The card's fix, its first action, goes into the Note's conversation: the card closes and
      // the sentence's mark says it is being fixed while the request runs.
      await writeFile(join(bin, "mode"), "fix");
      await writeFile(join(bin, "mode.step"), "0");
      await writeFile(
        join(bin, "mode.fix"),
        JSON.stringify({ [words.fuel]: words.fixedFuel, [words.booking]: words.fixedBooking }),
      );
      const mark = frontMind(window).locator(
        '[data-testid="claim-mark"][data-check="contradicted"]',
      );
      await pointAndClick(window, mark);
      const card = window.getByTestId("claim-card");
      const fix = card.getByTestId("claim-ask-agent");
      await expect(fix).toHaveText(words.ask);
      await expect(fix).toBeVisible();
      await pointAndClick(window, fix);
      await expect(card).toBeHidden();
      await expect(mark).toHaveAttribute("data-fixing", "true");
      await expect(mark).toHaveAttribute("aria-label", words.fixing);
      await expect(box.getByTestId("note-ask-pill")).toHaveAttribute("data-state", "working");
      await shot(window, `card-fix-working-${language}`);

      // The request shows in the conversation as the User would have typed it.
      const toggle = window.locator(
        '[data-testid="tab-group"][data-focused] [data-testid="note-ask-conversation-toggle"]',
      );
      await pointAndClick(window, toggle);
      const turn = window.getByTestId("note-column-turn").last();
      await expect(turn.locator(".note-column-bubble")).toHaveText(
        words.request(words.fuel, words.quote),
      );

      // It lands in place, with the applied line and its Undo, and the conversation says so;
      // Undo puts the sentence back.
      await writeFile(join(bin, "mode.step"), "2");
      await expect(turn.getByTestId("note-column-reply")).toContainText(words.reply);
      await expect(frontMind(window)).toContainText(words.fixedFuel);
      await expect(frontMind(window)).not.toContainText(words.fuel);
      await expect(frontMind(window)).toContainText(words.booking);
      await expect(frontMind(window).locator('[data-fixing="true"]')).toHaveCount(0);
      const line = frontMind(window).getByTestId("applied-line");
      const undo = line.getByTestId("applied-undo");
      await expect(undo).toHaveText(words.undo);
      await shot(window, `card-fix-landed-${language}`);
      await pointAndClick(window, undo);
      await expect(frontMind(window)).toContainText(words.fuel);

      // Fix all, from the Note's check card, goes the same way, both sentences in one request.
      await writeFile(join(bin, "mode.step"), "2");
      const checks = await checkCard(window);
      const askAll = checks.getByTestId("badge-ask-agent-all");
      await expect(askAll).toHaveText(words.askAll);
      await pointAndClick(window, askAll);
      await expect(frontMind(window)).toContainText(words.fixedFuel);
      await expect(frontMind(window)).toContainText(words.fixedBooking);
      if ((await toggle.getAttribute("aria-expanded")) !== "true")
        await pointAndClick(window, toggle);
      await expect(
        window.getByTestId("note-column-turn").last().locator(".note-column-bubble"),
      ).toHaveText(words.requestAll(words.fuel, words.quote, words.booking));

      // Nothing opened, nothing copied, no line about a request waiting in another app.
      expect(await urlsOpened(app)).toEqual([]);
      expect(await pathsOpened(app)).toEqual([]);
      expect(await copied(window)).toBe("");
      await expect(window.getByTestId("copied-line")).toHaveText("");
      await expect(window.getByTestId("assistant")).toBeHidden();
    } finally {
      await app.close();
    }
  });
}
