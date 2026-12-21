import { chmod, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { ALL_SHARED_ID, type CoreBridge } from "../src/core/api";
import { SHOW_AGENT_CONNECTION } from "../src/shared/agentConnection";
import {
  acceptPlainTextKeys,
  createDataFolder,
  dismissChatSetup,
  firstTranscriptLine,
  frontMind,
  launchApp,
  pointAndClick,
  recordMeeting,
  removeDataFolder,
  setWindowSize,
  stopMeeting,
  transcriptSaved,
} from "./app";

test.skip(!SHOW_AGENT_CONNECTION, "Your AI is hidden while SHOW_AGENT_CONNECTION is false.");
test.skip(process.platform === "win32", "The ACP stand-in starts from a shell script.");

let dataDir: string;
let home: string;
let bin: string;

const scenarioPath = () => join(bin, "scenario.json");
const stepTo = (n: number) => writeFile(`${scenarioPath()}.step`, String(n));
const setScenario = async (scenario: Record<string, unknown>) => {
  await stepTo(0);
  await writeFile(scenarioPath(), JSON.stringify(scenario));
};

test.beforeEach(async () => {
  dataDir = await createDataFolder();
  home = await realpath(await createDataFolder());
  bin = await realpath(await createDataFolder());
  const fixture = join(__dirname, "fixtures", "fakeAcpReplyWriting.mjs");
  await writeFile(
    join(bin, "fake-acp"),
    `#!/bin/sh\nexec "${process.execPath}" "${fixture}" "$@"\n`,
  );
  await chmod(join(bin, "fake-acp"), 0o755);
});

test.afterEach(async () => {
  for (const folder of [dataDir, home, bin]) await removeDataFolder(folder);
});

// protects=#4864: with a name set in Settings, Write notes shows the name in the Note and never shows a placeholder brace while the text is being written
test("Write notes with a name set shows the name in the Note and never shows a brace while streaming (#4864)", async () => {
  test.setTimeout(120_000);
  const { app, window } = await launchApp(dataDir, {
    home,
    extraEnv: {
      INCARNAMIND_TEST_CUSTOM_ACP: "1",
      INCARNAMIND_REPLY_WRITE_SCENARIO_FILE: scenarioPath(),
    },
  });
  try {
    await setWindowSize(app, window, 1440, 900);
    await acceptPlainTextKeys(window);
    await dismissChatSetup(window);

    const customBin = join(bin, "fake-acp");
    await window.evaluate(
      async ({ cmd, allId }) => {
        const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        await bridge.updateSettings({ user: { authorName: "Dana" } });
        await bridge.setAgentsEnabled(true);
        const set = await bridge.setCustomAcpCommand(cmd);
        if (set.result.kind !== "ready") {
          throw new Error(`setCustomAcpCommand failed: ${set.result.kind}`);
        }
        const pairing = set.settings.pairings.find((each) => each.client === "custom-acp");
        if (!pairing) throw new Error("custom-acp pairing not created");
        await bridge.updateAgent(pairing.id, { folderIds: [allId], propose: true });
      },
      { cmd: JSON.stringify(customBin), allId: ALL_SHARED_ID },
    );

    await recordMeeting(window);
    await firstTranscriptLine(window);
    await stopMeeting(window);
    await transcriptSaved(window);

    // Pause right in the middle of "{{m" so we can assert no brace renders while streaming.
    await setScenario({
      stages: [
        {
          chunks: ["<<note ¶0+>>\n## Summary\n\n- ", "{", "{", "m"],
        },
        {
          waitStep: 1,
          chunks: ["e", "}", "}", " will send the draft.\n- ", "{{", "me}}", "会发草稿。\n"],
        },
      ],
      finishStep: 2,
    });

    // Observe every DOM mutation in the Note editor during Write notes for any stray brace.
    await window.evaluate(() => {
      const seenBraces: string[] = [];
      (globalThis as unknown as { __seenBraces?: string[] }).__seenBraces = seenBraces;
      const root = document.querySelector('[data-testid="mind-editor"]');
      const check = () => {
        const text = root?.textContent ?? "";
        if (text.includes("{") || text.includes("}")) seenBraces.push(text);
      };
      if (root) {
        const observer = new MutationObserver(check);
        observer.observe(root, { childList: true, subtree: true, characterData: true });
        (globalThis as unknown as { __braceObserver?: MutationObserver }).__braceObserver =
          observer;
      }
      check();
    });

    const writeNotes = window.getByTestId("meeting-write-notes");
    await expect(writeNotes).toBeVisible({ timeout: 30_000 });
    await pointAndClick(window, writeNotes);

    const draft = frontMind(window).getByTestId("streamed-draft");
    await expect(draft).toBeVisible({ timeout: 20_000 });
    await expect(draft).toContainText("Summary");
    await expect(draft).not.toContainText("{");
    await expect(draft).not.toContainText("}");

    // Release the rest of the placeholder and wait for the Note to land.
    await stepTo(1);
    await expect(draft).toContainText("Dana will send the draft.", { timeout: 15_000 });
    await expect(draft).toContainText("Dana 会发草稿。", { timeout: 15_000 });
    await expect(draft).not.toContainText("{");

    await stepTo(2);
    const editor = frontMind(window).getByTestId("mind-editor");
    await expect(editor).toContainText("Dana will send the draft.", { timeout: 20_000 });
    await expect(editor).toContainText("Dana 会发草稿。", { timeout: 20_000 });
    await expect(editor).not.toContainText("{");
    await expect(editor).not.toContainText("}");

    const seenBraces = await window.evaluate(() => {
      const win = globalThis as unknown as {
        __seenBraces?: string[];
        __braceObserver?: MutationObserver;
      };
      win.__braceObserver?.disconnect();
      return win.__seenBraces ?? [];
    });
    expect(seenBraces).toEqual([]);
  } finally {
    await app.close();
  }
});
