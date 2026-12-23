import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { translate } from "../src/shared/i18n";
import { paragraph, run, textBox, wordFile } from "../tests/helpers/word";
import { openDocumentFromAll } from "./all";
import {
  addDocuments,
  createDataFolder,
  dismissChatSetup,
  frontMind,
  launchApp,
  noteCheck,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "./app";
import { connectOwnAiStandIn, installOwnAiDriverShim, writeOwnAiCheckConfig } from "./ownAiStandIn";

/*
 * What Check doesn't read of a Word file (#4978). The scripted stand-in for Claude Code checks; no
 * model, no key.
 */

const CASES = [
  {
    language: "en",
    before: "The ferry carried ",
    value: "412,000",
    after: " passengers in 2025.",
    filler: "The harbour office is open on weekdays.",
    box: "Tolls rose 3% in May.",
    form: "The harbour master is ",
    prompt: "[name]",
    stop: ".",
    places: "1 text box and 1 content control",
  },
  {
    language: "zh-CN",
    before: "2025年渡轮共运送旅客",
    value: "41.2万",
    after: "人次。",
    filler: "港务处工作日照常办公。",
    box: "5月过路费上涨3%。",
    form: "港务长是",
    prompt: "［姓名］",
    stop: "。",
    places: "1 个文本框和 1 个内容控件",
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

for (const words of CASES) {
  // protects=a checked Word file with a text box and a control nobody filled in says on its card and its button what Check didn't read, never that all is supported, and a press shows the first of them, in the file and in the Note made from it (#4978); fails_when=either reads as all supported, the line is missing, or its press leaves the place out of sight
  test(`what Check didn't read is named and shown (${words.language})`, async () => {
    test.setTimeout(120_000);
    const { language } = words;
    const [dataDir, files, bin, scenario] = [
      await folder(),
      await folder(),
      await folder(),
      await folder(),
    ];
    const sentence = `${words.before}${words.value}${words.after}`;
    await writeOwnAiCheckConfig(scenario, {
      truth: [
        { match: sentence, verdict: "supported", sourceQuote: sentence },
        { match: "", verdict: "nothing to check" },
      ],
    });
    await writeFile(join(files, "Harbour facts.md"), sentence);
    await writeFile(
      join(files, "Harbour report.docx"),
      wordFile({
        body: [
          paragraph(
            `${run(words.before)}<w:sdt><w:sdtContent>${run(words.value)}</w:sdtContent></w:sdt>${run(words.after)}`,
          ),
          ...Array.from({ length: 60 }, () => paragraph(words.filler)),
          paragraph(textBox([words.box])),
          paragraph(
            `${run(words.form)}<w:sdt><w:sdtPr><w:showingPlcHdr/><w:text/></w:sdtPr><w:sdtContent>${run(words.prompt)}</w:sdtContent></w:sdt>${run(words.stop)}`,
          ),
        ].join(""),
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
      const notRead = translate(language, "unreadPlaces.notRead", { places: words.places });
      const button = window.getByTestId("file-check").getByTestId("note-check");
      await pointAndClick(window, button);
      const card = window.getByTestId("file-check-card");
      const row = card.getByTestId("file-unread-places");
      await expect(row).toHaveText(notRead, { timeout: 30_000 });
      await expect(card).toContainText(translate(language, "checks.row.supported", { count: "1" }));
      await expect(card).not.toContainText(translate(language, "health.allSupported"));
      await expect(button).toHaveAttribute("title", new RegExp(notRead));
      await expect(button).toHaveAttribute("data-tone", "neutral");

      const box = window.getByTestId("viewer").getByText(words.box).first();
      await expect(box).not.toBeInViewport();
      await pointAndClick(window, row);
      await expect(box).toBeInViewport();

      await pointAndClick(window, button);
      await pointAndClick(window, window.getByTestId("file-check-edit-as-note"));
      const made = frontMind(window);
      const kept = made.getByTestId("mind-editor").locator(".word-atom").getByText(words.box);
      await expect(kept).toHaveCount(1);
      await expect(noteCheck(window)).toHaveAttribute("title", new RegExp(notRead));
      await pointAndClick(window, noteCheck(window));
      const line = window.getByTestId("health-unread-places");
      await expect(line).toHaveText(notRead);
      await pointAndClick(window, line);
      await expect(line).toHaveCount(0);
      await expect(kept).toBeInViewport();
    } finally {
      await app.close();
    }
  });
}
