import { realpath } from "node:fs/promises";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { expect, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { SHOW_AGENT_CONNECTION } from "../src/shared/agentConnection";
import {
  acceptPlainTextKeys,
  agentsToConnect,
  catchCopies,
  closeSettings,
  copied,
  createDataFolder,
  dismissChatSetup,
  enterContent,
  frontMind,
  launchApp,
  nameMind,
  newMind,
  openSettings,
  removeDataFolder,
  setWindowSize,
} from "./app";

test.skip(!SHOW_AGENT_CONNECTION, "Your AI is hidden while SHOW_AGENT_CONNECTION is false.");

let dataDir: string;
let home: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  home = await realpath(await createDataFolder());
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(home);
});

test("bullets converted to a numbered list render 1. 2. 3., partial splits continue numbering, and swapped paragraphs keep their own bold", async () => {
  const { app, window } = await launchApp(dataDir, { home });
  try {
    await dismissChatSetup(window);
    await setWindowSize(app, window, 1440, 900);
    await catchCopies(window);
    await acceptPlainTextKeys(window);

    const folderId = await window.evaluate(async () => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const folder = await bridge.createLibraryGroup({ name: "Harbour", description: "Works." });
      return folder.id;
    });

    await newMind(window);
    await nameMind(window, "Costs and schedule");
    await enterContent(window);
    await window.keyboard.type("- New crane: 320,000 euros");
    await window.keyboard.press("Enter");
    await window.keyboard.type("Quay repairs: 85,000 euros");
    await window.keyboard.press("Enter");
    await window.keyboard.type("Training for the crews: 12,000 euros");
    await window.keyboard.press("Enter");
    await window.keyboard.press("Enter");
    await window.keyboard.type(
      "Quiet baseline paragraph kept untouched so every small edit applies immediately without waiting for confirmation.",
    );

    const editor = frontMind(window).getByTestId("mind-editor");
    await expect(editor.locator("ul > li")).toHaveCount(3);

    const mindId = await frontMind(window).getAttribute("data-mind-id");
    await window.evaluate(
      async (place) => {
        await (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.moveToFolder({
          mindIds: [place.mindId],
          folderId: place.folderId,
        });
      },
      { mindId: mindId ?? "", folderId },
    );

    const page = await openSettings(window, "ai");
    await (await agentsToConnect(page))
      .locator('[data-client="other"]')
      .getByTestId("agent-connect")
      .click();
    const dialog = window.getByTestId("connect-agent-dialog");
    await dialog.getByTestId("connect-agent-name").fill("List agent");
    await dialog.getByTestId("agent-share-folders").check();
    await dialog.locator(`[data-testid="agent-folder"][data-folder="${folderId}"]`).check();
    await dialog.getByTestId("agent-propose").check();
    await dialog.getByTestId("connect-agent-allow").click();
    const settings = JSON.parse(await copied(window)) as {
      mcpServers: { incarnamind: { command: string; args: string[]; env: Record<string, string> } };
    };
    const server = settings.mcpServers.incarnamind;
    await closeSettings(window);

    const agent = new Client({ name: "list-agent", version: "1.0.0" });
    await agent.connect(
      new StdioClientTransport({
        command: server.command,
        args: server.args,
        env: server.env,
        stderr: "pipe",
      }),
    );
    try {
      // 1. Convert 3 bullets to a numbered list -> rendered data-marker reads 1., 2., 3. (not 1., 1., 1.)
      let read = (await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } }))
        .structuredContent as { version: string; markdown: string };
      const numbered = await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId,
          version: read.version,
          changes: [
            { paragraph: "¶1", text: "1. New crane: 320,000 euros" },
            { paragraph: "¶2", text: "2. Quay repairs: 85,000 euros" },
            { paragraph: "¶3", text: "3. Training for the crews: 12,000 euros" },
          ],
        },
      });
      expect(numbered.isError ?? false).toBe(false);
      expect(numbered.structuredContent).toMatchObject({ status: "applied" });

      await expect(editor.locator("ol")).toHaveCount(1);
      await expect
        .poll(() =>
          editor
            .locator("ol > li > p[data-marker]")
            .evaluateAll((nodes) => nodes.map((n) => n.getAttribute("data-marker"))),
        )
        .toEqual(["1.", "2.", "3."]);
      await expect(editor.locator("ol .ai-text")).toHaveCount(0);

      // One Undo brings the bullets back.
      await editor.focus();
      await window.keyboard.press("ControlOrMeta+z");
      await expect(editor.locator("ul > li")).toHaveCount(3);
      await expect(editor.locator("ol")).toHaveCount(0);

      // Convert to numbered again, then turn only item 2 into a bullet -> item 3 continues as 2.
      await expect
        .poll(async () => {
          read = (await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } }))
            .structuredContent as { version: string; markdown: string };
          return read.markdown;
        })
        .toContain("- New crane: 320,000 euros");
      await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId,
          version: read.version,
          changes: [
            { paragraph: "¶1", text: "1. New crane: 320,000 euros" },
            { paragraph: "¶2", text: "2. Quay repairs: 85,000 euros" },
            { paragraph: "¶3", text: "3. Training for the crews: 12,000 euros" },
          ],
        },
      });
      await expect(editor.locator("ol")).toHaveCount(1);

      read = (await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } }))
        .structuredContent as { version: string; markdown: string };
      const partial = await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId,
          version: read.version,
          changes: [{ paragraph: "¶2", text: "- Quay repairs: 85,000 euros" }],
        },
      });
      expect(partial.isError ?? false).toBe(false);
      expect(partial.structuredContent).toMatchObject({ status: "applied" });
      await expect(editor.locator("ul > li")).toHaveCount(1);
      await expect
        .poll(() =>
          editor
            .locator("ol > li > p[data-marker]")
            .evaluateAll((nodes) => nodes.map((n) => n.getAttribute("data-marker"))),
        )
        .toEqual(["1.", "2."]);

      // 3. Swap two Chinese paragraphs: the bold on 第一台吊机/第二台吊机 stays on its own sentence and never leaks onto 吊机 in the other.
      const baselinePara = editor.locator(":scope > p").last();
      await baselinePara.click();
      await window.keyboard.press("ControlOrMeta+a");
      await window.keyboard.press("ArrowRight");
      await window.keyboard.press("Enter");
      await window.keyboard.press("ControlOrMeta+b");
      await window.keyboard.insertText("第一台吊机");
      await window.keyboard.press("ControlOrMeta+b");
      await window.keyboard.insertText("三月到货，");
      await window.keyboard.press("ControlOrMeta+b");
      await window.keyboard.insertText("第二台吊机");
      await window.keyboard.press("ControlOrMeta+b");
      await window.keyboard.insertText("六月到货。");
      await window.keyboard.press("Enter");
      await window.keyboard.insertText("两台新吊机通过负载测试后，旧吊机由驳船运走。");

      await expect
        .poll(async () => {
          read = (await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } }))
            .structuredContent as { version: string; markdown: string };
          return read.markdown;
        })
        .toContain("两台新吊机通过负载测试后，旧吊机由驳船运走。");
      expect(read.markdown).toContain("¶5 **第一台吊机**三月到货，**第二台吊机**六月到货。");
      const swapped = await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId,
          version: read.version,
          changes: [
            { paragraph: "¶5", text: "两台新吊机通过负载测试后，旧吊机由驳船运走。" },
            { paragraph: "¶6", text: "**第一台吊机**三月到货，**第二台吊机**六月到货。" },
          ],
        },
      });
      expect(swapped.isError ?? false).toBe(false);
      expect(swapped.structuredContent).toMatchObject({ status: "applied" });
      const swappedFirst = editor.locator(":scope > p").nth(1);
      const swappedSecond = editor.locator(":scope > p").nth(2);
      await expect(swappedFirst).toHaveText("两台新吊机通过负载测试后，旧吊机由驳船运走。");
      await expect(swappedFirst.locator("strong")).toHaveCount(0);
      await expect(swappedFirst.locator(".ai-text")).toHaveCount(0);
      await expect(swappedSecond.locator("strong")).toHaveText(["第一台吊机", "第二台吊机"]);
      await expect(swappedSecond.locator(".ai-text")).toHaveCount(0);

      // One Undo brings the original paragraph order back.
      await editor.focus();
      await window.keyboard.press("ControlOrMeta+z");
      await expect(swappedFirst.locator("strong")).toHaveText(["第一台吊机", "第二台吊机"]);
      await expect(swappedSecond).toHaveText("两台新吊机通过负载测试后，旧吊机由驳船运走。");
    } finally {
      await agent.close();
    }
  } finally {
    await app.close();
  }
});
