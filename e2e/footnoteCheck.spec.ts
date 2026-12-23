import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { translate } from "../src/shared/i18n";
import { note, noteMark, paragraph, run, wordFile } from "../tests/helpers/word";
import { openDocumentFromAll } from "./all";
import {
  addDocuments,
  createDataFolder,
  dismissChatSetup,
  frontMind,
  launchApp,
  motionSettled,
  noteCheck,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "./app";
import { connectOwnAiStandIn, installOwnAiDriverShim, writeOwnAiCheckConfig } from "./ownAiStandIn";

/*
 * Check on a Word file with a wrong figure in a footnote (#4978). The scripted stand-in for Claude
 * Code checks; no model, no key.
 */

const CASES = [
  {
    language: "en",
    body: "The ferry carried 412,000 passengers in 2025.",
    footnote: "School trips made up 18% of them.",
    source: "School trips made up 12% of them.",
  },
  {
    language: "zh-CN",
    body: "2025年渡轮共运送旅客41.2万人次。",
    footnote: "其中学校团体占18%。",
    source: "其中学校团体占12%。",
  },
] as const;

const folders: string[] = [];
const folder = async () => {
  folders.push(await createDataFolder());
  return folders.at(-1) ?? "";
};
test.afterEach(async () => {
  for (const each of folders.splice(0)) await removeDataFolder(each);
});

/** Set INCARNAMIND_SCREENSHOTS to a folder to also save screenshots. */
async function screenshot(window: Page, name: string): Promise<void> {
  const to = process.env.INCARNAMIND_SCREENSHOTS;
  if (!to) return;
  await mkdir(to, { recursive: true });
  await motionSettled(window);
  await window.screenshot({ path: join(to, `${name}.png`) });
}

for (const { language, body, footnote, source } of CASES) {
  // protects=a wrong figure in a footnote of a Word file is found and marked in the footnote, and the Note made from the file marks it at the footnote's number, in a wide and a narrow window (#4978); fails_when=Check passes the footnote over, its mark isn't on its words, the result is lost in the Note, or its card offers no way to change the footnote
  test(`a footnote is checked and marked where it stands (${language})`, async () => {
    test.setTimeout(120_000);
    const [dataDir, files, bin, scenario] = [
      await folder(),
      await folder(),
      await folder(),
      await folder(),
    ];
    await writeOwnAiCheckConfig(scenario, {
      truth: [
        { match: footnote, verdict: "contradicted", sourceQuote: source },
        { match: body, verdict: "supported", sourceQuote: body },
        { match: "", verdict: "nothing to check" },
      ],
    });
    await writeFile(join(files, "Harbour facts.md"), [body, source].join("\n\n"));
    await writeFile(
      join(files, "Harbour report.docx"),
      wordFile({
        footnotes: note("footnote", 2, [footnote]),
        body: paragraph(`${run(body)}${noteMark("footnote", 2)}`),
      }),
    );
    const { app, window } = await launchApp(dataDir, {
      ownAi: await installOwnAiDriverShim(bin),
      extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenario },
    });
    try {
      await dismissChatSetup(window);
      await setWindowSize(app, window, 1440, 900);
      await setLanguage(window, language);
      await connectOwnAiStandIn(window);
      await addDocuments(window, [
        join(files, "Harbour facts.md"),
        join(files, "Harbour report.docx"),
      ]);
      await openDocumentFromAll(window, "Harbour report");
      const button = window.getByTestId("file-check").getByTestId("note-check");
      await pointAndClick(window, button);
      await expect(button).toHaveAttribute("data-state", "look", { timeout: 30_000 });
      const count = (await button.getAttribute("title")) ?? "";
      const card = window.getByTestId("file-check-card");
      await expect(card).toContainText(translate(language, "checks.row.supported", { count: "1" }));
      await expect(card.getByTestId("file-unread-places")).toHaveCount(0);
      const wrong = window.locator("section.docx > ol mark[data-file-check].claim-wash");
      await expect(wrong).toHaveText(footnote);
      await screenshot(window, `footnote-check-file-${language}`);

      await pointAndClick(window, window.getByTestId("file-check-edit-as-note"));
      const made = frontMind(window);
      await expect(made.getByTestId("mind-editor")).toContainText(body);
      await expect(noteCheck(window)).toHaveAttribute("title", count);
      const mark = made.locator('[data-testid="claim-mark"][data-check="contradicted"]');
      await expect(mark).toHaveCount(1);
      for (const width of [1440, 900]) {
        await setWindowSize(app, window, width, 900);
        await expect(mark).toBeVisible();
        await pointAndClick(window, mark);
        const shown = window.getByTestId("claim-card");
        await expect(shown).toBeVisible();
        await expect(shown).toContainText("12%");
        await expect(shown.getByTestId("claim-ask-agent")).toHaveCount(0);
        await screenshot(window, `footnote-check-note-${width}-${language}`);
        const edit = shown.getByTestId("claim-fix");
        await expect(edit).toHaveText(translate(language, "claim.editFootnote"));
        await pointAndClick(window, edit);
        await expect(shown).toHaveCount(0);
        const text = window.getByTestId("footnote-popover").getByTestId("footnote-text");
        await expect(text).toHaveText(footnote);
        await window.keyboard.press("Escape");
        await expect(text).toHaveCount(0);
      }
    } finally {
      await app.close();
    }
  });
}
