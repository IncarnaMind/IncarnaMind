import { chmod, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { processRunning } from "../tests/helpers/processRunning";
import {
  acceptPlainTextKeys,
  agentsToConnect,
  closeSettings,
  createDataFolder,
  dismissChatSetup,
  expectReadyDocuments,
  fromConversationMenu,
  frontMind,
  launchApp,
  openPrivacySettings,
  openSettings,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  sidebarFolder,
  writeNote,
} from "./app";

/*
 * What the User's own OpenCode asks in a Note's conversation, and does with its own tools (#3653):
 * first-request consent in OpenCode's own words, Deny and Allow once ONLY (no allow_always),
 * Deny ending the turn with "OpenCode stopped and didn't run what it asked to.", whole untruncated
 * `code` on an `execute` tool-server ask, steering-file warning on `opencode.json`, Stop with a
 * card open ending every child process, the asks-nothing line shown once per conversation, and
 * Settings › Privacy + Chinese UI verification. Uses the stand-in OpenCode CLI (no real OpenCode,
 * no keys, no network).
 */

let dataDir: string;
let home: string;
let bin: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  home = await realpath(await createDataFolder());
  bin = await realpath(await createDataFolder());
  await writeFile(
    join(bin, "opencode"),
    `#!/bin/sh\nexec "${process.execPath}" "${join(__dirname, "fixtures", "fakeOpenCode.mjs")}" "$@"\n`,
  );
  await chmod(join(bin, "opencode"), 0o755);
});
test.afterEach(async () => {
  for (const folder of [dataDir, home, bin]) await removeDataFolder(folder);
});

const nextRun = (mode: string) => writeFile(join(bin, "mode"), mode);
const group = (window: Page) => window.locator('[data-testid="tab-group"][data-focused]');

/** "Harbour notes" in "Kestrel Bay", with OpenCode connected to the folder and the Note open. */
async function harbourNotes(window: Page): Promise<string> {
  await acceptPlainTextKeys(window);
  await dismissChatSetup(window);
  const path = join(bin, "Ferry interview.md");
  await writeFile(path, "# Ferry interview\n\nThe 07:40 crossing leaves late most weeks.\n");
  const folderId = await window.evaluate(async (file) => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    const folder = await bridge.createLibraryGroup({ name: "Kestrel Bay", description: "" });
    await bridge.addDocuments([file], { groupId: folder.id });
    await bridge.setAgentsEnabled(true);
    await bridge.connectAgent({
      name: "OpenCode",
      client: "opencode",
      folderIds: [folder.id],
      propose: true,
    });
    return folder.id;
  }, path);
  await expectReadyDocuments(window, 1);
  const mindId = await writeNote(
    window,
    "Harbour notes",
    [{ text: "The early ferry crossing runs late most weekdays." }],
    { folderId },
  );
  const folderRow = sidebarFolder(window, "Kestrel Bay").getByTestId("folder-row");
  if ((await folderRow.getAttribute("aria-expanded")) !== "true") {
    await pointAndClick(window, folderRow);
  }
  await pointAndClick(
    window,
    window.locator(`[data-testid="mind-row"][data-mind-id="${mindId}"]`).first(),
  );
  await expect(frontMind(window)).toHaveAttribute("data-mind-id", mindId);
  return mindId;
}

const outcomesOf = (window: Page, mindId: string) =>
  window.evaluate(async (id) => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    return (await bridge.noteTurnsForMind(id)).map((turn) => turn.outcome);
  }, mindId);

async function ended(window: Page, mindId: string, before: number) {
  await expect
    .poll(
      async () => {
        const outcomes = await outcomesOf(window, mindId);
        return outcomes.length > before && outcomes.at(-1) !== "working";
      },
      { timeout: 30_000 },
    )
    .toBe(true);
}

/** Sends `words` from the Note's input. */
async function send(window: Page, mode: string, words: string) {
  await nextRun(mode);
  await pointAndClick(window, group(window).getByTestId("note-ask-input"));
  await window.keyboard.type(words);
  await window.keyboard.press("Enter");
}

async function cardOf(window: Page): Promise<Locator> {
  const card = group(window).getByTestId("own-ask-card");
  await expect(card).toBeVisible({ timeout: 20_000 });
  return card;
}

/** The answers on a card, as their buttons read. */
const answersOf = (card: Locator) =>
  card.getByTestId("own-ask-answers").getByRole("button").allInnerTexts();

/** The steps of the AI's own in the conversation's last turn. */
async function lastSteps(window: Page): Promise<string[]> {
  await pointAndClick(window, group(window).getByTestId("note-ask-handle-toggle"));
  const panel = group(window).getByTestId("note-ask-panel");
  const turn = panel.getByTestId("note-column-turn").last();
  const toggle = turn.getByTestId("note-column-steps-toggle");
  await expect(toggle.or(turn.getByTestId("own-step").first())).toBeVisible();
  if ((await toggle.count()) > 0 && (await toggle.getAttribute("aria-expanded")) !== "true") {
    await pointAndClick(window, toggle);
  }
  await expect(turn.getByTestId("own-step").first()).toBeVisible();
  const steps = await turn.getByTestId("own-step").allTextContents();
  await fromConversationMenu(window, panel, "note-ask-fold");
  return steps;
}

/** The line under the last request's words saying its AI stopped at a no, "" for none. */
async function endedAtAskLine(window: Page): Promise<string> {
  await pointAndClick(window, group(window).getByTestId("note-ask-handle-toggle"));
  const panel = group(window).getByTestId("note-ask-panel");
  const turn = panel.getByTestId("note-column-turn").last();
  await expect(turn).toBeVisible();
  const line = turn.getByTestId("note-column-ended-at-ask");
  const said = (await line.count()) > 0 ? ((await line.textContent()) ?? "") : "";
  await fromConversationMenu(window, panel, "note-ask-fold");
  return said;
}

/** The folder of the Note's one conversation. */
async function conversationFolder(): Promise<string> {
  const conversations = join(dataDir, "Own AI conversations");
  const [key] = (await readdir(conversations)).filter((name) => !name.startsWith("."));
  return join(conversations, key ?? "");
}

test("on the User's own OpenCode: first-request consent in OpenCode's words; Deny and Allow once only; Deny ends the turn cleanly; execute shows whole untruncated code; steering file warns; Stop ends child processes; asks-nothing banner shows once; Settings › Privacy and cards work in EN and zh-CN", async () => {
  test.setTimeout(150_000);
  const { app, window } = await launchApp(dataDir, {
    home,
    ownOpenCode: join(bin, "opencode"),
    extraEnv: { INCARNAMIND_TEST_OWN_AI_MODE_FILE: join(bin, "mode") },
  });
  try {
    await setWindowSize(app, window, 1440, 900);
    const mindId = await harbourNotes(window);

    // 1. First request asks consent in OpenCode's own words, never Claude Code's or Codex's.
    let before = (await outcomesOf(window, mindId)).length;
    await send(window, "conv-command", "Mark the late crossings");
    const consent = window.getByTestId("consent-dialog");
    await expect(consent).toBeVisible({ timeout: 20_000 });
    // Title, purpose line, OpenCode server disclosure, and both actions stay pinned and unclipped when the 5-item list scrolls.
    const consentGeometry = await consent.evaluate((dialog) => {
      const box = dialog.getBoundingClientRect();
      const title = dialog.querySelector("#consent-title")?.getBoundingClientRect();
      const note = dialog
        .querySelector('[data-testid="consent-opencode-note"]')
        ?.getBoundingClientRect();
      const allow = dialog.querySelector('[data-testid="consent-allow"]')?.getBoundingClientRect();
      const list = dialog.querySelector("ul")?.parentElement;
      return {
        dialogScrollTop: dialog.scrollTop,
        listScrollTop: list?.scrollTop ?? 0,
        titleInView: Boolean(title && title.top >= box.top && title.bottom <= box.bottom),
        noteInView: Boolean(note && note.top >= box.top && note.bottom <= box.bottom),
        allowInView: Boolean(allow && allow.top >= box.top && allow.bottom <= box.bottom),
      };
    });
    expect(consentGeometry).toEqual({
      dialogScrollTop: 0,
      listScrollTop: 0,
      titleInView: true,
      noteInView: true,
      allowInView: true,
    });
    await expect(consent).toContainText("start OpenCode on this computer when you ask in a note");
    await expect(consent.getByTestId("consent-opencode-note")).toHaveText(
      "With no model set up in OpenCode, what you send and what it reads go to OpenCode’s own servers (opencode.ai).",
    );
    await expect(consent).not.toContainText("press Check");
    await expect(consent).not.toContainText("call help");
    await expect(consent).toContainText("OpenCode keeps each conversation on this computer");
    await expect(consent).toContainText("your global OpenCode configuration");
    await expect(consent).not.toContainText("Claude Code");
    await expect(consent).not.toContainText("Codex");
    await pointAndClick(window, consent.getByTestId("consent-allow"));

    // 2. Command card, as Claude Code's and Codex's: OpenCode's words for it, what it runs, the
    // command behind Show command; Deny and Allow once ONLY (allow_always omitted), runs once allowed.
    let card = await cardOf(window);
    await expect(card.locator(".approval-title")).toHaveText("OpenCode: Create the marker file");
    await expect(card.getByTestId("own-ask-facts")).toHaveText("Runs touch");
    await expect(card.getByTestId("own-ask-value")).toHaveCount(0);
    await pointAndClick(window, card.getByTestId("own-ask-show"));
    await expect(card.getByTestId("own-ask-show")).toHaveText("Hide command");
    await expect(card.getByTestId("own-ask-value")).toHaveText("touch marker.txt");
    expect(await answersOf(card)).toEqual(["Deny", "Allow once"]);
    await expect(group(window).getByTestId("note-ask-pill")).toContainText(
      "Waiting for your approval",
    );
    await expect(
      window.locator('[data-testid="mind-tab-status"][data-status="waiting-for-approval"]'),
    ).toHaveCount(1);
    await pointAndClick(window, card.getByTestId("own-ask-once"));
    await ended(window, mindId, before);
    const folder = await conversationFolder();
    await expect.poll(() => readFile(join(folder, "marker.txt"), "utf8")).toBe("");
    expect(await lastSteps(window)).toEqual(["Ran touch marker.txt · allowed once"]);

    // 3. Denied step ends turn with endedAtAsk line (never empty reply).
    await rm(join(folder, "marker.txt"));
    await writeFile(join(bin, "answers.jsonl"), "");
    before = (await outcomesOf(window, mindId)).length;
    await send(window, "conv-command", "Mark them again");
    card = await cardOf(window);
    await pointAndClick(window, card.getByTestId("own-ask-deny"));
    await ended(window, mindId, before);
    const stopped = "OpenCode stopped and didn’t run what it asked to.";
    await expect(group(window).getByTestId("note-ask-pill-open")).toHaveText(stopped);
    expect(await lastSteps(window)).toEqual(["Didn’t run touch marker.txt · denied"]);
    expect(await endedAtAskLine(window)).toBe(stopped);
    expect(await readFile(join(bin, "answers.jsonl"), "utf8")).toContain('"optionId":"reject"');

    // 4. execute tool-server ask: its code isn't a shell's, so the card names no programs from it and
    // says so; shown, the WHOLE multi-line JS code untruncated.
    before = (await outcomesOf(window, mindId)).length;
    await send(window, "conv-execute", "Check probe stub");
    card = await cardOf(window);
    await expect(card.locator(".approval-title")).toHaveText("OpenCode wants to run a command");
    await expect(card.getByTestId("own-ask-facts")).toHaveText(
      "Runs code; what it does isn’t named here",
    );
    await pointAndClick(window, card.getByTestId("own-ask-show"));
    await expect(card.getByTestId("own-ask-value")).toContainText("tools.probe_stub.probe_ping");
    await expect(card.getByTestId("own-ask-value")).toContainText("WHOLE_CODE_END_MARKER");
    expect(await answersOf(card)).toEqual(["Deny", "Allow once"]);
    await pointAndClick(window, card.getByTestId("own-ask-once"));
    await ended(window, mindId, before);

    // 5. Steering file warning on opencode.json.
    before = (await outcomesOf(window, mindId)).length;
    await send(window, "conv-steering", "Write config");
    card = await cardOf(window);
    await expect(card.locator(".approval-title")).toHaveText("OpenCode wants to write a file");
    await expect(card.getByTestId("own-ask-facts")).toHaveText(
      "opencode.json in this conversation’s folder",
    );
    await expect(card.getByTestId("own-ask-show")).toHaveText("Show details");
    await expect(card).toContainText("This file changes how OpenCode behaves from now on.");
    await pointAndClick(window, card.getByTestId("own-ask-deny"));
    await ended(window, mindId, before);

    // 6. Stop with card open ends the run and all child processes.
    before = (await outcomesOf(window, mindId)).length;
    await send(window, "conv-wait", "Count in the background");
    card = await cardOf(window);
    const pids = JSON.parse(await readFile(join(bin, "pids.json"), "utf8")) as number[];
    await pointAndClick(window, group(window).getByTestId("note-ask-stop"));
    await ended(window, mindId, before);
    await expect(group(window).getByTestId("own-ask-card")).toHaveCount(0);
    await expect.poll(() => pids.filter(processRunning), { timeout: 10_000 }).toEqual([]);
    expect(await lastSteps(window)).toEqual([
      "Didn’t run touch marker.txt · stopped before you answered",
    ]);

    // 7. Fresh conversation where OpenCode runs unasked: asks-nothing line shows ONCE across two turns.
    await pointAndClick(window, group(window).getByTestId("note-ask-handle-toggle"));
    const panel = group(window).getByTestId("note-ask-panel");
    await fromConversationMenu(window, panel, "conversation-new");
    await fromConversationMenu(window, panel, "note-ask-fold");
    before = (await outcomesOf(window, mindId)).length;
    await send(window, "conv-unasked", "Count them unasked");
    await ended(window, mindId, before);
    before = (await outcomesOf(window, mindId)).length;
    await send(window, "conv-unasked", "Count them unasked again");
    await ended(window, mindId, before);
    await pointAndClick(window, group(window).getByTestId("note-ask-handle-toggle"));
    const modeLines = panel.getByTestId("own-mode");
    await expect(modeLines).toHaveCount(1);
    await expect(modeLines).toHaveText(
      "OpenCode is set never to ask, so here it acts without asking you.",
    );
    await fromConversationMenu(window, panel, "note-ask-fold");

    // 8. Settings › Privacy in EN & zh-CN, plus Chinese card & asks-nothing banner verification.
    const privacy = await openPrivacySettings(window);
    const ocRow = privacy.getByTestId("data-service").filter({ hasText: "OpenCode" });
    await pointAndClick(window, ocRow.getByTestId("data-service-decision-details"));
    await expect(ocRow).toContainText("your global OpenCode configuration");
    await expect(ocRow.getByTestId("data-service-opencode-servers")).toHaveText(
      "With no model set up in OpenCode, what you send and what it reads go to OpenCode’s own servers (opencode.ai).",
    );
    await expect(ocRow).not.toContainText("Claude Code");
    await expect(ocRow).not.toContainText("Codex");
    await setLanguage(window, "zh-CN");
    await expect(ocRow).toContainText("你的全局 OpenCode 配置");
    await expect(ocRow.getByTestId("data-service-opencode-servers")).toHaveText(
      "未在 OpenCode 中设置 AI 模型时，你发送的内容和它读取的内容会发往 OpenCode 自己的服务器（opencode.ai）。",
    );
    await expect(ocRow).not.toContainText("Claude Code");

    // Return to the Note in zh-CN: verify Chinese asks-nothing banner and Chinese card answers/steering.
    await pointAndClick(
      window,
      window.locator(`[data-testid="mind-row"][data-mind-id="${mindId}"]`).first(),
    );
    await pointAndClick(window, group(window).getByTestId("note-ask-handle-toggle"));
    await expect(group(window).getByTestId("note-ask-panel").getByTestId("own-mode")).toHaveText(
      "OpenCode 设为从不询问，所以在这里它不问你就会操作。",
    );
    await fromConversationMenu(
      window,
      group(window).getByTestId("note-ask-panel"),
      "note-ask-fold",
    );

    before = (await outcomesOf(window, mindId)).length;
    await send(window, "conv-steering", "写入配置");
    card = await cardOf(window);
    await expect(card.locator(".approval-title")).toHaveText("OpenCode 想写入一个文件");
    await expect(card.getByTestId("own-ask-facts")).toHaveText(
      "这个对话的文件夹中的“opencode.json”",
    );
    await expect(card.getByTestId("own-ask-show")).toHaveText("显示详情");
    await expect(card).toContainText("这个文件会改变 OpenCode 以后的行为。");
    expect(await answersOf(card)).toEqual(["拒绝", "允许一次"]);
    await pointAndClick(window, card.getByTestId("own-ask-deny"));
    await ended(window, mindId, before);
  } finally {
    await app.close();
  }
});

test("OpenCode hosted model (opencode/*): connect sheet and pairing consent disclose opencode.ai in EN & zh-CN, opencode/big-pickle sends straight through with no extra consent dialog, and model picker labels opencode.ai", async () => {
  test.setTimeout(120_000);
  const { app, window } = await launchApp(dataDir, {
    home,
    ownOpenCode: join(bin, "opencode"),
    extraEnv: { INCARNAMIND_TEST_OWN_AI_MODE_FILE: join(bin, "mode") },
  });
  const sentMethods = async () => {
    try {
      const raw = await readFile(join(bin, "requests.jsonl"), "utf8");
      return raw
        .split("\n")
        .filter((line) => line !== "")
        .map((line) => (JSON.parse(line) as { method?: string }).method ?? "");
    } catch {
      return [] as string[];
    }
  };
  try {
    await setWindowSize(app, window, 1440, 900);
    await acceptPlainTextKeys(window);
    await dismissChatSetup(window);

    // 1. Where the User chooses OpenCode (connect sheet), EN & zh-CN plainly disclose opencode.ai.
    const settings = await openSettings(window, "ai");
    await agentsToConnect(settings);
    await settings.getByTestId("agents-list-search").fill("OpenCode");
    await settings.locator('[data-client="opencode"]').getByTestId("agent-connect").click();
    const sheet = window.getByTestId("connect-agent-dialog");
    await expect(sheet).toBeVisible();
    await expect(sheet.getByTestId("connect-agent-opencode-servers")).toHaveText(
      "With no model set up in OpenCode, what you send and what it reads go to OpenCode’s own servers (opencode.ai).",
    );
    await setLanguage(window, "zh-CN");
    await expect(sheet.getByTestId("connect-agent-opencode-servers")).toHaveText(
      "未在 OpenCode 中设置 AI 模型时，你发送的内容和它读取的内容会发往 OpenCode 自己的服务器（opencode.ai）。",
    );
    await setLanguage(window, "en");
    await sheet.getByRole("button", { name: "Cancel" }).click();
    await expect(sheet).toBeHidden();
    await closeSettings(window);

    const mindId = await harbourNotes(window);

    // 2. Default opencode/big-pickle asks ONLY the single OpenCode pairing consent (which discloses opencode.ai),
    // then sends session/prompt straight through with NO extra hosted-model consent dialog.
    let before = (await outcomesOf(window, mindId)).length;
    await send(window, "conv-hosted-default", "Check the crossings");
    const consent = window.getByTestId("consent-dialog");
    await expect(consent).toBeVisible({ timeout: 20_000 });
    await expect(consent.getByTestId("consent-opencode-note")).toHaveText(
      "With no model set up in OpenCode, what you send and what it reads go to OpenCode’s own servers (opencode.ai).",
    );
    await pointAndClick(window, consent.getByTestId("consent-allow"));
    await ended(window, mindId, before);
    await expect(consent).toBeHidden();
    expect((await sentMethods()).filter((method) => method === "session/prompt")).toHaveLength(1);

    // 3. Model picker still labels opencode/* clearly as running on OpenCode's servers (opencode.ai),
    // and switching to opencode/big-pickle sends straight through with zero extra consent dialog.
    await writeFile(join(bin, "requests.jsonl"), "");
    before = (await outcomesOf(window, mindId)).length;
    await send(window, "conv-mixed-models", "Use my own Anthropic key");
    await ended(window, mindId, before);
    await expect(consent).toBeHidden();
    expect((await sentMethods()).filter((method) => method === "session/prompt")).toHaveLength(1);

    await pointAndClick(window, group(window).getByTestId("note-ask-model"));
    const modelsMenu = window.getByTestId("note-ask-models");
    await expect(modelsMenu).toBeVisible();
    const hostedOption = modelsMenu.getByRole("menuitemradio", { name: /Big Pickle/ });
    await expect(hostedOption).toContainText("Runs on OpenCode’s servers (opencode.ai)");
    await pointAndClick(window, hostedOption);
    await expect(consent).toBeHidden();

    await writeFile(join(bin, "requests.jsonl"), "");
    before = (await outcomesOf(window, mindId)).length;
    await send(window, "conv-mixed-models", "Ask hosted model");
    await ended(window, mindId, before);
    await expect(consent).toBeHidden();
    expect((await sentMethods()).filter((method) => method === "session/prompt")).toHaveLength(1);
  } finally {
    await app.close();
  }
});
