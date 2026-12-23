import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { type ElectronApplication, expect, type Page, test } from "@playwright/test";
import { translate } from "../../src/shared/i18n";
import { part, unzip } from "../../tests/helpers/docx";
import { paragraph, wordFile } from "../../tests/helpers/word";
import {
  acceptPlainTextKeys,
  checkCard,
  exportFromMenu,
  frontMind,
  motionSettled,
  noteCheck,
  pointAndClick,
  showSettingsPage,
  useOutputLocation,
} from "../app";
import { OWN_AI_DRIVER_PATH, writeOwnAiCheckConfig } from "../ownAiStandIn";
import {
  ensureLanguage,
  installStandInClaude,
  launchArgsForLanguage,
  launchPackaged,
  localeEnvForLanguage,
  packagedLogLines,
  sizeWindow,
} from "./app";
import type { JourneyLanguage } from "./firstHourFixtures";

/*
 * The first thing a new User does with the app as they install it: no AI connected, a Word file and
 * its sources added, then Check, the AI it asks for, a correction, Check again and the Word file to
 * send. The scripted stand-in for Claude Code answers; no model, no key.
 */

const WORK = resolve(__dirname, "../../test-results/send-a-file");
const STILLS = process.env.INCARNAMIND_FIRST_HOUR_OUT;

const TEXT = {
  en: {
    report: "Harbour report",
    facts: "Harbour facts",
    wrong: "The ferry carried 412,000 passengers in 2025.",
    right: "The ferry carried 214,000 passengers in 2025.",
    cost: "Dredging took 42% of annual capital spend.",
    subject: "ferry carried",
  },
  "zh-CN": {
    report: "港口年度报告",
    facts: "港口数据",
    wrong: "2025年渡轮共运送旅客412,000人次。",
    right: "2025年渡轮共运送旅客214,000人次。",
    cost: "疏浚费用占全年资本支出的42%。",
    subject: "渡轮共运送",
  },
} as const;

/** A Word body's text as it reads with its insertions, or its deletions, taken out. */
const wordsWithout = (body: string, revision: "ins" | "del") =>
  body
    .replace(new RegExp(`<w:${revision} [^>]*>.*?</w:${revision}>`, "gs"), "")
    .replace(/<[^>]*>/g, "");

let folder = "";
let app: ElectronApplication | undefined;
test.setTimeout(5 * 60_000);
test.beforeEach(async () => {
  await mkdir(WORK, { recursive: true });
  folder = await mkdtemp(join(WORK, "s"));
});
test.afterEach(async () => {
  const info = test.info();
  if (info.status !== info.expectedStatus) {
    const log = await packagedLogLines(join(folder, "data"), /./);
    await info.attach("packaged-app-log", { body: log.join("\n"), contentType: "text/plain" });
  }
  await app?.close().catch(() => undefined);
  app = undefined;
  await rm(folder, { recursive: true, force: true });
});

const still = async (window: Page, language: JourneyLanguage, name: string) => {
  if (!STILLS) return;
  await motionSettled(window);
  await window.screenshot({ path: join(resolve(STILLS), `send-${language}-${name}.png`) });
};

for (const language of ["en", "zh-CN"] as const) {
  // protects=in the app as it is installed, a new User with no AI adds a Word file and its source, presses Check, connects the AI the card asks for, and the check goes on by itself; the wrong figure is corrected, checked again as supported, and the Word file written holds the correction as a tracked change; fails_when=Check with no AI ends in nothing to press, the check has to be asked for again after connecting, the corrected sentence keeps its old mark, or the file sent still reads the old figure
  test(`a Word file checked with no AI connected yet, corrected, checked again and exported (${language})`, async () => {
    const text = TEXT[language];
    const [home, data, bin, sources, output, scenario] = (await Promise.all(
      ["home", "data", "bin", "sources", "out", "scenario"].map(async (name) => {
        const path = join(folder, name);
        await mkdir(path);
        return path;
      }),
    )) as [string, string, string, string, string, string];
    await writeOwnAiCheckConfig(scenario, {
      truth: [
        { match: "214,000", verdict: "supported", sourceQuote: text.right },
        {
          match: text.subject,
          verdict: "contradicted",
          sourceQuote: text.right,
          change: { replace: "412,000", with: "214,000" },
        },
        { match: "42%", verdict: "supported", sourceQuote: text.cost },
        { match: "", verdict: "nothing to check" },
      ],
    });
    const report = join(sources, `${text.report}.docx`);
    const facts = join(sources, `${text.facts}.md`);
    await writeFile(
      report,
      wordFile({ body: [text.wrong, text.cost].map((line) => paragraph(line)).join("") }),
    );
    await writeFile(facts, `# ${text.facts}\n\n${text.right}\n\n${text.cost}\n`);

    app = await launchPackaged(home, data, {
      skipFirstRun: false,
      extraArgs: launchArgsForLanguage(language),
      env: {
        ...localeEnvForLanguage(language),
        ...(await installStandInClaude(home, bin, OWN_AI_DRIVER_PATH, {
          INCARNAMIND_STRESS_SCENARIO_DIR: scenario,
        })),
        ...(process.env.INCARNAMIND_TEST_NO_FOCUS === "1" && { INCARNAMIND_TEST_NO_FOCUS: "1" }),
      },
    });
    const window = await app.firstWindow();
    await sizeWindow(app, window, 1440, 900);
    await acceptPlainTextKeys(window);
    await ensureLanguage(window, language);
    await useOutputLocation(window, output);
    const setup = window.getByTestId("setup-panel");
    for (const step of ["work", "ai"]) {
      await expect(setup).toHaveAttribute("data-step", step, { timeout: 30_000 });
      await setup.getByTestId("setup-skip").click();
    }
    await expect(setup).toHaveCount(0, { timeout: 30_000 });

    await window.getByTestId("add-documents-input").setInputFiles([facts, report]);
    const check = window.getByTestId("undo-line").getByTestId("check-added-document");
    await expect(check).toHaveText(translate(language, "undo.checkAdded", { name: text.report }));
    await still(window, language, "1-added");
    await pointAndClick(window, check);
    const card = window.getByTestId("file-check-card");
    const connect = card.getByTestId("checks-connect-ai");
    await expect(connect).toBeVisible({ timeout: 60_000 });
    await still(window, language, "2-no-ai");

    await pointAndClick(window, connect);
    const settings = await showSettingsPage(window, "ai");
    const program = settings.locator('[data-testid="agent-program"][data-client="claude-code"]');
    await program.getByTestId("agent-program-toggle").click();
    await expect(program).toHaveAttribute("data-ticked", "true", { timeout: 20_000 });
    await window.keyboard.press("Escape");
    await expect(settings).toBeHidden();
    const button = window.getByTestId("file-check").getByTestId("note-check");
    await expect(button).toHaveAttribute("data-state", "look", { timeout: 60_000 });
    await expect(button).toContainText("1");
    await expect(card.getByTestId("file-health-supported")).toContainText("1");
    await still(window, language, "3-checked");

    await pointAndClick(window, card.getByTestId("file-check-edit-as-note"));
    const note = frontMind(window);
    const wrong = note.locator('[data-testid="claim-mark"][data-check="contradicted"]');
    await expect(wrong).toHaveCount(1);
    await pointAndClick(window, wrong);
    await still(window, language, "4-wrong-figure");
    await pointAndClick(
      window,
      window.getByTestId("claim-card").getByTestId("claim-accept-change"),
    );
    await expect(note.getByTestId("mind-editor")).toContainText(text.right);
    await window.keyboard.press("Escape");

    const group = window.locator('[data-testid="tab-group"][data-focused]');
    await expect(noteCheck(group)).toHaveAttribute("data-state", "check", { timeout: 20_000 });
    await pointAndClick(window, noteCheck(group));
    await expect(noteCheck(group)).toHaveAttribute("data-state", "checked", { timeout: 60_000 });
    await expect(wrong).toHaveCount(0);
    await checkCard(window, group);
    await still(window, language, "5-checked-again");
    await window.keyboard.press("Escape");

    await exportFromMenu(window);
    const result = window.getByTestId("export-result");
    await expect(result.getByTestId("export-done")).toBeVisible({ timeout: 30_000 });
    await expect(result.getByTestId("export-edits-tracked")).toHaveText(
      translate(language, "export.editsTracked"),
    );
    await still(window, language, "6-exported");
    const written = (await readdir(output)).filter((name) => name.endsWith(".docx"));
    expect(written).toHaveLength(1);
    const body = part(unzip(await readFile(join(output, written[0] ?? ""))), "word/document.xml");
    expect(body).toMatch(/<w:ins [^>]*>/);
    expect(body).toMatch(/<w:del [^>]*>/);
    expect(wordsWithout(body, "del")).toContain(text.right);
    expect(wordsWithout(body, "ins")).toContain(text.wrong);
  });
}
