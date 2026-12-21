import { chmod, readFile, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import {
  acceptPlainTextKeys,
  createDataFolder,
  dismissChatSetup,
  expectReadyDocuments,
  launchApp,
  openKestrelNote,
  pointAndClick,
  removeDataFolder,
  setWindowSize,
  writeNote,
} from "./app";

/*
 * ACP conversation mode picker and external MCP permission cards on the User's own Qwen Code
 * (#4049): direct "On its own" copy (no Claude safety-check clause), picking "On its own" answers
 * a shell ask with 0 cards, switching back to "Asks first" raises a card on the next shell ask,
 * and a tool of another MCP server carrying a `path` parameter shows its own tool card with the
 * whole input rather than a local file write. Uses the stand-in Qwen CLI (no real model, no keys).
 */

test.skip(process.platform === "win32", "POSIX shell fixture");

let dataDir: string;
let home: string;
let bin: string;

test.beforeEach(async () => {
  dataDir = await createDataFolder();
  home = await realpath(await createDataFolder());
  bin = await realpath(await createDataFolder());
  await writeFile(
    join(bin, "qwen"),
    `#!/bin/sh\nexec "${process.execPath}" "${join(__dirname, "fixtures", "fakeQwen.mjs")}" "$@"\n`,
  );
  await chmod(join(bin, "qwen"), 0o755);
});

test.afterEach(async () => {
  for (const folder of [dataDir, home, bin]) await removeDataFolder(folder);
});

const nextRun = (scenario: string) => writeFile(join(bin, "mode"), scenario);
const readAnswers = async () =>
  (await readFile(join(bin, "answers.jsonl"), "utf8"))
    .trim()
    .split("\n")
    .filter(Boolean)
    .map(
      (line) => JSON.parse(line) as { mode: string; result: { outcome?: { optionId?: string } } },
    );
const group = (window: Page) => window.locator('[data-testid="tab-group"][data-focused]');

async function setupQwenNote(window: Page): Promise<string> {
  await acceptPlainTextKeys(window);
  await dismissChatSetup(window);
  const path = join(bin, "Harbour.md");
  await writeFile(path, "# Harbour\n\nThe 07:40 crossing leaves from Pier 2.\n");
  const folderId = await window.evaluate(async (file) => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    const folder = await bridge.createLibraryGroup({ name: "Kestrel Bay", description: "" });
    await bridge.addDocuments([file], { groupId: folder.id });
    await bridge.setAgentsEnabled(true);
    await bridge.connectAgent({
      name: "Qwen Code",
      client: "qwen-code",
      folderIds: [folder.id],
      propose: true,
    });
    return folder.id;
  }, path);
  await expectReadyDocuments(window, 1);
  const mindId = await writeNote(
    window,
    "Harbour notes",
    [{ text: "The early ferry leaves from Pier 2." }],
    { folderId },
  );
  await openKestrelNote(window, mindId);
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

async function send(window: Page, scenario: string, words: string) {
  await nextRun(scenario);
  await pointAndClick(window, group(window).getByTestId("note-ask-input"));
  await window.keyboard.type(words);
  await window.keyboard.press("Enter");
}

test("ACP mode picker (Qwen Code): direct copy, On its own answers shell ask with 0 cards, Asks first shows card, external MCP tool with path keeps its tool card", async () => {
  test.setTimeout(120_000);
  const { app, window } = await launchApp(dataDir, {
    home,
    extraEnv: {
      INCARNAMIND_TEST_OWN_QWEN: join(bin, "qwen"),
      INCARNAMIND_TEST_OWN_AI_MODE_FILE: join(bin, "mode"),
    },
  });
  try {
    await setWindowSize(app, window, 1440, 900);
    const mindId = await setupQwenNote(window);

    // 1. First request grants consent and reports Qwen's starting mode ("Asks first").
    let before = (await outcomesOf(window, mindId)).length;
    await send(window, "reply", "Say hello");
    const consent = window.getByTestId("consent-dialog");
    await expect(consent).toBeVisible({ timeout: 20_000 });
    await pointAndClick(window, consent.getByTestId("consent-allow"));
    await ended(window, mindId, before);

    const pill = group(window).getByTestId("note-ask-mode-choice");
    await expect(pill).toBeVisible({ timeout: 15_000 });
    await expect(pill).toHaveText("Asks first");

    // 2. Open picker: "On its own" shows direct wording without Claude's safety-check clause.
    await pointAndClick(window, pill);
    const menu = window.getByTestId("note-ask-modes");
    await expect(menu).toBeVisible();
    const autoRow = menu.getByTestId("note-ask-mode-auto");
    await expect(autoRow).toContainText("Acts without asking.");
    await expect(autoRow).not.toContainText("safety check");

    // Pick "On its own": shell ask gets 0 cards and is auto-answered allow_once in yolo mode.
    await pointAndClick(window, autoRow);
    await expect(pill).toHaveText("On its own");

    before = (await outcomesOf(window, mindId)).length;
    await send(window, "shell-ask", "Run the shell command");
    await ended(window, mindId, before);
    await expect(group(window).getByTestId("own-ask-card")).toHaveCount(0);

    const answersAfterAuto = await readAnswers();
    expect(answersAfterAuto.at(-1)).toMatchObject({
      mode: "yolo",
      result: { outcome: { optionId: "allow-once" } },
    });

    // 3. Switch back to "Asks first": next shell ask raises a card (Deny + Allow once).
    await pointAndClick(window, pill);
    await pointAndClick(window, menu.getByTestId("note-ask-mode-default"));
    await expect(pill).toHaveText("Asks first");

    before = (await outcomesOf(window, mindId)).length;
    await send(window, "shell-ask", "Run another command");
    const shellCard = group(window).getByTestId("own-ask-card");
    await expect(shellCard).toBeVisible({ timeout: 20_000 });
    await expect(shellCard).toContainText("echo run-1");
    await expect(shellCard.getByTestId("own-ask-answers").getByRole("button")).toHaveText([
      "Allow once",
      "Allow always",
      "Reject once",
    ]);
    await pointAndClick(window, shellCard.getByRole("button", { name: "Allow once" }));
    await ended(window, mindId, before);
    expect((await readAnswers()).at(-1)).toMatchObject({
      mode: "default",
      result: { outcome: { optionId: "allow-once" } },
    });

    // 4. A tool of another MCP server carrying a `path` parameter keeps its server tool card
    // with the whole input (never drawn as a local file write of docs/x.md).
    before = (await outcomesOf(window, mindId)).length;
    await send(window, "external-mcp-path", "Commit the remote doc");
    const mcpCard = group(window).getByTestId("own-ask-card");
    await expect(mcpCard).toBeVisible({ timeout: 20_000 });
    await expect(mcpCard).toContainText("github");
    await expect(mcpCard).toContainText("create_or_update_file");
    const detailToggle = mcpCard.getByTestId("own-ask-show");
    if (
      (await detailToggle.count()) > 0 &&
      (await detailToggle.getAttribute("aria-expanded")) !== "true"
    ) {
      await pointAndClick(window, detailToggle);
    }
    await expect(mcpCard).toContainText("owner: acme");
    await expect(mcpCard).toContainText("repo: app");
    await expect(mcpCard).toContainText("path: docs/x.md");
    await expect(mcpCard).toContainText("content: hi");
    await expect(mcpCard).toContainText("branch: main");
    await pointAndClick(window, mcpCard.getByRole("button", { name: "Reject once" }));
    await ended(window, mindId, before);
    expect((await readAnswers()).at(-1)).toMatchObject({
      mode: "default",
      result: { outcome: { optionId: "reject-once" } },
    });

    // 5. Four offered options (Goose's exact kind-named options) relabel cleanly in order;
    // pressing "Always allow" sends `allow_always` and the next ask of the same tool shows 0 cards.
    before = (await outcomesOf(window, mindId)).length;
    await send(window, "four-options-remember", "Run with lasting rule");
    const fourCard = group(window).getByTestId("own-ask-card");
    await expect(fourCard).toBeVisible({ timeout: 20_000 });
    await expect(fourCard.getByTestId("own-ask-answers").getByRole("button")).toHaveText([
      "Always allow",
      "Allow",
      "Deny",
      "Always deny",
    ]);
    await pointAndClick(window, fourCard.getByRole("button", { name: "Always allow" }));
    await ended(window, mindId, before);
    expect((await readAnswers()).at(-1)).toMatchObject({
      mode: "default",
      result: { outcome: { optionId: "allow_always" } },
    });

    before = (await outcomesOf(window, mindId)).length;
    await send(window, "four-options-remember", "Run again remembered");
    await ended(window, mindId, before);
    await expect(group(window).getByTestId("own-ask-card")).toHaveCount(0);
  } finally {
    await app.close();
  }
});

test("ACP mode picker (Qwen Code): starting in Qwen's classifier 'auto' mode shows 'Auto' (not 'On its own'), ticks neither choice, and shows a card on asks", async () => {
  test.setTimeout(120_000);
  const { app, window } = await launchApp(dataDir, {
    home,
    extraEnv: {
      INCARNAMIND_TEST_OWN_QWEN: join(bin, "qwen"),
      INCARNAMIND_TEST_OWN_AI_MODE_FILE: join(bin, "mode"),
      INCARNAMIND_TEST_QWEN_INIT_MODE: "auto",
    },
  });
  try {
    await setWindowSize(app, window, 1440, 900);
    const mindId = await setupQwenNote(window);

    // 1. First request starts in Qwen's real default ("auto" classifier) with no pick made.
    let before = (await outcomesOf(window, mindId)).length;
    await send(window, "reply", "Say hello");
    const consent = window.getByTestId("consent-dialog");
    await expect(consent).toBeVisible({ timeout: 20_000 });
    await pointAndClick(window, consent.getByTestId("consent-allow"));
    await ended(window, mindId, before);

    // Pill shows Qwen's own mode name ("Auto"), NEVER "On its own".
    const pill = group(window).getByTestId("note-ask-mode-choice");
    await expect(pill).toBeVisible({ timeout: 15_000 });
    await expect(pill).toHaveText("Auto");
    await expect(pill).not.toHaveText("On its own");

    // Opening the menu ticks "Auto · Your setting" and ticks NEITHER of IncarnaMind's two rows.
    await pointAndClick(window, pill);
    const menu = window.getByTestId("note-ask-modes");
    await expect(menu).toBeVisible();
    await expect(menu.getByTestId("note-ask-mode-yours")).toHaveAttribute("aria-checked", "true");
    await expect(menu.getByTestId("note-ask-mode-yours")).toContainText("Auto");
    await expect(menu.getByTestId("note-ask-mode-default")).toHaveAttribute(
      "aria-checked",
      "false",
    );
    await expect(menu.getByTestId("note-ask-mode-auto")).toHaveAttribute("aria-checked", "false");
    await pointAndClick(window, menu.getByTestId("note-ask-mode-yours"));

    // 2. An ask arriving in Qwen's "auto" mode still raises a card for the User.
    before = (await outcomesOf(window, mindId)).length;
    await send(window, "shell-ask", "Run the shell command");
    const shellCard = group(window).getByTestId("own-ask-card");
    await expect(shellCard).toBeVisible({ timeout: 20_000 });
    await expect(shellCard).toContainText("echo run-1");
    await pointAndClick(window, shellCard.getByRole("button", { name: "Reject once" }));
    await ended(window, mindId, before);
    expect((await readAnswers()).at(-1)).toMatchObject({
      mode: "auto",
      result: { outcome: { optionId: "reject-once" } },
    });

    // 3. Pick "On its own" (yolo), finish the turn, then while idle return to "Your setting":
    // turn end wrote Qwen's own "auto" mode back to the session, so the resumed next request
    // sees "auto" (never "yolo") and raises a card on the next shell ask.
    await pointAndClick(window, pill);
    await pointAndClick(window, menu.getByTestId("note-ask-mode-auto"));
    await expect(pill).toHaveText("On its own");
    before = (await outcomesOf(window, mindId)).length;
    await send(window, "shell-ask", "Run in yolo");
    await ended(window, mindId, before);
    await expect(group(window).getByTestId("own-ask-card")).toHaveCount(0);
    expect((await readAnswers()).at(-1)).toMatchObject({
      mode: "yolo",
      result: { outcome: { optionId: "allow-once" } },
    });
    expect(JSON.parse(await readFile(join(bin, "session-modes.json"), "utf8"))).toEqual({
      "qwen-s-1": "auto",
    });

    await pointAndClick(window, pill);
    await pointAndClick(window, menu.getByTestId("note-ask-mode-yours"));
    await expect(pill).toHaveText("Auto");
    before = (await outcomesOf(window, mindId)).length;
    await send(window, "shell-ask", "Run back in your setting");
    const restoredCard = group(window).getByTestId("own-ask-card");
    await expect(restoredCard).toBeVisible({ timeout: 20_000 });
    await pointAndClick(window, restoredCard.getByRole("button", { name: "Reject once" }));
    await ended(window, mindId, before);
    expect((await readAnswers()).at(-1)).toMatchObject({
      mode: "auto",
      result: { outcome: { optionId: "reject-once" } },
    });
  } finally {
    await app.close();
  }
});

test("ACP mode picker (program with no modes): On its own answers asks with 0 cards, switching back raises a card, and question asks show in both", async () => {
  test.setTimeout(120_000);
  const customBin = join(bin, "mytool");
  await writeFile(
    customBin,
    `#!/bin/sh\nexec "${process.execPath}" "${join(__dirname, "fixtures", "fakeCustomAcp.mjs")}" "$@"\n`,
  );
  await chmod(customBin, 0o755);

  const readCustomAnswers = async () =>
    (await readFile(join(bin, "custom-answers.jsonl"), "utf8"))
      .trim()
      .split("\n")
      .filter(Boolean)
      .map(
        (line) => JSON.parse(line) as { id: number; result: { outcome?: { optionId?: string } } },
      );

  const { app, window } = await launchApp(dataDir, {
    home,
    extraEnv: {
      INCARNAMIND_TEST_CUSTOM_ACP: "1",
      INCARNAMIND_TEST_OWN_AI_MODE_FILE: join(bin, "mode"),
    },
  });
  try {
    await setWindowSize(app, window, 1440, 900);
    await acceptPlainTextKeys(window);
    await dismissChatSetup(window);
    const docPath = join(bin, "Harbour.md");
    await writeFile(docPath, "# Harbour\n\nThe 07:40 crossing leaves from Pier 2.\n");
    const folderId = await window.evaluate(
      async ({ file, cmd }) => {
        const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        const folder = await bridge.createLibraryGroup({ name: "Kestrel Bay", description: "" });
        await bridge.addDocuments([file], { groupId: folder.id });
        await bridge.setAgentsEnabled(true);
        const set = await bridge.setCustomAcpCommand(cmd);
        if (set.result.kind !== "ready") {
          throw new Error(`setCustomAcpCommand failed: ${set.result.kind}`);
        }
        const pairing = set.settings.pairings.find((each) => each.client === "custom-acp");
        if (!pairing) throw new Error("custom-acp pairing not created");
        await bridge.updateAgent(pairing.id, { folderIds: [folder.id], propose: true });
        return folder.id;
      },
      { file: docPath, cmd: JSON.stringify(customBin) },
    );
    await expectReadyDocuments(window, 1);
    const mindId = await writeNote(
      window,
      "Harbour notes",
      [{ text: "The early ferry leaves from Pier 2." }],
      { folderId },
    );
    await openKestrelNote(window, mindId);

    // 1. First request finishes and exposes the mode picker ("Asks first") even though the custom
    // program returns no modes or configOptions in session/new.
    let before = (await outcomesOf(window, mindId)).length;
    await send(window, "reply", "Say hello");
    await ended(window, mindId, before);

    const pill = group(window).getByTestId("note-ask-mode-choice");
    await expect(pill).toBeVisible({ timeout: 15_000 });
    await expect(pill).toHaveText("Asks first");

    // 2. Pick "On its own": shell ask is answered allow_once with 0 cards.
    await pointAndClick(window, pill);
    const menu = window.getByTestId("note-ask-modes");
    await expect(menu).toBeVisible();
    await expect(menu.getByTestId("note-ask-mode-auto")).toContainText("Acts without asking.");
    await pointAndClick(window, menu.getByTestId("note-ask-mode-auto"));
    await expect(pill).toHaveText("On its own");

    before = (await outcomesOf(window, mindId)).length;
    await send(window, "shell-ask", "Run shell in acts");
    await ended(window, mindId, before);
    await expect(group(window).getByTestId("own-ask-card")).toHaveCount(0);
    expect((await readCustomAnswers()).at(-1)?.result).toEqual({
      outcome: { outcome: "selected", optionId: "allow" },
    });

    // 3. A question-type ask (interaction_*) STILL shows a card in "On its own".
    before = (await outcomesOf(window, mindId)).length;
    await send(window, "question-ask", "Ask question in acts");
    const questionCardActs = group(window).getByTestId("own-ask-card");
    await expect(questionCardActs).toBeVisible({ timeout: 20_000 });
    await expect(questionCardActs).toContainText("Deploy to staging?");
    await pointAndClick(
      window,
      questionCardActs.getByRole("button", { name: "Allow", exact: true }),
    );
    await ended(window, mindId, before);
    expect((await readCustomAnswers()).at(-1)?.result).toEqual({
      outcome: { outcome: "selected", optionId: "allow" },
    });

    // 4. Switch back to "Asks first": shell ask shows a card, and question ask still shows a card.
    await pointAndClick(window, pill);
    await pointAndClick(window, menu.getByTestId("note-ask-mode-default"));
    await expect(pill).toHaveText("Asks first");

    before = (await outcomesOf(window, mindId)).length;
    await send(window, "shell-ask", "Run shell in asks");
    const shellCard = group(window).getByTestId("own-ask-card");
    await expect(shellCard).toBeVisible({ timeout: 20_000 });
    await expect(shellCard).toContainText("echo custom-");
    await pointAndClick(window, shellCard.getByRole("button", { name: "Deny" }));
    await ended(window, mindId, before);
    expect((await readCustomAnswers()).at(-1)?.result).toEqual({
      outcome: { outcome: "selected", optionId: "deny" },
    });

    before = (await outcomesOf(window, mindId)).length;
    await send(window, "question-ask", "Ask question in asks");
    const questionCardAsk = group(window).getByTestId("own-ask-card");
    await expect(questionCardAsk).toBeVisible({ timeout: 20_000 });
    await expect(questionCardAsk).toContainText("Deploy to staging?");
    await pointAndClick(window, questionCardAsk.getByRole("button", { name: "Deny" }));
    await ended(window, mindId, before);
    expect((await readCustomAnswers()).at(-1)?.result).toEqual({
      outcome: { outcome: "selected", optionId: "deny" },
    });
  } finally {
    await app.close();
  }
});
