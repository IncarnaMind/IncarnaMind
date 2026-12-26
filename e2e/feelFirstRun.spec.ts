import { realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { SHOW_AGENT_CONNECTION } from "../src/shared/agentConnection";
import { installAgent } from "../tests/helpers/agentInstalls";
import { buildPdf } from "../tests/helpers/pdf";
import { openDocumentFromAll } from "./all";
import {
  acceptPlainTextKeys,
  addDocuments,
  createDataFolder,
  frontMind,
  interceptOpenExternal,
  interceptOpenPath,
  pointAndClick,
  removeDataFolder,
  setWindowSize,
} from "./app";
import { endFeel, startFeel } from "./feel";
import { chooseMeetings } from "./firstRunSetup";
import { installOwnAiDriverShim } from "./ownAiStandIn";

test.skip(!SHOW_AGENT_CONNECTION, "Agents are hidden while SHOW_AGENT_CONNECTION is false.");

const TIDES = buildPdf([
  { lines: ["Spring and neap tides", "Spring tides happen at new moon and at full moon."] },
  { lines: ["Harbour times", "Harbours publish the times of high water every 12 months."] },
]);

const REPORT = buildPdf([
  {
    lines: [
      "Harbour report",
      "Spring tides happen at new and full moon.",
      "Harbours publish the times of high water every 6 months.",
    ],
  },
]);

let dataDir: string;
let home: string;
let apps: string;
let bin: string;
let sources: string;
let scenarioDir: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  home = await realpath(await createDataFolder());
  apps = await realpath(await createDataFolder());
  bin = await realpath(await createDataFolder());
  sources = await createDataFolder();
  scenarioDir = await createDataFolder();
});
test.afterEach(async () => {
  for (const folder of [dataDir, home, apps, bin, sources, scenarioDir]) {
    await removeDataFolder(folder);
  }
});

test("newcomer first minutes: first-run screens, connect AI, add and check a file, open first result", async () => {
  test.setTimeout(150_000);
  await installAgent("claude-code", { applications: apps, commands: apps, home }, "command");
  await writeFile(join(home, ".claude.json"), "{}\n");
  const shim = await installOwnAiDriverShim(bin);
  await writeFile(join(sources, "Tides.pdf"), TIDES);
  await writeFile(join(sources, "Harbour report.pdf"), REPORT);

  const run = await startFeel(dataDir, "first-run", {
    firstRunSetup: true,
    home,
    agentApps: [apps],
    ownAi: shim,
    ollama: "http://127.0.0.1:9",
    decisions: "http://127.0.0.1:9",
    extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
  });
  const { app, window, feel } = run;
  await interceptOpenPath(app);
  await interceptOpenExternal(app);
  await setWindowSize(app, window, 1440, 900);
  await acceptPlainTextKeys(window);

  const panel = window.getByTestId("setup-panel");
  await expect(panel).toHaveAttribute("data-step", "work");

  await feel.step("choose what you work on", async () => {
    await chooseMeetings(window);
    await expect(panel).toHaveAttribute("data-step", "ai");
  });

  await feel.step("connect your AI", async () => {
    await pointAndClick(window, panel.getByTestId("setup-connect"));
    await expect(panel).toHaveAttribute("data-step", "meetings", { timeout: 30_000 });
  });

  await feel.step("finish setup", async () => {
    await pointAndClick(window, panel.getByTestId("setup-next"));
    await expect(panel).toHaveCount(0);
    await expect(frontMind(window)).toBeVisible();
    await expect(window.getByTestId("example-line")).toBeVisible();
  });

  await feel.step("add files", async () => {
    await addDocuments(window, [join(sources, "Tides.pdf"), join(sources, "Harbour report.pdf")]);
    await expect
      .poll(
        () =>
          window.evaluate(async () => {
            const docs = await (
              globalThis as unknown as { incarnamind: CoreBridge }
            ).incarnamind.listDocuments();
            return ["Tides", "Harbour report"].every((name) =>
              docs.some((each) => each.name === name && each.status === "ready"),
            );
          }),
        { timeout: 30_000 },
      )
      .toBe(true);
  });

  await feel.step("open and check the file", async () => {
    await openDocumentFromAll(window, "Harbour report");
    const check = window.getByTestId("file-check").getByTestId("note-check");
    await expect(check).toHaveAttribute("data-state", "check");
    await pointAndClick(window, check);
    await expect(check).toHaveAttribute("data-state", "look", { timeout: 30_000 });
    await expect(window.getByTestId("file-check-card")).toBeVisible();
  });

  await feel.step("open the first result", async () => {
    await window.keyboard.press("Escape");
    await expect(window.getByTestId("file-check-card")).toBeHidden();
    const mark = window
      .getByTestId("file-check-marks")
      .getByTestId("claim-mark")
      .and(window.locator('[data-check="contradicted"]'));
    await expect(mark).toBeVisible();
    await pointAndClick(window, mark);
    await expect(window.getByTestId("claim-card")).toBeVisible();
  });

  await feel.step("close the result", async () => {
    await window.keyboard.press("Escape");
    await expect(window.getByTestId("claim-card")).toBeHidden();
  });

  await endFeel(run);
});
