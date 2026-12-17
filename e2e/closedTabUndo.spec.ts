/**
 * Undo for a request's changes that land while the Note's tab is closed (#4319): the tab stays
 * closed, and when the User opens the Note the card offers Undo, as for any other change by the
 * AI, until they edit what the change wrote.
 */
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import * as Y from "yjs";
import { MIND_CONTENT_FIELD } from "../src/core/api";
import { appliedChangeRecordOf } from "../src/shared/appliedChangeRecord";
import { openFromAll } from "./all";
import {
  coreOf,
  createDataFolder,
  dismissChatSetup,
  firstTranscriptLine,
  mindWrittenBefore,
  openMeetingSheet,
  pointAndClick,
  recordMeeting,
  removeDataFolder,
  setWindowSize,
  stopMeeting,
} from "./app";
import { connectOwnAiStandIn, launchWithOwnAi, writeOwnAiScenario } from "./ownAiStandIn";

let dataDir: string;
let homeDir: string;
let scenarioDir: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  homeDir = await createDataFolder();
  scenarioDir = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(homeDir);
  await removeDataFolder(scenarioDir);
});

const TITLE = "Plan";
const editorOf = (window: Page) => window.locator('[data-testid="mind-editor"]:visible');
const card = (window: Page) => window.getByTestId("applied-change-card");
const planTab = (window: Page) => window.getByRole("tab", { name: new RegExp(TITLE) });
let planId = "";

const launch = () =>
  launchWithOwnAi(dataDir, {
    home: homeDir,
    extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
  });

async function start(window: Page, notes: string[]): Promise<string> {
  await dismissChatSetup(window);
  await connectOwnAiStandIn(window);
  const mindId = await mindWrittenBefore(
    window,
    TITLE,
    notes.map((note) => ({ note })),
  );
  planId = mindId;
  await openFromAll(window, TITLE, false);
  await expect(editorOf(window)).toContainText(notes[0] ?? "");
  return mindId;
}

/** Sends a request from the Note's input. */
async function sendHeld(window: Page, words: string): Promise<void> {
  await pointAndClick(window, window.locator('[data-testid="note-ask-input"]:visible').first());
  await window.keyboard.type(words);
  await window.keyboard.press("Enter");
}

const stage = (key: string) => readFile(join(scenarioDir, `stage.${key}`), "utf8").catch(() => "");
const release = (key: string) => writeFile(join(scenarioDir, `step.${key}`), "1");

async function held(key: string): Promise<void> {
  await expect.poll(() => stage(key), { timeout: 20_000 }).toContain("held");
}

/** The Note as stored: its Blocks' XML and whether a change with its Undo snapshot is on record. */
async function stored(window: Page, mindId: string): Promise<{ xml: string; record: boolean }> {
  const bridge = await coreOf(window);
  const state = await bridge.evaluate(
    async (core, id) => [...((await core.readMindContents([id]))[0]?.state ?? [])],
    mindId,
  );
  const doc = new Y.Doc();
  Y.applyUpdate(doc, Uint8Array.from(state));
  const found = {
    xml: doc.getXmlFragment(MIND_CONTENT_FIELD).toString(),
    record: !!appliedChangeRecordOf(doc)?.revert,
  };
  doc.destroy();
  return found;
}

/** Waits until `turns` requests have ended and the stored Note holds `words`. */
async function landed(window: Page, mindId: string, words: string, turns = 1): Promise<void> {
  await expect
    .poll(
      async () => {
        const bridge = await coreOf(window);
        return bridge.evaluate(
          async (core, [id, count]) => {
            const conversationId = await core.latestNoteConversation(id as string);
            if (!conversationId) return false;
            const all = await core.noteConversation(conversationId);
            return (
              all.length >= (count as number) &&
              all.every((each) =>
                ["landed", "failed", "stopped", "unsent", "waiting"].includes(each.outcome ?? ""),
              )
            );
          },
          [mindId, turns] as const,
        );
      },
      { timeout: 30_000 },
    )
    .toBe(true);
  await expect
    .poll(async () => (await stored(window, mindId)).xml.replace(/<[^>]+>/g, ""), {
      timeout: 15_000,
    })
    .toContain(words);
}

async function closePlan(window: Page): Promise<void> {
  const tab = window.locator(`[role="tab"][data-mind-id="${planId}"]`).first();
  await tab.hover();
  await pointAndClick(window, tab.locator("..").getByTestId("tab-close"));
  await expect(window.locator(`[role="tab"][data-mind-id="${planId}"]`)).toHaveCount(0);
}

const rewrite = (key: string, from: string, to: string) =>
  writeOwnAiScenario(scenarioDir, {
    mode: "propose-existing",
    key,
    holdBeforeStart: 1,
    changes: [{ matchText: from, text: to }],
  });

test("a change that lands with the tab closed leaves it closed, and the card offers Undo when the Note is opened", async () => {
  test.setTimeout(180_000);
  const { app, window } = await launch();
  try {
    await setWindowSize(app, window, 1440, 900);
    const mindId = await start(window, ["Hire a designer.", "The budget holds."]);
    await rewrite("a", "The budget holds.", "The budget holds firm.");
    await sendHeld(window, "Make the budget line firmer");
    await held("a");
    await closePlan(window);
    await release("a");
    await landed(window, mindId, "The budget holds firm.");
    expect.soft(await planTab(window).count(), "the closed tab stays closed").toBe(0);
    await window.screenshot({ path: test.info().outputPath("1-landed-tab-closed.png") });

    await openFromAll(window, TITLE, false);
    await expect(editorOf(window)).toContainText("The budget holds firm.");
    await expect(card(window)).toBeVisible();
    await expect.soft(card(window).getByTestId("applied-card-undo")).toBeVisible();
    await window.screenshot({ path: test.info().outputPath("2-opened-card.png") });

    // Typing in another paragraph leaves the Undo.
    await pointAndClick(window, editorOf(window).getByText("Hire a designer."));
    await window.keyboard.press("End");
    await window.keyboard.type(" Soon.");
    await expect.soft(card(window).getByTestId("applied-card-undo")).toBeVisible();

    await pointAndClick(window, card(window).getByTestId("applied-card-undo"));
    await expect(editorOf(window)).toContainText("The budget holds.");
    await expect(editorOf(window)).not.toContainText("The budget holds firm.");
    await expect(editorOf(window)).toContainText("Hire a designer. Soon.");
  } finally {
    await app.close();
  }
});

test("typing in what the change wrote, after opening the Note, says it was edited since", async () => {
  test.setTimeout(180_000);
  const { app, window } = await launch();
  try {
    await setWindowSize(app, window, 1440, 900);
    const mindId = await start(window, ["Hire a designer.", "The budget holds."]);
    await rewrite("a", "The budget holds.", "The budget holds firm.");
    await sendHeld(window, "Make the budget line firmer");
    await held("a");
    await closePlan(window);
    await release("a");
    await landed(window, mindId, "The budget holds firm.");
    await openFromAll(window, TITLE, false);
    await expect(editorOf(window)).toContainText("The budget holds firm.");
    await pointAndClick(
      window,
      editorOf(window).locator("p", { hasText: "The budget holds firm." }),
    );
    await window.keyboard.press("End");
    await window.keyboard.type(" Really.");
    await expect(card(window).getByTestId("applied-card-edited-since")).toBeVisible();
    await expect(card(window).getByTestId("applied-card-undo")).toHaveCount(0);
  } finally {
    await app.close();
  }
});

const lists = {
  "takes out every item": { gone: ["Alpha", "Beta"], left: [] as string[] },
  "takes out one item and keeps the other": { gone: ["Alpha"], left: ["Beta"] },
};
for (const [what, { gone, left }] of Object.entries(lists))
  test(`a change that ${what} of a list, landing with the tab closed, leaves no empty list and keeps Undo`, async () => {
    test.setTimeout(180_000);
    const { app, window } = await launch();
    try {
      await setWindowSize(app, window, 1440, 900);
      const mindId = await start(window, ["Hire a designer."]);
      await writeOwnAiScenario(scenarioDir, {
        mode: "propose-existing",
        changes: [{ paragraph: "¶end+", text: "## Tasks\n\n- Alpha\n- Beta" }],
      });
      await pointAndClick(window, window.locator('[data-testid="note-ask-input"]:visible').first());
      await window.keyboard.type("Add the tasks");
      await window.keyboard.press("Enter");
      await expect(editorOf(window).locator("li", { hasText: "Beta" })).toHaveCount(1, {
        timeout: 30_000,
      });
      await landed(window, mindId, "Beta");

      await writeOwnAiScenario(scenarioDir, {
        mode: "propose-existing",
        key: "b",
        holdBeforeStart: 1,
        changes: [
          ...gone.map((words) => ({ matchText: words, remove: true })),
          { paragraph: "¶end+", text: "Gamma." },
        ],
      });
      await sendHeld(window, "Replace the tasks");
      await held("b");
      await closePlan(window);
      await release("b");
      await landed(window, mindId, "Gamma.", 2);
      await openFromAll(window, TITLE, false);
      await expect(editorOf(window)).toContainText("Gamma.");
      const { xml } = await stored(window, mindId);
      expect.soft(xml, "no empty list stored").not.toMatch(/<bulletlist[^>]*><\/bulletlist>/i);
      expect.soft(await editorOf(window).locator("li").count()).toBe(left.length);
      await expect.soft(card(window).getByTestId("applied-card-undo")).toBeVisible();
      await window.screenshot({ path: test.info().outputPath(`list-${gone.length}.png`) });
    } finally {
      await app.close();
    }
  });

const pairs = {
  "the same paragraph": [
    ["The budget holds.", "The budget holds firm."],
    ["The budget holds firm.", "The budget holds firm for now."],
  ],
  "different paragraphs": [
    ["The budget holds.", "The budget holds firm."],
    ["Hire a designer.", "Hire a designer this week."],
  ],
} as const;
for (const [where, [first, second]] of Object.entries(pairs))
  test(`two changes landing one after the other with the tab closed, on ${where}`, async () => {
    test.setTimeout(180_000);
    const { app, window } = await launch();
    try {
      await setWindowSize(app, window, 1440, 900);
      const mindId = await start(window, ["Hire a designer.", "The budget holds."]);
      await rewrite("a", first[0], first[1]);
      await sendHeld(window, "First change");
      await held("a");
      await rewrite("c", second[0], second[1]);
      await sendHeld(window, "Second change");
      await closePlan(window);
      await release("a");
      await held("c");
      await release("c");
      await landed(window, mindId, second[1], 2);
      await openFromAll(window, TITLE, false);
      await expect(editorOf(window)).toContainText(second[1]);
      const cards = card(window);
      console.log(
        `two changes on ${where}: ${await cards.count()} card(s), undo ${await window.getByTestId("applied-card-undo").count()}, edited since ${await window.getByTestId("applied-card-edited-since").count()}`,
      );
      await window.screenshot({ path: test.info().outputPath("two-changes.png") });
      await expect.soft(window.getByTestId("applied-card-undo").first()).toBeVisible();
    } finally {
      await app.close();
    }
  });

test("the app quit and opened again after the change landed with the tab closed: the card still offers Undo", async () => {
  test.setTimeout(240_000);
  const first = await launch();
  let mindId = "";
  try {
    await setWindowSize(first.app, first.window, 1440, 900);
    mindId = await start(first.window, ["Hire a designer.", "The budget holds."]);
    await rewrite("a", "The budget holds.", "The budget holds firm.");
    await sendHeld(first.window, "Make the budget line firmer");
    await held("a");
    await closePlan(first.window);
    await release("a");
    await landed(first.window, mindId, "The budget holds firm.");
  } finally {
    await first.app.close();
  }
  const second = await launch();
  try {
    await setWindowSize(second.app, second.window, 1440, 900);
    await openFromAll(second.window, TITLE, false);
    await expect(editorOf(second.window)).toContainText("The budget holds firm.");
    await expect.soft(card(second.window).getByTestId("applied-card-undo")).toBeVisible();
    await second.window.screenshot({ path: test.info().outputPath("after-restart.png") });
  } finally {
    await second.app.close();
  }
});

test("a change that lands while the Note's tab is open behind another leaves the other in front, and the card offers Undo", async () => {
  test.setTimeout(180_000);
  const { app, window } = await launch();
  try {
    await setWindowSize(app, window, 1440, 900);
    const mindId = await start(window, ["Hire a designer.", "The budget holds."]);
    await mindWrittenBefore(window, "Other", [{ note: "Another page." }]);
    await rewrite("a", "The budget holds.", "The budget holds firm.");
    await sendHeld(window, "Make the budget line firmer");
    await held("a");
    await openFromAll(window, "Other");
    await expect(editorOf(window)).toContainText("Another page.");
    await release("a");
    await landed(window, mindId, "The budget holds firm.");
    await expect(editorOf(window)).toContainText("Another page.");
    await expect.soft(planTab(window)).toHaveAttribute("aria-selected", "false");
    await pointAndClick(window, planTab(window));
    await expect(editorOf(window)).toContainText("The budget holds firm.");
    // Applied in its open tab, the change's Undo is the input's own.
    await expect.soft(window.getByTestId("note-ask-undo")).toBeVisible();
  } finally {
    await app.close();
  }
});

test("the window reloaded while the request runs, its tab then closed: the change waits in the Note for Accept", async () => {
  test.setTimeout(180_000);
  const { app, window } = await launch();
  try {
    await setWindowSize(app, window, 1440, 900);
    const mindId = await start(window, ["Hire a designer.", "The budget holds."]);
    await rewrite("a", "The budget holds.", "The budget holds firm.");
    await sendHeld(window, "Make the budget line firmer");
    await held("a");
    await window.reload();
    await expect(planTab(window)).toBeVisible();
    await closePlan(window);
    await release("a");
    await landed(window, mindId, "The budget holds firm.");
    expect.soft(await planTab(window).count(), "the closed tab stays closed").toBe(0);
    await openFromAll(window, TITLE, false);
    await expect(editorOf(window)).toContainText("The budget holds firm.");
    await expect(window.getByTestId("change-accept").first()).toBeVisible();
    await window.screenshot({ path: test.info().outputPath("reloaded-waits.png") });
    await pointAndClick(window, window.getByTestId("change-accept").first());
    await expect(editorOf(window)).toContainText("The budget holds firm.");
    await expect.soft(window.getByTestId("undo-action")).toBeVisible();
  } finally {
    await app.close();
  }
});

test("Write notes landing with the Note's tab closed leaves it closed, and the card offers Undo though the User's Check then marks the notes", async () => {
  test.setTimeout(240_000);
  const { app, window } = await launch();
  try {
    await setWindowSize(app, window, 1440, 900);
    await dismissChatSetup(window);
    await connectOwnAiStandIn(window);
    const bridge = await coreOf(window);
    await bridge.evaluate(async (core) => {
      const created = await core.createSkill({
        name: "fixture-second",
        description: "Second fixture template.",
        steps: "## Sections\n\n- Open commitments",
        meetingTemplate: true,
      });
      if (!created.ok) throw new Error("Couldn't create the template.");
    });
    await recordMeeting(window);
    await firstTranscriptLine(window);
    await stopMeeting(window);
    const mindId =
      (await bridge.evaluate(async (core) => (await core.listMeetings())[0]?.mindId)) ?? "";
    planId = mindId;
    await pointAndClick(window, window.getByTestId("meeting-write-notes"));
    await expect(editorOf(window).locator("h2")).toHaveText(["Meeting notes"], { timeout: 30_000 });
    await landed(window, mindId, "Meeting notes");
    const title = (
      await window.locator(`[role="tab"][data-mind-id="${mindId}"]`).first().innerText()
    ).trim();

    await writeOwnAiScenario(scenarioDir, {
      key: "w",
      mode: "meeting-fill",
      gateAfterPropose: true,
    });
    await writeFile(join(scenarioDir, "step.w"), "0");
    const sheet = await openMeetingSheet(window);
    await pointAndClick(window, sheet.getByTestId("meeting-sheet-more"));
    await pointAndClick(window, window.getByTestId("meeting-writeup-fixture-second"));
    await expect.poll(() => stage("w"), { timeout: 30_000 }).toContain("after-propose");
    await window.keyboard.press("Escape");
    await closePlan(window);
    await release("w");
    await landed(window, mindId, "Open commitments", 2);
    await expect.poll(async () => (await stored(window, mindId)).record).toBe(true);
    expect
      .soft(
        await window.locator(`[role="tab"][data-mind-id="${mindId}"]`).count(),
        "the closed tab stays closed",
      )
      .toBe(0);
    await window.screenshot({ path: test.info().outputPath("write-notes-landed-tab-closed.png") });

    await openFromAll(window, title, false);
    await expect(editorOf(window)).toContainText("Open commitments");
    await expect.soft(card(window).getByTestId("applied-card-undo")).toBeVisible();
    await window.screenshot({ path: test.info().outputPath("write-notes-opened-card.png") });
    await pointAndClick(window, window.getByTestId("note-check"));
    await expect(window.getByTestId("note-check")).toContainText("Checked", { timeout: 60_000 });
    await expect.soft(card(window).getByTestId("applied-card-undo")).toBeVisible();
    await window.screenshot({ path: test.info().outputPath("write-notes-checked-card.png") });
  } finally {
    await app.close();
  }
});
