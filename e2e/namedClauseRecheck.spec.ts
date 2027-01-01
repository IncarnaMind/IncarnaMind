import { realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { expect, test } from "@playwright/test";
import type { AgentLaunch, CoreBridge } from "../src/core/api";
import {
  acceptPlainTextKeys,
  createDataFolder,
  dismissChatSetup,
  expectReadyDocuments,
  focusSettled,
  frontMind,
  launchApp,
  pointAndClick,
  removeDataFolder,
  setWindowSize,
} from "./app";

// protects=a sentence checked with no clause 3 asks for a new check when clause 3 is added, not when clause 4 is added; fails_when=the old Supported mark stays or an unrelated clause changes it.
test("a clause added after a check asks for a new check", async () => {
  test.setTimeout(180_000);
  const dataDir = await createDataFolder();
  const sources = await realpath(await createDataFolder());
  const home = await realpath(await createDataFolder());
  const source = join(sources, "Fees.txt");
  await writeFile(source, "Fees are due in May.");
  const { app, window } = await launchApp(dataDir, { home });
  try {
    await acceptPlainTextKeys(window);
    await dismissChatSetup(window);
    await setWindowSize(app, window, 1200, 800);
    const launch = await window.evaluate(async (path) => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const folder = await bridge.createLibraryGroup({ name: "Agreement", description: "" });
      await bridge.addDocuments([path], { groupId: folder.id });
      await bridge.setAgentsEnabled(true);
      return (
        await bridge.connectAgent({
          name: "Claude Code",
          client: "claude-code",
          folderIds: [folder.id],
          propose: true,
        })
      ).launch;
    }, source);
    await expectReadyDocuments(window, 1);
    const agent = new Client({ name: "test-agent", version: "1.0.0" });
    await agent.connect(new StdioClientTransport({ ...(launch as AgentLaunch), stderr: "pipe" }));
    let mindId: string;
    try {
      const quote = "Fees are due in May.";
      const found = (await agent.callTool({ name: "search", arguments: { query: quote } }))
        .structuredContent as { passages: { passageId: string }[] };
      const { citations } = (
        await agent.callTool({
          name: "cite",
          arguments: { citations: found.passages.map(({ passageId }) => ({ passageId, quote })) },
        })
      ).structuredContent as { citations: { cite: string | null }[] };
      const cite = citations.find((each) => each.cite)?.cite;
      if (!cite) throw new Error("The source was not found.");
      ({ mindId } = (
        await agent.callTool({
          name: "create_mind",
          arguments: { title: "Fees", markdown: "Under clause 3, fees are due in May." },
        })
      ).structuredContent as { mindId: string });
      const { task, sentences } = (
        await agent.callTool({
          name: "check_mind_yourself",
          arguments: { mindId },
        })
      ).structuredContent as { task: string; sentences: { n: number; text: string }[] };
      const reported = await agent.callTool({
        name: "report_check",
        arguments: {
          mindId,
          task,
          results: sentences.map(({ n, text }) =>
            text === "Fees"
              ? { n, verdict: "nothing to check" }
              : { n, verdict: "supported", cites: [cite] },
          ),
        },
      });
      expect(reported.isError ?? false).toBe(false);
    } finally {
      await agent.close();
    }
    await pointAndClick(
      window,
      window.locator(`[data-testid="mind-tab"][data-mind-id="${mindId}"]`),
    );
    const note = frontMind(window);
    const mark = note.locator('[data-testid="claim-mark"]');
    await expect(mark).toHaveAttribute("data-check", "supported");
    await pointAndClick(window, note.locator(".ProseMirror p").first());
    await focusSettled(window, note.locator(".ProseMirror"));
    await window.keyboard.press("End");
    await window.keyboard.press("Enter");
    await window.keyboard.type("Clause 4: Fees are due in April.");
    await focusSettled(window, note.locator(".ProseMirror"));
    await expect(mark).toHaveAttribute("data-check", "supported");
    await window.keyboard.press("Enter");
    await window.keyboard.type("Clause 3: Fees are due in June.");
    await expect(mark).toHaveAttribute("data-check", "needs-recheck");
  } finally {
    await app.close();
    await removeDataFolder(dataDir);
    await removeDataFolder(sources);
    await removeDataFolder(home);
  }
});
