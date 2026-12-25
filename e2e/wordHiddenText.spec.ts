import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { translate } from "../src/shared/i18n";
import { escapeXml, paragraph, run, wordFile } from "../tests/helpers/word";
import { openDocumentFromAll } from "./all";
import {
  addDocuments,
  coreOf,
  createDataFolder,
  dismissChatSetup,
  launchApp,
  openDocumentAt,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "./app";
import { connectOwnAiStandIn, installOwnAiDriverShim, writeOwnAiCheckConfig } from "./ownAiStandIn";

/*
 * A Word file that hides text (#5198). The scripted stand-in for Claude Code checks; no model, no key.
 */

const CASES = [
  {
    language: "en",
    draft: "Third draft, not for sending",
    berths: "Berths",
    before: "A berth costs ",
    hidden: "4,900 euros last year and ",
    after: "4,200 euros a day.",
    tolls: "Tolls",
    filler: "The harbour office is open on weekdays.",
  },
  {
    language: "zh-CN",
    draft: "第三稿，不要外发",
    berths: "停靠费",
    before: "一个泊位",
    hidden: "去年为4900欧元，今年",
    after: "每天4200欧元。",
    tolls: "过路费",
    filler: "港务处工作日照常办公。",
  },
] as const;

const hiddenRun = (text: string) =>
  `<w:r><w:rPr><w:vanish/></w:rPr><w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r>`;

const folders: string[] = [];
const folder = async () => {
  folders.push(await createDataFolder());
  return folders.at(-1) ?? "";
};
test.afterEach(async () => {
  for (const each of folders.splice(0)) await removeDataFolder(each);
});

for (const words of CASES) {
  // protects=a Word file with hidden text shows its outline and a cited sentence as its page does, and its check says on the card and the button that hidden text wasn't read (#5198); fails_when=a hidden heading is in the outline or moves the cited section, the sentence around hidden words isn't found, or the check reads as all supported
  test(`hidden text of a Word file is named and not shown (${words.language})`, async () => {
    test.setTimeout(120_000);
    const { language, before, after } = words;
    const [dataDir, files, bin, scenario] = [
      await folder(),
      await folder(),
      await folder(),
      await folder(),
    ];
    const sentence = before + after;
    await writeOwnAiCheckConfig(scenario, {
      truth: [
        { match: sentence, verdict: "supported", sourceQuote: sentence },
        { match: "", verdict: "nothing to check" },
      ],
    });
    await writeFile(join(files, "Harbour facts.md"), sentence);
    await writeFile(
      join(files, "Harbour tariff.docx"),
      wordFile({
        body: [
          paragraph(hiddenRun(words.draft), { style: "Heading1" }),
          paragraph(words.tolls, { style: "Heading1" }),
          ...Array.from({ length: 60 }, () => paragraph(words.filler)),
          paragraph(words.berths, { style: "Heading1" }),
          paragraph(run(before) + hiddenRun(words.hidden) + run(after)),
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
        join(files, "Harbour tariff.docx"),
      ]);
      await openDocumentFromAll(window, "Harbour tariff");
      const viewer = window.getByTestId("viewer");
      const notRead = translate(language, "unreadPlaces.notRead", {
        places: translate(language, "unreadPlaces.hiddenText"),
      });
      const button = window.getByTestId("file-check").getByTestId("note-check");
      await pointAndClick(window, button);
      const card = window.getByTestId("file-check-card");
      const row = card.getByTestId("file-unread-places");
      await expect(row).toHaveText(notRead, { timeout: 30_000 });
      await expect(card).toContainText(translate(language, "checks.row.supported", { count: "1" }));
      await expect(card).not.toContainText(translate(language, "health.allSupported"));
      await expect(button).toHaveAttribute("title", new RegExp(notRead));
      await window.screenshot({ path: test.info().outputPath(`card-${language}.png`) });

      const core = await coreOf(window);
      const cited = await core.evaluate(async (bridge, quote) => {
        const found = (await bridge.listDocuments()).find(({ kind }) => kind === "docx");
        if (!found) return null;
        const { pages } = await bridge.readDocumentText(found.id);
        const page = pages.find(({ text }) => text.includes(quote))?.page;
        return page === undefined ? null : { documentId: found.id, page };
      }, sentence);
      if (!cited) throw new Error("The sentence isn't read as the page shows it.");
      await openDocumentAt(window, {
        documentId: cited.documentId,
        quote: sentence,
        pageFrom: cited.page,
        pageTo: cited.page,
      });
      const marked = viewer.locator("[data-quote-highlight]");
      await expect(marked.first()).toBeInViewport();
      expect((await marked.allTextContents()).join("")).toBe(sentence);

      await pointAndClick(window, viewer.getByTestId("outline-button"));
      const items = viewer.getByTestId("outline-item");
      await expect(items).toHaveText([words.tolls, words.berths]);
      await pointAndClick(window, items.first());
      await expect(marked.first()).not.toBeInViewport();
      await expect(viewer.getByText(words.tolls, { exact: true }).first()).toBeInViewport();
    } finally {
      await app.close();
    }
  });
}
