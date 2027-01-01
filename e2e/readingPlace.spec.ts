/**
 * The User comes back where they were (#5129): a Note, and a Document of each kind of view, is
 * at the place it was left when another tab has shown meanwhile, and after a quit.
 */
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { xlsxOf } from "../tests/helpers/office";
import { buildPdf } from "../tests/helpers/pdf";
import { openFromAll } from "./all";
import {
  addDocuments,
  coreOf,
  createDataFolder,
  dismissChatSetup,
  launchApp,
  mindWrittenBefore,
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

const line = (n: number) => `Line ${n}: the harbour has ${n + 100} moorings and a crane.`;
const lines = Array.from({ length: 120 }, (_, n) => line(n));

const SCROLLER = ".mind-scroller:visible, .viewer-backdrop:visible, .viewer-grid-scroll:visible";
/** The view's place in its tab: how far down it is, and the words at its top third. */
const placeOf = (window: Page) =>
  window
    .locator(SCROLLER)
    .first()
    .evaluate((view) => ({ top: Math.round(view.scrollTop), of: view.scrollHeight }));
const tab = (window: Page, name: string) => window.getByRole("tab", { name: new RegExp(name) });

async function scrollTo(window: Page, share: number): Promise<number> {
  const view = window.locator(SCROLLER).first();
  await view.hover();
  await expect.poll(async () => (await placeOf(window)).of).toBeGreaterThan(1500);
  await view.evaluate((element, at) => {
    element.scrollTop = element.scrollHeight * at;
  }, share);
  await expect.poll(async () => (await placeOf(window)).top).toBeGreaterThan(300);
  // The view may settle: the place kept is where it stands.
  let last = -1;
  await expect
    .poll(async () => {
      const { top } = await placeOf(window);
      const still = top === last;
      last = top;
      return still;
    })
    .toBe(true);
  return last;
}

// protects=a Note, a text file, a spreadsheet's sheet and a PDF are where they were left, with another tab shown meanwhile and after a quit; fails_when=any of them opens at its top, or a workbook at its first sheet
test("each tab comes back where it was left, after another tab and after a quit", async () => {
  const report = join(sources, "Report.md");
  const budget = join(sources, "Budget.xlsx");
  const survey = join(sources, "Survey.pdf");
  await writeFile(report, `# Report\n\n${lines.join("\n\n")}\n`);
  await writeFile(
    budget,
    xlsxOf([
      { name: "Summary", rows: [["Total", 1]] },
      { name: "Moorings", rows: lines.map((text, n) => [text, n]) },
    ]),
  );
  await writeFile(survey, buildPdf(Array.from({ length: 9 }, (_, n) => ({ lines: [line(n)] }))));

  const first = await launchApp(dataDir);
  await setWindowSize(first.app, first.window, 1100, 760);
  await dismissChatSetup(first.window);
  await addDocuments(first.window, [report, budget, survey]);
  await mindWrittenBefore(
    first.window,
    "Harbour plan",
    lines.map((note) => ({ note })),
  );

  const left: Record<string, number> = {};
  const open = async (name: string) => {
    await openFromAll(first.window, name, false);
    // Kept, as a Document opens as a preview the next one replaces.
    await (await coreOf(first.window)).evaluate(async (core) => {
      const { groups } = await core.getLayout("main");
      const tabId = groups[0]?.activeTabId;
      if (tabId) await core.changeLayout("main", { type: "keep", tabId });
    });
  };
  await open("Harbour plan");
  left["Harbour plan"] = await scrollTo(first.window, 0.6);
  await open("Report");
  left.Report = await scrollTo(first.window, 0.5);
  await open("Budget");
  await first.window.getByTestId("viewer-sheet-tab").nth(1).click();
  left.Budget = await scrollTo(first.window, 0.4);
  await open("Survey");
  left.Survey = await scrollTo(first.window, 0.55);

  const stands = async (window: Page) => {
    for (const [name, top] of Object.entries(left)) {
      await tab(window, name).click();
      const near = name === "Survey" ? 700 : 40;
      await expect
        .poll(async () => Math.abs((await placeOf(window)).top - top), { message: name })
        .toBeLessThan(near);
      if (name === "Budget")
        await expect(window.getByTestId("viewer-sheet-tab").nth(1)).toHaveAttribute(
          "aria-selected",
          "true",
        );
    }
  };
  await stands(first.window);
  await first.app.close();

  const again = await launchApp(dataDir);
  await setWindowSize(again.app, again.window, 1100, 760);
  await stands(again.window);

  // Only ids and places are kept, and a tab that closes takes its own with it.
  const kept = () =>
    again.window.evaluate(() => localStorage.getItem("incarnamind.tabPlaces.main") ?? "");
  expect(await kept()).not.toMatch(/moorings|crane|report|harbour/iu);
  const before = Object.keys(JSON.parse(await kept())).length;
  await tab(again.window, "Report").click();
  await again.window.keyboard.press("ControlOrMeta+w");
  await expect.poll(async () => Object.keys(JSON.parse(await kept())).length).toBe(before - 1);
  await again.app.close();
});
