import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { translate } from "../src/shared/i18n";
import {
  coreOf,
  createDataFolder,
  dismissChatSetup,
  launchApp,
  openSettings,
  removeDataFolder,
  setWindowSize,
} from "./app";

let dataDir: string;
let sources: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(sources);
});

const shot = async (window: Page, name: string) => {
  const folder = process.env.INCARNAMIND_RUN_CODE_EVIDENCE_DIR;
  if (folder) await window.screenshot({ path: join(folder, `${name}.png`) });
};

for (const language of ["en", "zh-CN"] as const) {
  const t = (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) =>
    translate(language, key, params);

  test(`${language}: Settings › Privacy says why the sandbox for analyses can't start, and how to fix it`, async () => {
    const launched = await launchApp(dataDir, {
      extraEnv: {
        INCARNAMIND_TEST_SANDBOX_PROBLEM: JSON.stringify({
          kind: "missing",
          packages: ["bubblewrap", "socat", "ripgrep"],
        }),
      },
    });
    const { app, window } = launched;
    try {
      await setWindowSize(app, window, 900, 700);
      await dismissChatSetup(window);
      // Opened by its English name, then shown in the language under test.
      await openSettings(window, "privacy");
      await (await coreOf(window)).evaluate(
        (bridge, chosen) => bridge.updateSettings({ user: { language: chosen } }),
        language,
      );
      const problem = window.getByTestId("code-sandbox-problem");
      await problem.scrollIntoViewIfNeeded();
      await expect(problem).toContainText(
        t("scripts.settings.problem.sandboxMissing", {
          packages: t("list.and", {
            first: language === "zh-CN" ? "bubblewrap、socat" : "bubblewrap, socat",
            last: "ripgrep",
          }),
        }),
      );
      await expect(
        problem.getByRole("button", { name: t("analysis.unavailable.noSandbox.fix") }),
      ).toBeVisible();
      await shot(window, `settings-problem-${language}`);
    } finally {
      await app.close();
    }
  });
}
