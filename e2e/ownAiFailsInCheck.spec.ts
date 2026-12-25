import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { formatDateTime } from "../src/shared/dates";
import { translate } from "../src/shared/i18n";
import { paragraph, wordFile } from "../tests/helpers/word";
import {
  allItem,
  expectDocumentStatus,
  openAll,
  openDocumentFromAll,
  openFromAllByKey,
} from "./all";
import {
  acceptPlainTextKeys,
  addDocuments,
  createDataFolder,
  dismissChatSetup,
  interceptOpenDialog,
  launchApp,
  noteCheck,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  urlsOpened,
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

const parts = (window: Page) => {
  const card = window.getByTestId("file-check-card");
  return {
    button: window.getByTestId("file-check").getByTestId("note-check"),
    card,
    problem: card.getByTestId("file-check-problem"),
  };
};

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
  const there = await window.evaluate(() =>
    (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.listDocuments(),
  );
  if (there.length === 0)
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

// protects=a Word draft's check that Claude Code's plan cut halfway says so with when it resets, keeps and shows what it checked, reads Partly checked on its card and in All, and the reason is still there after the app was closed, and one press has Codex check the rest alone, in English and Chinese; fails_when=the User has to find the other program, a result is lost or asked twice, or a half-checked draft reads as Checked
test("a draft's check cut by a plan's limit is finished with the other program", async () => {
  test.setTimeout(150_000);
  const resetsAt = new Date(Date.now() + 3 * 86_400_000).toISOString();
  await writeOwnAiCheckConfig(bin, { truth, limitAfter: 1, resetsAt });
  let { app, window } = await launched();
  try {
    await openDocumentFromAll(window, "Draft");
    let { button, card, problem } = parts(window);
    await pointAndClick(window, button);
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
    await app.close();
    ({ app, window } = await launched());
    await openDocumentFromAll(window, "Draft");
    ({ button, card, problem } = parts(window));
    await expect(button).toBeVisible();
    await expect(card).toBeHidden();
    await pointAndClick(window, button);
    await expect(problem).toContainText(
      translate("en", "agents.ownCheck.problem.plan-limit.plan", { plan: "Claude" }).slice(0, -1),
    );
    await shot(window, "own-ai-limit-after-restart");

    // Codex's stand-in finds nothing, so its results tell apart from those kept.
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

// protects=a sign-in page answering for the AI's service halfway through a draft's check is said while Claude Code tries again and once it gives up, never in the page's words; what was checked stays, after the app was closed the button reads Partly checked, and Check the rest asks only the rest, in English and Chinese; fails_when=the card shows only Checking, an error text or HTML, a sentence the failure cut is kept as a result, or one is asked twice
test("a draft's check cut by a network's sign-in page says so, and goes on with the rest", async () => {
  test.setTimeout(150_000);
  const logFile = join(bin, "asked.jsonl");
  const [first = "", ...others] = truth;
  const marked = [{ ...(first as (typeof truth)[number]), verdict: "contradicted" }, ...others];
  const page = {
    parts: 1,
    status: null,
    says: "API Error: Can't reach <!DOCTYPE html><title>Hotel Wi-Fi sign in</title>",
  };
  const asked = async () =>
    (await readFile(logFile, "utf8"))
      .trim()
      .split("\n")
      .flatMap((line) => (JSON.parse(line) as { texts: string[] }).texts);
  await writeOwnAiCheckConfig(bin, {
    truth: marked,
    unreachableAfter: { ...page, retrying: true },
  });
  let { app, window } = await launched();
  try {
    await openDocumentFromAll(window, "Draft");
    let { button, card, problem } = parts(window);
    await pointAndClick(window, button);
    await expect(button).toHaveAttribute("data-state", "checking");
    await pointAndClick(window, button);
    const trying = card.getByTestId("file-check-silent");
    await expect(trying).toBeVisible({ timeout: 60_000 });
    for (const language of ["zh-CN", "en"] as const) {
      await setLanguage(window, language);
      await expect(trying).toHaveText(
        translate(language, "agents.ownCheck.unreached", { agent: "Claude Code" }),
      );
      await shot(window, `own-ai-unreached-trying-${language}`);
    }

    await writeOwnAiCheckConfig(bin, { truth: marked, unreachableAfter: page });
    await expect(problem).toBeVisible({ timeout: 30_000 });
    for (const language of ["zh-CN", "en"] as const) {
      await setLanguage(window, language);
      await expect(problem).toContainText(
        translate(language, "agents.ownCheck.problem.offline", { agent: "Claude Code" }),
      );
      await expect(card).not.toContainText(/API Error|Hotel|DOCTYPE/);
      await shot(window, `own-ai-unreached-${language}`);
    }
    const kept = await results(window);
    expect(kept.length).toBeGreaterThan(0);
    expect(kept.length).toBeLessThan(LINES.length);

    await writeOwnAiCheckConfig(bin, { truth: marked, logFile });
    await app.close();
    ({ app, window } = await launched());
    await openDocumentFromAll(window, "Draft");
    ({ button, card } = parts(window));
    await pointAndClick(window, button);
    const rest = card.getByTestId("file-check-again");
    for (const language of ["zh-CN", "en"] as const) {
      await setLanguage(window, language);
      await expect(button).toContainText(translate(language, "checks.head.partly"));
      await expect(rest).toHaveText(translate(language, "steps.check.checkTheRest"));
      await shot(window, `file-check-the-rest-${language}`);
    }
    await pointAndClick(window, rest);
    await expect.poll(async () => (await results(window)).length, { timeout: 60_000 }).toBe(24);
    const texts = await asked();
    expect(new Set(texts).size).toBe(texts.length);
    expect(texts).toHaveLength(LINES.length - kept.length);
    await expect(button).not.toContainText(translate("en", "checks.head.partly"));
  } finally {
    await app.close();
  }
});

// protects=a page of a draft that the model's safety rules refuse leaves the rest checked: the card says why in our words, never the network, a raw line or a link, and Codex checks that page alone, in English and Chinese; fails_when=one page about an illness stops the whole check, or the User is sent to look at their Wi-Fi
test("a page the model's safety rules refuse is left for the other program", async () => {
  test.setTimeout(150_000);
  await writeOwnAiCheckConfig(bin, { truth, refuses: "Berth 1 handled" });
  const { app, window } = await launched();
  try {
    await openDocumentFromAll(window, "Draft");
    const { button, card, problem } = parts(window);
    await pointAndClick(window, button);
    await expect(problem).toBeVisible({ timeout: 60_000 });
    for (const language of ["zh-CN", "en"] as const) {
      await setLanguage(window, language);
      await expect(problem).toContainText(
        translate(language, "agents.ownCheck.problem.safety", { agent: "Claude Code" }),
      );
      await expect(card).not.toContainText(/API Error|anthropic|Haiku/);
      await expect(card.getByTestId("file-check-with")).toHaveText(
        translate(language, "agents.ownCheck.checkRestWith", { agent: "Codex" }),
      );
      await shot(window, `own-ai-safety-${language}`);
    }
    const kept = await results(window);
    expect(kept.length).toBeGreaterThan(0);
    expect(kept.length).toBeLessThan(LINES.length);

    await pointAndClick(window, card.getByTestId("file-check-with"));
    await expect.poll(async () => (await results(window)).length, { timeout: 60_000 }).toBe(24);
    const all = await results(window);
    expect(all.filter((each) => each === "supported")).toHaveLength(kept.length);
  } finally {
    await app.close();
  }
});

// protects=on a Note, a certificate Claude Code doesn't accept is said with who can help and no Try again; fails_when=the raw error shows, or a button offers what can only fail
test("a Note's check stopped by a network's certificate says to ask the IT team", async () => {
  test.setTimeout(120_000);
  await writeOwnAiCheckConfig(bin, {
    unreachableAfter: {
      parts: 0,
      status: null,
      says: "API Error: Unable to connect to API: Self-signed certificate detected (DEPTH_ZERO_SELF_SIGNED_CERT). The certificate comes from an authority Claude Code doesn't trust.",
    },
  });
  const { app, window } = await launched();
  try {
    const mindId = await writeNote(
      window,
      "Harbour notes",
      LINES.slice(0, 2).map((text) => ({ text })),
    );
    await openFromAllByKey(window, `mind:${mindId}`);
    await pointAndClick(window, noteCheck(window));
    for (const language of ["en", "zh-CN"] as const) {
      await setLanguage(window, language);
      await expect(window.getByTestId("checks-asked")).toHaveText(
        translate(language, "agents.ownCheck.problem.certificate", { agent: "Claude Code" }),
        { timeout: 30_000 },
      );
      await expect(window.getByTestId("checks-asked-line-ask")).toHaveCount(0);
      await expect(window.getByTestId("checks-asked-line-with")).toBeVisible();
      await shot(window, `own-ai-certificate-note-${language}`);
    }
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

// protects=a check whose program is gone from the computer opens Settings at AI, from a file's card and a Note's, and a Note with nothing to check against adds Documents from its card and is then checked, in English and Chinese; fails_when=the button does nothing, opens another page, or the check can't go on after the files came
test("a check whose program is gone opens Settings, and one with no Documents adds them", async () => {
  test.setTimeout(180_000);
  await writeOwnAiCheckConfig(bin, { truth });
  const { app, window } = await launched();
  try {
    const mindId = await writeNote(
      window,
      "Harbour notes",
      LINES.slice(0, 2).map((text) => ({ text })),
    );
    // A program the app never saw here isn't gone: the Note's card offers to install it instead.
    await expect
      .poll(() =>
        window.evaluate(() =>
          (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.ownAiRunsHere(),
        ),
      )
      .toEqual(expect.arrayContaining(["claude-code", "codex"]));
    for (const name of ["claude", "codex"]) await rm(programAt(bin, name));
    const settings = window.getByTestId("settings");
    const inSettings = async () => {
      await expect(settings.getByTestId("agents-settings")).toBeVisible();
      await window.keyboard.press("Escape");
      await expect(settings).toBeHidden();
    };
    for (const language of ["zh-CN", "en"] as const) {
      await setLanguage(window, language);
      const missing = translate(language, "noteAsk.problem.missing", { agent: "Claude Code" });
      await openDocumentFromAll(window, "Draft");
      const { button, card, problem } = parts(window);
      await pointAndClick(window, button);
      await expect(problem).toContainText(missing, { timeout: 30_000 });
      await shot(window, `own-ai-missing-file-${language}`);
      await pointAndClick(window, card.getByTestId("file-check-open-settings"));
      // Settings says there which AI is missing, and where to get it.
      const gone = settings.getByTestId("agent-pairing-missing").filter({
        hasText: translate(language, "noteAsk.paused.unavailable.one", { agent: "Claude Code" }),
      });
      await expect(gone).toBeVisible();
      const get = gone.getByTestId("agent-pairing-install");
      const href = await get.getAttribute("href");
      expect(href).toMatch(/^https:\/\//);
      await pointAndClick(window, get);
      await expect.poll(async () => (await urlsOpened(app)).at(-1)).toBe(href);
      await shot(window, `own-ai-missing-settings-${language}`);
      await inSettings();

      await openFromAllByKey(window, `mind:${mindId}`);
      // Once it has failed, its card opens by itself as the Note comes to the front.
      if (language === "zh-CN") await pointAndClick(window, noteCheck(window));
      await expect(window.getByTestId("checks-asked")).toHaveText(missing, { timeout: 30_000 });
      await shot(window, `own-ai-missing-note-${language}`);
      await pointAndClick(window, window.getByTestId("checks-asked-open-settings"));
      await inSettings();
    }

    await installOwnAiDriverShim(bin);
    await window.evaluate(async () => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      for (const each of await core.listDocuments()) await core.deleteDocument(each.id);
    });
    const checkAgain = window.getByTestId("checks-asked-line-ask");
    await pointAndClick(window, checkAgain);
    const add = window.getByTestId("checks-asked-add-files");
    await expect(add).toHaveText(translate("en", "checks.addFiles"), { timeout: 30_000 });
    await interceptOpenDialog(app, join(sources, "Berths.md"));
    await pointAndClick(window, add);
    await expectDocumentStatus(window, "Berths");
    await openFromAllByKey(window, `mind:${mindId}`);
    await pointAndClick(window, checkAgain);
    await expect
      .poll(async () => results(window), { timeout: 60_000 })
      .toEqual(["supported", "supported"]);
  } finally {
    await app.close();
  }
});
