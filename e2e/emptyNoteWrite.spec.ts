import { realpath } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { SHOW_AGENT_CONNECTION } from "../src/shared/agentConnection";
import {
  createDataFolder,
  dismissChatSetup,
  frontMind,
  newMind,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "./app";
import {
  askNoteOwnAi,
  connectOwnAiStandIn,
  launchWithOwnAi,
  writeOwnAiScenario,
} from "./ownAiStandIn";

/*
 * Asked to write in a new, empty Note with no name yet, the User's own AI writes
 * there (#1212): the request carries the untitled Note's id and empty-note
 * instructions so it writes straight in without refusing, in English and Chinese.
 */

test.skip(!SHOW_AGENT_CONNECTION, "Your AI is hidden while SHOW_AGENT_CONNECTION is false.");

const CASES = [
  {
    name: "English",
    language: "en" as const,
    driverLang: "en" as const,
    request: "Write a brief summary of this agreement.",
    refusal: "No Note is open",
    expected: "Seattle Hub corridor 1 delivered strong quarterly freight volume",
  },
  {
    name: "Chinese",
    language: "zh-CN" as const,
    driverLang: "zh" as const,
    request: "写一份简要总结。",
    refusal: "没有打开的笔记",
    expected: "西雅图枢纽第 1 条航线季度货运量保持强劲增长",
  },
] as const;

let dataDir: string;
let homeDir: string;
let scenarioDir: string;

test.beforeEach(async () => {
  dataDir = await createDataFolder();
  homeDir = await realpath(await createDataFolder());
  scenarioDir = await realpath(await createDataFolder());
});

test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(homeDir);
  await removeDataFolder(scenarioDir);
});

for (const each of CASES) {
  test(`a request to write in a new, empty, unnamed Note writes there (${each.name})`, async () => {
    const { app, window } = await launchWithOwnAi(dataDir, {
      home: homeDir,
      extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
    });
    try {
      await setWindowSize(app, window, 1440, 900);
      await dismissChatSetup(window);
      await connectOwnAiStandIn(window);
      await setLanguage(window, each.language);
      await newMind(window);

      await writeOwnAiScenario(scenarioDir, {
        mode: "three-point-summary",
        lang: each.driverLang,
      });
      await askNoteOwnAi(window, each.request, { openReply: true });

      const reply = window.getByTestId("note-column-reply").last();
      await expect(reply).not.toContainText(each.refusal);
      await expect(frontMind(window).getByTestId("mind-editor")).toContainText(each.expected);
    } finally {
      await app.close();
    }
  });
}
