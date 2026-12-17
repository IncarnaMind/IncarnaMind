import { chmod, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { CoreBridge, SearchScope } from "../src/core/api";
import { SHOW_AGENT_CONNECTION } from "../src/shared/agentConnection";
import { openFromAllByKey } from "./all";
import {
  acceptPlainTextKeys,
  createDataFolder,
  dismissChatSetup,
  expectReadyDocuments,
  frontMind,
  launchApp,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "./app";

test.skip(!SHOW_AGENT_CONNECTION, "Your AI is hidden while SHOW_AGENT_CONNECTION is false.");
test.skip(process.platform === "win32", "The stand-in for Claude Code starts from a shell script.");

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

async function seedDocuments(window: Page): Promise<string[]> {
  const names = ["Harbour Report.md", "Throughput Summary.md", "Safety Review.md"];
  const paths: string[] = [];
  for (const [index, name] of names.entries()) {
    const file = join(sources, name);
    await writeFile(file, `# ${name}\n\nIt records ${100 + index} ship calls.\n`);
    paths.push(file);
  }
  const ids = await window.evaluate(async (filePaths) => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    const added = await bridge.addDocuments(filePaths);
    await bridge.setOwnAiProgram("claude-code", true);
    return added.added;
  }, paths);
  await expectReadyDocuments(window, names.length);
  return ids;
}

const createNote = (window: Page, title: string, scope: SearchScope): Promise<string> =>
  window.evaluate(
    async ({ title, scope }) => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      return (await bridge.createMind({ title, headed: true, scope })).id;
    },
    { title, scope },
  );

test("An empty Note offers two things to ask about what its box can read", async () => {
  test.setTimeout(120_000);
  const { app, window } = await launchApp(dataDir, { home, ownAi: join(bin, "claude") });
  await acceptPlainTextKeys(window);
  try {
    await dismissChatSetup(window);
    await setWindowSize(app, window, 1440, 900);
    const ids = await seedDocuments(window);
    const cases = [
      { key: "documents", scope: { folderIds: [], tagIds: [], documentIds: ids } },
      { key: "document", scope: { folderIds: [], tagIds: [], documentIds: ids.slice(0, 1) } },
    ];
    for (const each of cases) {
      const mindId = await createNote(window, "Ship calls", each.scope);
      await setLanguage(window, "en");
      await openFromAllByKey(window, `mind:${mindId}`);
      await expect(frontMind(window)).toHaveAttribute("data-mind-id", mindId);
      const starters = window.locator(
        '[data-testid="tab-group"][data-focused] [data-testid="note-ask-starter"]',
      );
      await expect(starters).toHaveText(
        each.key === "documents"
          ? ["Summarize these Documents", "What do these Documents disagree on?"]
          : ["Summarize this Document", "What are its main points?"],
      );
      for (const lang of ["en", "zh-CN"] as const) {
        await setLanguage(window, lang);
        await expect(starters).toHaveCount(2);
        await window.screenshot({
          path: test.info().outputPath(`starters-${each.key}-${lang}-1440x900.png`),
          animations: "disabled",
        });
      }
    }
  } finally {
    await app.close();
  }
});
