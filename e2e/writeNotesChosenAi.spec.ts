import { expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import {
  capture,
  catchCopies,
  copied,
  createDataFolder,
  dismissChatSetup,
  firstTranscriptLine,
  type launchApp,
  pointAndClick,
  recordMeeting,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  stopMeeting,
} from "./app";
import { connectOwnAiStandIn, launchWithOwnAi } from "./ownAiStandIn";

/**
 * Write notes goes to the AI chosen for meeting notes and to no other (#5036), though the Note's
 * own AI, Claude Code here, could read the Note and run at once.
 */
type Running = Awaited<ReturnType<typeof launchApp>>;

let dataDir: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
});

/** Connects VS Code, which reads only `folderId`, and chooses it for meeting notes. */
const chooseVsCode = (window: Page, folderId: string) =>
  window.evaluate(async (id) => {
    const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    const { pairing } = await core.connectAgent({
      name: "VS Code",
      client: "vscode",
      folderIds: [id],
    });
    await core.updateSettings({ device: { meetingNotesAgentId: pairing.id } });
  }, folderId);

const newFolder = (window: Page, name: string) =>
  window.evaluate(
    async (named) =>
      (
        await (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.createLibraryGroup(
          { name: named, description: "" },
        )
      ).id,
    name,
  );

const moveMeeting = (window: Page, folderId: string) =>
  window.evaluate(async (id) => {
    const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    const [meeting] = await core.listMeetings();
    if (!meeting) throw new Error("No meeting");
    await core.moveToFolder({ mindIds: [meeting.mindId], folderId: id });
  }, folderId);

const requestsToClaude = (window: Page) =>
  window.evaluate(async () => {
    const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    const [meeting] = await core.listMeetings();
    return meeting ? (await core.noteTurnsForMind(meeting.mindId)).length : -1;
  });

async function onlyVsCodeIsAsked({ window }: Running, theirs: string, shot: string) {
  const write = window.getByTestId("meeting-write-notes");
  await pointAndClick(window, write);
  const card = window.getByTestId("meeting-agent-unavailable");
  await expect(card).toContainText("VS Code");
  await expect(window.getByTestId("note-ask-starters")).toBeHidden();
  await capture(window, shot);
  expect(await requestsToClaude(window)).toBe(0);
  expect(await copied(window)).toBe("");

  // The card's own way on: Move to… offers only the Folder VS Code reads.
  await pointAndClick(window, card.getByRole("button", { name: /^(Move to|移动到)/ }));
  const offered = window.getByTestId("move-to-picker").getByTestId("move-to-option");
  await expect(offered).toHaveText([theirs]);
  await capture(window, `${shot}-move-to`);
  await pointAndClick(window, offered);
  await expect(card).toHaveCount(0);
  await pointAndClick(window, write);
  await expect.poll(() => copied(window)).toContain("IncarnaMind");
  expect(await requestsToClaude(window)).toBe(0);
}

// protects=with VS Code chosen for meeting notes after Stop, Write notes asks VS Code alone: while it can't read the Note the card names it and nothing goes to Claude Code, which can, and once it can the request is VS Code's (#5036); fails_when=Claude Code, which the notes waited for at Stop, gets a request
test("Write notes asks the AI chosen after Stop, never the Note's own", async () => {
  const running = await launchWithOwnAi(dataDir);
  const { app, window } = running;
  try {
    await setWindowSize(app, window, 1280, 850);
    await dismissChatSetup(window);
    await catchCopies(window);
    await connectOwnAiStandIn(window);
    await recordMeeting(window);
    await firstTranscriptLine(window);
    await stopMeeting(window);
    await expect(window.getByTestId("meeting-write-notes")).toBeVisible({ timeout: 30_000 });
    await chooseVsCode(window, await newFolder(window, "Shipping"));
    await onlyVsCodeIsAsked(running, "Shipping", "write-notes-chosen-en-1280");
  } finally {
    await app.close();
  }
});

// protects=no AI could read the Note at Stop, then Claude Code was given its Folder while VS Code is the one chosen: Write notes still asks VS Code alone (#5036); fails_when=the first request goes to Claude Code because the notes waited for no AI yet
test("Write notes asks the chosen AI once another was given the Note", async () => {
  const running = await launchWithOwnAi(dataDir);
  const { app, window } = running;
  try {
    await setWindowSize(app, window, 900, 850);
    await dismissChatSetup(window);
    await catchCopies(window);
    const claudes = await newFolder(window, "合同");
    await connectOwnAiStandIn(window, [claudes]);
    await recordMeeting(window);
    await firstTranscriptLine(window);
    await stopMeeting(window);
    await expect(window.getByTestId("meeting-fill-line")).toBeVisible({ timeout: 30_000 });
    await setLanguage(window, "zh-CN");
    await chooseVsCode(window, await newFolder(window, "发货"));
    await moveMeeting(window, claudes);
    await expect(window.getByTestId("meeting-write-notes")).toBeVisible();
    await onlyVsCodeIsAsked(running, "发货", "write-notes-chosen-zh-CN-900");
  } finally {
    await app.close();
  }
});
