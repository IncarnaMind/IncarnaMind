import { chmod, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { SHOW_AGENT_CONNECTION } from "../src/shared/agentConnection";
import { openFromAllByKey } from "./all";
import {
  acceptPlainTextKeys,
  createDataFolder,
  dismissChatSetup,
  expectReadyDocuments,
  frontMind,
  launchApp,
  pointAndClick,
  removeDataFolder,
  setWindowSize,
  writeNote,
} from "./app";

test.skip(!SHOW_AGENT_CONNECTION, "Your AI is hidden while SHOW_AGENT_CONNECTION is false.");
test.skip(process.platform === "win32", "The ACP stand-in starts from a shell script.");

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
    join(bin, "fake-acp"),
    `#!/bin/sh\nexec "${process.execPath}" "${join(__dirname, "fixtures", "fakeAcpReplyWriting.mjs")}" "$@"\n`,
  );
  await chmod(join(bin, "fake-acp"), 0o755);
});

test.afterEach(async () => {
  for (const folder of [dataDir, sources, home, bin]) await removeDataFolder(folder);
});

const scenarioPath = () => join(bin, "scenario.json");
const stepTo = (n: number) => writeFile(`${scenarioPath()}.step`, String(n));
const setScenario = async (scenario: Record<string, unknown>) => {
  await stepTo(0);
  await writeFile(scenarioPath(), JSON.stringify(scenario));
};

async function openNote(window: Page, mindId: string): Promise<void> {
  await openFromAllByKey(window, `mind:${mindId}`);
  await expect(frontMind(window)).toHaveAttribute("data-mind-id", mindId);
}

async function sendAsk(window: Page, text: string): Promise<void> {
  const input = window
    .locator('[data-testid="tab-group"][data-focused] [data-testid="note-ask"]')
    .getByTestId("note-ask-input");
  await pointAndClick(window, input);
  await window.keyboard.type(text);
  await window.keyboard.press("Enter");
}

async function closeActiveTab(window: Page): Promise<void> {
  const activeTab = window.locator(
    '[data-testid="tab-group"][data-focused] [role="tab"][aria-selected="true"]',
  );
  await pointAndClick(window, activeTab.locator("..").getByTestId("tab-close"));
}

test("streams reply writing into the Note, persists across reopen, undoes in one step, and clears cleanly on Stop (#4392)", async () => {
  test.setTimeout(180_000);
  const { app, window } = await launchApp(dataDir, {
    home,
    extraEnv: {
      INCARNAMIND_CONVERSATION_FILES: "1",
      INCARNAMIND_TEST_CUSTOM_ACP: "1",
      INCARNAMIND_REPLY_WRITE_SCENARIO_FILE: scenarioPath(),
    },
  });
  try {
    await setWindowSize(app, window, 1440, 900);
    await acceptPlainTextKeys(window);
    await dismissChatSetup(window);

    const docPath = join(sources, "Interview-notes.md");
    await writeFile(
      docPath,
      "# Harbour Interviews\n\nCommuters requested earlier departures and cargo crews requested wider loading bays.\n",
    );
    const customBin = join(bin, "fake-acp");
    const folderId = await window.evaluate(
      async ({ file, cmd }) => {
        const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        const folder = await bridge.createLibraryGroup({ name: "Interviews", description: "" });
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

    // (a) + (b): Stream marker reply writing at the top of a Note (<<note ¶0+>>), land as real content, persist across close/reopen.
    const noteA = await writeNote(
      window,
      "Interview summary note",
      [{ text: "Existing closing notes below." }],
      { folderId },
    );
    await openNote(window, noteA);
    const focusedGroup = window.locator('[data-testid="tab-group"][data-focused]');

    await setScenario({
      stages: [
        {
          chunks: [
            "<<no",
            "te ¶0+",
            ">>\n## Interview summary\n\n",
            "- Harbour commuters asked for earlier departures.\n",
            "- Cargo crews requested wider loading windows.\n\n",
          ],
        },
        {
          waitStep: 1,
          chunks: [
            "| Group | Priority |\n| --- | --- |\n",
            "| Commuters | Early ferries |\n",
            "| Cargo | Wider bays |\n",
          ],
        },
      ],
      finishStep: 2,
    });

    await sendAsk(window, "Summarise the interviews into this Note");

    const draft = frontMind(window).getByTestId("streamed-draft");
    await expect(draft).toBeVisible({ timeout: 20_000 });
    await expect(draft).toContainText("Interview summary");
    await expect(draft).toContainText("Harbour commuters asked for earlier departures.");
    await expect(draft).not.toContainText("<<note");
    await expect(draft).not.toContainText("Early ferries");

    // Open the conversation so we can verify it shows no reply text while streaming and shows the change line after.
    const conversation = focusedGroup.locator(
      '[data-testid="note-column"], [data-testid="note-ask-panel"]',
    );
    if (!(await conversation.isVisible())) {
      await pointAndClick(window, focusedGroup.getByTestId("note-ask-handle-toggle"));
    }
    await expect(conversation).toBeVisible();

    // Draft is drawn at the top (¶0+): above the existing paragraph.
    const draftBox = await draft.boundingBox();
    const closingBox = await frontMind(window)
      .locator("p", { hasText: "Existing closing notes below." })
      .boundingBox();
    if (!draftBox || !closingBox) {
      throw new Error("Expected live draft and existing paragraph bounding boxes.");
    }
    expect(draftBox.y).toBeLessThan(closingBox.y);

    // Conversation shows no reply text and never shows the marker line.
    await expect(conversation.getByTestId("note-column-reply")).toHaveCount(0);
    await expect(conversation).not.toContainText("<<note");
    await expect(conversation).not.toContainText("Harbour commuters asked for earlier departures.");

    // Stage 2: text grows inside the same live draft before landing.
    await stepTo(1);
    await expect(draft.locator("table")).toBeVisible({ timeout: 15_000 });
    await expect(draft).toContainText("Early ferries");
    await expect(draft).toContainText("Wider bays");
    await expect(conversation.getByTestId("note-column-reply")).toHaveCount(0);
    await expect(conversation).not.toContainText("Early ferries");

    // Finish the request: draft clears and the Note holds the exact real content.
    await stepTo(2);
    await expect(
      window.locator('[data-testid="tab-group"][data-focused] [data-testid="note-ask-stop"]'),
    ).toHaveCount(0, { timeout: 20_000 });
    await expect(frontMind(window).getByTestId("streamed-draft")).toHaveCount(0);

    // No pending proposals left waiting for review: applied straight into the Note as real content.
    await expect(frontMind(window).getByTestId("proposals-line")).toHaveCount(0);
    await expect(frontMind(window).locator(".proposal-insert")).toHaveCount(0);

    const expectNoteARealContent = async () => {
      const editor = frontMind(window);
      await expect(editor).not.toContainText("<<note");
      await expect(editor.locator("h2", { hasText: "Interview summary" })).toBeVisible();
      await expect(
        editor.locator("ul li", { hasText: "Harbour commuters asked for earlier departures." }),
      ).toBeVisible();
      await expect(
        editor.locator("ul li", { hasText: "Cargo crews requested wider loading windows." }),
      ).toBeVisible();
      await expect(editor.locator("table")).toBeVisible();
      await expect(editor.locator("table")).toContainText("Commuters");
      await expect(editor.locator("table")).toContainText("Early ferries");
      await expect(editor.locator("table")).toContainText("Cargo");
      await expect(editor.locator("table")).toContainText("Wider bays");
      const headBox = await editor.locator("h2", { hasText: "Interview summary" }).boundingBox();
      const tableBox = await editor.locator("table").boundingBox();
      const closeBox = await editor
        .locator("p", { hasText: "Existing closing notes below." })
        .boundingBox();
      if (!headBox || !tableBox || !closeBox) {
        throw new Error("Expected bounding boxes for landed Note blocks.");
      }
      expect(headBox.y).toBeLessThan(tableBox.y);
      expect(tableBox.y).toBeLessThan(closeBox.y);
    };
    await expectNoteARealContent();

    // Indexed mind_blocks holds the accepted real text (not empty unaccepted proposals).
    await expect
      .poll(async () =>
        window.evaluate(async (id) => {
          const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
          const matches = await bridge.searchMinds("Harbour commuters");
          return matches.some((m) => m.mindId === id);
        }, noteA),
      )
      .toBe(true);

    // Conversation shows the change line and still no reply text for the writing.
    await expect(conversation.getByTestId("note-column-reply")).toHaveCount(0);
    const changeCard = conversation.getByTestId("note-column-made");
    await expect(changeCard).toBeVisible();
    await expect(changeCard).toContainText("Interview summary note");

    // Closing and reopening the tab preserves the exact written content.
    await closeActiveTab(window);
    await openNote(window, noteA);
    await expectNoteARealContent();

    // (c): <<note ¶end+>> appends below existing text while User types above, sends closing line
    // after <</note>> to the conversation, and one Undo removes the entire writing cleanly.
    const noteB = await writeNote(
      window,
      "Undo writing note",
      [{ text: "Original paragraph that must remain." }],
      { folderId },
    );
    await openNote(window, noteB);
    await setScenario({
      stages: [
        {
          chunks: [
            "<<note ¶end+>>\n## Added findings\n\n",
            "- First finding from the transcripts.\n- Second finding from the transcripts.\n\n",
            "| Item | Value |\n| --- | --- |\n| Count | 10 |\n",
          ],
        },
        {
          waitStep: 1,
          chunks: ["<</note>>\nAdded the findings at the end of the note."],
        },
      ],
    });
    await sendAsk(window, "Add the findings to this Note");
    const undoDraft = frontMind(window).getByTestId("streamed-draft");
    await expect(undoDraft).toBeVisible({ timeout: 20_000 });
    await expect(undoDraft).toContainText("Added findings");
    await expect(undoDraft).toContainText("First finding from the transcripts.");
    await stepTo(1);
    await expect(frontMind(window).getByTestId("streamed-draft")).toHaveCount(0, {
      timeout: 20_000,
    });
    await expect(frontMind(window).locator("h2", { hasText: "Added findings" })).toBeVisible({
      timeout: 20_000,
    });
    await expect(frontMind(window).locator("table")).toContainText("Count");
    await expect(
      window.locator('[data-testid="tab-group"][data-focused] [data-testid="note-ask-stop"]'),
    ).toHaveCount(0, { timeout: 20_000 });

    const undoConversation = focusedGroup.locator(
      '[data-testid="note-column"], [data-testid="note-ask-panel"]',
    );
    if (!(await undoConversation.isVisible())) {
      await pointAndClick(window, focusedGroup.getByTestId("note-ask-handle-toggle"));
    }
    await expect(undoConversation.getByTestId("note-column-reply")).toContainText(
      "Added the findings at the end of the note.",
    );
    await expect(undoConversation).not.toContainText("<<note");
    await expect(undoConversation).not.toContainText("<</note>>");

    await pointAndClick(
      window,
      frontMind(window).locator("p", { hasText: "Original paragraph that must remain." }),
    );
    await window.keyboard.press("ControlOrMeta+z");
    await expect(frontMind(window).locator("h2", { hasText: "Added findings" })).toHaveCount(0);
    await expect(frontMind(window).locator("ul")).toHaveCount(0);
    await expect(frontMind(window).locator("table")).toHaveCount(0);
    await expect(frontMind(window)).toContainText("Original paragraph that must remain.");
    await expect(frontMind(window)).not.toContainText("First finding from the transcripts.");

    // (d): Stop mid-writing (even when the program returns finished after Stop) leaves the Note
    // untouched and nothing drawn. The words already seen stay in the conversation once (without
    // the marker line), and none that came after Stop.
    const noteC = await writeNote(
      window,
      "Stop mid-writing note",
      [{ text: "Unchanged baseline sentence." }],
      { folderId },
    );
    await openNote(window, noteC);
    await setScenario({
      stages: [
        {
          chunks: [
            "<<note ¶end+>>\n## Partial heading\n\n- This half-written bullet must not land on Stop.\n",
          ],
        },
      ],
      finishStep: 99,
      finishAfterCancel: true,
      afterCancelChunk: "Trailing words after Stop must never leak.",
    });
    await sendAsk(window, "Write a long summary here");
    const stopDraft = frontMind(window).getByTestId("streamed-draft");
    await expect(stopDraft).toBeVisible({ timeout: 20_000 });
    await expect(stopDraft).toContainText("Partial heading");

    const stopBtn = window.locator(
      '[data-testid="tab-group"][data-focused] [data-testid="note-ask-stop"]',
    );
    await expect(stopBtn).toBeVisible();
    await pointAndClick(window, stopBtn);

    await expect(stopBtn).toHaveCount(0, { timeout: 20_000 });
    await expect(frontMind(window).getByTestId("streamed-draft")).toHaveCount(0);
    await expect(frontMind(window)).toContainText("Unchanged baseline sentence.");
    await expect(frontMind(window)).not.toContainText("Partial heading");
    await expect(frontMind(window)).not.toContainText("half-written bullet");

    const stopConversation = focusedGroup.locator(
      '[data-testid="note-column"], [data-testid="note-ask-panel"]',
    );
    if (!(await stopConversation.isVisible())) {
      await pointAndClick(window, focusedGroup.getByTestId("note-ask-handle-toggle"));
    }
    await expect(stopConversation).toBeVisible();
    const stoppedReply = stopConversation.getByTestId("note-column-reply").last();
    await expect(stopConversation.getByTestId("note-column-reply")).toHaveCount(2);
    await expect(stoppedReply).toContainText("Partial heading");
    await expect(stoppedReply).toContainText("This half-written bullet must not land on Stop.");
    await expect(stoppedReply).not.toContainText("<<note");
    await expect(stopConversation).not.toContainText("Trailing words after Stop");

    // Reopen Note C to confirm nothing persisted either.
    await closeActiveTab(window);
    await openNote(window, noteC);
    await expect(frontMind(window)).toContainText("Unchanged baseline sentence.");
    await expect(frontMind(window)).not.toContainText("Partial heading");
    await expect(frontMind(window).locator("h2")).toHaveCount(0);

    // (e): Refused landing (writing exceeds the single-change character limit) keeps the Note
    // untouched and places the notice line + the written text once in the conversation reply
    // without the marker line.
    const noteD = await writeNote(
      window,
      "Refused landing note",
      [{ text: "Original top line." }],
      { folderId },
    );
    await openNote(window, noteD);
    await setScenario({
      stages: [
        {
          chunks: [
            "<<note ¶end+>>\n## Saved fallback\n\n",
            `Every word of this writing survives in the reply.\n\n${"x".repeat(100_050)}`,
          ],
        },
      ],
      finishStep: 1,
    });
    await sendAsk(window, "Add an oversized summary below the top line");
    const fallbackDraft = frontMind(window).getByTestId("streamed-draft");
    await expect(fallbackDraft).toBeVisible({ timeout: 20_000 });
    await expect(fallbackDraft).toContainText("Saved fallback");

    await stepTo(1);
    await expect(
      window.locator('[data-testid="tab-group"][data-focused] [data-testid="note-ask-stop"]'),
    ).toHaveCount(0, { timeout: 20_000 });
    await expect(frontMind(window).getByTestId("streamed-draft")).toHaveCount(0);
    await expect(frontMind(window)).toContainText("Original top line.");
    await expect(frontMind(window)).not.toContainText("Saved fallback");
    await expect(frontMind(window)).not.toContainText("Every word of this writing survives");

    const fallbackConversation = focusedGroup.locator(
      '[data-testid="note-column"], [data-testid="note-ask-panel"]',
    );
    if (!(await fallbackConversation.isVisible())) {
      await pointAndClick(window, focusedGroup.getByTestId("note-ask-handle-toggle"));
    }
    await expect(fallbackConversation).toBeVisible();
    const replyEl = fallbackConversation.getByTestId("note-column-reply").last();
    await expect(replyEl).toBeVisible({ timeout: 10_000 });
    await expect(replyEl).toContainText("Could not place this in the note because it is too long.");
    await expect(replyEl).toContainText("Saved fallback");
    await expect(replyEl).toContainText("Every word of this writing survives in the reply.");
    await expect(replyEl).not.toContainText("<<note");
    const replyText = (await replyEl.innerText()) ?? "";
    expect(replyText.split("Every word of this writing survives in the reply.").length - 1).toBe(1);
  } finally {
    await app.close();
  }
});
