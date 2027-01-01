/**
 * Change Cards beside the Note (#3655):
 * 1. Waiting changes show a card beside their words (who, when, one-sentence summary, Accept/Reject);
 *    opening a card marks its words in the Note; related changes from one request share one card.
 * 2. Under an own-AI card, one line asks for a different change via that Note's conversation and
 *    transitions cleanly: waiting its turn -> working on it -> updated waiting change.
 * 3. One line, not two: 1-2 changes in wide mode need no bar; 3+ changes show Accept all / Reject all
 *    with count in one bar.
 * 4. An applied change stays marked with Undo across typing elsewhere and across reload.
 * 5. Accepting/rejecting leaves plain text; Undo restores the change and its card.
 * 6. Change cards coexist with check marks and check result cards in the same margin without
 *    covering them, and fold cleanly in a narrow 900px window.
 */
import { mkdir, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { type AgentLaunch, ALL_SHARED_ID, type CoreBridge } from "../src/core/api";
import { SHOW_AGENT_CONNECTION } from "../src/shared/agentConnection";
import { translate } from "../src/shared/i18n";
import { openFromAllByKey } from "./all";
import {
  acceptPlainTextKeys,
  addDocuments,
  checkNote,
  createDataFolder,
  dismissChatSetup,
  expectReadyDocuments,
  firstTranscriptLine,
  frontMind,
  launchApp,
  newMind,
  pointAndClick,
  recordMeeting,
  removeDataFolder,
  runCommandNamed,
  setLanguage,
  setWindowSize,
  slideSelect,
  stopMeeting,
  transcriptSaved,
  writeNote,
} from "./app";
import { assertNoBuiltInChatModel, launchWithOwnAi, writeOwnAiCheckConfig } from "./ownAiStandIn";
import { installProgram, programAt } from "./program";

test.skip(!SHOW_AGENT_CONNECTION, "Your AI is hidden while SHOW_AGENT_CONNECTION is false.");
const STILLS_DIR = process.env.INCARNAMIND_SCREENSHOTS ?? "";

let dataDir: string;
let sources: string;
let home: string;
let bin: string;

test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await realpath(await createDataFolder());
  home = await realpath(await createDataFolder());
  bin = await realpath(await createDataFolder());
  await installProgram(programAt(bin, "claude"), join(__dirname, "fixtures", "fakeClaudeCode.mjs"));
});

test.afterEach(async () => {
  for (const folder of [dataDir, sources, home, bin]) await removeDataFolder(folder);
});

const writeMode = (mode: string) => writeFile(join(bin, "mode"), mode);
const writeStep = (step: number) => writeFile(join(bin, "mode.step"), String(step));
const writeRevised = (text: string) => writeFile(join(bin, "mode.revised"), text);

async function setAppearance(window: Page, appearance: "light" | "dark"): Promise<void> {
  await window.evaluate(async (theme) => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    await bridge.updateSettings({ device: { appearance: theme } });
  }, appearance);
  await expect(window.locator("html")).toHaveAttribute("data-theme", appearance);
}

async function shot(window: Page, name: string): Promise<void> {
  if (STILLS_DIR) await mkdir(STILLS_DIR, { recursive: true });
  const path = STILLS_DIR ? join(STILLS_DIR, `${name}.png`) : test.info().outputPath(`${name}.png`);
  await window.screenshot({ path, animations: "disabled" });
}

async function shotAllModes(window: Page, prefix: string, widthLabel = "1440"): Promise<void> {
  if (!STILLS_DIR) return;
  await settle(window);
  await shot(window, `${prefix}-en-light-${widthLabel}`);
  await setAppearance(window, "dark");
  await settle(window);
  await shot(window, `${prefix}-en-dark-${widthLabel}`);
  await setLanguage(window, "zh-CN");
  await settle(window);
  await shot(window, `${prefix}-zh-dark-${widthLabel}`);
  await setAppearance(window, "light");
  await settle(window);
  await shot(window, `${prefix}-zh-light-${widthLabel}`);
  await setLanguage(window, "en");
  await settle(window);
}

async function settle(window: Page): Promise<void> {
  await window.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
}

interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

const boxesOverlap = (a: Box, b: Box, slack = 1): boolean =>
  a.left < b.right - slack &&
  b.left < a.right - slack &&
  a.top < b.bottom - slack &&
  b.top < a.bottom - slack;

async function rectsOf(locator: Locator): Promise<Box[]> {
  return locator.evaluateAll((elements) =>
    elements
      .map((el) => el.getBoundingClientRect())
      .filter((r) => r.width > 0 && r.height > 0)
      .map((r) => ({ left: r.left, top: r.top, right: r.right, bottom: r.bottom })),
  );
}

async function setupClaudeNote(window: Page, title: string, paragraphs: string[]) {
  await acceptPlainTextKeys(window);
  await assertNoBuiltInChatModel(window);
  const report = join(sources, "Harbour report.md");
  await writeFile(
    report,
    "# Harbour report\n\nTides rise twice a day along the estuary. Spring tides peak at full moon.\n",
  );
  const { folderId, launch } = await window.evaluate(
    async ({ path }) => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const folder = await bridge.createLibraryGroup({ name: "Kestrel Bay", description: "" });
      await bridge.addDocuments([path], { groupId: folder.id });
      await bridge.setAgentsEnabled(true);
      const { launch } = await bridge.connectAgent({
        name: "Claude Code",
        client: "claude-code",
        folderIds: [folder.id],
        propose: true,
      });
      return { folderId: folder.id, launch };
    },
    { path: report },
  );
  await expectReadyDocuments(window, 1);

  const mindId = await writeNote(
    window,
    title,
    paragraphs.map((text) => ({ text })),
    { folderId },
  );
  await openFromAllByKey(window, `mind:${mindId}`);
  const editor = window.getByTestId("mind-editor");
  await expect(editor.locator(":scope > p")).toHaveCount(paragraphs.length);
  return { mindId, editor, launch };
}

test("side Change Card explains itself, takes a queued follow-up (waiting -> working -> updated), and supports Accept/Undo/Reject (#3655)", async () => {
  test.setTimeout(120_000);
  await writeMode("outside");
  const { app, window } = await launchApp(dataDir, {
    home,
    ownAi: programAt(bin, "claude"),
    extraEnv: { INCARNAMIND_TEST_OWN_AI_MODE_FILE: join(bin, "mode") },
  });
  try {
    await setWindowSize(app, window, 1440, 900);
    await dismissChatSetup(window);
    const P1 = "Tides rise twice a day along the pier.";
    const P2 = "Harbour staff post the weekly schedule each Monday.";
    const { editor } = await setupClaudeNote(window, "Tide notes", [P1, P2]);

    // Select a word in paragraph 1 and ask in "outside" mode -> rewrites the whole paragraph,
    // so it waits as 1 Change Card beside the Note.
    await slideSelect(window, editor.locator(":scope > p").first(), "twice");
    const askInput = window.getByTestId("note-ask-input");
    await askInput.fill("Rewrite this sentence");
    await askInput.press("Enter");

    const card = window.getByTestId("change-card");
    await expect(card).toHaveCount(1, { timeout: 30_000 });
    await expect(card.getByTestId("change-card-author")).toHaveText("Claude Code");
    await expect(card.getByTestId("change-card-when")).toBeVisible();
    await expect(card.getByTestId("change-card-summary")).toContainText("Replace");
    await expect(card.getByTestId("change-accept")).toBeVisible();
    await expect(card.getByTestId("change-reject")).toBeVisible();

    // Box 3: 1 waiting change in wide mode needs no top bar and no foot bar.
    await expect(window.getByTestId("proposals-bar")).toHaveCount(0);
    await expect(window.getByTestId("changes-foot-bar")).toHaveCount(0);

    // Box 1: card sits to the right of the text column without overlapping it.
    await settle(window);
    const [cardRect] = await rectsOf(card);
    const [editorRect] = await rectsOf(editor);
    expect(cardRect && editorRect && cardRect.left >= editorRect.right).toBe(true);

    // Clicking the card opens it and marks its words in the Note.
    await pointAndClick(window, card.getByTestId("change-card-summary"));
    await expect(card.locator("[data-open='true']")).toHaveCount(1);
    await expect(editor.locator(".proposal-current")).not.toHaveCount(0);

    // Capture full-window stills of own-AI card with empty follow-up input (EN & ZH, light & dark).
    await shotAllModes(window, "own-ai-empty");

    // Box 2: follow-up right on the card while another turn is running -> waiting -> working -> updated change.
    const REVISED = "Tides rise and fall twice daily at the pier.";
    await writeMode("revise-queued");
    await writeStep(0);
    await writeRevised(REVISED);

    await askInput.fill("Look over the rest of this note");
    await askInput.press("Enter");
    // Wait until turn 1 is active before queueing the card follow-up.
    await expect(window.getByTestId("note-ask-stop")).toBeVisible({ timeout: 20_000 });

    const followUpInput = card.getByTestId("change-card-followup-input");
    await followUpInput.fill("Keep it concise and lowercase");
    await pointAndClick(window, card.getByTestId("change-card-followup-send"));

    const status = card.getByTestId("change-card-followup-status");
    await expect(status).toHaveText("Waiting its turn…", { timeout: 15_000 });
    await expect(status).toHaveAttribute("data-followup-state", "waiting");
    await shotAllModes(window, "own-ai-waiting");

    // Let turn 1 finish and turn 2 start working.
    await writeStep(2);
    await expect(status).toHaveText("Claude Code is working on it…", { timeout: 20_000 });
    await expect(status).toHaveAttribute("data-followup-state", "working");
    await shotAllModes(window, "own-ai-working");

    // Let turn 2 propose the revised waiting change.
    await writeStep(3);
    await expect(status).toHaveCount(0, { timeout: 20_000 });
    await expect(editor.locator("ins.proposal-insert").first()).toContainText(
      "rise and fall twice daily",
      { timeout: 20_000 },
    );
    await expect(card).toHaveCount(1);
    await shotAllModes(window, "own-ai-updated");

    // Box 5: Accept leaves plain text, Cmd/Ctrl+Z brings change & card back, Reject restores original.
    await pointAndClick(window, card.getByTestId("change-accept"));
    await expect(card).toHaveCount(0);
    await expect(editor.locator("ins.proposal-insert, del.proposal-delete")).toHaveCount(0);
    await expect(editor.locator(":scope > p").first()).toHaveText(REVISED);

    await editor.focus();
    await window.keyboard.press("ControlOrMeta+z");
    await expect(card).toHaveCount(1, { timeout: 10_000 });

    await pointAndClick(window, card.getByTestId("change-reject"));
    await expect(card).toHaveCount(0);
    await expect(editor.locator("ins.proposal-insert, del.proposal-delete")).toHaveCount(0);
    await expect(editor.locator(":scope > p").first()).toHaveText(P1);
  } finally {
    await app.close();
  }
});

test("an applied AI change stays marked with Undo across typing elsewhere and across app restart (#3655)", async () => {
  test.setTimeout(120_000);
  await writeMode("change");
  const launchOpts = {
    home,
    ownAi: programAt(bin, "claude"),
    extraEnv: { INCARNAMIND_TEST_OWN_AI_MODE_FILE: join(bin, "mode") },
  };
  let mindId = "";
  const P1 = "Tides rise twice a day along the pier.";
  const P2 = "Harbour staff post the weekly schedule.";

  const first = await launchApp(dataDir, launchOpts);
  try {
    await setWindowSize(first.app, first.window, 1440, 900);
    await dismissChatSetup(first.window);
    const rest = Array.from({ length: 20 }, (_, at) => `Berth ${at + 1} is free on weekdays.`);
    const made = await setupClaudeNote(first.window, "Applied change note", [P1, P2, ...rest]);
    mindId = made.mindId;
    const { editor } = made;

    // Select "twice" and ask Claude Code to change it -> lands directly as an applied change.
    await slideSelect(first.window, editor.locator(":scope > p").first(), "twice");
    const askInput = first.window.getByTestId("note-ask-input");
    await askInput.fill("Make this louder");
    await askInput.press("Enter");

    await expect(editor.locator(":scope > p").first()).toHaveText(
      "Tides rise TWICE a day along the pier.",
      { timeout: 30_000 },
    );
    await expect(editor.locator(".applied-change-block")).toHaveCount(1);
    const appliedCard = first.window.getByTestId("applied-change-card");
    await expect(appliedCard).toBeVisible();
    await expect(appliedCard.getByTestId("applied-card-author")).toHaveText("Claude Code");
    await expect(appliedCard.getByTestId("applied-card-badge")).toHaveText("Applied");
    await expect(appliedCard.getByTestId("applied-card-undo")).toBeVisible();

    await settle(first.window);
    await shot(first.window, "change-card-applied-en-light-1440");
    await setLanguage(first.window, "zh-CN");
    await setAppearance(first.window, "dark");
    await settle(first.window);
    await shot(first.window, "change-card-applied-zh-dark-1440");
    await setAppearance(first.window, "light");
    await setLanguage(first.window, "en");

    // Typing elsewhere in the Note keeps the applied block marked with Undo.
    await pointAndClick(first.window, editor.locator(":scope > p").nth(1));
    await first.window.keyboard.press("End");
    await first.window.keyboard.type(" Updated.");
    await expect(editor.locator(":scope > p").nth(1)).toHaveText(`${P2} Updated.`);
    await expect(editor.locator(".applied-change-block")).toHaveCount(1);
    await expect(appliedCard).toBeVisible();
  } finally {
    await first.app.close();
  }

  // Reopen the app: the applied change STILL stays marked with Undo until undone or kept.
  const second = await launchApp(dataDir, launchOpts);
  try {
    await setWindowSize(second.app, second.window, 1440, 900);
    const editor = second.window.getByTestId("mind-editor");
    await expect(editor.locator(":scope > p").first()).toHaveText(
      "Tides rise TWICE a day along the pier.",
      { timeout: 20_000 },
    );
    await expect(editor.locator(".applied-change-block")).toHaveCount(1);
    const appliedCard = second.window.getByTestId("applied-change-card");
    await expect(appliedCard).toBeVisible();

    // In a narrow window the card is docked above the input: a press on it shows its change.
    await setWindowSize(second.app, second.window, 900, 660);
    const changed = editor.locator(".applied-change-block");
    await editor.locator(":scope > p").last().scrollIntoViewIfNeeded();
    await expect(changed).not.toBeInViewport();
    await pointAndClick(second.window, appliedCard.getByTestId("applied-card-summary"));
    await expect(changed).toBeInViewport();
    await setWindowSize(second.app, second.window, 1440, 900);

    // Words typed into the changed paragraph take the card's Undo: one quiet line says where the
    // note from before it is (#4200).
    await pointAndClick(second.window, editor.locator(":scope > p").first());
    await second.window.keyboard.press("End");
    await second.window.keyboard.type(" Mind the gap.");
    await expect(appliedCard.getByTestId("applied-card-undo")).toHaveCount(0);
    const noUndo = appliedCard.getByTestId("applied-card-no-undo");
    await expect(noUndo).toHaveText(
      "Can’t undo this here. The version list has the note from before it.",
    );
    await settle(second.window);
    await shot(second.window, "change-card-no-undo-en-light-1440");
    await setLanguage(second.window, "zh-CN");
    await expect(noUndo).toHaveText("无法在这里撤销。版本列表里有这次修改前的笔记。");
    await settle(second.window);
    await shot(second.window, "change-card-no-undo-zh-light-1440");
    await setLanguage(second.window, "en");
    await pointAndClick(second.window, appliedCard.getByTestId("applied-card-version-list"));
    await expect(second.window.getByTestId("version-list-popover")).toBeVisible();
    await second.window.keyboard.press("Escape");
    await expect(second.window.getByTestId("version-list-popover")).toHaveCount(0);
    await pointAndClick(second.window, editor.locator(":scope > p").first());
    await second.window.keyboard.press("ControlOrMeta+z");
    await expect(editor.locator(":scope > p").first()).toHaveText(
      "Tides rise TWICE a day along the pier.",
    );

    // Clicking Undo reverses ONLY the AI edit in paragraph 1 and preserves " Updated." in paragraph 2!
    await pointAndClick(second.window, appliedCard.getByTestId("applied-card-undo"));
    await expect(editor.locator(":scope > p").first()).toHaveText(P1, { timeout: 15_000 });
    await expect(editor.locator(":scope > p").nth(1)).toHaveText(`${P2} Updated.`);
    await expect(appliedCard).toHaveCount(0);
    await expect(editor.locator(".applied-change-block")).toHaveCount(0);
    expect(mindId).not.toBe("");
  } finally {
    await second.app.close();
  }
});

// protects=in a narrow window an applied change's card stands above a call's control and the line
// that offers to connect an AI, with the AI disconnected since; fails_when=the card lies over
// either; no_claim=its place with the input there, which the test above presses on.
test("in a narrow window an applied change's card leaves a call's control in reach once the AI is disconnected (#5175)", async () => {
  test.setTimeout(150_000);
  await writeMode("change");
  const launchOpts = {
    home,
    ownAi: programAt(bin, "claude"),
    extraEnv: { INCARNAMIND_TEST_OWN_AI_MODE_FILE: join(bin, "mode") },
  };
  const first = await launchApp(dataDir, launchOpts);
  try {
    const { app, window } = first;
    await setWindowSize(app, window, 1440, 900);
    await dismissChatSetup(window);
    await setupClaudeNote(window, "Before the call", ["Nothing here yet."]);
    await recordMeeting(window);
    await firstTranscriptLine(window);
    await stopMeeting(window);
    await transcriptSaved(window);
    const editor = window.getByTestId("mind-editor");
    await pointAndClick(window, editor.locator(":scope > p").first());
    await window.keyboard.type("Tides rise twice a day along the pier.");
    await slideSelect(window, editor.locator(":scope > p").first(), "twice");
    const input = window.getByTestId("note-ask-input");
    await input.fill("Make this louder");
    await input.press("Enter");
    await expect(window.getByTestId("applied-change-card")).toBeVisible({ timeout: 30_000 });
  } finally {
    await first.app.close();
  }

  const { app, window } = await launchApp(dataDir, launchOpts);
  try {
    const card = window.getByTestId("applied-change-card");
    await setWindowSize(app, window, 900, 660);
    await expect(card).toBeVisible();
    await window.evaluate(async () => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const { pairings } = await core.getAgents();
      for (const pairing of pairings) await core.disconnectAgent(pairing.id);
    });
    const connect = window.getByTestId("note-ask-connect");
    await expect(connect).toBeVisible();
    await expect(card).toBeVisible();
    for (const part of [window.getByTestId("meeting-foot"), connect])
      await expect
        .poll(async () => {
          const [[over], [under]] = await Promise.all([rectsOf(card), rectsOf(part)]);
          return over && under ? boxesOverlap(over, under) : "not drawn";
        })
        .toBe(false);
    await shot(window, "applied-card-over-a-call-900");
  } finally {
    await app.close();
  }
});

const TIDES_MD = [
  "# Tide tables, 2026",
  "",
  "Spring tides reach their peak at full moon and new moon.",
  "Neap tides arrive seven days later at first and third quarter.",
  "The estuary narrows past the outer breakwater and amplifies the swell.",
  "At low water the inner channel drops below three metres.",
  "Harbour staff inspect the north quay wall after every storm surge.",
].join("\n");

async function connectMcp(window: Page): Promise<AgentLaunch> {
  return window.evaluate(async (allShared) => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    await bridge.setAgentsEnabled(true);
    const connected = await bridge.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [allShared],
      propose: true,
    });
    return connected.launch;
  }, ALL_SHARED_ID);
}

async function proposeRewrite(
  launch: AgentLaunch,
  mindId: string,
  changes: ReadonlyArray<{ paragraph: string; text: string }>,
): Promise<void> {
  const agent = new Client({ name: "change-cards-test", version: "1.0.0" });
  await agent.connect(new StdioClientTransport({ ...launch, stderr: "pipe" }));
  try {
    const read = (await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } }))
      .structuredContent as { version: string };
    const proposed = (
      await agent.callTool({
        name: "propose_changes",
        arguments: { mindId, version: read.version, changes: [...changes] },
      })
    ).structuredContent as { status: string };
    expect(proposed.status).toBe("waiting");
  } finally {
    await agent.close();
  }
}

// protects=an applied change that stands beside three waiting ones is taken back from the bar, and the three still wait; fails_when=Undo on the bar does nothing, or it takes a waiting change with it
test("an applied change beside three that wait is taken back from their bar, and the three still wait", async () => {
  test.setTimeout(120_000);
  await writeMode("change");
  const { app, window } = await launchApp(dataDir, {
    home,
    ownAi: programAt(bin, "claude"),
    extraEnv: { INCARNAMIND_TEST_OWN_AI_MODE_FILE: join(bin, "mode") },
  });
  try {
    await setWindowSize(app, window, 1024, 720);
    await dismissChatSetup(window);
    const first = "Tides rise twice a day along the pier.";
    const rest = ["north", "south", "east"].map((quay) => `The ${quay} quay opens at six.`);
    const { editor, launch, mindId } = await setupClaudeNote(window, "Quay notes", [
      first,
      ...rest,
    ]);
    const paragraphs = editor.locator(":scope > p");
    // New wording for most of the Note, so it waits for the User instead of going in at once.
    await proposeRewrite(launch, mindId, [
      { paragraph: "¶2", text: "Ships may berth on the northern side from seven each morning." },
      { paragraph: "¶3", text: "Southern moorings stay shut until the harbour master arrives." },
      { paragraph: "¶4", text: "Eastern steps are for passengers and never take freight." },
    ]);
    await expect(editor.locator("ins.proposal-insert")).toHaveCount(3);
    await slideSelect(window, paragraphs.first(), "twice");
    await window.getByTestId("note-ask-input").fill("Make this louder");
    await window.getByTestId("note-ask-input").press("Enter");
    await expect(paragraphs.first()).toHaveText("Tides rise TWICE a day along the pier.", {
      timeout: 30_000,
    });
    const undo = window.getByTestId("foot-applied-undo");
    await expect(undo).toBeVisible();
    for (const language of ["zh-CN", "en"] as const) {
      await setLanguage(window, language);
      await expect(undo).toHaveText(translate(language, "edit.applied.undo"));
      await settle(window);
      await shot(window, `change-bar-applied-undo-${language}-1024`);
    }
    await pointAndClick(window, undo);
    await expect(paragraphs.first()).toHaveText(first);
    await expect(undo).toHaveCount(0);
    await expect(editor.locator("ins.proposal-insert")).toHaveCount(3);
    await expect(window.getByTestId("proposals-reject-all")).toBeVisible();
  } finally {
    await app.close();
  }
});

test("Change Cards coexist with Check marks and result card in one margin (no overlap) and fold cleanly at 900px, EN & ZH, light & dark (#3655)", async () => {
  test.setTimeout(240_000);
  await writeFile(join(sources, "Tides.md"), TIDES_MD);
  const scenarioDir = await createDataFolder();
  await writeOwnAiCheckConfig(scenarioDir, {
    truth: [
      {
        match: "Spring tides reach their peak",
        verdict: "supported",
        sourceQuote: "Spring tides reach their peak at full moon and new moon.",
      },
      {
        match: "Neap tides arrive seven days later",
        verdict: "supported",
        sourceQuote: "Neap tides arrive seven days later at first and third quarter.",
      },
      {
        match: "The estuary narrows past the outer breakwater",
        verdict: "supported",
        sourceQuote: "The estuary narrows past the outer breakwater and amplifies the swell.",
      },
      {
        match: "At low water the inner channel drops",
        verdict: "supported",
        sourceQuote: "At low water the inner channel drops below three metres.",
      },
    ],
  });
  const { app, window } = await launchWithOwnAi(dataDir, {
    home,
    extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
  });
  try {
    await acceptPlainTextKeys(window);
    await dismissChatSetup(window);
    await assertNoBuiltInChatModel(window);
    await setWindowSize(app, window, 1440, 900);
    await addDocuments(window, [join(sources, "Tides.md")]);
    const launch = await connectMcp(window);

    await newMind(window);
    // Collapse the sidebar so the Note column has room for side Change Cards alongside Check marks.
    await pointAndClick(window, window.getByTestId("sidebar-toggle"));
    const editor = window.getByTestId("mind-editor");
    const sentences = [
      "Spring tides reach their peak at full moon and new moon.",
      "Neap tides arrive seven days later at first and third quarter.",
      "The estuary narrows past the outer breakwater and amplifies the swell.",
      "At low water the inner channel drops below three metres.",
      "Appendix",
    ];
    const mindId = (await frontMind(window).getAttribute("data-mind-id")) ?? "";
    await pointAndClick(window, editor);
    for (let i = 0; i < sentences.length; i++) {
      if (i > 0) await window.keyboard.press("Enter");
      await window.keyboard.type(sentences[i] ?? "");
    }
    const paragraphs = editor.locator(":scope > p");
    await expect(paragraphs).toHaveCount(5);

    // Run sealed Check on the own-AI stand-in so 4 check marks stand in `.margin-checks`.
    await checkNote(window);
    const marks = window.getByTestId("margin-checks").getByTestId("claim-mark");
    await expect(marks).toHaveCount(4, { timeout: 60_000 });
    await expect(window.locator('[data-testid="claim-mark"][data-check="checking"]')).toHaveCount(
      0,
      { timeout: 60_000 },
    );

    // Propose a 4-paragraph rewrite (>50% of the Note) via MCP so 4 Change Cards stand in the SAME margin.
    await proposeRewrite(launch, mindId, [
      { paragraph: "¶1", text: "Highest tides occur during full moon and new moon phases." },
      { paragraph: "¶2", text: "Moderate neap tides follow a week later at quarter moons." },
      { paragraph: "¶3", text: "Incoming swells grow larger as the outer estuary narrows." },
      { paragraph: "¶4", text: "Channel depth falls under three metres at low tide." },
    ]);

    const cards = window.getByTestId("change-card");
    await expect(cards).toHaveCount(4, { timeout: 60_000 });
    await expect(window.getByTestId("changes-foot-bar")).toBeVisible();
    await expect(window.getByTestId("proposals-bar")).toHaveCount(0);
    await settle(window);

    // Box 6: zero overlap between ANY check mark and ANY change card, and zero overlap between cards.
    const markRects = await rectsOf(marks);
    const cardRects = await rectsOf(cards);
    expect(markRects.length).toBe(4);
    expect(cardRects.length).toBe(4);
    for (const m of markRects) {
      for (const c of cardRects) {
        expect(boxesOverlap(m, c), "no check mark overlaps a change card").toBe(false);
      }
    }
    for (let i = 0; i < cardRects.length; i++) {
      for (let j = i + 1; j < cardRects.length; j++) {
        const a = cardRects[i];
        const b = cardRects[j];
        if (a && b) expect(boxesOverlap(a, b), "no two change cards overlap").toBe(false);
      }
    }

    // Stacked margin cards extend `.mind-editor-frame` so the scroller reaches the last card clear
    // of the floating foot bar even when the Note itself is shorter than the card stack.
    const lastCardBottom = Math.max(...cardRects.map((rect) => rect.bottom));
    const [frameRect] = await rectsOf(window.locator(".mind-editor-frame").first());
    expect(frameRect, "editor frame covers stacked margin cards").toBeTruthy();
    if (frameRect) expect(frameRect.bottom).toBeGreaterThanOrEqual(lastCardBottom - 1);
    const reachLastCard = await window.evaluate(() => {
      const scroller = document.querySelector<HTMLElement>(".mind-scroller");
      if (!scroller) return null;
      const before = scroller.scrollTop;
      scroller.scrollTop = scroller.scrollHeight;
      const cardEls = [...document.querySelectorAll<HTMLElement>('[data-testid="change-card"]')];
      const maxCardBottom = Math.max(...cardEls.map((el) => el.getBoundingClientRect().bottom), 0);
      const foot = document.querySelector<HTMLElement>('[data-testid="changes-foot-bar"]');
      const footTop = foot
        ? foot.getBoundingClientRect().top
        : document.documentElement.clientHeight;
      scroller.scrollTop = before;
      return { maxCardBottom, footTop };
    });
    expect(reachLastCard).toBeTruthy();
    if (reachLastCard) {
      expect(
        reachLastCard.maxCardBottom,
        "last margin card scrolls clear above the floating foot bar",
      ).toBeLessThanOrEqual(reachLastCard.footTop + 1);
    }

    // Focus change 1: only the focused card's Accept and the foot bar's Accept all are filled;
    // every other card's Accept and Reject stay quiet transparent buttons. A >50% own-AI rewrite
    // explains why it waited on `change-bar-held`.
    await pointAndClick(window, editor.locator("ins.proposal-insert").first());
    await settle(window);
    await expect(window.getByTestId("change-bar-held").first()).toHaveText(
      translate("en", "proposal.held.mostText"),
    );
    const buttonFills = await window.evaluate(() => {
      const bg = (el: Element | null) => (el ? getComputedStyle(el).backgroundColor : "");
      const cardsList = [...document.querySelectorAll('[data-testid="change-card"]')];
      const acceptAll = document.querySelector('[data-testid="proposals-accept-all"]');
      return {
        acceptAll: bg(acceptAll),
        cards: cardsList.map((el) => ({
          open: el.querySelector("[data-open='true']") !== null,
          accept: bg(el.querySelector('[data-testid="change-accept"]')),
          reject: bg(el.querySelector('[data-testid="change-reject"]')),
        })),
      };
    });
    expect(buttonFills.acceptAll).not.toBe("rgba(0, 0, 0, 0)");
    expect(buttonFills.cards.filter((c) => c.open)).toHaveLength(1);
    for (const c of buttonFills.cards) {
      expect(c.reject).toBe("rgba(0, 0, 0, 0)");
      if (c.open) expect(c.accept).not.toBe("rgba(0, 0, 0, 0)");
      else expect(c.accept).toBe("rgba(0, 0, 0, 0)");
    }

    // Opening a check mark's result card works cleanly in the same margin.
    await pointAndClick(window, marks.first());
    const checkCard = window.getByTestId("claim-card");
    await expect(checkCard).toBeVisible({ timeout: 10_000 });

    // Full-window stills at 1440px: EN light & dark, ZH light & dark.
    await shotAllModes(window, "change-cards-with-checks", "1440");

    // Close the check card, then verify narrow 900px window folds margin cards cleanly.
    await window.keyboard.press("Escape");
    await setWindowSize(app, window, 900, 820);
    await settle(window);

    await expect(window.getByTestId("change-cards-layer")).toHaveCount(0);
    const footBar = window.getByTestId("changes-foot-bar");
    await expect(footBar).toBeVisible();
    // Narrow review bar uses compact stepper ("1/4"), omits "from …", adds per-change Reject/Accept,
    // and quietly marks the stepper's active change in the Note as it moves (#4226).
    await expect(footBar.getByTestId("changes-foot-position")).toHaveText("1/4");
    await expect(footBar.getByTestId("changes-foot-from")).toHaveCount(0);
    await expect(footBar.getByTestId("changes-foot-reject")).toBeVisible();
    await expect(footBar.getByTestId("changes-foot-accept")).toBeVisible();
    await expect(paragraphs.nth(0).locator(".proposal-current")).not.toHaveCount(0);
    await expect(paragraphs.nth(1).locator(".proposal-current")).toHaveCount(0);
    await pointAndClick(window, footBar.getByTestId("changes-foot-next"));
    await expect(footBar.getByTestId("changes-foot-position")).toHaveText("2/4");
    await expect(paragraphs.nth(0).locator(".proposal-current")).toHaveCount(0);
    await expect(paragraphs.nth(1).locator(".proposal-current")).not.toHaveCount(0);
    await pointAndClick(window, footBar.getByTestId("changes-foot-prev"));
    await expect(footBar.getByTestId("changes-foot-position")).toHaveText("1/4");
    await expect(paragraphs.nth(0).locator(".proposal-current")).not.toHaveCount(0);
    const [footBarBox] = await rectsOf(footBar);
    expect(footBarBox && footBarBox.left >= 0 && footBarBox.right <= 900).toBe(true);
    await pointAndClick(window, editor.locator("ins.proposal-insert").first());
    const narrowCard = window.locator(".change-card-narrow");
    await expect(narrowCard).toBeVisible();
    await settle(window);

    // Narrow card fits inside viewport, avoids the foot bar, and covers no changed text when room exists.
    const [narrowRect] = await rectsOf(narrowCard);
    const [footRect] = await rectsOf(window.getByTestId("changes-foot-bar"));
    const changedRects = await rectsOf(
      editor.locator("[data-proposal-id], .change-was, .change-section"),
    );
    expect(narrowRect).toBeTruthy();
    expect(changedRects.length).toBeGreaterThan(0);
    if (narrowRect) {
      expect(narrowRect.left).toBeGreaterThanOrEqual(0);
      expect(narrowRect.right).toBeLessThanOrEqual(900);
      if (footRect) expect(boxesOverlap(narrowRect, footRect)).toBe(false);
      for (const changed of changedRects) {
        expect(boxesOverlap(narrowRect, changed), "narrow card covers no changed text").toBe(false);
      }
    }

    // Full-window stills at 900px: EN light & dark, ZH light & dark.
    await shotAllModes(window, "change-cards-narrow", "900");
  } finally {
    await app.close();
    await removeDataFolder(scenarioDir);
  }
});

test("narrow review bar stepper owns Accept/Reject after typing & hover, restores undone change, works by keyboard, and stays put when refused (#4226)", async () => {
  test.setTimeout(180_000);
  const { app, window } = await launchApp(dataDir, { home });
  try {
    await acceptPlainTextKeys(window);
    await dismissChatSetup(window);
    await assertNoBuiltInChatModel(window);
    const launch = await connectMcp(window);
    // 900px with sidebar open -> narrow mode (side cards fold into the narrow foot review bar).
    await setWindowSize(app, window, 900, 860);
    const sentences = [
      "Spring tides reach their peak at full moon and new moon.",
      "Neap tides arrive seven days later at first and third quarter.",
      "The estuary narrows past the outer breakwater and amplifies the swell.",
      "At low water the inner channel drops below three metres.",
      "Harbour staff inspect the north quay wall after every storm surge.",
      "Unchanged trailing note for moving the caret outside waiting changes.",
    ];
    const mindId = await writeNote(
      window,
      "Narrow review bar stepper test",
      sentences.map((text) => ({ text })),
    );
    await openFromAllByKey(window, `mind:${mindId}`);
    const editor = window.getByTestId("mind-editor");
    const paragraphs = editor.locator(":scope > p");
    await expect(paragraphs).toHaveCount(6);

    await proposeRewrite(launch, mindId, [
      { paragraph: "¶1", text: "Highest tides occur during full moon and new moon phases." },
      { paragraph: "¶2", text: "Moderate neap tides follow a week later at quarter moons." },
      { paragraph: "¶3", text: "Incoming swells grow larger as the outer estuary narrows." },
      { paragraph: "¶4", text: "Channel depth falls under three metres at low tide." },
      { paragraph: "¶5", text: "Crews check the north quay wall following storm surges." },
    ]);

    const footBar = window.getByTestId("changes-foot-bar");
    await expect(footBar).toBeVisible({ timeout: 60_000 });
    await expect(window.getByTestId("change-cards-layer")).toHaveCount(0);
    const position = footBar.getByTestId("changes-foot-position");
    await expect(position).toHaveText("1/5");

    // Step to 2/5, type in paragraph 2 (moving caret outside marks), cross paragraphs 3-5 with the
    // pointer to press Accept: paragraph 2 must be accepted with typed text kept, paragraph 5 still waits.
    await pointAndClick(window, footBar.getByTestId("changes-foot-next"));
    await expect(position).toHaveText("2/5");
    await expect(paragraphs.nth(1).locator(".proposal-current")).not.toHaveCount(0);

    // While the bar is up, the narrow card is only ever the bar's change: hovering another one
    // leaves the card, the bar's number and the marked sentence on the same change (#4200).
    const narrowCard = window.locator(".change-card-narrow");
    await pointAndClick(window, paragraphs.nth(1).locator("ins.proposal-insert").first());
    await expect(narrowCard).toContainText("Neap tides arrive");
    await paragraphs.nth(3).locator("ins.proposal-insert").first().hover();
    await settle(window);
    await expect(position).toHaveText("2/5");
    await expect(narrowCard).toHaveCount(1);
    await expect(narrowCard).toContainText("Neap tides arrive");
    await expect(narrowCard).not.toContainText("At low water");
    await expect(paragraphs.nth(1).locator(".proposal-current")).not.toHaveCount(0);
    await expect(paragraphs.nth(3).locator(".proposal-current")).toHaveCount(0);

    await pointAndClick(window, paragraphs.nth(1));
    await window.keyboard.press("End");
    await window.keyboard.type(" TYPED");
    await expect(position).toHaveText("2/5");
    await expect(paragraphs.nth(1).locator(".proposal-current")).not.toHaveCount(0);

    await paragraphs.nth(2).hover();
    await paragraphs.nth(3).hover();
    await paragraphs.nth(4).hover();
    await expect(position).toHaveText("2/5");
    await pointAndClick(window, footBar.getByTestId("changes-foot-accept"));

    await expect(paragraphs.nth(1).locator("ins.proposal-insert")).toHaveCount(0);
    await expect(paragraphs.nth(1)).toContainText("TYPED");
    await expect(paragraphs.nth(4).locator("ins.proposal-insert")).not.toHaveCount(0);
    await expect(position).toHaveText("2/4");

    // Undo with caret elsewhere (after moving to paragraph 5 and then an ordinary paragraph):
    // stepper must return to the undone change (2/5), not stay on or jump to the last change.
    await pointAndClick(window, paragraphs.nth(4).locator("ins.proposal-insert").first());
    await expect(position).toHaveText("4/4");
    await pointAndClick(window, paragraphs.nth(5));
    await window.keyboard.press("ControlOrMeta+z");
    await expect(paragraphs.nth(1).locator("ins.proposal-insert")).not.toHaveCount(0);
    await expect(position).toHaveText("2/5");
    await expect(paragraphs.nth(1).locator(".proposal-current")).not.toHaveCount(0);

    // Same proof for Reject: type in paragraph 2, cross paragraphs 3-5 with pointer, press Reject,
    // verify paragraph 2 is rejected and paragraph 5 still waits, then Undo returns stepper to 2/5.
    await pointAndClick(window, paragraphs.nth(1));
    await window.keyboard.press("End");
    await window.keyboard.type(" KEPT");
    await paragraphs.nth(2).hover();
    await paragraphs.nth(3).hover();
    await paragraphs.nth(4).hover();
    await expect(position).toHaveText("2/5");
    await pointAndClick(window, footBar.getByTestId("changes-foot-reject"));

    await expect(paragraphs.nth(1).locator("ins.proposal-insert")).toHaveCount(0);
    await expect(paragraphs.nth(1)).toContainText("Neap tides");
    await expect(paragraphs.nth(1)).toContainText("KEPT");
    await expect(paragraphs.nth(4).locator("ins.proposal-insert")).not.toHaveCount(0);
    await expect(position).toHaveText("2/4");

    await pointAndClick(window, paragraphs.nth(5));
    await window.keyboard.press("ControlOrMeta+z");
    await expect(paragraphs.nth(1).locator("ins.proposal-insert")).not.toHaveCount(0);
    await expect(position).toHaveText("2/5");

    // Keyboard stepping, Accept, and Reject on the narrow bar.
    await footBar.getByTestId("changes-foot-next").focus();
    await window.keyboard.press("Enter");
    await expect(position).toHaveText("3/5");
    await footBar.getByTestId("changes-foot-accept").focus();
    await window.keyboard.press("Enter");
    await expect(paragraphs.nth(2).locator("ins.proposal-insert")).toHaveCount(0);
    await expect(position).toHaveText("3/4");
    await footBar.getByTestId("changes-foot-reject").focus();
    await window.keyboard.press("Space");
    await expect(paragraphs.nth(3).locator("ins.proposal-insert")).toHaveCount(0);
    await expect(position).toHaveText("3/3");

    // Refused accept (out-of-date change): editing inside the deleted original text makes change 1
    // out of date; pressing Accept must leave the stepper on 1/3 instead of advancing.
    await pointAndClick(window, footBar.getByTestId("changes-foot-next"));
    await expect(position).toHaveText("1/3");
    await pointAndClick(window, editor.getByTestId("change-was").first());
    const firstDel = paragraphs.nth(0).locator("del.proposal-delete").first();
    await expect(firstDel).toBeVisible();
    // The same from ⌘K, for the change the cursor is in.
    await pointAndClick(window, paragraphs.nth(0).locator("ins.proposal-insert").first());
    await runCommandNamed(window, "change.original", "change.hideOriginal");
    await expect(firstDel).toBeHidden();
    await runCommandNamed(window, "change.original", "change.showOriginal");
    await expect(firstDel).toBeVisible();
    await slideSelect(window, firstDel, "Spring");
    await window.keyboard.type("Autumn");
    await expect(position).toHaveText("1/3");
    await pointAndClick(window, footBar.getByTestId("changes-foot-accept"));
    await expect(position).toHaveText("1/3");
    await expect(paragraphs.nth(0).locator("ins.proposal-insert")).not.toHaveCount(0);
  } finally {
    await app.close();
  }
});

const LONG_AGENT = "Claude Code on the harbour office's shared workstation";
const FOOTS = { box: "the Ask box", pill: "the Ask pill", neither: "neither" } as const;

for (const [foot, said] of Object.entries(FOOTS) as [keyof typeof FOOTS, string][]) {
  test(`the bar of waiting changes stands on the foot's text column, inside the page and clear of the cards, with ${said}, at 1440, 1100 and 900 (#4200)`, async () => {
    test.setTimeout(180_000);
    const { app, window } =
      foot === "box"
        ? await launchWithOwnAi(dataDir, { home })
        : await launchApp(dataDir, { home });
    try {
      await acceptPlainTextKeys(window);
      await dismissChatSetup(window);
      await setWindowSize(app, window, 1440, 900);
      const launch = await window.evaluate(
        async ({ allShared, client, name }) => {
          const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
          await bridge.setAgentsEnabled(true);
          const connected = await bridge.connectAgent({
            name,
            client,
            folderIds: [allShared],
            propose: true,
          });
          return connected.launch;
        },
        {
          allShared: ALL_SHARED_ID,
          client: foot === "pill" ? ("claude-desktop" as const) : ("claude-code" as const),
          name: LONG_AGENT,
        },
      );
      const mindId = await writeNote(
        window,
        "Tide notes",
        [
          "Spring tides reach their peak at full moon and new moon.",
          "Neap tides arrive seven days later at first and third quarter.",
          "The estuary narrows past the outer breakwater and amplifies the swell.",
          "At low water the inner channel drops below three metres.",
        ].map((text) => ({ text })),
      );
      await openFromAllByKey(window, `mind:${mindId}`);
      await expect(window.getByTestId("mind-editor").locator(":scope > p")).toHaveCount(4);
      await proposeRewrite(launch, mindId, [
        { paragraph: "¶1", text: "Highest tides occur during full moon and new moon phases." },
        { paragraph: "¶2", text: "Moderate neap tides follow a week later at quarter moons." },
        { paragraph: "¶3", text: "Incoming swells grow larger as the outer estuary narrows." },
        { paragraph: "¶4", text: "Channel depth falls under three metres at low tide." },
      ]);
      await expect(window.getByTestId("change-card")).toHaveCount(4, { timeout: 60_000 });
      if (foot === "neither") {
        await window.evaluate(async () => {
          const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
          await bridge.setAgentsEnabled(false);
        });
      }
      await expect(window.getByTestId("note-ask-input")).toHaveCount(foot === "box" ? 1 : 0);
      await expect(window.getByTestId("own-ai-pill")).toHaveCount(foot === "pill" ? 1 : 0);

      for (const width of [1440, 1100, 900]) {
        await setWindowSize(app, window, width, 820);
        const bar = window.getByTestId("changes-foot-bar");
        await expect(bar).toBeVisible();
        // The text column glides beside the cards; the stills wait for it to stand still.
        await expect
          .poll(() =>
            window.evaluate(() =>
              [...document.querySelectorAll(".mind-measure")].some(
                (each) => getComputedStyle(each).transform !== "none",
              ),
            ),
          )
          .toBe(false);
        await settle(window);
        const placed = await window.evaluate(() => {
          const box = (el: Element | null | undefined) => {
            const r = el?.getBoundingClientRect();
            return r ? { left: r.left, top: r.top, right: r.right, bottom: r.bottom } : null;
          };
          const page = [...document.querySelectorAll(".mind-tab-page")].find(
            (each) => each.getClientRects().length > 0,
          );
          return {
            bar: box(document.querySelector('[data-testid="changes-foot-bar"]')),
            page: box(page),
            column: box(page?.querySelector(".note-ask-foot > .mind-measure")),
            footAsk: box(page?.querySelector(".note-ask-foot > .note-foot-ask")),
            cards: [
              ...document.querySelectorAll('[data-testid="change-card"], .change-card-narrow'),
            ]
              .map((el) => box(el))
              .filter((each) => each !== null && each.right > each.left),
          };
        });
        await shot(window, `change-foot-bar-${foot}-en-light-${width}`);
        const { bar: barBox, page, column } = placed;
        if (!barBox || !page || !column) throw new Error(`Nothing measured at ${width}.`);
        expect(barBox.left, `inside the page at ${width}`).toBeGreaterThanOrEqual(page.left);
        expect(barBox.right, `inside the page at ${width}`).toBeLessThanOrEqual(page.right);
        expect(barBox.bottom, `inside the page at ${width}`).toBeLessThanOrEqual(page.bottom);
        expect(
          barBox.right - barBox.left,
          `no wider than the column at ${width}`,
        ).toBeLessThanOrEqual(column.right - column.left + 1);
        expect(
          Math.abs((barBox.left + barBox.right) / 2 - (column.left + column.right) / 2),
          `centred on the column at ${width}`,
        ).toBeLessThanOrEqual(1);
        if (placed.footAsk) {
          expect(
            boxesOverlap(barBox, placed.footAsk),
            `clear of the pill or line at ${width}`,
          ).toBe(false);
        }
        for (const card of placed.cards) {
          if (card)
            expect(boxesOverlap(barBox, card), `clear of the cards at ${width}`).toBe(false);
        }
        await setLanguage(window, "zh-CN");
        await settle(window);
        await shot(window, `change-foot-bar-${foot}-zh-light-${width}`);
        await setLanguage(window, "en");
      }
    } finally {
      await app.close();
    }
  });
}
