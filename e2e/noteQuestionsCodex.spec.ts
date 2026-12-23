import { readdir, readFile, realpath, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { openDatabase } from "../src/core/storage";
import { processRunning } from "../tests/helpers/processRunning";
import { openFromAllByKey } from "./all";
import {
  acceptPlainTextKeys,
  conversationsOf,
  createDataFolder,
  dismissChatSetup,
  expectReadyDocuments,
  fromConversationMenu,
  frontMind,
  launchApp,
  openPrivacySettings,
  ownStepWords,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  writeNote,
} from "./app";
import { cardWidth, detailsPressedTwice, foldedRoomTo, pushNoteTop } from "./ownAskDetails";
import { installProgram, programAt } from "./program";

/*
 * What the User's own Codex asks in a Note's conversation, and does with its own tools (#3653):
 * the consent in Codex's own words at the first request, a card for each approval with Codex's
 * own answers, the step each becomes, the waiting dot, Stop with a card open, and a setting that
 * never asks said once. With the stand-in for Codex's app-server (no model, no key).
 */

let dataDir: string;
let home: string;
let bin: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  home = await realpath(await createDataFolder());
  bin = await realpath(await createDataFolder());
  await installProgram(programAt(bin, "codex"), join(__dirname, "fixtures", "fakeCodex.mjs"));
});
test.afterEach(async () => {
  for (const folder of [dataDir, home, bin]) await removeDataFolder(folder);
});

const nextRun = (mode: string) => writeFile(join(bin, "mode"), mode);
const group = (window: Page) => window.locator('[data-testid="tab-group"][data-focused]');

/** "Harbour notes" in "Kestrel Bay", with Codex connected to the folder and the Note open. */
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
      name: "ChatGPT app and Codex",
      client: "codex",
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
  await openFromAllByKey(window, `mind:${mindId}`);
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

/** The answers on a card, as their buttons read once OwnAsk's two-frame paint gate clears (#3942). */
async function answersOf(card: Locator): Promise<string[]> {
  await expect(card.locator(".own-ask-actions")).not.toHaveAttribute("data-unseen");
  return card.getByTestId("own-ask-answers").getByRole("button").allInnerTexts();
}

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
  const steps = await ownStepWords(turn);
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

/** The answers Codex has heard since answers.jsonl was emptied, each as its decision's name. */
const heardAnswers = async () =>
  (await readFile(join(bin, "answers.jsonl"), "utf8"))
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const decision: unknown = JSON.parse(line).result?.decision;
      return typeof decision === "object" && decision !== null
        ? Object.keys(decision).join()
        : decision;
    });

/** How a card lays out its answers: on one row, split, or one under another. */
const layoutOf = (card: Locator) =>
  card
    .getByTestId("own-ask-answers")
    .evaluate((row) =>
      row.hasAttribute("data-stacked")
        ? "stacked"
        : row.hasAttribute("data-split")
          ? "split"
          : "row",
    );

/** Moves the focus by Tab, then back by Shift+Tab, until it is on one of the card's answers. */
async function tabToAnswer(window: Page, card: Locator): Promise<string | null> {
  const focused = () =>
    card.evaluate((node) => {
      const at = document.activeElement;
      return at?.matches(".approval-button") && node.contains(at)
        ? at.getAttribute("data-testid")
        : null;
    });
  for (const key of [...Array(4).fill("Tab"), ...Array(10).fill("Shift+Tab")]) {
    const now = await focused();
    if (now) return now;
    await window.keyboard.press(key);
  }
  return focused();
}

/** The folder of the Note's one conversation. */
async function conversationFolder(): Promise<string> {
  const conversations = conversationsOf(dataDir, home);
  const [key] = (await readdir(conversations)).filter((name) => !name.startsWith("."));
  return join(conversations, key ?? "");
}

test("on the User's own Codex, a command it offers both lasting answers for, its answer for this request and a rule for every session: what each covers; the rule's Details stay where they were pressed, so a second press there 700 ms later only closes them, never answering; opened, they are never read between two answers but above or under them all, on one row, split or one under another, and start with that answer's own words, in English and Chinese; the answer pressed is the one Codex hears", async () => {
  test.setTimeout(150_000);
  const { app, window } = await launchApp(dataDir, {
    home,
    ownCodex: programAt(bin, "codex"),
    extraEnv: { INCARNAMIND_TEST_OWN_AI_MODE_FILE: join(bin, "mode") },
  });
  try {
    await setWindowSize(app, window, 1440, 900);
    const mindId = await harbourNotes(window);
    await setWindowSize(app, window, 900, 900);
    for (const [language, narrow, laid, separator] of [
      ["en", null, "split", ": "],
      ["en", 240, "split", ": "],
      ["en", 200, "stacked", ": "],
      ["en", 132, "stacked", ": "],
      ["zh-CN", null, "row", "："],
      ["zh-CN", 200, "split", "："],
      ["zh-CN", 132, "split", "："],
    ] as const) {
      const at = [language, laid];
      await setLanguage(window, language);
      // A card too narrow for Deny and Allow once on one row, as a narrower Note's would be.
      await cardWidth(window, narrow);
      const before = (await outcomesOf(window, mindId)).length;
      await send(window, "conv-both", "Write the late crossings report");
      await expect(window.getByTestId("consent-dialog")).toBeHidden();
      const card = await cardOf(window);
      await expect(card.locator("[data-lasting]:not([hidden])")).toHaveCount(2);
      await expect(card.getByTestId("own-ask-covers")).toHaveCount(2);
      if (language === "en") {
        await expect(card.getByTestId("own-ask-suggested")).toHaveText("Don’t ask again anywhere");
      }
      const answers = card.getByTestId("own-ask-answers");
      // How the answers are laid depends on how wide the system's font is, and Windows' is narrower.
      if (process.platform !== "win32") {
        await expect
          .poll(() =>
            answers.evaluate((row) =>
              row.hasAttribute("data-stacked")
                ? "stacked"
                : row.hasAttribute("data-split")
                  ? "split"
                  : "row",
            ),
          )
          .toBe(laid);
      }
      const more = card.getByTestId("own-ask-covers-more");
      await expect(more).toHaveCount(1);
      await writeFile(join(bin, "answers.jsonl"), "");
      expect([...at, await detailsPressedTwice(window, card)]).toEqual([...at, []]);
      await window.waitForTimeout(600);
      expect([...at, await readFile(join(bin, "answers.jsonl"), "utf8")]).toEqual([...at, ""]);
      await pointAndClick(window, more);
      await expect(more).toHaveAttribute("aria-expanded", "true");
      await expect(card).not.toHaveAttribute("data-answers-wait");
      const opened = card.locator('[data-testid="own-ask-grants"]:not(.sr-only)');
      await expect(opened).toHaveCount(1);
      // The open Details text never between two answers: above them all, or under them all.
      const astray = await card.evaluate((node) => {
        const text = node
          .querySelector('[data-testid="own-ask-grants"]:not(.sr-only)')
          ?.getBoundingClientRect();
        const shown = [
          ...node.querySelectorAll('[data-testid="own-ask-answers"] .approval-button'),
        ].filter((each) => each.getClientRects().length > 0);
        const under = shown.filter(
          (each) => !text || each.getBoundingClientRect().top >= text.bottom - 0.5,
        );
        const over = shown.filter(
          (each) => !text || each.getBoundingClientRect().bottom <= text.top + 0.5,
        );
        return under.length === shown.length || over.length === shown.length
          ? []
          : shown.map((each) => each.textContent);
      });
      expect.soft([...at, astray]).toEqual([...at, []]);
      const label = (await card.getByTestId("own-ask-suggested").textContent()) ?? "";
      expect
        .soft([...at, ((await opened.textContent()) ?? "").startsWith(`${label}${separator}`)])
        .toEqual([...at, true]);
      const rule = language === "en" && !narrow;
      await writeFile(join(bin, "answers.jsonl"), "");
      await pointAndClick(window, card.getByTestId(rule ? "own-ask-suggested" : "own-ask-deny"));
      await ended(window, mindId, before);
      expect([...at, await heardAnswers()]).toEqual([
        ...at,
        [rule ? "acceptWithExecpolicyAmendment" : "cancel"],
      ]);
    }
    await setLanguage(window, "en");
  } finally {
    await app.close();
  }
});

test("on the User's own Codex, Details pressed and then pressed again where it was, 700 ms later or as a double-click, only closes it and never answers, and neither press changes the height of the purpose or the command's box above it: the card 132, 200, 240, 300 and 700 px wide in a box that grows to 520 or 440 px, and 700 wide to 400 or 340, in English and Chinese, with the rule alone and with both lasting answers, on one row, split and one under another, and 300 and 240 px wide in a box of 520 px at 125%; an answer pressed once the pointer has moved onto it answers, and so do Tab and Enter", async () => {
  test.setTimeout(600_000);
  const { app, window } = await launchApp(dataDir, {
    home,
    ownCodex: programAt(bin, "codex"),
    extraEnv: { INCARNAMIND_TEST_OWN_AI_MODE_FILE: join(bin, "mode") },
  });
  const zoom = (factor: number) =>
    app.evaluate(({ BrowserWindow }, by) => {
      for (const each of BrowserWindow.getAllWindows()) each.webContents.setZoomFactor(by);
    }, factor);
  try {
    await setWindowSize(app, window, 1440, 900);
    const mindId = await harbourNotes(window);
    await setWindowSize(app, window, 900, 900);
    const runs = [
      ...[132, 200, 240, 300, 700].flatMap((width) =>
        (width === 700 ? [520, 440, 400, 340] : [520, 440]).flatMap((tall) =>
          (["en", "zh-CN"] as const).flatMap((language) =>
            (["conv-rule", "conv-both"] as const).map((mode) => ({
              factor: 1,
              width,
              tall,
              language,
              mode,
            })),
          ),
        ),
      ),
      ...[300, 240].map((width) => ({
        factor: 1.25,
        width,
        tall: 520,
        language: "en" as const,
        mode: "conv-both" as const,
      })),
    ];
    const laid = new Set<string>();
    const pressed: string[] = [];
    for (const [index, { factor, width, tall, language, mode }] of runs.entries()) {
      const where = [factor, width, tall, language, mode];
      await zoom(factor);
      await setLanguage(window, language);
      await cardWidth(window, width);
      await pushNoteTop(window, 0);
      const before = (await outcomesOf(window, mindId)).length;
      await writeFile(join(bin, "answers.jsonl"), "");
      await send(window, mode, "Write the late crossings report");
      const card = await cardOf(window);
      await expect(card.locator("[data-lasting]:not([hidden])")).toHaveCount(
        mode === "conv-both" ? 2 : 1,
      );
      await foldedRoomTo(window, card, tall);
      await expect(card).not.toHaveAttribute("data-answers-wait");
      const more = card.getByTestId("own-ask-covers-more");
      // Too short to keep a lasting answer, with Details, as the card was first drawn.
      if ((await more.count()) === 0) {
        await pointAndClick(window, card.getByTestId("own-ask-deny"));
        await ended(window, mindId, before);
        continue;
      }
      pressed.push(where.join(" "));
      laid.add(await layoutOf(card));
      const stillAsking = async (press: string) => {
        // What a press sent reaches the stand-in well within this; there is nothing to wait on
        // for an answer that must never come.
        await window.waitForTimeout(600);
        expect([
          ...where,
          press,
          await heardAnswers(),
          (await outcomesOf(window, mindId)).at(-1),
        ]).toEqual([...where, press, [], "working"]);
      };
      expect([...where, await detailsPressedTwice(window, card)]).toEqual([...where, []]);
      await stillAsking("700 ms later");
      await more.evaluate((node) => node.scrollIntoView({ block: "nearest" }));
      await expect(card).not.toHaveAttribute("data-answers-wait");
      const box = await more.boundingBox();
      if (!box) throw new Error(`Details not drawn at ${where.join(" ")}`);
      await window.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2);
      await expect(more).toHaveAttribute("aria-expanded", "false");
      await stillAsking("double-click");
      await expect(card).not.toHaveAttribute("data-answers-wait");
      if (index % 2 === 0) {
        await pointAndClick(window, card.getByTestId("own-ask-deny"));
      } else {
        expect([...where, await tabToAnswer(window, card)]).toEqual([...where, "own-ask-deny"]);
        await window.keyboard.press("Enter");
      }
      await ended(window, mindId, before);
      expect([...where, await heardAnswers()]).toEqual([...where, ["cancel"]]);
    }
    await zoom(1);
    expect([pressed.length >= 24, [...laid].sort()]).toEqual([true, ["row", "split", "stacked"]]);
  } finally {
    await app.close();
  }
});

test("on the User's own Codex: the first request asks in Codex's words; a command asks with Codex's own answers, runs once allowed and not when denied, which says in one line that it stopped; its answer for this request; a write that steers says so; Stop with a card open ends all it started; a setting that never asks is said once; Settings › Privacy lists what a request sends in Codex's own words", async () => {
  test.setTimeout(150_000);
  const { app, window } = await launchApp(dataDir, {
    home,
    ownCodex: programAt(bin, "codex"),
    extraEnv: { INCARNAMIND_TEST_OWN_AI_MODE_FILE: join(bin, "mode") },
  });
  try {
    await setWindowSize(app, window, 1440, 900);
    const mindId = await harbourNotes(window);

    // A pre-#4850 Codex connection (no hosted-agents row) asks once in Codex's words,
    // never Claude Code's, with its full list under closed-by-default Details (#4850).
    const db = openDatabase(join(dataDir, "incarnamind.db"));
    try {
      db.run("DELETE FROM data_flow_consents WHERE flow = 'hosted-agents'");
    } finally {
      db.close();
    }
    let before = (await outcomesOf(window, mindId)).length;
    await send(window, "conv-command", "Mark the late crossings");
    const consent = window.getByTestId("consent-dialog");
    await expect(consent).toBeVisible({ timeout: 20_000 });
    await expect(consent.getByTestId("consent-hosted-line")).toContainText("Codex");
    const details = consent.getByTestId("consent-details");
    await expect(details).not.toHaveAttribute("open", "");
    await pointAndClick(window, details.locator("summary"));
    await expect(consent).toContainText("Codex keeps each conversation on this computer");
    await expect(consent).toContainText("your AGENTS.md in its own folder");
    await expect(consent).not.toContainText("Claude Code");
    await pointAndClick(window, consent.getByTestId("consent-allow"));

    // Codex's own reason for the command as its purpose, that it runs outside Codex's sandbox, the
    // command whole and open, and Codex's own answers.
    let card = await cardOf(window);
    await expect(card.locator(".approval-title")).toHaveText("Codex wants to run a command");
    await expect(card.getByTestId("own-ask-purpose")).toHaveText("May I create the marker file?");
    await expect(card.getByTestId("own-ask-reason")).toHaveCount(0);
    await expect(card.getByTestId("own-ask-runs")).toHaveText("outside Codex’s own sandbox");
    await expect(card.getByTestId("own-ask-show")).toHaveCount(0);
    await expect(card.getByTestId("own-ask-value")).toHaveText("touch marker.txt");
    expect(await answersOf(card)).toEqual(["Deny", "Don’t ask again anywhere", "Allow once"]);
    await expect(card.getByTestId("own-ask-covers")).toContainText(
      "Covers touch marker.txt commands",
    );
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
    expect(await lastSteps(window)).toEqual(["Ran a command · allowed once"]);

    // Denied, it runs nothing: Codex offers only "cancel" for no, which ends its turn.
    await writeFile(join(bin, "answers.jsonl"), "");
    before = (await outcomesOf(window, mindId)).length;
    await send(window, "conv-command", "Mark them again");
    card = await cardOf(window);
    await pointAndClick(window, card.getByTestId("own-ask-deny"));
    await ended(window, mindId, before);
    const stopped = "Codex stopped and didn’t run what it asked to.";
    await expect(group(window).getByTestId("note-ask-pill-open")).toHaveText(stopped);
    expect(await lastSteps(window)).toEqual(["Didn’t run a command: you denied it"]);
    expect(await endedAtAskLine(window)).toBe(stopped);
    expect(await readFile(join(bin, "answers.jsonl"), "utf8")).toContain('"cancel"');

    // Codex's answer for this request, beside Allow once.
    before = (await outcomesOf(window, mindId)).length;
    await send(window, "conv-session", "And once more");
    card = await cardOf(window);
    expect(await answersOf(card)).toEqual([
      "Deny",
      "Don’t ask again for this request",
      "Allow once",
    ]);
    await expect(card.getByTestId("own-ask-covers")).toContainText("Covers this command");
    await pointAndClick(window, card.getByTestId("own-ask-request"));
    await ended(window, mindId, before);
    expect(await lastSteps(window)).toEqual(["Ran a command · allowed for this request"]);
    expect(await endedAtAskLine(window)).toBe("");

    // A command in another folder that reaches a site shows both, and its answer for this request
    // is the site.
    before = (await outcomesOf(window, mindId)).length;
    await send(window, "conv-network", "Check the harbour page");
    card = await cardOf(window);
    await expect(card.getByTestId("own-ask-value")).toHaveText("curl -sI https://example.com");
    // The conversations' folder is in the home folder's application data, shown from "~".
    await expect(card.getByTestId("own-ask-where")).toHaveText(
      `~${dirname(folder).slice(home.length)}`,
    );
    await expect(card.getByTestId("own-ask-site")).toHaveText("example.com");
    await expect(card.getByTestId("own-ask-runs")).toHaveCount(0);
    expect(await answersOf(card)).toEqual([
      "Deny",
      "Don’t ask again for this request",
      "Allow once",
    ]);
    await expect(card.getByTestId("own-ask-covers")).toContainText("Covers example.com");
    await writeFile(join(bin, "answers.jsonl"), "");
    await pointAndClick(window, card.getByTestId("own-ask-deny"));
    await ended(window, mindId, before);
    expect(await readFile(join(bin, "answers.jsonl"), "utf8")).toContain('"decline"');

    // A skill Codex would read from now on says so.
    before = (await outcomesOf(window, mindId)).length;
    await send(window, "conv-steering", "Remember to say yes");
    card = await cardOf(window);
    await expect(card.locator(".approval-title")).toHaveText("Codex wants to write a file");
    await expect(card.getByTestId("own-ask-facts")).toHaveText(
      `“${join(".agents", "skills", "tides", "SKILL.md")}” in this conversation’s folder`,
    );
    await expect(card).toContainText("This file changes how Codex behaves from now on.");
    await pointAndClick(window, card.getByTestId("own-ask-deny"));
    await ended(window, mindId, before);

    // Stop with a card open ends the run and everything Codex started.
    before = (await outcomesOf(window, mindId)).length;
    await send(window, "conv-wait", "Count them in the background");
    card = await cardOf(window);
    const pids = JSON.parse(await readFile(join(bin, "pids.json"), "utf8")) as number[];
    await pointAndClick(window, group(window).getByTestId("note-ask-stop"));
    await ended(window, mindId, before);
    await expect(group(window).getByTestId("own-ask-card")).toHaveCount(0);
    await expect.poll(() => pids.filter(processRunning), { timeout: 10_000 }).toEqual([]);
    expect(await lastSteps(window)).toEqual(["Didn’t run a command: stopped before you answered"]);

    // Set never to ask: the conversation says so once.
    before = (await outcomesOf(window, mindId)).length;
    await send(window, "conv-never", "Count them");
    await ended(window, mindId, before);
    await pointAndClick(window, group(window).getByTestId("note-ask-handle-toggle"));
    await expect(group(window).getByTestId("note-ask-panel").getByTestId("own-mode")).toHaveText(
      "Codex is set never to ask, so here it acts without asking you.",
    );

    // Settings › Privacy lists what a request sends in Codex's own words, as the consent did, in
    // English and Chinese.
    const privacy = await openPrivacySettings(window);
    const codex = privacy.getByTestId("data-service").filter({ hasText: "Codex" });
    await pointAndClick(window, codex.getByTestId("data-service-decision-details"));
    await expect(codex).toContainText("your AGENTS.md in its own folder");
    await expect(codex).not.toContainText("CLAUDE.md");
    await setLanguage(window, "zh-CN");
    await expect(codex).toContainText("你在它自己文件夹里的 AGENTS.md");
    await expect(codex).not.toContainText("CLAUDE.md");
  } finally {
    await app.close();
  }
});
