/**
 * A check's results in a workbook's cells and on a deck's slides (#4972): what needs a look is
 * marked without a press, and a mark, a cell or a row of the check card opens the sentence's own
 * card there, as in a Word file. Set INCARNAMIND_SCREENSHOTS to a folder to keep pictures.
 */
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type ElectronApplication, expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { WorkbookBuilder } from "../tests/helpers/financeWorkbooks";
import {
  FINE,
  FULL_CELLS,
  fullWorkbook,
  GROUPED,
  markedDeck,
  markedWorkbook,
  NOTED,
  TWICE,
} from "../tests/helpers/markedOffice";
import { buildPdf } from "../tests/helpers/pdf";
import { paragraph, wordFile } from "../tests/helpers/word";
import { openDocumentFromAll } from "./all";
import {
  addDocuments,
  boxOf,
  catchCopies,
  copied,
  createDataFolder,
  dismissChatSetup,
  launchApp,
  motionSettled,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "./app";
import {
  connectOwnAiStandIn,
  installOwnAiDriverShim,
  type OwnAiCheckConfig,
  writeOwnAiCheckConfig,
} from "./ownAiStandIn";

const SCREENSHOTS = process.env.INCARNAMIND_SCREENSHOTS;
const screenshot = async (window: Page, name: string) => {
  if (!SCREENSHOTS) return;
  await motionSettled(window);
  await window.screenshot({ path: join(SCREENSHOTS, `${name}.png`) });
};
const TRUTH: NonNullable<OwnAiCheckConfig["truth"]> = [
  { match: "wrong", verdict: "not found", explanation: "No Document says so." },
  { match: FINE, verdict: "supported", sourceQuote: "The harbour master signs the plan." },
  ...["Harbour plan", "Tides", "Dredging", "Questions"].map((match) => ({
    match,
    verdict: "nothing to check",
  })),
];
const PARTLY_TRUTH: NonNullable<OwnAiCheckConfig["truth"]> = [
  {
    match: "wrong",
    verdict: "partly supported",
    explanation: "Only part is in the harbour log.",
  },
  {
    match: "dry",
    verdict: "partly supported",
    explanation: "Only part is in the harbour log.",
  },
  { match: FINE, verdict: "supported", sourceQuote: "The harbour master signs the plan." },
];
const WORDS = {
  en: { hidden: /B5.*hidden/, notes: "Speaker notes", two: /slide\s2…/, four: /slide\s4…/ },
  "zh-CN": { hidden: /B5.*隐藏/, notes: "演讲者备注", two: /第\s*2\s*张/, four: /第\s*4\s*张/ },
} as const;

let folders: string[];
test.beforeEach(async () => {
  folders = await Promise.all(Array.from({ length: 4 }, () => createDataFolder()));
});
test.afterEach(async () => {
  await Promise.all(folders.map(removeDataFolder));
});

async function checked(
  name: string,
  bytes: Buffer,
  language: "en" | "zh-CN",
  truth = TRUTH,
): Promise<{ app: ElectronApplication; window: Page }> {
  const [dataDir = "", sources = "", ownBin = "", scenarioDir = ""] = folders;
  await writeFile(join(sources, name), bytes);
  await writeFile(join(sources, "Harbour log.pdf"), buildPdf([{ lines: ["Harbour log", FINE] }]));
  await writeOwnAiCheckConfig(scenarioDir, { truth });
  const { app, window } = await launchApp(dataDir, {
    ownAi: await installOwnAiDriverShim(ownBin),
    extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
  });
  await dismissChatSetup(window);
  await setWindowSize(app, window, 1440, 900);
  await setLanguage(window, language);
  await connectOwnAiStandIn(window);
  await addDocuments(window, [join(sources, name), join(sources, "Harbour log.pdf")]);
  await openDocumentFromAll(window, name.replace(/\.\w+$/, ""));
  const check = window.getByTestId("file-check").getByTestId("note-check");
  await pointAndClick(window, check);
  await expect(check).toHaveAttribute("data-state", "look", { timeout: 30_000 });
  const card = window.getByTestId("file-check-card");
  if (await card.isVisible()) await window.keyboard.press("Escape");
  await expect(card).toBeHidden();
  return { app, window };
}

/** The file's check card, opened from its button. */
async function openCheckCard(window: Page) {
  if (await window.getByTestId("claim-card").isVisible()) await window.keyboard.press("Escape");
  await pointAndClick(window, window.getByTestId("file-check").getByTestId("note-check"));
  const card = window.getByTestId("file-check-card");
  await expect(card).toBeVisible();
  return card;
}

/** The sentence's card, beside its place and inside the window. */
async function expectCardAt(window: Page, place: string) {
  const card = window.getByTestId("claim-card");
  await expect(card).toBeVisible();
  const size = await window.evaluate(() => ({ width: innerWidth, height: innerHeight }));
  // A PDF's marks are made anew as each page near by is drawn, so one can go while it is measured.
  await expect(async () => {
    const at = await boxOf(window.locator(place).first());
    const box = await boxOf(card);
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(size.width);
    expect(box.y + box.height).toBeLessThanOrEqual(size.height);
    const down = Math.max(box.y - (at.y + at.height), at.y - (box.y + box.height), 0);
    const across = Math.max(box.x - (at.x + at.width), at.x - (box.x + box.width), 0);
    expect(down + across, "the card is beside its place").toBeLessThan(40);
  }).toPass({ timeout: 5_000 });
}

for (const language of ["en", "zh-CN"] as const) {
  // protects=a workbook's results are marked in their cells without a press, and the card opens beside a cell by press, Space and Next, goes to a hidden row, a merged cell and a far column, and never offers to change the file (#4972); fails_when=a cell isn't marked, the card opens elsewhere or outside the window, Next stops, or Accept or Keep is offered
  test(`a workbook's cells show their results and open the card (${language})`, async () => {
    const words = WORDS[language];
    const { app, window } = await checked("Berths.xlsx", markedWorkbook(), language, PARTLY_TRUTH);
    try {
      const cells = window.locator('td[data-check="look"]');
      await expect(cells).toHaveCount(3);
      const open = '[data-testid="viewer-cell-open"]';
      await screenshot(window, `sheet-${language}-marks`);
      await pointAndClick(window, cells.first());
      await expectCardAt(window, open);
      const card = window.getByTestId("claim-card");
      await expect(card.getByTestId("claim-place")).toContainText("B3");
      await expect(card.getByTestId("claim-accept-change")).toHaveCount(0);
      await expect(card.getByTestId("claim-keep")).toHaveCount(0);
      await screenshot(window, `sheet-${language}-card`);

      await window.keyboard.press("Escape");
      await expect(card).toBeHidden();
      await window.keyboard.press("Space");
      const next = card.getByTestId("claim-next");
      await expect(next).toBeFocused();

      const places = [words.hidden, /B7/, /B40/, /Z60/, /B3/];
      for (const [at, place] of places.entries()) {
        await window.keyboard.press("Enter");
        await expect(card.getByTestId("claim-place")).toHaveText(place);
        await expectCardAt(window, open);
        if (at === 0 || at === 3) await screenshot(window, `sheet-${language}-place${at}`);
      }

      // Scrolled under the frozen row, the cell takes its card with it.
      await window.getByTestId("viewer-grid").evaluate((grid) => {
        grid.scrollTop = 600;
      });
      await expect(card).toBeHidden();
      await window.getByTestId("viewer-grid").evaluate((grid) => {
        grid.scrollTop = 0;
      });
      await setWindowSize(app, window, 900, 660);
      if (await card.isVisible()) await window.keyboard.press("Escape");
      await pointAndClick(window, cells.first());
      await expectCardAt(window, open);
      await screenshot(window, `sheet-${language}-900`);
    } finally {
      await app.close();
    }
  });

  // protects=a cell its text fills shows its result's sign too, whole and on the cell's corner, in a frozen pane as well, and the sheet keeps its sizes (#5002); fails_when=a full cell has a wash and no sign, a header or a neighbour is drawn over the sign, the sign stands on the figure, or a marked row or column grows
  test(`a full cell shows its sign (${language})`, async () => {
    const { app, window } = await checked("Fares.xlsx", fullWorkbook(), language, [
      ...Object.entries(FULL_CELLS).flatMap(([verdict, matches]) =>
        matches.map((match) => ({
          match,
          verdict,
          explanation: "The log says otherwise.",
          ...(verdict === "contradicted" && { sourceQuote: FINE }),
        })),
      ),
      { match: "", verdict: "nothing to check" },
    ]);
    try {
      const signs = window.locator("td .viewer-cell-check[data-corner]");
      await expect(signs).toHaveCount(8);
      await expect(window.locator('td[data-check="look"] .viewer-cell-check')).toBeHidden();
      const seen = await signs.evaluateAll((all) =>
        all
          .filter((sign) => sign.checkVisibility())
          .map((sign) => {
            const td = sign.closest("td") as HTMLElement;
            const [box, cell] = [sign.getBoundingClientRect(), td.getBoundingClientRect()];
            const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
            (sign as HTMLElement).style.pointerEvents = "auto";
            const covered = [-4, 4].some((by) =>
              [document.elementFromPoint(x + by, y), document.elementFromPoint(x, y + by)].some(
                (over) => !sign.contains(over),
              ),
            );
            (sign as HTMLElement).style.pointerEvents = "";
            const off = Math.hypot(
              Math.min(Math.abs(x - cell.left), Math.abs(x - cell.right)),
              Math.min(Math.abs(y - cell.top), Math.abs(y - cell.bottom)),
            );
            return { ref: td.dataset.ref, covered, onCorner: off < 1.5 };
          }),
      );
      expect(seen).toEqual(
        ["B1", "A2", "D2", "B3", "C4", "E6", "D7"].map((ref) => ({
          ref,
          covered: false,
          onCorner: true,
        })),
      );
      const sizeOf = async (ref: string) => {
        const { width, height } = await boxOf(window.locator(`td[data-ref="${ref}"]`));
        return { width, height };
      };
      expect(await sizeOf("B3")).toEqual(await sizeOf("B5"));
      expect(await sizeOf("D7")).toEqual(await sizeOf("D5"));
      await screenshot(window, `sheet-${language}-full`);
    } finally {
      await app.close();
    }
  });

  // protects=a deck's results are marked beside their lines, a line written twice has both, Next goes from slide to slide, into a group and opens the speaker notes, the card is gone while a text of the slide is typed in, and a narrower window keeps the slide (#4972); fails_when=a mark is missing or doubled, Next or the notes don't open, a card stands over what is typed, or the deck jumps to another slide
  test(`a deck's lines show their results and open the card (${language})`, async () => {
    const words = WORDS[language];
    const { app, window } = await checked("Harbour plan.pptx", markedDeck(), language);
    try {
      const slide = (number: number) =>
        window.locator(`[data-testid="viewer-slide"][data-slide="${number}"]`);
      const marks = slide(2).locator('[data-testid="claim-mark"][data-check="unsupported"]');
      await expect(marks).toHaveCount(2);
      await expect(slide(2).locator(".claim-wash--unsupported")).toHaveText([TWICE, TWICE]);
      await expect(slide(3).locator(".claim-wash--unsupported")).toHaveText(GROUPED);
      await screenshot(window, `deck-${language}-marks`);

      const card = window.getByTestId("claim-card");
      await pointAndClick(window, marks.first());
      await expectCardAt(window, '[data-slide="2"] .claim-wash--unsupported');
      await expect(card.getByTestId("claim-accept-change")).toHaveCount(0);
      const asked = window.getByTestId("viewer-deck-ask-input");
      await expect(asked).toHaveAttribute("placeholder", words.two);
      await screenshot(window, `deck-${language}-card`);

      const next = card.getByTestId("claim-next");
      await pointAndClick(window, next);
      await expect(next).toBeFocused();
      await window.keyboard.press("Enter");
      await expectCardAt(window, '[data-slide="3"] .claim-wash--unsupported');
      await expect(slide(4).locator("details")).not.toHaveAttribute("open", "");
      await window.keyboard.press("Enter");
      await expect(card.getByTestId("claim-place")).toHaveText(words.notes);
      await expect(slide(4).locator("details")).toHaveAttribute("open", "");
      await expect(slide(4).locator(".claim-wash--unsupported")).toHaveText(NOTED);
      await expectCardAt(window, '[data-slide="4"] .claim-wash--unsupported');
      await screenshot(window, `deck-${language}-notes`);

      await setWindowSize(app, window, 900, 660);
      await expect(slide(4)).toBeInViewport();
      await expect(asked).toHaveAttribute("placeholder", words.four);

      await setWindowSize(app, window, 1440, 900);
      await window.keyboard.press("Enter");
      await expectCardAt(window, '[data-slide="2"] .claim-wash--unsupported');
      await slide(2).getByText(TWICE).last().dblclick();
      await expect(slide(2).locator('[contenteditable="true"]')).toBeVisible();
      await expect(card).toBeHidden();
      await expect(slide(2).getByTestId("file-check-marks")).toHaveAttribute("inert", "");
      await screenshot(window, `deck-${language}-typing`);
      await window.keyboard.press("Escape");
      await expect(slide(2).getByTestId("file-check-marks")).not.toHaveAttribute("inert", "");

      const checkCard = await openCheckCard(window);
      await screenshot(window, `deck-${language}-check`);
      // The count goes on from the place last gone to: the same line's second one (#5040).
      await pointAndClick(window, checkCard.getByTestId("file-health-look"));
      await expectCardAt(window, '[data-slide="2"] .claim-wash--unsupported >> nth=1');
    } finally {
      await app.close();
    }
  });
}

/** What `FAR_APART` holds: three wrong sentences with pages of plain ones between them. */
const FAR_APART = [
  "The first quay is wrong.",
  "The middle quay is wrong.",
  "The last quay is wrong.",
];
const PLAIN = "The harbour keeps its books in the old customs house.";
const pagesApart = (page: number) => (page % 6 === 0 ? FAR_APART[page / 6] : undefined) ?? PLAIN;
const longPdf = () =>
  Buffer.from(
    buildPdf(
      Array.from({ length: 13 }, (_, page) => ({ lines: [`Page ${page + 1}`, pagesApart(page)] })),
    ),
  );
const longWord = () =>
  wordFile({
    body: Array.from({ length: 121 }, (_, at) =>
      paragraph(at % 10 === 0 ? pagesApart(at / 10) : PLAIN),
    ).join(""),
  });
const CORRECTED: typeof TRUTH = [
  {
    match: "wrong",
    verdict: "contradicted",
    sourceQuote: FINE,
    explanation: "The log says otherwise.",
    change: { replace: "wrong", with: "signed" },
  },
  { match: "", verdict: "nothing to check" },
];

const ASKS = {
  en: {
    ask: "Ask Claude Code for corrections",
    copy: "Copy corrections",
    entry:
      "Now: The middle quay is wrong.\nWrite: The middle quay is signed.\nSource: Harbour log, p.",
  },
  "zh-CN": {
    ask: "请 Claude Code 给出更正",
    copy: "复制更正",
    entry: "原文：The middle quay is wrong.\n改为：The middle quay is signed.\n来源：Harbour log，",
  },
} as const;

for (const [name, bytes] of [
  ["Quays.docx", longWord],
  ["Quays.pdf", longPdf],
] as const) {
  for (const language of ["en", "zh-CN"] as const) {
    // protects=the card of a Word file's and a PDF's sentence goes to the next one that needs a look, on a page not drawn yet too, and shows the suggested change to copy, with nothing that would change the file (#4972), and its check card copies every correction and opens the first one from the count (#4992); fails_when=Next or Previous is missing, stops, or opens the card away from its sentence, or Accept or Keep is offered
    test(`the card on ${name} goes to the next result and shows the change (${language})`, async () => {
      const { app, window } = await checked(name, bytes(), language, CORRECTED);
      try {
        const card = window.getByTestId("claim-card");
        await pointAndClick(window, window.getByTestId("claim-mark").first());
        await expect(card.getByTestId("claim-change-text")).toContainText("signed");
        await expect(card.getByTestId("claim-accept-change")).toHaveCount(0);
        await expect(card.getByTestId("claim-keep")).toHaveCount(0);
        await screenshot(window, `${name.slice(6)}-${language}-card`);
        const next = card.getByTestId("claim-next");
        await pointAndClick(window, next);
        for (const words of [FAR_APART[1], FAR_APART[2], FAR_APART[0]]) {
          const sentence = window.locator("mark.claim-wash", { hasText: words });
          await expect(sentence).toBeInViewport();
          await expectCardAt(window, `mark.claim-wash:has-text("${words}")`);
          await expect(next).toBeFocused();
          await screenshot(window, `${name.slice(6)}-${language}-${words?.split(" ")[1]}`);
          await window.keyboard.press("Enter");
        }
        await pointAndClick(window, card.getByTestId("claim-previous"));
        await expectCardAt(window, `mark.claim-wash:has-text("${FAR_APART[0]}")`);
        await pointAndClick(window, card.getByTestId("claim-previous"));
        await expectCardAt(window, `mark.claim-wash:has-text("${FAR_APART[2]}")`);

        const checkCard = await openCheckCard(window);
        const buttons = checkCard.locator(".check-card-actions button");
        const { ask, copy } = ASKS[language];
        const asNote = language === "en" ? "Edit as a note" : "作为笔记编辑";
        const again = language === "en" ? "Check again" : "重新核对";
        await expect(buttons).toHaveText(
          name === "Quays.pdf" ? [copy, ask, again] : [ask, copy, asNote, again],
        );
        await screenshot(window, `${name.slice(6)}-${language}-check`);
        await catchCopies(window);
        await pointAndClick(window, checkCard.getByTestId("file-check-copy-corrections"));
        await expect.poll(() => copied(window)).toContain(ASKS[language].entry);
        // The list goes to whoever wrote the file: the card says what it names, and copies it without (#110).
        const source = "“Harbour log”";
        await expect(checkCard.getByTestId("file-check-copied-tells")).toContainText(source);
        await screenshot(window, `${name.slice(6)}-${language}-copied`);
        await pointAndClick(window, checkCard.getByTestId("file-check-copy-without-sources"));
        await expect.poll(() => copied(window)).not.toContain("Harbour log");
        await expect(checkCard.getByTestId("file-check-copied-tells")).toHaveCount(0);
        await pointAndClick(window, checkCard.getByTestId("file-health-look"));
        await expect(checkCard).toBeHidden();
        await expectCardAt(window, `mark.claim-wash:has-text("${FAR_APART[0]}")`);
      } finally {
        await app.close();
      }
    });
  }
}

const TOTALS = {
  en: {
    differs: "Total · 2027: saved 17,300, worked out 16,300",
    out: "All · Cost leaves out Ferries (900)",
  },
  "zh-CN": {
    differs: "Total · 2027：保存的是 17,300，重新计算为 16,300",
    out: "All · Cost没有算进Ferries（900）",
  },
} as const;

for (const language of ["en", "zh-CN"] as const) {
  // protects=a formula whose saved result differs and a total that leaves out a figure open their own card on their cells, saying what their rows say, with Next going on to the sentences, and no quote (#4972); fails_when=a marked formula opens nothing, or its card says something else or offers a change
  test(`a marked formula opens its own card (${language})`, async () => {
    const words = TOTALS[language];
    const book = new WorkbookBuilder();
    const plan = book.sheet("Plan").text("A1", "Item").text("B1", "2027");
    plan.text("A2", "Rent").number("B2", 14000).text("A3", "Insurance").number("B3", 2300);
    plan.text("A4", "Total").formula("B4", "SUM(B2:B3)", 17300);
    plan.text("A6", "The plan is wrong.");
    const costs = book.sheet("Costs").text("A1", "Station").text("B1", "Cost");
    costs.text("A2", "Quay").number("B2", 500).text("A3", "Dock").number("B3", 700);
    costs.text("A4", "Ferries").number("B4", 900);
    costs.text("A5", "All").formula("B5", "SUM(B2:B3)", 1200);
    const { app, window } = await checked("Totals.xlsx", book.xlsx(), language, [
      { match: "wrong", verdict: "not found", explanation: "No Document says so." },
      { match: "", verdict: "nothing to check" },
    ]);
    try {
      const card = window.getByTestId("claim-card");
      const said = card.getByTestId("claim-formula");
      const open = '[data-testid="viewer-cell-open"]';
      await pointAndClick(window, window.locator('td[data-check="contradicted"]'));
      await expect(said).toHaveText(words.differs);
      await expect(card.getByTestId("claim-place")).toHaveText("B4");
      await expectCardAt(window, open);
      for (const id of ["claim-accept-change", "claim-keep", "claim-quote"]) {
        await expect(card.getByTestId(id)).toHaveCount(0);
      }
      await screenshot(window, `formula-${language}-differs`);

      await window.keyboard.press("Escape");
      await expect(card).toBeHidden();
      await window.keyboard.press("Space");
      await expect(card.getByTestId("claim-next")).toBeFocused();
      await window.keyboard.press("Enter");
      await expect(said).toHaveText(words.out);
      await expect(card.getByTestId("claim-place")).toHaveText("B5");
      await expectCardAt(window, open);
      await screenshot(window, `formula-${language}-left-out`);
      await window.keyboard.press("Enter");
      await expect(card.getByTestId("claim-place")).toContainText("A6");

      const checkCard = await openCheckCard(window);
      await screenshot(window, `formula-${language}-check`);
      await pointAndClick(window, checkCard.getByTestId("file-health-look"));
      await expect(checkCard).toBeHidden();
      await expect(said).toHaveText(words.differs);
      await expect(card.getByTestId("claim-place")).toHaveText("B4");
    } finally {
      await app.close();
    }
  });
}

for (const [name, bytes] of [
  ["Harbour plan.pptx", markedDeck],
  ["Quays.docx", longWord],
] as const) {
  // protects=the change a check gave is shown on a deck's and a Word file's card, and not once its source is in a Folder that keeps its Documents inside (#4972); fails_when=the card shows words from a Document kept inside, or never shows the change; no_claim=the quote, which every file's card shows
  test(`the card on ${name} shows no change that comes from a Document kept inside its Folder`, async () => {
    const { app, window } = await checked(name, bytes(), "en", CORRECTED);
    try {
      const card = window.getByTestId("claim-card");
      await pointAndClick(window, window.getByTestId("claim-mark").first());
      await expect(card.getByText("Suggested change")).toBeVisible();
      await window.evaluate(async () => {
        const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        const { id } = await core.createLibraryGroup({
          name: "Private",
          description: "",
          keepInside: true,
        });
        const log = (await core.listDocuments()).find((each) =>
          each.name.startsWith("Harbour log"),
        );
        if (log) await core.assignDocumentGroup(log.id, id);
      });
      await expect(card.getByText("Kept inside Private")).toBeVisible();
      await expect(card.getByText("Suggested change")).toHaveCount(0);
    } finally {
      await app.close();
    }
  });
}

/** A row a berth: its name, what is said of it and its length. */
const berths = (rows: Readonly<Record<string, string>>) => {
  const book = new WorkbookBuilder();
  const sheet = book.sheet("Berths").text("A1", "Berth").text("B1", "Said").text("C1", "Metres");
  Object.entries(rows).forEach(([name, said], at) => {
    sheet
      .text(`A${at + 2}`, name)
      .text(`B${at + 2}`, said)
      .number(`C${at + 2}`, said.length * 10);
  });
  return book.xlsx();
};

// protects=a workbook changed on disk shows the results of the lines that read the same at once, at their new cells, and its next check asks about the others alone (#4972); fails_when=the results are gone until a check, one stands on another line, or an unchanged line is asked about again
test("a workbook changed in Excel keeps the results of its unchanged lines", async () => {
  const [, sources = "", , scenarioDir = ""] = folders;
  const logFile = join(scenarioDir, "asked.jsonl");
  const kept = "The north berth is wrong.";
  const { app, window } = await checked(
    "Berths.xlsx",
    berths({ North: kept, South: "The south berth is wrong." }),
    "en",
    PARTLY_TRUTH,
  );
  try {
    const marked = window.locator('td[data-check="look"]').filter({ hasText: "berth" });
    await expect(marked).toHaveText([kept, "The south berth is wrong."]);
    await writeOwnAiCheckConfig(scenarioDir, { truth: PARTLY_TRUTH, logFile });
    await writeFile(
      join(sources, "Berths.xlsx"),
      berths({ East: "The east berth is wrong.", North: kept, South: "The south berth is dry." }),
    );
    await expect(window.getByText("The south berth is dry.")).toBeVisible();
    await expect(marked).toHaveText([kept]);
    await screenshot(window, "kept-sheet");
    const check = window.getByTestId("file-check").getByTestId("note-check");
    await pointAndClick(window, check);
    await screenshot(window, "kept-sheet-card");
    await pointAndClick(window, window.getByTestId("file-check-again"));
    await expect(marked).toHaveCount(3, { timeout: 30_000 });
    const asked = await readFile(logFile, "utf8");
    expect(asked).toContain("The east berth is wrong.");
    expect(asked).toContain("The south berth is dry.");
    expect(asked, "an unchanged line is asked about once").not.toContain(kept);
  } finally {
    await app.close();
  }
});

// protects=a deck whose text is changed here keeps the results of its other lines without a check (#4972); fails_when=an edit on a slide takes the marks off every slide, or the changed line keeps its own
test("a deck edited here keeps the results of its other lines", async () => {
  const { app, window } = await checked("Harbour plan.pptx", markedDeck(), "en");
  try {
    const slide = (number: number) =>
      window.locator(`[data-testid="viewer-slide"][data-slide="${number}"]`);
    await slide(3).getByText(GROUPED).dblclick();
    await expect(slide(3).locator('[contenteditable="true"]')).toBeVisible();
    await window.keyboard.press("ControlOrMeta+A");
    await window.keyboard.type("The grouped crane is new.");
    await window.keyboard.press("Escape");
    const button = window.getByTestId("file-check").getByTestId("note-check");
    await expect(button).toContainText("Partly checked");
    await expect(button).toHaveAttribute("title", /^Partly checked · 3 need a look/);
    await expect(slide(2).locator(".claim-wash--unsupported")).toHaveText([TWICE, TWICE]);
    await expect(slide(3).getByTestId("claim-mark")).toHaveCount(0);
    await expect(slide(3).locator(".claim-wash--unsupported")).toHaveCount(0);
    await screenshot(window, "kept-deck");
  } finally {
    await app.close();
  }
});
