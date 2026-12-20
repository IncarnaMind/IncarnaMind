import { describe, expect,  test } from "vitest";
import type {
  
  
  
  
  
  ProcessLauncher,
  
} from "../../src/core";
import { CHAT_FLOW_SENDS } from "../../src/core/providers/chat";
import { createProcessLauncher } from "../../src/main/processes";
import { createTempDataFolder,  nextEvent, startCore } from "../helpers/core";
import {  scriptedModel, scriptedModels } from "../helpers/models";
import { importSkill, simpleSkillMd, writeFolder } from "../helpers/skills";


/** A Skill of tiny scripts, each doing one thing the tests look for. */
const TOOLBOX = {
  "SKILL.md": simpleSkillMd("toolbox", "Small scripts for tests. Use for running scripts."),
  // Logs that it ran to the file it's given, then reports its arguments and surroundings.
  "scripts/echo.js": [
    'const { appendFileSync, readdirSync, writeFileSync } = require("node:fs");',
    "const [log, ...rest] = process.argv.slice(2);",
    'appendFileSync(log, "ran\\n");',
    'const before = readdirSync(".");',
    'writeFileSync("made-by-the-script.txt", "x");',
    "console.log(JSON.stringify({ args: rest, skillDir: process.env.SKILL_DIR, cwd: process.cwd(), before }));",
  ].join("\n"),
  // Starts a process of its own, writes both pids to the file it's given, then never ends.
  "scripts/sleep.js": [
    'const { spawn } = require("node:child_process");',
    'const { writeFileSync } = require("node:fs");',
    'const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "inherit" });',
    "writeFileSync(process.argv[2], JSON.stringify({ pid: process.pid, child: child.pid }));",
    'console.log("started");',
    "setInterval(() => {}, 1000);",
  ].join("\n"),
  // Starts a process in a session of its own, which a stop can't reach, holding the output open.
  "scripts/escape.js": [
    'const { spawn } = require("node:child_process");',
    'const { writeFileSync } = require("node:fs");',
    'const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "inherit", detached: true });',
    "writeFileSync(process.argv[2], JSON.stringify({ pid: process.pid, child: child.pid }));",
    "setInterval(() => {}, 1000);",
  ].join("\n"),
  // More than is kept of each stream.
  "scripts/flood.js": [
    'process.stdout.write("S".repeat(30000) + "TAIL-OUT\\n");',
    'process.stderr.write("HEAD-ERR\\n" + "E".repeat(30000));',
  ].join("\n"),
  "scripts/fail.js": 'console.error("boom");\nprocess.exitCode = 3;\n',
  "scripts/hello.py": 'import sys\nprint("hello from python", " ".join(sys.argv[1:]))\n',
  "scripts/hello.sh": 'echo "hello from bash $1"\n',
  "scripts/convert.ts": 'console.log("typescript");\n',
};


/**
 * Starts processes with a small environment of the test process's (PATH,
 * HOME, temporary folders), and nothing else: no keys reach the scripts.
 */
function scriptProcesses(extra: Record<string, string> = {}): ProcessLauncher {
  const keep = [
    "PATH",
    "Path",
    "HOME",
    "USERPROFILE",
    "TMPDIR",
    "TEMP",
    "TMP",
    "SystemRoot",
    "SYSTEMROOT",
    "ComSpec",
    "PATHEXT",
  ];
  const env: Record<string, string> = {};
  for (const name of keep) {
    const value = process.env[name];
    if (value !== undefined) env[name] = value;
  }
  return createProcessLauncher(async () => ({ ...env, ...extra }));
}














describe("The chat flow with Skill scripts", { timeout: 30_000 }, () => {
  test("with a cloud chat model, a Skill whose scripts can run makes chat ask again, for Tool results; turned off, it doesn't", async () => {
    const dataDir = await createTempDataFolder();
    const sources = await createTempDataFolder();
    const core = startCore(dataDir, {
      createChatModel: scriptedModels(scriptedModel(() => ({ text: "OK" }))).createChatModel,
      processes: scriptProcesses(),
    });
    // Choosing the provider allows the chat flow as it was: without Tool results.
    await core.saveChatProvider({ kind: "openai", apiKey: "sk-test", modelId: "gpt-5.4-mini" });
    expect(await core.getChatReadiness()).toMatchObject({ consent: "accepted" });
    const sends = async () =>
      (await core.listDataFlows()).find((status) => status.flow.id === "chat")?.flow.sends;

    const readiness = nextEvent(core, "chatReadiness.changed");
    const skill = await importSkill(core, await writeFolder(sources, "toolbox", TOOLBOX));

    expect(await readiness).toMatchObject({ ready: true, consent: "needed" });
    expect(await sends()).toEqual([...CHAT_FLOW_SENDS, "tool-results"]);
    // Scripts turned off: chat sends only what the User accepted, and asks nothing.
    await core.updateSettings({ device: { skillScriptsEnabled: false } });
    expect(await sends()).toEqual([...CHAT_FLOW_SENDS]);
    expect(await core.getChatReadiness()).toMatchObject({ consent: "accepted" });
    await core.updateSettings({ device: { skillScriptsEnabled: true } });
    expect(await sends()).toEqual([...CHAT_FLOW_SENDS, "tool-results"]);
    // So does the Skill with scripts turned off.
    await core.setSkillEnabled(skill.id, false);
    expect(await sends()).toEqual([...CHAT_FLOW_SENDS]);
    await core.setSkillEnabled(skill.id, true);

    // The next request asks for the new kind only, and goes once it is accepted.
    const again = nextEvent(core, "consent.requested");
    const prepared = core.prepareChatModel();
    const request = await again;
    expect(request.flow.sends).toEqual([...CHAT_FLOW_SENDS, "tool-results"]);
    expect(request.newKinds).toEqual(["tool-results"]);
    await core.respondToConsent(request.requestId, true);
    await prepared;
    expect(await core.getChatReadiness()).toMatchObject({ consent: "accepted" });
  });

  test("a Skill without scripts doesn't count", async () => {
    const dataDir = await createTempDataFolder();
    const sources = await createTempDataFolder();
    const core = startCore(dataDir, { processes: scriptProcesses() });
    await importSkill(
      core,
      await writeFolder(sources, "plain", { "SKILL.md": simpleSkillMd("plain", "No scripts.") }),
    );

    const chat = (await core.listRegisteredDataFlows()).find((flow) => flow.id === "chat");
    expect(chat?.sends).toEqual([...CHAT_FLOW_SENDS]);
  });
});
