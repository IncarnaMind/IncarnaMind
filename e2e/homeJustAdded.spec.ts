import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { translate } from "../src/shared/i18n";
import { paragraph, wordFile } from "../tests/helpers/word";
import {
  acceptPlainTextKeys,
  createDataFolder,
  dismissChatSetup,
  interceptOpenDialog,
  launchApp,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "./app";
import { connectOwnAiStandIn, installOwnAiDriverShim, writeOwnAiCheckConfig } from "./ownAiStandIn";

/*
 * Home just-added row: under Home's three buttons, one quiet row names how many Documents were
 * just added, offers Check "<name>" for one draft or Check a file… for several, and always ends
 * with quiet Show them (查看). HomeNextStep gives way while it stands. Opening anything, starting
 * a check, Undo, or closing the app clears it.
 */

const REPORT = wordFile({
  body: [
    paragraph("Harbour report", { style: "Heading1" }),
    paragraph("The ferry carried 412,000 passengers in 2025."),
  ].join(""),
});
const MEMO = wordFile({
  body: [
    paragraph("Operations memo", { style: "Heading1" }),
    paragraph("Berth 3 opened in May."),
  ].join(""),
});
const FACTS = "# Harbour facts\n\nThe ferry carried 214,000 passengers in 2025.\n";
const RAMPS = "# Ramps\n\nMost freight vans use the south ramp.\n";

let dataDir: string;
let sources: string;
let bin: string;
let scenario: string;

test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await createDataFolder();
  bin = await createDataFolder();
  scenario = await createDataFolder();
});

test.afterEach(async () => {
  for (const folder of [dataDir, sources, bin, scenario]) await removeDataFolder(folder);
});

for (const language of ["en", "zh-CN"] as const) {
  test(`Home shows one just-added row for one draft, several drafts, and sources only, and clears on open, check, Undo, and restart (${language})`, async () => {
    test.setTimeout(180_000);
    await writeFile(join(sources, "Harbour report.docx"), REPORT);
    await writeFile(join(sources, "Operations memo.docx"), MEMO);
    await writeFile(join(sources, "Harbour facts.md"), FACTS);
    await writeFile(join(sources, "Ramps.md"), RAMPS);
    await writeOwnAiCheckConfig(scenario, {
      truth: [
        {
          match: "412,000",
          verdict: "contradicted",
          sourceQuote: "214,000 passengers",
          change: { replace: "412,000", with: "214,000" },
        },
        { match: "", verdict: "nothing to check" },
      ],
    });

    const shim = await installOwnAiDriverShim(bin);
    const launch = () =>
      launchApp(dataDir, {
        ownAi: shim,
        extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenario },
      });

    let { app, window } = await launch();
    try {
      await setWindowSize(app, window, 1280, 800);
      await acceptPlainTextKeys(window);
      await dismissChatSetup(window);
      await setLanguage(window, language);
      await connectOwnAiStandIn(window);

      const t = (key: Parameters<typeof translate>[1], params = {}) =>
        translate(language, key, params);
      const goHome = () => window.getByTestId("sidebar-home").click();
      const addFiles = async (names: string[]) => {
        await interceptOpenDialog(
          app,
          names.map((name) => join(sources, name)),
        );
        await pointAndClick(window, window.getByTestId("home-add-files"));
      };

      await goHome();
      const row = window.getByTestId("home-just-added");

      // 1. One draft + source -> count + Check "<draft>" + Show them, and never HomeNextStep beside it.
      await addFiles(["Harbour report.docx", "Harbour facts.md"]);
      await expect(row).toBeVisible({ timeout: 20_000 });
      await expect(row.getByTestId("home-just-added-count")).toHaveText(
        t("undo.documentsAdded", { count: "2" }),
      );
      await expect(row.getByTestId("home-just-added-check")).toHaveText(
        t("undo.checkAdded", { name: "Harbour report" }),
      );
      await expect(row.getByTestId("home-just-added-show")).toHaveText(t("home.justAdded.show"));
      await expect(window.getByTestId("home-next-step")).toHaveCount(0);

      // 2. Undo removes the added files and clears Home's row.
      await pointAndClick(window, window.getByTestId("undo-action"));
      await expect(row).toHaveCount(0, { timeout: 15_000 });

      // 3. Only sources added -> count + Show them, no Check button.
      await addFiles(["Harbour facts.md", "Ramps.md"]);
      await expect(row).toBeVisible({ timeout: 20_000 });
      await expect(row.getByTestId("home-just-added-count")).toHaveText(
        t("undo.documentsAdded", { count: "2" }),
      );
      await expect(row.getByTestId("home-just-added-check")).toHaveCount(0);
      await expect(row.getByTestId("pick-added-to-check")).toHaveCount(0);
      await expect(row.getByTestId("home-just-added-show")).toHaveText(t("home.justAdded.show"));
      await expect(window.getByTestId("home-next-step")).toHaveCount(0);

      // 4. Show them opens All on the files just added, and returning Home shows the row cleared.
      await pointAndClick(window, row.getByTestId("home-just-added-show"));
      await expect(window.getByTestId("all-page")).toBeVisible({ timeout: 15_000 });
      await expect(window.getByText("Harbour facts")).toBeVisible();
      await expect(window.getByText("Ramps")).toBeVisible();
      await goHome();
      await expect(row).toHaveCount(0);

      // 5. Several Word files -> Check a file… menu + Show them, and starting a check clears it.
      await addFiles(["Harbour report.docx", "Operations memo.docx"]);
      await expect(row).toBeVisible({ timeout: 20_000 });
      await expect(row.getByTestId("home-just-added-count")).toHaveText(
        t("undo.documentsAdded", { count: "2" }),
      );
      const pick = row.getByTestId("pick-added-to-check");
      await expect(pick).toHaveText(t("undo.checkOneAdded"));
      await expect(row.getByTestId("home-just-added-show")).toHaveText(t("home.justAdded.show"));
      await expect(window.getByTestId("home-next-step")).toHaveCount(0);

      await pointAndClick(window, pick);
      const menu = window.getByRole("menu", { name: t("undo.checkOneAdded") });
      await expect(menu.getByRole("menuitem", { name: /Harbour report/ })).toBeVisible();
      await expect(menu.getByRole("menuitem", { name: /Operations memo/ })).toBeVisible();
      await pointAndClick(window, menu.getByRole("menuitem", { name: /Harbour report/ }));
      await expect(window.getByTestId("file-check").getByTestId("note-check")).toHaveAttribute(
        "data-state",
        "look",
        { timeout: 60_000 },
      );
      await window.keyboard.press("Escape");
      await goHome();
      await expect(row).toHaveCount(0);
      await expect(window.getByTestId("home-next-step")).toHaveAttribute("data-step", "look");

      // 6. Restarting the app clears a waiting just-added row.
      await writeFile(join(sources, "Extra.md"), "# Extra\n\nNotes.\n");
      await addFiles(["Extra.md"]);
      await expect(row).toBeVisible({ timeout: 20_000 });
      await app.close();

      ({ app, window } = await launch());
      await setWindowSize(app, window, 1280, 800);
      await goHome();
      await expect(window.getByTestId("home-just-added")).toHaveCount(0);
    } finally {
      await app.close();
    }
  });
}
