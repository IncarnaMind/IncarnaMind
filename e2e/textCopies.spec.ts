import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { agreement, draft, firstClauses, type Language } from "../tests/helpers/sameTextAgreements";
import { printedPdf, wordOf } from "../tests/helpers/sameTextFiles";
import { documentInAll, openAll } from "./all";
import {
  addDocuments,
  createDataFolder,
  dismissChatSetup,
  launchApp,
  motionSettled,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "./app";
import {
  assertNoBuiltInChatModel,
  connectOwnAiStandIn,
  installOwnAiDriverShim,
} from "./ownAiStandIn";

/*
 * A file's Check (#2216, #4170): a PDF of the Word file being checked, also in the Library, holds the
 * same text in other bytes. It is never the check's evidence, and a claim's card names it with
 * its reason. The own-AI stand-in (e2e/stress/noteOwnAiDriver.mjs) supports a claim only when a line of a
 * Document it is handed shares three words with it, and the other Document shares none.
 * Set INCARNAMIND_SCREENSHOTS to a folder to also save screenshots.
 */

const SCREENSHOTS = process.env.INCARNAMIND_SCREENSHOTS;
const screenshot = async (window: Page, name: string) => {
  if (!SCREENSHOTS) return;
  await motionSettled(window);
  await window.screenshot({ path: join(SCREENSHOTS, `${name}.png`) });
};

const TIDES = "# Tides\n\nSpring tides happen at new moon and at full moon.\n";

const CASES: readonly {
  language: Language;
  ui: "en" | "zh-CN";
  name: string;
  copy: string;
  line: string;
  older: string;
  shared: string;
  counted: string;
}[] = [
  {
    language: "en",
    ui: "en",
    name: "Services Agreement",
    copy: "Services Agreement (signed)",
    line: "Also in “Services Agreement (signed)”, which holds nearly all of the checked document’s text: not counted",
    older: "Services Agreement (first draft)",
    shared:
      "Also in “Services Agreement (first draft)”, which you checked and which shares much of this text: not counted",
    counted: "“Services Agreement (first draft)” counts as evidence now",
  },
  {
    language: "zh",
    ui: "zh-CN",
    name: "技术服务合同",
    copy: "技术服务合同（签署版）",
    line: "也出现在“技术服务合同（签署版）”（包含正在核对的文档的几乎全部文字）中，未计为依据",
    older: "技术服务合同（初稿）",
    shared: "也出现在“技术服务合同（初稿）”（你核对过，且与这份文档有大量相同文字）中，未计为依据",
    counted: "已将“技术服务合同（初稿）”计为依据",
  },
];

let dataDir: string;
let sources: string;
let ownBin: string;
let scenarioDir: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await createDataFolder();
  ownBin = await createDataFolder();
  scenarioDir = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(sources);
  await removeDataFolder(ownBin);
  await removeDataFolder(scenarioDir);
});

/** Opens the file named `name`, not `other`, from All, and checks it to the end. */
async function checkFile(window: Page, name: string, other: string): Promise<void> {
  await openAll(window);
  await pointAndClick(
    window,
    documentInAll(window, name).filter({ hasNotText: other }).getByTestId("all-open"),
  );
  await expect(window.getByTestId("viewer-title")).toHaveText(name);
  const check = window.getByTestId("file-check").getByTestId("note-check");
  await expect(check).toHaveAttribute("data-state", "check");
  await pointAndClick(window, check);
  await expect(check).not.toHaveAttribute("data-state", /^(check|checking)$/, { timeout: 60_000 });
}

for (const each of CASES) {
  test(`Check a Word file whose PDF is in the Library: the PDF is left out and named on the claim's card (${each.language})`, async () => {
    const file = firstClauses(agreement(each.language), 1);
    const word = join(sources, `${each.name}.docx`);
    const pdf = join(sources, `${each.copy}.pdf`);
    const tides = join(sources, "Tides.md");
    await writeFile(word, wordOf(file, each.language));
    await writeFile(pdf, printedPdf([file], each.language).bytes);
    await writeFile(tides, TIDES);
    const claude = await installOwnAiDriverShim(ownBin);
    const { app, window } = await launchApp(dataDir, {
      ownAi: claude,
      extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
    });
    try {
      await dismissChatSetup(window);
      await setLanguage(window, each.ui);
      await connectOwnAiStandIn(window);
      await assertNoBuiltInChatModel(window);
      await setWindowSize(app, window, 1440, 900);
      await addDocuments(window, [pdf, tides, word]);

      await checkFile(window, each.name, each.copy);

      // Its own PDF never supports the file's claims: none is supported, and each is unsupported.
      const marks = window.getByTestId("file-check-marks").getByTestId("claim-mark");
      await expect(marks.and(window.locator('[data-check="supported"]'))).toHaveCount(0);
      const unsupported = marks.and(window.locator('[data-check="unsupported"]'));
      await expect(unsupported.first()).toBeVisible();
      await window.keyboard.press("Escape");
      await pointAndClick(window, unsupported.first());
      const claimCard = window.getByTestId("claim-card");
      await expect(claimCard).toBeVisible();
      await expect(claimCard.getByTestId("claim-left-out")).toHaveText(each.line);
      await screenshot(window, `same-text-${each.language}`);
    } finally {
      await app.close();
    }
  });

  test(`Check a file after its earlier draft was checked: the draft is left out until Count it (${each.language})`, async () => {
    const files = [each.older, each.name, "Tides"].map((name) =>
      join(sources, name === "Tides" ? "Tides.md" : `${name}.docx`),
    );
    const [older, newer, tides] = files as [string, string, string];
    await writeFile(older, wordOf(firstClauses(draft(each.language, "a third"), 2), each.language));
    await writeFile(newer, wordOf(firstClauses(agreement(each.language), 2), each.language));
    await writeFile(tides, TIDES);
    const claude = await installOwnAiDriverShim(ownBin);
    const { app, window } = await launchApp(dataDir, {
      ownAi: claude,
      extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
    });
    try {
      await dismissChatSetup(window);
      await setLanguage(window, each.ui);
      await connectOwnAiStandIn(window);
      await assertNoBuiltInChatModel(window);
      await setWindowSize(app, window, 1440, 900);
      await addDocuments(window, files);
      await checkFile(window, each.older, "Tides");
      await checkFile(window, each.name, each.older);

      const marks = window.getByTestId("file-check-marks").getByTestId("claim-mark");
      await expect(marks.and(window.locator('[data-check="supported"]'))).toHaveCount(0);
      await window.keyboard.press("Escape");
      await pointAndClick(window, marks.and(window.locator('[data-check="unsupported"]')).first());
      const claimCard = window.getByTestId("claim-card");
      await expect(claimCard.getByTestId("claim-left-out")).toContainText(each.shared);
      await screenshot(window, `shared-text-${each.language}`);
      await pointAndClick(window, claimCard.getByTestId("count-it"));
      await expect(claimCard.getByTestId("claim-counted")).toHaveText(each.counted);
      await screenshot(window, `shared-text-counted-${each.language}`);
    } finally {
      await app.close();
    }
  });
}
