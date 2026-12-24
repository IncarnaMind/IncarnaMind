import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import {
  createDataFolder,
  dismissChatSetup,
  forceQuit,
  frontMind,
  launchApp,
  newMind,
  noteAskBox,
  pointAndClick,
  removeDataFolder,
} from "./app";
import { connectOwnAiStandIn, installOwnAiDriverShim, writeOwnAiScenario } from "./ownAiStandIn";

let folders: string[];
test.beforeEach(async () => {
  folders = await Promise.all(Array.from({ length: 4 }, () => createDataFolder()));
});
test.afterEach(async () => {
  for (const folder of folders) await removeDataFolder(folder);
});

const runs = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

// protects=an AI program still at a question when IncarnaMind was ended by force is ended at the next start, on Windows too, where the command that started it has ended by then; fails_when=the next start leaves it running (#5168)
test("the AI program a forced end left at its question ends at the next start", async () => {
  const [data = "", home = "", bin = "", ai = ""] = folders;
  const options = {
    home,
    ownAi: await installOwnAiDriverShim(bin),
    extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: ai },
  };
  await writeOwnAiScenario(ai, { mode: "plain-reply", gated: true, key: "left" });
  const { app, window } = await launchApp(data, options);
  await dismissChatSetup(window);
  await connectOwnAiStandIn(window);
  await newMind(window);
  await expect(frontMind(window)).toBeVisible();
  await pointAndClick(window, noteAskBox(window).getByTestId("note-ask-input"));
  await window.keyboard.type("What do the tide tables say?");
  await window.keyboard.press("Enter");
  await expect(window.getByTestId("note-ask-stop").first()).toBeVisible({ timeout: 20_000 });
  let program = 0;
  await expect
    .poll(async () => {
      program = Number(await readFile(join(ai, "pid.left"), "utf8").catch(() => 0));
      return program;
    })
    .toBeGreaterThan(0);
  // Notes of what runs are taken every two seconds.
  await window.waitForTimeout(3_000);
  const main = await app.evaluate(() => process.pid);
  // On Windows the program holds the app's output, so the app counts as closed only once it ends.
  void forceQuit(app);
  await expect.poll(() => runs(main)).toBe(false);
  expect(runs(program)).toBe(true);

  const again = await launchApp(data, options);
  await expect.poll(() => runs(program), { timeout: 40_000 }).toBe(false);
  await again.app.close();
});
