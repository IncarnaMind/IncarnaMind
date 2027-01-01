import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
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
            .replaceAll(/\s/gu, ""),
        )
        .toBe(quote.replaceAll(/\s/gu, ""));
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

test("opening the current PDF follows a Citation to its new page", async () => {
  test.setTimeout(120_000);
  const folders = await Promise.all(Array.from({ length: 5 }, () => createDataFolder()));
  const [dataDir = "", source = "", bin = "", home = "", scenario = ""] = folders;
  const quote = "The ferry carried 412 passengers during the summer.";
  const file = join(source, "Harbour.pdf");
  const original = [{ lines: ["Harbour report."] }, { lines: [quote] }];
  await writeFile(file, buildPdf(original));
  const { app, window } = await launchApp(dataDir, {
    home,
    ownAi: await installOwnAiDriverShim(bin),
    extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenario },
  });
  try {
    await dismissChatSetup(window);
    await connectOwnAiStandIn(window);
    await setWindowSize(app, window, 1440, 900);
    await addDocuments(window, [file]);
    const docId = await documentIdOf(window, "Harbour");
    const hash = () =>
      window.evaluate(async (id) => {
        const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        return (await core.listDocuments()).find((document) => document.id === id)?.contentHash;
      }, docId);
    const before = await hash();
    await writeOwnAiScenario(scenario, {
      mode: "cite-script",
      entries: [{ docId, quoteMatch: quote, citeQuote: quote, text: `${quote} {{H}}` }],
    });
    await newMind(window);
    await askNoteOwnAi(window, "What does the harbour report say?");
    await pointAt(
      window,
      window
        .getByTestId("mind-editor")
        .getByTestId("citation")
        .first()
        .getByTestId("citation-chip"),
    );
    await window.getByTestId("citation-card").getByTestId("citation-open").click();
    const viewer = window.getByTestId("viewer");
    await expect(
      viewer.locator('[data-page-number="2"] [data-quote-highlight]').first(),
    ).toBeVisible();
    await writeFile(file, buildPdf([{ lines: ["New cover page."] }, ...original]));
    await expect.poll(hash, { timeout: 30_000 }).not.toBe(before);
    await expect(viewer.getByTestId("viewer-open-current")).toBeVisible({ timeout: 30_000 });
    await viewer.getByTestId("viewer-open-current").click();
    await expect(
      viewer.locator('[data-page-number="3"] [data-quote-highlight]').first(),
    ).toBeVisible();
    await expect(viewer.locator('[data-page-number="3"] [data-quote-highlight]')).toHaveText([
      quote,
    ]);
  } finally {
    await app.close();
    await Promise.all(folders.map(removeDataFolder));
  }
});
