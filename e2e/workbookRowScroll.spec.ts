import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { xlsxOf } from "../tests/helpers/office";
import { expectDocumentStatus } from "./all";
import {
  acceptPlainTextKeys,
  addDocuments,
  createDataFolder,
  dismissChatSetup,
  documentIdOf,
  launchApp,
  newMind,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "./app";
import {
  askNoteOwnAi,
  connectOwnAiStandIn,
  installOwnAiDriverShim,
  writeOwnAiScenario,
} from "./ownAiStandIn";

/*
 * Item 6: Opening a workbook at a cited row that overhangs the view by less than its first cell
 * keeps that first cell in view instead of scrolling it out for the right-side label, and places
 * the label inside the view without covering any cited cell. A fitting row keeps scrollLeft = 0.
 */

const WORKBOOK = xlsxOf([
  {
    name: "Operations",
    rows: [
      ["Metric", "Year", "Actual", "Notes"],
      ["North Channel ferry passenger volume", 2025, "214,000 trips", "Verified turnstile count"],
      ["Ferry ticket revenue", 2025, "4.82 million EUR", "All four quarters"],
    ],
  },
  {
    name: "Summary",
    rows: [
      ["Item", "Value"],
      ["Berths", "6"],
    ],
  },
]);

type Box = { x: number; y: number; width: number; height: number };
const intersects = (a: Box, b: Box) =>
  a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;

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
  test(`opening a workbook at a cited row keeps its first cell in view and keeps the label inside the view (${language})`, async () => {
    test.setTimeout(150_000);
    const file = join(sources, "Q4 Harbour Financials.xlsx");
    await writeFile(file, WORKBOOK);
    const shim = await installOwnAiDriverShim(bin);
    const { app, window } = await launchApp(dataDir, {
      ownAi: shim,
      extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenario },
    });
    try {
      await setWindowSize(app, window, 1280, 800);
      await acceptPlainTextKeys(window);
      await dismissChatSetup(window);
      await setLanguage(window, language);
      await connectOwnAiStandIn(window);
      await addDocuments(window, [file]);
      await expectDocumentStatus(window, undefined, "ready", { timeout: 30_000 });

      const docId = await documentIdOf(window, "Q4 Harbour Financials");
      await writeOwnAiScenario(scenario, {
        mode: "cite-script",
        entries: [
          { docId, quoteMatch: "214,000 trips", text: "Passenger volume {{H}}." },
          { docId, quoteMatch: "Berths", text: "Active berths {{H}}." },
        ],
      });
      await newMind(window);
      await askNoteOwnAi(window, "Cite the passenger volume and berth count.");
      const chips = window.getByTestId("mind-editor").getByTestId("citation-chip");
      await expect(chips).toHaveCount(2, { timeout: 30_000 });

      // 1. Operations row 2 in split view: A2:D2 + label exceeds the pane, so the label must not
      // push A2 out of view, and the mark must sit inside the view over no cited cell.
      await chips.nth(0).focus();
      await pointAndClick(window, window.getByTestId("citation-card").getByTestId("citation-open"));
      const grid = window.getByTestId("viewer").getByTestId("viewer-grid");
      const mark = window.getByTestId("viewer").getByTestId("viewer-quote-mark");
      await expect(grid.locator('td[data-ref="A2"]')).toBeVisible({ timeout: 15_000 });
      await expect(mark).toBeVisible();
      await expect(async () => {
        const geometry = await grid.evaluate((element) => {
          const outer = element.getBoundingClientRect();
          const numbers = element.querySelector("tbody th")?.getBoundingClientRect().width ?? 0;
          const body = {
            left: outer.left + numbers,
            right: outer.left + element.clientWidth,
          };
          const a2 = element.querySelector('td[data-ref="A2"]')?.getBoundingClientRect();
          const d2 = element.querySelector('td[data-ref="D2"]')?.getBoundingClientRect();
          const cited = [...element.querySelectorAll("td[data-quote-highlight]")].map((cell) => {
            const rect = cell.getBoundingClientRect();
            return { x: rect.left, y: rect.top, width: rect.width, height: rect.height };
          });
          return {
            body,
            a2: a2 ? { left: a2.left, right: a2.right, width: a2.width } : null,
            d2: d2 ? { left: d2.left, right: d2.right } : null,
            cited,
          };
        });
        const markBox = await mark.boundingBox();
        expect(geometry.a2).not.toBeNull();
        expect(geometry.d2).not.toBeNull();
        expect(markBox).not.toBeNull();
        if (!geometry.a2 || !geometry.d2 || !markBox) return;
        // First cell (A2) stays visibly in view (never pushed to a sliver by the right-side label).
        const visibleA2 =
          Math.min(geometry.a2.right, geometry.body.right) -
          Math.max(geometry.a2.left, geometry.body.left);
        expect(visibleA2).toBeGreaterThan(geometry.a2.width * 0.5);
        // Right end of the row (D2) stays in view.
        expect(geometry.d2.right).toBeLessThanOrEqual(geometry.body.right + 1);
        // Label sits inside the view and covers no cited cell.
        expect(markBox.x).toBeGreaterThanOrEqual(geometry.body.left - 1);
        expect(markBox.x + markBox.width).toBeLessThanOrEqual(geometry.body.right + 1);
        expect(geometry.cited.filter((each) => intersects(markBox, each))).toEqual([]);
      }).toPass();

      // 2. Narrow Summary row: both row and label fit with zero horizontal scroll.
      await window.getByTestId("mind-tab").first().click();
      await chips.nth(1).focus();
      await pointAndClick(window, window.getByTestId("citation-card").getByTestId("citation-open"));
      await expect(grid.locator('td[data-ref="A2"]')).toHaveText("Berths", { timeout: 15_000 });
      await expect(mark).toBeVisible();
      const narrow = await grid.evaluate((element) => ({
        scrollLeft: element.scrollLeft,
        a2Left: element.querySelector('td[data-ref="A2"]')?.getBoundingClientRect().left ?? -1,
      }));
      expect(narrow.scrollLeft).toBe(0);
      expect(narrow.a2Left).toBeGreaterThan(0);
    } finally {
      await app.close();
    }
  });
}
