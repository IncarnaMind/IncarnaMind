import { readFile, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type ElectronApplication, expect, test } from "@playwright/test";
import { SHOW_AGENT_CONNECTION } from "../src/shared/agentConnection";
import { installAgent } from "../tests/helpers/agentInstalls";
import { acceptPlainTextKeys, createDataFolder, launchApp, removeDataFolder } from "./app";
import { installProgram, programAt } from "./program";

test.skip(!SHOW_AGENT_CONNECTION, "Agents are hidden while SHOW_AGENT_CONNECTION is false.");

const folders: string[] = [];
let app: ElectronApplication | null = null;

test.afterEach(async () => {
  await app?.close();
  app = null;
  for (const folder of folders.splice(0)) await removeDataFolder(folder);
});

const folder = async () => {
  const made = await realpath(await createDataFolder());
  folders.push(made);
  return made;
};

// protects=behind a company's proxy the User's own AI is started with the proxy the computer is set to use, and reaches this computer without it; fails_when=Claude Code can't connect in an office where every browser can
test("A question goes to Claude Code with the computer's proxy", async () => {
  const [dataDir, home, apps, bin] = [
    await folder(),
    await folder(),
    await folder(),
    await folder(),
  ];
  const modeFile = join(home, "own-ai-mode.txt");
  await writeFile(modeFile, "explain");
  await installProgram(programAt(bin, "claude"), join(__dirname, "fixtures", "fakeClaudeCode.mjs"));
  await installAgent("claude-code", { applications: apps, commands: apps, home }, "command");
  const launched = await launchApp(dataDir, {
    ollama: "http://127.0.0.1:9",
    decisions: "http://127.0.0.1:9",
    firstRunSetup: true,
    examples: true,
    home,
    agentApps: [apps],
    ownAi: programAt(bin, "claude"),
    extraArgs: ["--proxy-server=proxy.example:8080"],
    extraEnv: { INCARNAMIND_TEST_OWN_AI_MODE_FILE: modeFile },
  });
  app = launched.app;
  const { window } = launched;
  await acceptPlainTextKeys(window);
  await window.getByTestId("setup-skip").click();
  await window.getByTestId("setup-connect").click();
  const input = window.getByTestId("note-ask-input");
  await input.click();
  await input.pressSequentially("What does this paper recommend?");
  await input.press("Enter");
  await expect
    .poll(() => readFile(`${modeFile}.proxies`, "utf8").catch(() => ""))
    .toContain("run http://proxy.example:8080 localhost,127.0.0.1,::1\n");
});
