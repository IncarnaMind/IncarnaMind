/**
 * Selected list items and table cells apply at once (with one Undo) when the AI changes only the
 * selected words, and wait to be accepted when the AI changes words outside the selection (#4921).
 * Runs with a scripted stand-in for Claude Code on Linux, macOS, and Windows in English and
 * Simplified Chinese.
 */
import { chmod, readFile, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { Editor, JSONContent } from "@tiptap/core";
import type { CoreBridge } from "../src/core/api";
import { SHOW_AGENT_CONNECTION } from "../src/shared/agentConnection";
import { openFromAllByKey } from "./all";
import {
  acceptPlainTextKeys,
  createDataFolder,
  dismissChatSetup,
  expectReadyDocuments,
  frontMind,
  launchApp,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  slideSelect,
} from "./app";

test.skip(!SHOW_AGENT_CONNECTION, "Your AI is hidden while SHOW_AGENT_CONNECTION is false.");

let dataDir: string;
let sources: string;
let home: string;
let bin: string;
let claudeBin: string;
let planFile: string;

test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await realpath(await createDataFolder());
  home = await realpath(await createDataFolder());
  bin = await realpath(await createDataFolder());
  planFile = join(bin, "plan.json");
  const fixture = join(__dirname, "fixtures", "fakeSelectionNested.mjs");
  if (process.platform === "win32") {
    claudeBin = join(bin, "claude.cmd");
    await writeFile(claudeBin, `@echo off\r\n"${process.execPath}" "${fixture}" %*\r\n`);
  } else {
    claudeBin = join(bin, "claude");
    await writeFile(claudeBin, `#!/bin/sh\nexec "${process.execPath}" "${fixture}" "$@"\n`);
    await chmod(claudeBin, 0o755);
  }
});

test.afterEach(async () => {
  for (const folder of [dataDir, sources, home, bin]) await removeDataFolder(folder);
});

const writePlan = (plan: {
  changes: Array<{ find: string; text?: string; remove?: boolean; occurrence?: number }>;
  reply: string;
}) => writeFile(planFile, JSON.stringify(plan));

async function readPlanResult(): Promise<{
  isError: boolean;
  result: { status?: string; why?: string } | null;
}> {
  return JSON.parse(await readFile(`${planFile}.result`, "utf8"));
}

async function seedFolderAndAgent(window: Page): Promise<string> {
  const report = join(sources, "Harbour report.md");
  await writeFile(report, "# Harbour report\n\nBerth 2 handled 12,000 tonnes.\n");
  const folderId = await window.evaluate(async (path) => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    const folder = await bridge.createLibraryGroup({ name: "Harbour", description: "" });
    await bridge.addDocuments([path], { groupId: folder.id });
    await bridge.setAgentsEnabled(true);
    await bridge.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [folder.id],
      propose: true,
    });
    return folder.id;
  }, report);
  await expectReadyDocuments(window, 1);
  return folderId;
}

async function createAndOpenStructuredNote(
  window: Page,
  folderId: string,
  title: string,
  content: JSONContent[],
): Promise<string> {
  const mindId = await window.evaluate(
    async ({ folder, noteTitle }) => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const mind = await bridge.createMind({ title: noteTitle, folderId: folder });
      return mind.id;
    },
    { folder: folderId, noteTitle: title },
  );
  await openFromAllByKey(window, `mind:${mindId}`);
  await expect(frontMind(window)).toHaveAttribute("data-mind-id", mindId);
  const editor = frontMind(window).getByTestId("mind-editor");
  await editor.evaluate((dom, blocks) => {
    (dom as unknown as { editor: Editor }).editor.commands.setContent({
      type: "doc",
      content: blocks,
    });
  }, content);
  return mindId;
}

for (const language of ["en", "zh-CN"] as const) {
  test(`list item and table cell selections apply at once with Undo and wait when outside (${language})`, async () => {
    test.setTimeout(180_000);
    const zh = language === "zh-CN";
    const copy = zh
      ? {
          title: "码头检修记录",
          item1: "二号泊位需要更换缆绳。",
          item1Selected: "更换缆绳",
          item1Updated: "- 二号泊位需要加固缆绳。",
          item1AppliedText: "二号泊位需要加固缆绳。",
          item2: "三号泊位照明灯已维修。",
          item2Outside: "- 三号泊位照明灯全部换新。",
          header1: "船名",
          header2: "吨位",
          cell1: "阿特拉斯号",
          cell2: "一万二千吨",
          cell2Updated: "一万三千吨",
          cell3: "北风号",
          cell4: "九千五百吨",
          cell4Outside: "九千八百吨",
          ask: "改一下选中的词",
          reply: "已按要求修改。",
          undo: "撤销",
        }
      : {
          title: "Berth inspection notes",
          item1: "Berth 2 needs fresh mooring lines.",
          item1Selected: "fresh mooring lines",
          item1Updated: "- Berth 2 needs heavy mooring lines.",
          item1AppliedText: "Berth 2 needs heavy mooring lines.",
          item2: "Berth 3 floodlights were replaced.",
          item2Outside: "- Berth 3 floodlights were upgraded.",
          header1: "Vessel",
          header2: "Tonnage",
          cell1: "Atlas",
          cell2: "12,000 tonnes",
          cell2Updated: "13,000 tonnes",
          cell3: "Borealis",
          cell4: "9,500 tonnes",
          cell4Outside: "9,800 tonnes",
          ask: "Update the selected words",
          reply: "Updated as asked.",
          undo: "Undo",
        };

    const { app, window } = await launchApp(dataDir, {
      home,
      ownAi: claudeBin,
      extraEnv: { INCARNAMIND_TEST_SELECTION_PLAN_FILE: planFile },
    });
    await acceptPlainTextKeys(window);
    try {
      await dismissChatSetup(window);
      await setWindowSize(app, window, 1280, 860);
      if (zh) await setLanguage(window, "zh-CN");
      const folderId = await seedFolderAndAgent(window);

      await createAndOpenStructuredNote(window, folderId, copy.title, [
        {
          type: "bulletList",
          content: [
            {
              type: "listItem",
              content: [{ type: "paragraph", content: [{ type: "text", text: copy.item1 }] }],
            },
            {
              type: "listItem",
              content: [{ type: "paragraph", content: [{ type: "text", text: copy.item2 }] }],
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
                  content: [{ type: "paragraph", content: [{ type: "text", text: copy.header1 }] }],
                },
                {
                  type: "tableHeader",
                  content: [{ type: "paragraph", content: [{ type: "text", text: copy.header2 }] }],
                },
              ],
            },
            {
              type: "tableRow",
              content: [
                {
                  type: "tableCell",
                  content: [{ type: "paragraph", content: [{ type: "text", text: copy.cell1 }] }],
                },
                {
                  type: "tableCell",
                  content: [{ type: "paragraph", content: [{ type: "text", text: copy.cell2 }] }],
                },
              ],
            },
            {
              type: "tableRow",
              content: [
                {
                  type: "tableCell",
                  content: [{ type: "paragraph", content: [{ type: "text", text: copy.cell3 }] }],
                },
                {
                  type: "tableCell",
                  content: [{ type: "paragraph", content: [{ type: "text", text: copy.cell4 }] }],
                },
              ],
            },
          ],
        },
      ]);

      const editor = frontMind(window).getByTestId("mind-editor");
      const box = window.locator(
        '[data-testid="tab-group"][data-focused] [data-testid="note-ask"]',
      );
      const input = box.getByTestId("note-ask-input");
      const pill = box.getByTestId("note-ask-pill");
      const undo = box.getByTestId("note-ask-undo");

      const send = async (text: string) => {
        await pointAndClick(window, input);
        await window.keyboard.type(text);
        await window.keyboard.press("Enter");
      };

      // 1. Bullet list item — inside selection applies at once, Undo restores original.
      const listItem = editor.locator("li p", { hasText: copy.item1 }).first();
      await slideSelect(window, listItem, copy.item1Selected);
      await expect(box.getByTestId("note-ask-quote")).toContainText(copy.item1Selected);
      await writePlan({
        changes: [{ find: copy.item1, text: copy.item1Updated }],
        reply: copy.reply,
      });
      await send(copy.ask);
      await expect(pill).toHaveAttribute("data-state", "landed", { timeout: 20_000 });
      await expect(editor).toContainText(copy.item1AppliedText);
      await expect(window.getByTestId("proposals-count")).toHaveCount(0);
      expect((await readPlanResult()).result?.status).toBe("applied");
      await expect(undo).toHaveText(copy.undo);
      await pointAndClick(window, undo);
      await expect(editor).toContainText(copy.item1);
      await expect(undo).toHaveCount(0);

      // 2. Bullet list item — changing the unselected neighbour item waits for acceptance.
      await slideSelect(window, listItem, copy.item1Selected);
      await writePlan({
        changes: [{ find: copy.item2, text: copy.item2Outside }],
        reply: copy.reply,
      });
      await send(copy.ask);
      await expect(pill).toHaveAttribute("data-state", "landed", { timeout: 20_000 });
      expect((await readPlanResult()).result?.status).toBe("waiting");
      await expect(undo).toHaveCount(0);
      const listWaiting = frontMind(window).locator("ins[data-proposal-id]").first();
      await expect(listWaiting).toBeVisible();
      await pointAndClick(window, listWaiting);
      const changeBar = window.getByTestId("change-bar");
      await expect(changeBar).toBeVisible();
      await pointAndClick(window, changeBar.getByTestId("change-reject"));
      await expect(frontMind(window).locator("ins[data-proposal-id]")).toHaveCount(0);

      // 3. Table cell — inside selection applies at once, Undo restores original.
      const tableCell = editor.locator("td p", { hasText: copy.cell2 }).first();
      await slideSelect(window, tableCell, copy.cell2);
      await expect(box.getByTestId("note-ask-quote")).toContainText(copy.cell2);
      await writePlan({
        changes: [{ find: copy.cell2, text: copy.cell2Updated }],
        reply: copy.reply,
      });
      await send(copy.ask);
      await expect(pill).toHaveAttribute("data-state", "landed", { timeout: 20_000 });
      await expect(editor).toContainText(copy.cell2Updated);
      await expect(frontMind(window).locator("ins[data-proposal-id]")).toHaveCount(0);
      expect((await readPlanResult()).result?.status).toBe("applied");
      await expect(undo).toHaveText(copy.undo);
      await pointAndClick(window, undo);
      await expect(editor).toContainText(copy.cell2);
      await expect(undo).toHaveCount(0);

      // 4. Table cell — changing an unselected cell waits for acceptance.
      await slideSelect(window, tableCell, copy.cell2);
      await writePlan({
        changes: [{ find: copy.cell4, text: copy.cell4Outside }],
        reply: copy.reply,
      });
      await send(copy.ask);
      await expect(pill).toHaveAttribute("data-state", "landed", { timeout: 20_000 });
      expect((await readPlanResult()).result?.status).toBe("waiting");
      await expect(undo).toHaveCount(0);
      await expect(frontMind(window).locator("ins[data-proposal-id]").first()).toBeVisible();
    } finally {
      await app.close();
    }
  });
}
