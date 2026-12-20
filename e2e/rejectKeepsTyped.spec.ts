import { realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { expect, type Page, test } from "@playwright/test";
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
  expectReadyDocuments,
  frontMind,
  launchApp,
  motionSettled,
  nameMind,
  newMind,
  openSettings,
  pointAndClick,
  removeDataFolder,
  setWindowSize,
} from "./app";

test.skip(!SHOW_AGENT_CONNECTION, "Your AI is hidden while SHOW_AGENT_CONNECTION is false.");

/*
 * Reject of a paragraph an outside agent adds keeps the words the User typed in it (#4392): the
 * agent's words go, the User's stay where the paragraph was. Stills of the Note before and after.
 */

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

const ADDED = "Neap tides come at the first and third quarters of the moon.";
const TYPED = "My own note.";

async function still(window: Page, name: string) {
  await motionSettled(window);
  await window.screenshot({ path: test.info().outputPath(`${name}.png`) });
}

test("Reject of a paragraph the agent adds keeps the words the User typed in it", async () => {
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
    await nameMind(window, "Field notes");
    await enterContent(window);
    await window.keyboard.type("Tides rise twice a day.");
    await window.keyboard.press("Enter");
    await window.keyboard.type("The harbour office posts the times each week.");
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
      mcpServers: { incarnamind: { command: string; args: string[]; env: Record<string, string> } };
    };
    const server = settings.mcpServers.incarnamind;
    await closeSettings(window);

    const agent = new Client({ name: "test-agent", version: "1.0.0" });
    await agent.connect(new StdioClientTransport({ ...server, stderr: "pipe" }));
    try {
      const read = await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } });
      const { version } = read.structuredContent as { version: string };
      // A rewrite of most of the User's text waits, the added paragraph with it.
      const proposed = await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId,
          version,
          changes: [
            { paragraph: "¶1", text: "Tides rise and fall two times a day." },
            { paragraph: "¶1+", text: ADDED },
            { paragraph: "¶2", text: "Each Monday, port staff publish the weekly tide times." },
          ],
        },
      });
      expect(proposed.structuredContent).toMatchObject({ status: "waiting" });
    } finally {
      await agent.close();
    }

    const added = editor.locator("p.proposal-node--insert");
    await expect(added).toHaveText(ADDED);
    await pointAndClick(window, added);
    await window.keyboard.press("Home");
    await window.keyboard.type(`${TYPED} `);
    await expect(added).toHaveText(`${TYPED} ${ADDED}`);
    const bar = window.getByTestId("change-bar");
    await expect(bar.getByTestId("change-reject")).toBeVisible();
    await still(window, "reject-keeps-typed-before");

    await pointAndClick(window, bar.getByTestId("change-reject"));
    await expect(editor).not.toContainText(ADDED);
    await expect(editor.locator(":scope > p").filter({ hasText: TYPED })).toHaveText(TYPED);
    await still(window, "reject-keeps-typed-after");
  } finally {
    await app.close();
  }
});
