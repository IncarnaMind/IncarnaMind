import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { formatDateTime } from "../src/shared/dates";
import { translate } from "../src/shared/i18n";
import { paragraph, wordFile } from "../tests/helpers/word";
import { allItem, openAll, openDocumentFromAll, openFromAllByKey } from "./all";
import {
  acceptPlainTextKeys,
  addDocuments,
  createDataFolder,
  dismissChatSetup,
  launchApp,
  noteCheck,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  writeNote,
} from "./app";
import { installOwnAiDriverShim, writeOwnAiCheckConfig } from "./ownAiStandIn";
import { installProgram, programAt } from "./program";

/**
 * What a User meets when their own AI program can't go on with a Check (#4995), with stand-ins for
 * Claude Code and Codex: why, what is kept, and the other program for what is left.
 */

const LINES = Array.from(
  { length: 24 },
  (_, at) => `Berth ${at + 1} handled ${300 + at * 7} ship calls in 2025.`,
);

let dataDir: string;
let sources: string;
let bin: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await createDataFolder();
  bin = await createDataFolder();
  await writeFile(join(sources, "Berths.md"), `# Berths\n\n${LINES.join("\n\n")}\n`);
  await writeFile(
    join(sources, "Draft.docx"),
    wordFile({ body: LINES.map((text) => paragraph(text)).join("") }),
  );
});
test.afterEach(async () => {
  for (const folder of [dataDir, sources, bin]) await removeDataFolder(folder);
});

const truth = LINES.map((text) => ({ match: text, verdict: "supported", sourceQuote: text }));

async function launched() {
  const ownAi = await installOwnAiDriverShim(bin);
  await installProgram(programAt(bin, "codex"), join(__dirname, "fixtures", "fakeCodex.mjs"));
  const { app, window } = await launchApp(dataDir, {
    ownAi,
    ownCodex: programAt(bin, "codex"),
    extraEnv: {
      INCARNAMIND_STRESS_SCENARIO_DIR: bin,
      INCARNAMIND_TEST_OWN_AI_MODE_FILE: join(bin, "mode"),
    },
  });
  await acceptPlainTextKeys(window);
  await dismissChatSetup(window);
  await setLanguage(window, "en");
  await setWindowSize(app, window, 1440, 900);
  await window.evaluate(async () => {
    const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    // The one connected last checks first.
    for (const program of ["codex", "claude-code"] as const)
      await core.setOwnAiProgram(program, true);
  });
  await addDocuments(window, [join(sources, "Berths.md"), join(sources, "Draft.docx")]);
  return { app, window };
}

const results = (window: Page) =>
  window
    .getByTestId("claim-mark")
    .evaluateAll((all) => all.map((each) => each.getAttribute("data-check")));

/** A picture for the pull request, when INCARNAMIND_SCREENSHOTS names a folder for them. */
async function shot(window: Page, name: string) {
  const folder = process.env.INCARNAMIND_SCREENSHOTS;
  if (folder)
    await window.screenshot({ path: join(folder, `${name}.png`), animations: "disabled" });
}

// protects=a Word draft's check that Claude Code's plan cut halfway says so with when it resets, keeps and shows what it checked, reads Partly checked on its card and in All, and one press has Codex check the rest alone, in English and Chinese; fails_when=the User has to find the other program, a result is lost or asked twice, or a half-checked draft reads as Checked
test("a draft's check cut by a plan's limit is finished with the other program", async () => {
  test.setTimeout(150_000);
  const resetsAt = new Date(Date.now() + 3 * 86_400_000).toISOString();
  await writeOwnAiCheckConfig(bin, { truth, limitAfter: 1, resetsAt });
  const { app, window } = await launched();
  try {
    await openDocumentFromAll(window, "Draft");
    const button = window.getByTestId("file-check").getByTestId("note-check");
    await pointAndClick(window, button);
    const card = window.getByTestId("file-check-card");
    const problem = card.getByTestId("file-check-problem");
    for (const language of ["zh-CN", "en"] as const) {
      if (language === "zh-CN") await expect(problem).toBeVisible({ timeout: 60_000 });
      await setLanguage(window, language);
      // The app's clock is this computer's, 12 or 24 hours.
      const words = [true, false].map((twelveHour) =>
        translate(language, "agents.ownCheck.marksStay", {
          why: translate(language, "agents.ownCheck.resetsOn", {
            why: translate(language, "agents.ownCheck.problem.plan-limit.plan", { plan: "Claude" }),
            time: formatDateTime(resetsAt, language, { twelveHour }),
          }),
        }),
      );
      await expect
        .poll(async () => {
          const shown = await problem.innerText();
          return words.some((each) => shown.includes(each));
        })
        .toBe(true);
      await expect(card).toContainText(translate(language, "checks.head.partly"));
      await expect(card.getByTestId("file-check-with")).toHaveText(
        translate(language, "agents.ownCheck.checkRestWith", { agent: "Codex" }),
      );
      await shot(window, `own-ai-limit-file-${language}`);
    }
    const kept = await results(window);
    expect(kept.length).toBeGreaterThan(0);
    expect(kept.length).toBeLessThan(LINES.length);
    expect(new Set(kept)).toEqual(new Set(["supported"]));

    await window.keyboard.press("Escape");
    await openAll(window);
    await expect(allItem(window, "Draft").getByTestId("all-check")).toHaveText("Partly checked");
    await openDocumentFromAll(window, "Draft");

    // Codex's stand-in finds nothing, so its results tell apart from those kept.
    await pointAndClick(window, button);
    await pointAndClick(window, card.getByTestId("file-check-with"));
    await expect.poll(async () => (await results(window)).length, { timeout: 60_000 }).toBe(24);
    const all = await results(window);
    expect(all.filter((each) => each === "supported")).toHaveLength(kept.length);
    await expect(problem).toBeHidden();
    await openAll(window);
    await expect(allItem(window, "Draft").getByTestId("all-check")).not.toHaveText(
      "Partly checked",
    );
  } finally {
    await app.close();
  }
});

// protects=on a Note, plans the User's organization switched off are named, with no Check again that can only fail, the other program offered and Close to bring Check back; fails_when=the card says to sign in or try again, or can't be left
test("a Note's check with plans switched off by the organization offers the other program", async () => {
  test.setTimeout(120_000);
  await writeOwnAiCheckConfig(bin, { mode: "org-plan-off" });
  const { app, window } = await launched();
  try {
    const mindId = await writeNote(
      window,
      "Harbour notes",
      LINES.slice(0, 2).map((text) => ({ text })),
    );
    await openFromAllByKey(window, `mind:${mindId}`);
    await pointAndClick(window, noteCheck(window));
    const asked = window.getByTestId("checks-asked");
    for (const language of ["en", "zh-CN"] as const) {
      await setLanguage(window, language);
      await expect(asked).toHaveText(
        translate(language, "agents.ownCheck.problem.org-plan-off", { agent: "Claude Code" }),
        { timeout: 30_000 },
      );
      await expect(window.getByTestId("checks-asked-line-with")).toHaveText(
        translate(language, "agents.ownCheck.checkWith", { agent: "Codex" }),
      );
      await expect(window.getByTestId("checks-asked-line-ask")).toHaveCount(0);
      await shot(window, `own-ai-org-off-note-${language}`);
    }
    await pointAndClick(window, window.getByTestId("checks-asked-line-close"));
    await expect(noteCheck(window)).toHaveAttribute("data-state", "check");
    await pointAndClick(window, noteCheck(window));
    await pointAndClick(window, window.getByTestId("checks-asked-line-with"));
    await expect.poll(async () => (await results(window)).length, { timeout: 60_000 }).toBe(2);
    await expect(asked).toHaveCount(0);
  } finally {
    await app.close();
  }
});

// protects=a Note's check that found something and left a sentence its program gave no usable result for is finished from its card, in English and Chinese (#5003); fails_when=the button says what it found and nothing on the card checks the rest
test("a Note's check that left a sentence is finished from its card", async () => {
  test.setTimeout(120_000);
  const [first = "", second = ""] = LINES;
  const wrong = { match: first, verdict: "contradicted", sourceQuote: first };
  // Its sum uses a number its source doesn't hold, so Check leaves the second sentence.
  const calls = { name: "calls", value: 999, sourceQuote: second };
  const refused = {
    match: second,
    verdict: "supported",
    sourceQuote: second,
    working: { inputs: [calls], expression: "calls", figure: "307" },
  };
  await writeOwnAiCheckConfig(bin, { truth: [wrong, refused] });
  const { app, window } = await launched();
  try {
    const mindId = await writeNote(window, "Harbour notes", [{ text: first }, { text: second }]);
    await openFromAllByKey(window, `mind:${mindId}`);
    await pointAndClick(window, noteCheck(window));
    await expect(noteCheck(window)).toHaveAttribute("data-state", "look", { timeout: 60_000 });
    const again = window.getByTestId("check-card-again");
    if (!(await again.isVisible())) await pointAndClick(window, noteCheck(window));
    for (const language of ["zh-CN", "en"] as const) {
      await setLanguage(window, language);
      await expect(again).toHaveText(translate(language, "steps.check.checkTheRest"));
      await shot(window, `check-the-rest-${language}`);
    }
    await writeOwnAiCheckConfig(bin, { truth: [wrong, ...truth.slice(1)] });
    await pointAndClick(window, again);
    await expect
      .poll(async () => (await results(window)).sort(), { timeout: 60_000 })
      .toEqual(["contradicted", "supported"]);
    await expect(again).toHaveText(translate("en", "claim.checkAgain"));
  } finally {
    await app.close();
  }
});
