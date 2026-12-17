import { realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { SHOW_AGENT_CONNECTION } from "../src/shared/agentConnection";
import { translate } from "../src/shared/i18n";
import {
  acceptPlainTextKeys,
  agentsToConnect,
  catchCopies,
  closeSettings,
  copied,
  createDataFolder,
  dismissChatSetup,
  enterContent,
  expectReadyDocuments,
  frontMind,
  launchApp,
  motionSettled,
  nameMind,
  newMind,
  openSettings,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "./app";

test.skip(!SHOW_AGENT_CONNECTION, "Your AI is hidden while SHOW_AGENT_CONNECTION is false.");

/*
 * The card of a paragraph an outside agent adds speaks for the agent (#4392): after the User types
 * in it, the card quotes and counts only the agent's words, and only those carry the change's
 * underline. Stills of the Note and its card, in English and Chinese.
 */

const WORDS = {
  en: {
    note: ["Tides rise twice a day.", "The harbour office posts the times each week."],
    rewrites: [
      "Tides rise and fall two times a day.",
      "Each Monday, port staff publish the weekly tide times.",
    ],
    added: "Neap tides come at the first and third quarters of the moon.",
    typed: "My own note.",
  },
  "zh-CN": {
    note: ["潮水一天涨两次。", "港务处每周公布潮汐时间。"],
    rewrites: ["潮水一天涨两回。", "码头职员逢周一贴出下周的涨落表。"],
    added: "小潮出现在上弦月和下弦月的时候，潮差最小。",
    typed: "我自己的笔记。",
  },
} as const;

let dataDir: string;
let sources: string;
let home: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await realpath(await createDataFolder());
  home = await realpath(await createDataFolder());
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(sources);
  await removeDataFolder(home);
});

async function still(window: Page, name: string) {
  await motionSettled(window);
  await window.screenshot({ path: test.info().outputPath(`${name}.png`) });
}

for (const language of ["en", "zh-CN"] as const) {
  const words = WORDS[language];
  test(`the card quotes and counts only the agent's words after the User types in its paragraph (${language})`, async () => {
    const { app, window } = await launchApp(dataDir, { home });
    try {
      await dismissChatSetup(window);
      await setWindowSize(app, window, 1440, 900);
      const tides = join(sources, "Tides.md");
      await writeFile(tides, "# Tides\n\nSpring tides happen twice a month.\n");
      const coast = await window.evaluate(async (path) => {
        const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        const folder = await bridge.createLibraryGroup({ name: "Coast", description: "The sea." });
        await bridge.addDocuments([path], { groupId: folder.id });
        return folder.id;
      }, tides);
      await expectReadyDocuments(window, 1);
      await catchCopies(window);
      await acceptPlainTextKeys(window);

      await newMind(window);
      await nameMind(window, language === "en" ? "Field notes" : "观察笔记");
      await enterContent(window);
      await window.keyboard.type(words.note[0]);
      await window.keyboard.press("Enter");
      await window.keyboard.type(words.note[1]);
      const editor = frontMind(window).getByTestId("mind-editor");
      const mindId = (await frontMind(window).getAttribute("data-mind-id")) ?? "";
      await window.evaluate(
        async (place) => {
          await (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.moveToFolder({
            mindIds: [place.mindId],
            folderId: place.folderId,
          });
        },
        { mindId, folderId: coast },
      );

      const page = await openSettings(window, "ai");
      await (await agentsToConnect(page))
        .locator('[data-client="other"]')
        .getByTestId("agent-connect")
        .click();
      const dialog = window.getByTestId("connect-agent-dialog");
      await dialog.getByTestId("connect-agent-name").fill("Research assistant agent");
      await dialog.getByTestId("agent-share-folders").check();
      await dialog.getByTestId("agent-folder").check();
      await dialog.getByTestId("agent-propose").check();
      await dialog.getByTestId("connect-agent-allow").click();
      await expect.poll(() => copied(window)).not.toBe("");
      const settings = JSON.parse(await copied(window)) as {
        mcpServers: {
          incarnamind: { command: string; args: string[]; env: Record<string, string> };
        };
      };
      const server = settings.mcpServers.incarnamind;
      await closeSettings(window);
      await setLanguage(window, language);

      const agent = new Client({ name: "test-agent", version: "1.0.0" });
      await agent.connect(new StdioClientTransport({ ...server, stderr: "pipe" }));
      try {
        const read = await agent.callTool({
          name: "read_mind",
          arguments: { mindId, named: true },
        });
        const { version } = read.structuredContent as { version: string };
        const proposed = await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId,
            version,
            // A rewrite of most of the User's text waits, the added paragraph with it.
            changes: [
              { paragraph: "¶1", text: words.rewrites[0] },
              { paragraph: "¶1+", text: words.added },
              { paragraph: "¶2", text: words.rewrites[1] },
            ],
          },
        });
        expect(proposed.structuredContent).toMatchObject({ status: "waiting" });
      } finally {
        await agent.close();
      }

      const added = editor.locator("p.proposal-node--insert");
      await expect(added).toHaveText(words.added);
      await pointAndClick(window, added);
      await window.keyboard.press("Home");
      await window.keyboard.type(`${words.typed} `);
      await expect(added).toHaveText(`${words.typed} ${words.added}`);
      const bar = window.getByTestId("change-bar");
      await expect(bar.getByTestId("change-reject")).toBeVisible();
      await still(window, `card-typed-words-${language}`);
      // The bar of changes stands above the line saying where the agent is asked, not over it.
      const elsewhere = await window.getByTestId("note-foot-elsewhere").boundingBox();
      const footBar = await window.getByTestId("changes-foot-bar").boundingBox();
      expect(elsewhere && footBar && footBar.y + footBar.height).toBeLessThanOrEqual(
        elsewhere?.y ?? 0,
      );

      const summary = bar.getByTestId("change-card-summary");
      await expect(summary).toContainText(words.added.slice(0, 12));
      await expect(summary).not.toContainText(words.typed);
      await expect(bar.getByTestId("change-bar-uncited")).toHaveText(
        translate(language, "proposal.uncited.one"),
      );
      // "Rewrites most of your text" stands only on the card that takes out most of the words it
      // touches: not on the one that changes one word, nor on the one that adds.
      const cards = window.locator("[data-change-card]");
      await expect(cards).toHaveCount(3);
      await expect(bar.getByTestId("change-bar-held")).toHaveCount(0);
      await expect(cards.nth(0).getByTestId("change-bar-held")).toHaveCount(0);
      await expect(cards.nth(2).getByTestId("change-bar-held")).toHaveText(
        translate(language, "proposal.held.mostText"),
      );
      await expect(added).toHaveCSS("text-decoration-line", "none");
      await expect(added.locator(".generated-text").first()).toHaveCSS(
        "text-decoration-line",
        "underline",
      );
    } finally {
      await app.close();
    }
  });
}
