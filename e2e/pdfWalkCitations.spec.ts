import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { buildPdf } from "../tests/helpers/pdf";
import {
  addDocuments,
  createDataFolder,
  dismissChatSetup,
  documentIdOf,
  launchApp,
  newMind,
  pointAt,
  removeDataFolder,
  setWindowSize,
} from "./app";
import {
  askNoteOwnAi,
  connectOwnAiStandIn,
  installOwnAiDriverShim,
  writeOwnAiScenario,
} from "./ownAiStandIn";

test("PDF Citations mark the quoted words over lines, columns and pages", async () => {
  test.setTimeout(120_000);
  const folders = await Promise.all(Array.from({ length: 5 }, () => createDataFolder()));
  const [dataDir = "", source = "", bin = "", home = "", scenario = ""] = folders;
  const lineQuote = "The ferry carried 412 passengers during the summer.";
  const columnQuote = "The northern quay opened in April and welcomed vessels in May.";
  const pageQuote = "The council paid for the harbour repairs from its own reserves this year.";
  const column = (lines: readonly string[], x: number) =>
    lines.map((text, at) => ({ text, x, y: 720 - at * 15 }));
  await writeFile(
    join(source, "Harbour.pdf"),
    buildPdf([
      {
        placed: [
          ...column(
            [
              "The ferry carried 412 passengers",
              "during the summer.",
              "The northern quay opened in April",
            ],
            72,
          ),
          ...column(
            ["and welcomed vessels in May.", "The council paid for the harbour repairs"],
            330,
          ),
        ],
      },
      { lines: ["from its own reserves this year."] },
    ]),
  );
  const { app, window } = await launchApp(dataDir, {
    home,
    ownAi: await installOwnAiDriverShim(bin),
    extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenario },
  });
  try {
    await dismissChatSetup(window);
    await connectOwnAiStandIn(window);
    await setWindowSize(app, window, 1440, 900);
    await addDocuments(window, [join(source, "Harbour.pdf")]);
    const docId = await documentIdOf(window, "Harbour");
    await writeOwnAiScenario(scenario, {
      mode: "cite-script",
      entries: [lineQuote, columnQuote, pageQuote].map((quote) => ({
        docId,
        quoteMatch: quote.slice(0, 20),
        citeQuote: quote,
        text: `${quote} {{H}}`,
      })),
    });
    await newMind(window);
    await askNoteOwnAi(window, "What does the harbour report say?");
    const citations = window.getByTestId("mind-editor").getByTestId("citation");
    await expect(citations).toHaveCount(3);
    for (const [at, quote] of [lineQuote, columnQuote, pageQuote].entries()) {
      await pointAt(window, citations.nth(at).getByTestId("citation-chip"));
      const card = window.getByTestId("citation-card");
      await expect(card.locator("blockquote")).toHaveText(quote);
      await card.getByTestId("citation-open").click();
      const viewer = window.getByTestId("viewer");
      await expect(viewer.getByTestId("viewer-quote-mark")).toHaveAttribute("data-check", "found");
      await expect
        .poll(async () =>
          (await viewer.locator("[data-quote-highlight]").allTextContents())
            .join("")
            .replaceAll(/\s+/gu, " ")
            .trim(),
        )
        .toBe(quote);
      const pages = await viewer
        .locator("[data-quote-highlight]")
        .evaluateAll((marks) => [
          ...new Set(
            marks.map(
              (mark) => mark.closest<HTMLElement>("[data-page-number]")?.dataset.pageNumber,
            ),
          ),
        ]);
      expect(pages).toEqual(at === 2 ? ["1", "2"] : ["1"]);
    }
  } finally {
    await app.close();
    await Promise.all(folders.map(removeDataFolder));
  }
});
