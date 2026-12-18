import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type ElectronApplication, expect, type Page } from "@playwright/test";
import type { AgentLaunch } from "../src/core/api";
import { openPackage } from "../src/core/documents/formats/zip";
import { legacyAgentClient } from "../tests/helpers/agentClients";
import {
  acceptPlainTextKeys,
  coreOf,
  dismissChatSetup,
  interceptOpenPath,
  openAgentConnectDialog,
  openSettings,
  pathsOpened,
  pointAndClick,
  setLanguage,
} from "./app";
import { citeFound } from "./canvases";

export async function checkClaudeDesktopInstall(
  app: ElectronApplication,
  window: Page,
  folder: string,
  language: "en" | "zh-CN",
) {
  await interceptOpenPath(app);
  await dismissChatSetup(window);
  await acceptPlainTextKeys(window);
  const file = join(folder, "Tides.md");
  const sentence = "Spring tides happen at new moon and full moon.";
  await writeFile(file, sentence);
  const core = await coreOf(window);
  const { added } = await core.evaluate((bridge, path) => bridge.addDocuments([path]), file);
  await expect
    .poll(() =>
      core.evaluate(
        async (bridge, id) => (await bridge.listDocuments()).find((doc) => doc.id === id)?.status,
        added[0],
      ),
    )
    .toBe("ready");
  const settings = await openSettings(window, "ai");
  if (language === "zh-CN") await setLanguage(window, language);
  await openAgentConnectDialog(settings, "claude-desktop");
  await pointAndClick(window, window.getByTestId("connect-agent-allow"));
  const again = settings.getByTestId("agent-install-again");
  await expect(again).toBeVisible();
  await expect.poll(() => pathsOpened(app)).toEqual([expect.stringMatching(/IncarnaMind\.mcpb$/)]);
  const [path] = await pathsOpened(app);
  if (!path) throw new Error("Claude's install file was not opened.");
  const archive = openPackage(await readFile(path));
  const manifest: { server: { mcp_config: AgentLaunch } } = JSON.parse(
    new TextDecoder().decode(await archive.read("manifest.json")),
  );
  const server = manifest.server.mcp_config;
  expect(server.command).toBe("node");
  const base = "$" + "{__dirname}";
  expect(server.args).toEqual([`${base}/server/index.js`]);

  // Claude runs the installed copy, where none of the app's other build outputs are available.
  const installed = join(folder, "Claude Extensions", "IncarnaMind");
  await mkdir(join(installed, "server"), { recursive: true });
  const script = await archive.read("server/index.js");
  if (!script) throw new Error("Claude's extension is missing its server.");
  await writeFile(join(installed, "server", "index.js"), script);
  const client = await legacyAgentClient({
    ...server,
    args: server.args.map((arg) => arg.replace(base, () => installed)),
  });
  try {
    expect(await citeFound(client, "spring tides", sentence)).toMatch(/^\[cite:[a-z0-9]+\]$/);
    await expect(again).toBeHidden();
    await expect.poll(() => existsSync(path)).toBe(false);
  } finally {
    await client.close();
  }
}
