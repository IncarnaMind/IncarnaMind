import { realpath } from "node:fs/promises";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { expect, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import {
  acceptPlainTextKeys,
  capture,
  createDataFolder,
  dismissChatSetup,
  launchApp,
  openSettings,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "./app";
import { callTool } from "./canvases";

test("Note write problems say what to do", async () => {
  const data = await createDataFolder();
  const home = await realpath(await createDataFolder());
  const { app, window } = await launchApp(data, { home });
  try {
    await dismissChatSetup(window);
    await setLanguage(window, "en");
    await setWindowSize(app, window, 1280, 900);
    await acceptPlainTextKeys(window);
    const connected = await window.evaluate(async () => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const folder = await bridge.createLibraryGroup({ name: "Harbour", description: "" });
      await bridge.setAgentsEnabled(true);
      return {
        ...(await bridge.connectAgent({
          name: "Harbour AI",
          folderIds: [folder.id],
          propose: true,
        })),
        folderId: folder.id,
      };
    });
    const agent = new Client({ name: "test-agent", version: "1.0.0" });
    await agent.connect(new StdioClientTransport({ ...connected.launch, stderr: "pipe" }));
    try {
      const made = await callTool<{ mindId: string }>(agent, "create_mind", {
        title: "Tides",
        markdown: "| Year | Height |\n| --- | --- |\n| 2024 | 3 m |\n| 2025 | 4 m |",
      });
      const read = await callTool<{ version: string; markdown: string }>(agent, "read_mind", {
        mindId: made.mindId,
        named: true,
      });
      const name = /^(¶\d+) \(table, \d+ rows\)$/m.exec(read.markdown)?.[1];
      const rows = read.markdown
        .split("\n")
        .filter((line) => line.startsWith("| "))
        .map((line) => line.replace(/¶\d+ /g, ""));
      expect(name).toBeTruthy();
      expect(rows.length).toBeGreaterThan(2);
      rows[1] = rows[1]?.replace(/---/g, ":---:") ?? "";
      expect(
        (
          await agent.callTool({
            name: "propose_changes",
            arguments: {
              mindId: made.mindId,
              version: read.version,
              changes: [{ paragraph: name, text: rows.join("\n") }],
            },
          })
        ).isError,
      ).toBe(true);
      const page = await openSettings(window, "ai");
      const row = page.locator('[data-testid="agent-pairing"][data-name="Harbour AI"]');
      await row.getByTestId("agent-activity-toggle").click();
      const activity = row.getByTestId("agent-activity-call");
      const alignment = activity.filter({ hasText: "The table’s alignment wasn’t changed" });
      await expect(alignment).toBeVisible();
      await alignment.scrollIntoViewIfNeeded();
      await capture(window, "note-write-alignment");
      await window.evaluate(
        async (id) =>
          (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.updateAgent(id, {
            folderIds: [],
          }),
        connected.pairing.id,
      );
      expect(
        (
          await agent.callTool({
            name: "create_mind",
            arguments: { title: "No folder", markdown: "Some text." },
          })
        ).isError,
      ).toBe(true);
      const noFolders = activity.filter({ hasText: "Share a Folder with it in Settings" });
      await expect(noFolders).toBeVisible();
      await expect(noFolders).toContainText("Didn’t write the note “No folder”");
      await expect(noFolders).not.toContainText("Wrote the note");
      await noFolders.scrollIntoViewIfNeeded();
      await capture(window, "note-write-sharing");
      await window.evaluate(
        async ({ id, folderId }) =>
          (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.updateAgent(id, {
            folderIds: [folderId],
          }),
        { id: connected.pairing.id, folderId: connected.folderId },
      );
      for (let i = 0; i < 19; i++)
        await callTool(agent, "create_mind", { title: `Draft ${i}`, markdown: "A short draft." });
      expect(
        (
          await agent.callTool({
            name: "create_mind",
            arguments: { title: "One more", markdown: "A short draft." },
          })
        ).isError,
      ).toBe(true);
      const limited = activity.filter({
        hasText: "This AI wrote too many notes in the last hour.",
      });
      await expect(limited).toBeVisible();
      await expect(limited).toContainText("Didn’t write the note “One more”");
      await expect(limited).not.toContainText("Wrote the note");
      await limited.scrollIntoViewIfNeeded();
      await capture(window, "note-write-limit");
    } finally {
      await agent.close();
    }
  } finally {
    await app.close();
    await removeDataFolder(data);
    await removeDataFolder(home);
  }
});
