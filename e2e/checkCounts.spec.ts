import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import {
  acceptPlainTextKeys,
  addDocuments,
  askInAssistant,
  checkAssistantWrites,
  checkCard,
  checkNote,
  createDataFolder,
  dismissChatSetup,
  launchApp,
  motionSettled,
  newMind,
  noteCheck,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "./app";

/*
 * The one count of sentences to check (#1909, #3794): the Note's Check button, its card and
 * the line under the Answer count every claim a check reads, a table's cells
 * among them. What the assistant writes is checked whole after its reply
 * (#2830), every one of the 22 cells, past the twelve a write once checked, so
 * the line says "Checked 22 sentences" and only the Note's own old text is left
 * to check; the one Check (#1941) closes the count to 0 for the whole Note.
 * The scripted model writes a table of the Document's 22 revenue lines, every
 * cell a claim, and checks each sentence against its line. Set
 * INCARNAMIND_SCREENSHOTS to a folder to also save screenshots.
 */

const SCREENSHOTS = process.env.INCARNAMIND_SCREENSHOTS;
const screenshot = async (window: Page, name: string) => {
  if (!SCREENSHOTS) return;
  await motionSettled(window);
  await window.screenshot({ path: join(SCREENSHOTS, `${name}.png`) });
};

/** Twenty-two quarterly revenue lines, each a claim a table cell repeats. */
const REPORT = [
  "# Annual report",
  "",
  ...Array.from(
    { length: 22 },
    (_, index) => `Revenue in Q${index + 1} was €${index + 1} million.`,
  ),
].join("\n\n");

const WORDS = {
  en: {
    request: "Add a revenue table for checking",
    line: "Checked 22 sentences",
    buttonTitle: "1 sentence not checked yet",
    afterWords: "1 needs a look",
    toCheck: "1 not checked yet",
    supported: "22 supported",
    supportedAfter: "22 supported",
    look: "1 needs a look",
    uncited: "1 can be cited",
  },
  "zh-CN": {
    request: "添加核对用的收入表格",
    line: "已核对 22 句",
    buttonTitle: "1 句未核对",
    afterWords: "需要留意 1 处",
    toCheck: "1 句未核对",
    supported: "22 句有依据",
    supportedAfter: "22 句有依据",
    look: "1 句需要留意",
    uncited: "1 句可添加引用",
  },
} as const;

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

/** A model billed per token, whose requests the cost meter counts, with the checks allowed to use it. */
async function useCloudChatModel(window: Page) {
  await window.evaluate(async () => {
    const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    const provider = await core.saveChatProvider({
      kind: "anthropic",
      apiKey: "sk-ant-test",
      modelId: "claude-haiku-5-5",
    });
    if (provider.service) {
      for (const flow of ["chat", "tagging", "checks"] as const) {
        await core.allowDataFlow(flow, provider.service.id);
      }
    }
  });
}

for (const language of ["en", "zh-CN"] as const) {
  test(`a write's 22 sentences are all checked after its reply, the Check button and its card count what is left, and Check closes it (${language})`, async () => {
    test.setTimeout(240_000);
    const words = WORDS[language];
    await writeFile(join(sources, "Annual report.md"), REPORT);
    const { app, window } = await launchApp(dataDir, { fakeChat: true, assistantPanel: true });
    await dismissChatSetup(window);
    await acceptPlainTextKeys(window);
    await useCloudChatModel(window);
    await setLanguage(window, language);
    await checkAssistantWrites(window);
    await setWindowSize(app, window, 1440, 900);
    await addDocuments(window, [join(sources, "Annual report.md")]);
    await newMind(window);
    // The Mind's own old text, with no Citation: this write's line must not check it.
    const editor = window.getByTestId("mind-editor");
    await editor.click();
    await window.keyboard.type("The harbour is quiet in winter.");
    await expect(editor).toContainText("The harbour is quiet in winter.");

    const answer = await askInAssistant(window, words.request);
    // Its check runs after the reply and covers every cell it wrote: none of them is left.
    const line = answer.getByTestId("self-check-checked");
    await expect(line).toHaveText(words.line, { timeout: 120_000 });
    await expect(answer.getByTestId("self-check-left")).toHaveCount(0);
    // The Note's old sentence is the one left: the button waits to check it, its title saying so.
    const button = noteCheck(window);
    await expect(button).toHaveAttribute("data-state", "check");
    await expect(button.locator(".note-check-count")).toHaveCount(0);
    await expect(button).toHaveAttribute("title", new RegExp(`^${words.buttonTitle}(?: · |$)`));
    await screenshot(window, `check-counts-line-${language}`);

    // Its card counts each sentence once (#2831): the 22 the write checked supported, none of its
    // table cells left, the Note's old text alone not checked, and no row of Citations.
    const card = await checkCard(window);
    await expect(card.getByTestId("health-toCheck")).toContainText(
      new RegExp(`(?:^|\\D)${words.toCheck}`),
    );
    await expect(card.getByTestId("health-table-cells")).toHaveCount(0);
    await expect(card.getByTestId("health-supported")).toContainText(words.supported);
    await expect(card.getByTestId("health-found")).toHaveCount(0);
    await expect(card.getByTestId("check-card-head")).toHaveAttribute("data-stage", "not-checked");
    await screenshot(window, `check-counts-card-${language}`);
    // The card holds at a narrow window too.
    await setWindowSize(app, window, 900, 720);
    await expect(card.getByTestId("health-toCheck")).toContainText(
      new RegExp(`(?:^|\\D)${words.toCheck}`),
    );
    await screenshot(window, `check-counts-card-${language}-narrow`);
    await setWindowSize(app, window, 1440, 900);
    await expect(card).toBeVisible();

    // The one Check checks the Note's own old text from its one press (#2313); the count closes.
    await checkNote(window);
    await expect(window.getByTestId("mind-check-ask")).toHaveCount(0);
    await expect(button).toHaveAttribute("data-state", "look", { timeout: 120_000 });
    await expect(window.getByTestId("note-check-stop")).toHaveCount(0);
    await expect(line).toHaveText(words.line);
    await window.keyboard.press("Escape");
    const done = await checkCard(window);
    await expect(done.getByTestId("health-toCheck")).toHaveCount(0);
    // What needs a look still shows, so the card never says everything is checked (#1909): every
    // cell is Supported, each figure bound to the row its label names, after the write as after
    // the Check (#1459), and the Note's old sentence with no Citation needs a look.
    await expect(done.getByTestId("health-look")).toContainText(words.look);
    await expect(done.getByTestId("health-supported")).toContainText(words.supportedAfter);
    await expect(done.getByTestId("check-card-head")).toHaveAttribute("data-stage", "done");
    await expect(button).toHaveAttribute("title", new RegExp(`^${words.afterWords}(?: · |$)`));
    await expect(button.locator(".note-check-words")).toHaveText(words.afterWords);
    await screenshot(window, `check-counts-done-${language}`);
    await window.keyboard.press("Escape");
    await expect(done).toHaveCount(0);

    // A clean check: one sentence the Documents support, still to cite: supported, and done.
    await newMind(window);
    const clean = window.getByTestId("mind-editor");
    await clean.click();
    await window.keyboard.type("Revenue in Q1 was €1 million.");
    await expect(clean).toContainText("Revenue in Q1");
    await checkNote(window);
    await expect(window.getByTestId("claim-mark")).toHaveAttribute("data-check", "supported", {
      timeout: 120_000,
    });
    await expect(window.getByTestId("note-check-stop")).toHaveCount(0, { timeout: 120_000 });
    const allDone = await checkCard(window);
    await expect(allDone.getByTestId("health-toCheck")).toHaveCount(0);
    await expect(allDone.getByTestId("health-look")).toHaveCount(0);
    // Supported with no Citation yet is done: nothing holds back "All supported" (#2831),
    // and it is the one that can be cited (#3358).
    await expect(allDone.getByTestId("check-card-head")).toHaveAttribute("data-stage", "clean");
    await expect(allDone.getByTestId("health-notYetCited")).toContainText(words.uncited);
    await expect(allDone.getByTestId("health-noCitation")).toHaveCount(0);
    await screenshot(window, `check-counts-all-${language}`);
    await app.close();
  });
}
