import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { translate } from "../src/shared/i18n";
import { paragraph, wordFile } from "../tests/helpers/word";
import { openDocumentFromAll } from "./all";
import {
  createDataFolder,
  dismissChatSetup,
  exportFromMenu,
  frontMind,
  launchApp,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "./app";
import {
  connectOwnAiStandIn,
  installOwnAiDriverShim,
  writeOwnAiCheckConfig,
  writeOwnAiControl,
} from "./ownAiStandIn";

/*
 * From files just added to the Word file sent on (#4956): the check offered on the add's own line,
 * the file's card, a sentence's card in a short window, and the written file's line. The scripted
 * stand-in for Claude Code checks; no model, no key.
 */

const TRIPS = "The ferry carried 412,000 passengers in 2025.";
const COST = "Dredging took 42% of annual capital spend.";
const VANS = "Every freight van uses the north ramp.";
const RAMPS = `Most freight vans use the south ramp, ${"because the north ramp floods at spring tide and the gate there stays shut until the water has gone down again, ".repeat(3)}and the rest wait.`;

const REPORT = wordFile({ body: [TRIPS, COST, VANS].map((text) => paragraph(text)).join("") });

const added = (window: Page, paths: string[]) =>
  window.getByTestId("add-documents-input").setInputFiles(paths);

let folders: string[];
let dataDir: string;
let sources: string;
let ownBin: string;
let scenarioDir: string;
test.beforeEach(async () => {
  folders = [];
  for (let n = 0; n < 4; n++) folders.push(await createDataFolder());
  [dataDir, sources, ownBin, scenarioDir] = folders as [string, string, string, string];
  await writeOwnAiCheckConfig(scenarioDir, {
    truth: [
      {
        match: "ferry carried",
        verdict: "contradicted",
        sourceQuote: "214,000 passengers",
        change: { replace: "412,000", with: "214,000" },
      },
      { match: "Dredging", verdict: "supported", sourceQuote: "42%" },
      { match: "freight van", verdict: "contradicted", sourceQuote: RAMPS },
      { match: "", verdict: "nothing to check" },
    ],
  });
  await writeFile(
    join(sources, "Harbour facts.md"),
    `# Harbour facts\n\nThe ferry carried 214,000 passengers in 2025.\n\n${COST}\n`,
  );
  await writeFile(join(sources, "Ramps.md"), `# Ramps\n\n${RAMPS}\n`);
  await writeFile(join(sources, "Harbour report.docx"), REPORT);
});
test.afterEach(async () => {
  for (const folder of folders) await removeDataFolder(folder);
});

const launched = async (language: "en" | "zh-CN") => {
  const { app, window } = await launchApp(dataDir, {
    ownAi: await installOwnAiDriverShim(ownBin),
    extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
  });
  await dismissChatSetup(window);
  await setWindowSize(app, window, 1440, 900);
  await setLanguage(window, language);
  await connectOwnAiStandIn(window);
  return { app, window };
};

const files = (...names: string[]) => names.map((name) => join(sources, name));

for (const language of ["en", "zh-CN"] as const) {
  // protects=the one Word file among those just added is checked from the add's own line against the files that came with it, its card counts the supported ones as supported, a sentence's card in a short window shows at least three lines of its quote, and the written file's line says the edits are tracked (#4956); fails_when=the line offers only Ask, a sentence reads Not found for a file still being read, "35 supported" turns into "not yet cited", the quote is squeezed to nothing, or the export doesn't say what it did
  test(`the Word file among those added is checked in one press, corrected and written back (${language})`, async () => {
    test.setTimeout(180_000);
    const output = join(sources, "Exports");
    await mkdir(output);
    const { app, window } = await launched(language);
    try {
      await window.evaluate(async (path) => {
        const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        await bridge.setOutputLocation(path);
      }, output);
      await added(window, files("Harbour facts.md", "Ramps.md", "Harbour report.docx"));
      const line = window.getByTestId("undo-line");
      const check = line.getByTestId("check-added-document");
      await expect(check).toHaveText(
        translate(language, "undo.checkAdded", { name: "Harbour report" }),
      );
      await expect(line.getByTestId("ask-added-documents")).toHaveCount(0);
      await pointAndClick(window, check);

      const button = window.getByTestId("file-check").getByTestId("note-check");
      await expect(button).toHaveAttribute("data-state", "look", { timeout: 60_000 });
      await expect(button).toContainText("2");
      const card = window.getByTestId("file-check-card");
      if (!(await card.isVisible())) await pointAndClick(window, button);
      await expect(card.getByTestId("file-health-supported")).toContainText("1");
      await expect(card.getByTestId("file-health-notYetCited")).toHaveCount(0);
      await pointAndClick(window, card.getByTestId("file-check-edit-as-note"));

      const note = frontMind(window);
      const wrong = note.locator('[data-testid="claim-mark"][data-check="contradicted"]');
      await expect(wrong).toHaveCount(2);
      await setWindowSize(app, window, 900, 560);
      await pointAndClick(window, wrong.last());
      const quote = window.getByTestId("claim-card").locator(".citation-card-wash").first();
      await quote.scrollIntoViewIfNeeded();
      await expect
        .poll(() =>
          quote.evaluate((wash) => {
            const own = wash.getBoundingClientRect();
            let [top, bottom] = [own.top, own.bottom];
            for (let each = wash.parentElement; each; each = each.parentElement) {
              if (getComputedStyle(each).overflowY === "visible") continue;
              const box = each.getBoundingClientRect();
              top = Math.max(top, box.top);
              bottom = Math.min(bottom, box.bottom);
            }
            return (bottom - top) / Number.parseFloat(getComputedStyle(wash).lineHeight);
          }),
        )
        .toBeGreaterThanOrEqual(3);
      await window.keyboard.press("Escape");
      await setWindowSize(app, window, 1440, 900);

      await pointAndClick(window, wrong.first());
      await pointAndClick(
        window,
        window.getByTestId("claim-card").getByTestId("claim-accept-change"),
      );
      await expect(note.getByTestId("mind-editor")).toContainText("carried 214,000 passengers");
      await window.keyboard.press("Escape");
      await exportFromMenu(window);
      const result = window.getByTestId("export-result");
      await expect(result.getByTestId("export-done")).toBeVisible();
      await expect(result.getByTestId("export-edits-tracked")).toHaveText(
        translate(language, "export.editsTracked"),
      );
    } finally {
      await app.close();
    }
  });
}

// protects=with two Word files among those added the line makes no guess: it stays Show and Ask (#4956); fails_when=it offers to check one of them
test("with two Word files added the line stays as it is", async () => {
  await writeFile(join(sources, "Harbour letter.docx"), REPORT);
  const { app, window } = await launched("en");
  try {
    await added(window, files("Harbour facts.md", "Harbour letter.docx", "Harbour report.docx"));
    const line = window.getByTestId("undo-line");
    await expect(line).toContainText("Added 3 Documents");
    await expect(line.getByTestId("ask-added-documents")).toBeVisible();
    await expect(line.getByTestId("check-added-document")).toHaveCount(0);
  } finally {
    await app.close();
  }
});

// protects=when Claude Code isn't signed in, the file's card gives the way to sign in before Try again (#4956); fails_when=it offers only Try again, which gives the same answer
test("a file's card with Claude Code signed out offers Sign in, then Try again", async () => {
  const { app, window } = await launched("en");
  try {
    await added(window, files("Harbour facts.md", "Harbour report.docx"));
    await openDocumentFromAll(window, "Harbour report");
    await writeOwnAiControl(scenarioDir, { signedOut: true });
    await pointAndClick(window, window.getByTestId("file-check").getByTestId("note-check"));
    const problem = window.getByTestId("file-check-problem");
    await expect(problem).toContainText("Claude Code isn’t signed in on this computer.");
    await expect(problem.getByRole("button")).toHaveText(["Sign in", "Try again", "Close"]);
    await setLanguage(window, "zh-CN");
    await expect(problem.getByTestId("file-check-sign-in")).toHaveText("登录");
  } finally {
    await app.close();
  }
});
