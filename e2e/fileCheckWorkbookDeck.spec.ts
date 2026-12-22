import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import {
  deck,
  OPERATIONS,
  STATION_COSTS,
  SURVEY,
  WRONG_SENTENCE,
  WRONG_SHARE,
  workbook,
} from "../tests/helpers/bikeShare";
import { openDocumentFromAll } from "./all";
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
import { connectOwnAiStandIn, installOwnAiDriverShim, writeOwnAiCheckConfig } from "./ownAiStandIn";

/**
 * A workbook and a deck checked against what they were written from: the card lists each mistake
 * with the figure that is wrong, and nothing that only names a row. The scripted AI finds what
 * TRUTH says and calls anything else it is asked "not found". Set INCARNAMIND_SCREENSHOTS to a
 * folder to keep a picture of each card.
 */
const SCREENSHOTS = process.env.INCARNAMIND_SCREENSHOTS;
const screenshot = async (window: Page, name: string) => {
  if (!SCREENSHOTS) return;
  await motionSettled(window);
  await window.screenshot({ path: join(SCREENSHOTS, `${name}.png`) });
};

const supported = (match: string, sourceQuote: string) => ({
  match,
  verdict: "supported",
  sourceQuote,
});
const contradicted = (match: string, sourceQuote: string) => ({
  match,
  verdict: "contradicted",
  sourceQuote,
});
const FIRST_HALF = "The first quarter had 12,100 trips and the second quarter had 24,600 trips.";
const SECOND_HALF = "The third quarter had 30,900 trips and the fourth quarter had 16,700 trips.";
const TRUTH = [
  ...[
    "Bike share: the first year",
    "In short",
    "Trips by quarter",
    "What riders say",
    "What the stations cost",
    "Running costs",
    "What riders ask for",
    "Next year",
    "Thank you",
  ].map((match) => ({ match, verdict: "nothing to check" })),
  supported("12,100", FIRST_HALF),
  supported("24,600", FIRST_HALF),
  supported("16,700", SECOND_HALF),
  supported("Q1: 12100", FIRST_HALF),
  supported("48,500", "48500"),
  supported("39,800", "39800"),
  supported("44,200", "44200"),
  supported("52,000", "52000"),
  { match: "We recommend", verdict: "own view" },
  supported("Four stations opened", "Railway Station was the most expensive station to build."),
  contradicted("39,900", SECOND_HALF),
  contradicted(WRONG_SENTENCE, "Railway Station was the most expensive station to build."),
  contradicted(WRONG_SHARE, "72% of riders were satisfied with the scheme."),
  contradicted("194,500", "184500"),
];

const SLIDE = { en: "Slide", "zh-CN": "第" } as const;

let folders: string[];
test.beforeEach(async () => {
  folders = await Promise.all(Array.from({ length: 4 }, () => createDataFolder()));
});
test.afterEach(async () => {
  await Promise.all(folders.map(removeDataFolder));
});

/** Opens the file from All, checks it, and returns the rows its card lists. */
async function checkedRows(window: Page, name: string): Promise<Locator> {
  await openDocumentFromAll(window, name);
  const check = window.getByTestId("file-check").getByTestId("note-check");
  await expect(check).toHaveAttribute("data-state", "check");
  await pointAndClick(window, check);
  await expect(check).toHaveAttribute("data-state", "look", { timeout: 30_000 });
  const card = window.getByTestId("file-check-card");
  await expect(card).toBeVisible();
  return card.getByTestId("file-check-item");
}

for (const language of ["en", "zh-CN"] as const) {
  test(`a workbook and a deck (${language}): the card names each wrong figure, and a total's label is not a claim`, async () => {
    const [dataDir = "", sources = "", ownBin = "", scenarioDir = ""] = folders;
    const files = {
      "Operations report 2025.pdf": OPERATIONS,
      "Rider survey 2025.pdf": SURVEY,
      "Station costs.xlsx": STATION_COSTS,
      "Bike share budget.xlsx": workbook(),
      "Bike share first year.pptx": deck(),
    };
    for (const [name, bytes] of Object.entries(files)) await writeFile(join(sources, name), bytes);
    await writeOwnAiCheckConfig(scenarioDir, { truth: TRUTH });
    const { app, window } = await launchApp(dataDir, {
      ownAi: await installOwnAiDriverShim(ownBin),
      extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
    });
    try {
      await dismissChatSetup(window);
      await setWindowSize(app, window, 1440, 900);
      await setLanguage(window, language);
      await connectOwnAiStandIn(window);
      await addDocuments(
        window,
        Object.keys(files).map((name) => join(sources, name)),
      );

      const cells = await checkedRows(window, "Bike share budget");
      await expect(cells).toHaveText(["Q3 · Trips39,900", `Stations · Note${WRONG_SENTENCE}`]);
      await screenshot(window, `workbook-${language}`);

      const lines = await checkedRows(window, "Bike share first year");
      await expect(lines).toHaveText(
        [WRONG_SHARE, "All stations · 194,500", WRONG_SENTENCE].map(
          (words) => new RegExp(`^${SLIDE[language]}.*${words.replaceAll(".", "\\.")}$`),
        ),
      );
      await screenshot(window, `deck-${language}`);
      await pointAndClick(window, lines.nth(1));
      await expect(window.locator('[data-testid="viewer-slide"][data-slide="5"]')).toBeInViewport();
    } finally {
      await app.close();
    }
  });
}
