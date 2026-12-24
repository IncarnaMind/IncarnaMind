import { realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { allItemByKey, openFolderInAll } from "./all";
import {
  acceptPlainTextKeys,
  capture,
  createDataFolder,
  dismissChatSetup,
  expectReadyDocuments,
  frontMind,
  launchApp,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  writeNote,
} from "./app";

/*
 * Visual check & stills of a run's steps with a folder listing, file searches (including one whose
 * pattern is a copy's path), and a Document read side by side in the Note column (#4392), at
 * 1440 and 900 in English and Simplified Chinese.
 */
import { installProgram, programAt } from "./program";

const SCRIPTED_CLAUDE = `
import { createInterface } from "node:readline";

const args = process.argv.slice(2);
if (args.includes("--version")) { console.log("2.1.331 (Claude Code)"); process.exit(0); }
if (args[0] === "auth" && args[1] === "status") { console.log(JSON.stringify({ loggedIn: true })); process.exit(0); }

const say = (msg) => process.stdout.write(JSON.stringify(msg) + "\\n");
const lines = createInterface({ input: process.stdin });
lines.on("line", (line) => {
  const v = JSON.parse(line);
  if (v.type === "control_request") {
    say({
      type: "control_response",
      response: {
        subtype: "success",
        request_id: v.request_id,
        response: {
          models: [],
          current_permission_mode: "default",
          hooks_applied: true,
          hook_on_failure_supported: true,
        },
      },
    });
    return;
  }
  if (v.type !== "user") return;
  const cwd = process.cwd();
  say({
    type: "system",
    subtype: "init",
    session_id: "claude-steps-1",
    permissionMode: "default",
    model: "claude-haiku-5-5",
    tools: ["Read", "Grep", "Glob", "LS"],
    mcp_servers: [{ name: "incarnamind", status: "connected" }],
  });
  const calls = [
    { id: "s1", name: "LS", input: { path: "library/Harbour" }, output: "Alpha.txt\\nBeta.txt" },
    { id: "s2", name: "Grep", input: { path: "library/Harbour", pattern: "berth" }, output: "Alpha.txt:1:Alpha berth depth is 11.4 metres." },
    { id: "s3", name: "Grep", input: { path: "library/Harbour/Alpha.txt", pattern: "11.4" }, output: "Alpha.txt:1:Alpha berth depth is 11.4 metres." },
    { id: "s4", name: "Read", input: { file_path: cwd + "/library/Harbour/Alpha.txt" }, output: "Alpha berth depth is 11.4 metres." },
  ];
  for (const call of calls) {
    say({
      type: "assistant",
      message: { content: [{ type: "tool_use", id: call.id, name: call.name, input: call.input }] },
    });
    say({
      type: "user",
      message: { content: [{ type: "tool_result", tool_use_id: call.id, content: call.output }] },
    });
  }
  const reply = "Alpha berth depth is 11.4 metres.";
  say({ type: "assistant", message: { content: [{ type: "text", text: reply }] } });
  say({ type: "result", subtype: "success", is_error: false, result: reply });
});
`;

let dataDir: string;
let sources: string;
let home: string;
let bin: string;

test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await realpath(await createDataFolder());
  home = await realpath(await createDataFolder());
  bin = await realpath(await createDataFolder());
  const scriptPath = join(bin, "scriptedClaude.mjs");
  await writeFile(scriptPath, SCRIPTED_CLAUDE);
  await installProgram(programAt(bin, "claude"), scriptPath);
});

test.afterEach(async () => {
  for (const folder of [dataDir, sources, home, bin]) await removeDataFolder(folder);
});

async function outcomesOf(window: Page, mindId: string): Promise<string[]> {
  return window.evaluate(async (id) => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    return (await bridge.noteTurnsForMind(id)).map((turn) => turn.outcome);
  }, mindId);
}

async function ended(window: Page, mindId: string, before: number): Promise<void> {
  await expect
    .poll(
      async () => {
        const outcomes = await outcomesOf(window, mindId);
        return outcomes.length > before && outcomes.at(-1) !== "working";
      },
      { timeout: 30_000 },
    )
    .toBe(true);
  await expect(window.getByTestId("consent-dialog")).toBeHidden();
  const outcomes = await outcomesOf(window, mindId);
  expect(outcomes.at(-1)).toBe("landed");
}

async function stepRows(window: Page): Promise<{ icon: string | null; text: string }[]> {
  return window
    .locator('[data-testid="note-column-steps-list"] .note-column-step-row')
    .evaluateAll((els) =>
      els.map((el) => ({
        icon: el.querySelector("[data-step-icon]")?.getAttribute("data-step-icon") ?? null,
        text: (el.querySelector(":scope > .note-column-step-label")?.textContent ?? "")
          .replace(/\s+/g, " ")
          .trim(),
      })),
    );
}

test("shows listing, search, and Document read steps distinctly at 1440 and 900 in EN and zh-CN (#4392)", async () => {
  const { app, window } = await launchApp(dataDir, {
    home,
    ownAi: programAt(bin, "claude"),
  });
  await acceptPlainTextKeys(window);
  try {
    await dismissChatSetup(window);
    await setLanguage(window, "en");
    await setWindowSize(app, window, 1440, 900);

    const alphaPath = join(sources, "Alpha.md");
    const betaPath = join(sources, "Beta.md");
    await writeFile(alphaPath, "# Alpha\n\nAlpha berth depth is 11.4 metres.\n");
    await writeFile(betaPath, "# Beta\n\nBeta quay crane capacity is 45 tonnes.\n");

    const folderId = await window.evaluate(
      async (paths) => {
        const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        const folder = await bridge.createLibraryGroup({ name: "Harbour", description: "" });
        await bridge.addDocuments(paths, { groupId: folder.id });
        await bridge.setAgentsEnabled(true);
        await bridge.connectAgent({
          name: "Claude Code",
          client: "claude-code",
          folderIds: [folder.id],
          propose: true,
        });
        return folder.id;
      },
      [alphaPath, betaPath],
    );
    await expectReadyDocuments(window, 2);

    const mindId = await writeNote(
      window,
      "Harbour Note",
      [{ text: "Draft notes on Alpha berth depth." }],
      { folderId },
    );
    await openFolderInAll(window, "Harbour");
    await pointAndClick(window, allItemByKey(window, `mind:${mindId}`).getByTestId("all-open"));
    await expect(frontMind(window)).toHaveAttribute("data-mind-id", mindId);

    const group = window.locator('[data-testid="tab-group"][data-focused]');
    const panel = group.getByTestId("note-ask-panel");
    const before = (await outcomesOf(window, mindId)).length;
    await pointAndClick(window, group.getByTestId("note-ask-input"));
    await window.keyboard.type("Check Alpha berth depth.");
    await window.keyboard.press("Enter");
    await ended(window, mindId, before);

    await pointAndClick(window, group.getByTestId("note-ask-handle-toggle"));
    await expect(panel).toBeVisible();

    const toggle = panel.getByTestId("note-column-steps-toggle").last();
    await expect(toggle).toBeVisible();
    await pointAndClick(window, toggle);
    await window.mouse.move(10, 10);

    const list = panel.getByTestId("note-column-steps-list");
    await expect(list).toBeVisible();
    await expect
      .poll(() => stepRows(window))
      .toEqual([
        { icon: "list", text: "Looked through “Harbour”" },
        { icon: "search", text: "Searched your Documents for “berth”" },
        { icon: "search", text: "Searched “Alpha” for “11.4”" },
        { icon: "read", text: "Read “Alpha”" },
      ]);
    await capture(window, "steps-en-1440");

    // A step that came back with something opens to it, and closes again.
    const listed = list.getByTestId("note-column-tool-row").first();
    await pointAndClick(window, listed);
    await expect(listed).toHaveAttribute("aria-expanded", "true");
    await expect(list.locator(".note-column-step-output")).toHaveText("Alpha.txt\nBeta.txt");
    await capture(window, "step-output-en-1440");
    await pointAndClick(window, listed);
    await expect(list.locator(".note-column-step-output")).toHaveCount(0);

    await setWindowSize(app, window, 900, 760);
    await expect(list).toBeVisible();
    await capture(window, "steps-en-900");

    await setLanguage(window, "zh-CN");
    await expect
      .poll(() => stepRows(window))
      .toEqual([
        { icon: "list", text: "查看了“Harbour”" },
        { icon: "search", text: "在你的文档中搜索了“berth”" },
        { icon: "search", text: "在“Alpha”中搜索了“11.4”" },
        { icon: "read", text: "读了“Alpha”" },
      ]);
    await capture(window, "steps-zh-900");

    await setWindowSize(app, window, 1440, 900);
    await expect(list).toBeVisible();
    await capture(window, "steps-zh-1440");
  } finally {
    await app.close();
  }
});
