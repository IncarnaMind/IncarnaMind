import { createHash } from "node:crypto";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { CalculatedFigure, CoreBridge } from "../src/core/api";
import { calculatedFigureNode } from "../src/shared/calculatedFigures";
import { FORMULA_VERSION } from "../src/shared/formula";
import { translate } from "../src/shared/i18n";
import { dcfWorkbook } from "../tests/helpers/financeWorkbooks";
import { buildPdf } from "../tests/helpers/pdf";
import {
  addDocuments,
  createDataFolder,
  dismissChatSetup,
  launchApp,
  motionSettled,
  newMind,
  pointAndClick,
  pointAt,
  removeDataFolder,
  runCommand,
  useOutputLocation as saveNewFilesIn,
  setLanguage,
  setWindowSize,
} from "./app";
import {
  insertIntoEditor,
  rentalCovenantWorkbook,
  returnToMindTab,
  traceWorkbookFigures,
} from "./figureHelpers";
import { connectOwnAiStandIn, installOwnAiDriverShim, writeOwnAiCheckConfig } from "./ownAiStandIn";

/*
 * Calculated figures and workbook formulas in a Note (#439, #2347, #4670):
 * - Two worked-out figures keep their formula and cited inputs as ascending =n markers; the one
 *   Check marks them Supported via the User's own AI stand-in; the card opens on hover and from
 *   the keyboard, opens an input's quote in its Document, converts to text, and Undo restores it.
 * - Workbook figures traced through `trace_formulas` and `what_if` show their formula chain and
 *   changed inputs on hover, appear with their formula and what-if change in Tie out figures
 *   without touching the workbook file, list multiple changed inputs together, and show a text
 *   covenant cell ("Breach") traced to its inputs.
 */

const SCREENSHOTS = process.env.INCARNAMIND_SCREENSHOTS;
async function screenshot(window: Page, name: string): Promise<void> {
  if (!SCREENSHOTS) return;
  await motionSettled(window);
  await window.screenshot({ path: join(SCREENSHOTS, `${name}.png`) });
}

let dataDir: string;
let sources: string;
let home: string;
let binDir: string;
let scenarioDir: string;

test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await createDataFolder();
  home = await createDataFolder();
  binDir = await createDataFolder();
  scenarioDir = await createDataFolder();
});

test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(sources);
  await removeDataFolder(home);
  await removeDataFolder(binDir);
  await removeDataFolder(scenarioDir);
});

for (const [language, width] of [
  ["en", 1440],
  ["zh-CN", 900],
] as const) {
  test(`two calculated figures keep their working in the note, check as supported, open their input, and convert to text (${language}, ${width}px)`, async () => {
    test.setTimeout(240_000);
    const t = (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) =>
      translate(language, key, params);
    const quote = "Revenue was 1,482.6 in 2025, compared with 1,231.0 in 2024.";
    const reportPath = join(sources, "Acme annual report 2025.pdf");
    await writeFile(reportPath, buildPdf([{ lines: [quote] }]));
    const claudeBin = await installOwnAiDriverShim(binDir);
    const { app, window } = await launchApp(dataDir, {
      home,
      ownAi: claudeBin,
      extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
    });
    try {
      await setWindowSize(app, window, width, 900);
      await dismissChatSetup(window);
      await connectOwnAiStandIn(window);
      await addDocuments(window, [reportPath]);
      await setLanguage(window, language);
      await newMind(window);

      const citation = await window.evaluate(async (text) => {
        const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        const [hit] = await core.searchPassages("1,482.6", { limit: 1 });
        if (!hit) throw new Error("Revenue passage not found.");
        const cited = await core.citePassage({ passageId: hit.passageId, text });
        if (!cited) throw new Error("Failed to cite revenue passage.");
        return cited;
      }, quote);

      const inputs = [
        {
          name: "rev_2025",
          label: "2025 revenue",
          citation,
          number: {
            chars: "1,482.6",
            at: quote.indexOf("1,482.6"),
            value: 1482.6,
            scale: 1,
            scaleWord: null,
            unit: { kind: "plain" as const },
            decimals: 1,
            approximate: false,
            reading: null,
          },
          cell: null,
          unitStatement: null,
        },
        {
          name: "rev_2024",
          label: "2024 revenue",
          citation,
          number: {
            chars: "1,231.0",
            at: quote.indexOf("1,231.0"),
            value: 1231.0,
            scale: 1,
            scaleWord: null,
            unit: { kind: "plain" as const },
            decimals: 1,
            approximate: false,
            reading: null,
          },
          cell: null,
          unitStatement: null,
        },
      ];
      const growth: CalculatedFigure = {
        label: "Revenue growth",
        formula: "(rev_2025 - rev_2024) / rev_2024",
        inputs,
        value: (1482.6 - 1231.0) / 1231.0,
        unit: { kind: "plain" },
        approximate: false,
        shown: "20.4%",
        show: { language, as: "percent", decimals: 1, scale: null },
        literals: [],
        engine: FORMULA_VERSION,
        written: null,
      };
      const share: CalculatedFigure = {
        label: "2024 share of 2025",
        formula: "rev_2024 / rev_2025",
        inputs,
        value: 1231.0 / 1482.6,
        unit: { kind: "plain" },
        approximate: false,
        shown: "83.0%",
        show: { language, as: "percent", decimals: 1, scale: null },
        literals: [],
        engine: FORMULA_VERSION,
        written: null,
      };

      const editor = window.getByTestId("mind-editor");
      await insertIntoEditor(editor, [
        {
          type: "paragraph",
          content:
            language === "en"
              ? [
                  { type: "text", text: "It grew " },
                  calculatedFigureNode(growth, "growth-1"),
                  { type: "text", text: ", and 2024 was " },
                  calculatedFigureNode(share, "share-1"),
                  { type: "text", text: " of 2025." },
                ]
              : [
                  { type: "text", text: "增长了 " },
                  calculatedFigureNode(growth, "growth-1"),
                  { type: "text", text: "，2024 年占 2025 年的 " },
                  calculatedFigureNode(share, "share-1"),
                  { type: "text", text: "。" },
                ],
        },
      ]);

      const figures = editor.getByTestId("calculated-figure");
      await expect(figures).toHaveCount(2);
      await expect(figures.nth(0)).toContainText("20.4%");
      await expect(figures.nth(1)).toContainText("83.0%");
      const markers = editor.getByTestId("calculated-figure-marker");
      await expect(markers.nth(0)).toHaveText(/^=\d+$/);
      await expect(markers.nth(1)).toHaveText(/^=\d+$/);
      const numbers = await markers.allTextContents();
      expect(Number(numbers[1]?.slice(1))).toBeGreaterThan(Number(numbers[0]?.slice(1)));
      await expect(figures.nth(0)).toHaveAttribute("data-state", "not-checked");

      // The one Check checks the sentence via the User's own AI stand-in.
      await writeOwnAiCheckConfig(scenarioDir, {
        truth: [{ match: "20.4%", verdict: "supported", sourceQuote: quote }],
      });
      await runCommand(window, "mind.check", t("mindCheck.command"));
      await expect(figures.nth(0)).toHaveAttribute("data-state", "supported", { timeout: 60_000 });
      await expect(figures.nth(1)).toHaveAttribute("data-state", "supported");

      // Hover opens the card: state line, formula in words and values, and both cited inputs.
      await pointAt(window, markers.nth(0));
      const card = window.locator(".calculated-figure-card");
      await expect(card).toBeVisible();
      await expect(card.locator(".calculated-figure-state")).toHaveText(t("claim.state.supported"));
      const formula = card.locator(".calculated-figure-formula");
      await expect(formula).toContainText("1,482.6");
      await expect(formula).toContainText("1,231.0");
      await expect(card.locator(".calculated-figure-input")).toHaveCount(2);
      await screenshot(window, `calculated-figure-card-${language}`);
      await window.mouse.move(0, 0);
      await expect(card).toBeHidden();

      // The keyboard opens it too, and Esc closes it back to the marker.
      await markers.nth(1).focus();
      await window.keyboard.press("Enter");
      await expect(card).toBeVisible();
      await window.keyboard.press("Escape");
      await expect(card).toBeHidden();
      await expect(markers.nth(1)).toBeFocused();

      // Open shows the input's quote in its Document, beside (or in a tab replacing) the Note.
      await markers.nth(0).focus();
      await window.keyboard.press("Enter");
      await pointAndClick(
        window,
        card.locator(".calculated-figure-input").first().getByRole("button").first(),
      );
      await expect(
        window.getByTestId("viewer").locator("[data-quote-highlight]").first(),
      ).toBeVisible({ timeout: 30_000 });

      // Convert to text keeps the shown words without the working; Undo brings the figure back.
      if (!(await editor.isVisible())) await returnToMindTab(window);
      await markers.nth(0).focus();
      await window.keyboard.press("Escape");
      await expect(card).toBeHidden();
      const fromMenu = async (label: string) => {
        await pointAndClick(window, figures.nth(1), { button: "right" });
        await pointAndClick(window, window.getByRole("menuitem", { name: label }));
      };
      await fromMenu(t("figures.inline.convert"));
      await expect(figures).toHaveCount(1);
      await expect(editor).toContainText("83.0%");
      await window.keyboard.press("ControlOrMeta+z");
      await expect(figures).toHaveCount(2);

      // Its menu opens the card, which stays, and Delete takes the number out with its working.
      await fromMenu(t("figures.inline.open"));
      await window.mouse.move(0, 0);
      await expect(card).toContainText("83.0%");
      await window.keyboard.press("Escape");
      await expect(card).toBeHidden();
      await fromMenu(t("figures.inline.delete"));
      await expect(figures).toHaveCount(1);
      await expect(editor).not.toContainText("83.0%");
      await window.keyboard.press("ControlOrMeta+z");
      await expect(figures).toHaveCount(2);
      await expect(editor).toContainText("83.0%");
    } finally {
      await app.close();
    }
  });
}

for (const [language, width] of [
  ["en", 1440],
  ["zh-CN", 900],
] as const) {
  test(`a workbook figure's card shows its formula chain and a what-if's changed input (${language}, ${width}px)`, async () => {
    test.setTimeout(240_000);
    const t = (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) =>
      translate(language, key, params);
    const bytes = dcfWorkbook().xlsx();
    const file = join(sources, "DCF model.xlsx");
    await writeFile(file, bytes);
    const before = createHash("sha256")
      .update(await readFile(file))
      .digest("hex");
    const claudeBin = await installOwnAiDriverShim(binDir);
    const { app, window } = await launchApp(dataDir, {
      home,
      ownAi: claudeBin,
      extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
    });
    try {
      await setWindowSize(app, window, width, 900);
      await dismissChatSetup(window);
      await connectOwnAiStandIn(window);
      await addDocuments(window, [file]);
      await setLanguage(window, language);
      await newMind(window);

      const [traced, whatIf] = await traceWorkbookFigures(window, "DCF model", bytes, language, [
        { tool: "trace_formulas", cell: "DCF!E5", label: "2027 EBITDA" },
        {
          tool: "what_if",
          cell: "DCF!E5",
          label: "2027 EBITDA at 3% growth",
          changes: [{ input: "Growth", value: "3%" }],
        },
      ]);
      if (!traced || !whatIf) throw new Error("Expected traced and what-if workbook figures.");

      const editor = window.getByTestId("mind-editor");
      await insertIntoEditor(editor, [
        {
          type: "paragraph",
          content:
            language === "en"
              ? [
                  { type: "text", text: "2027 EBITDA is " },
                  calculatedFigureNode(traced, "ebitda-2027"),
                  { type: "text", text: "; at 3% growth it would be " },
                  calculatedFigureNode(whatIf, "ebitda-2027-3pct"),
                  { type: "text", text: "." },
                ]
              : [
                  { type: "text", text: "2027 年 EBITDA 为 " },
                  calculatedFigureNode(traced, "ebitda-2027"),
                  { type: "text", text: "，若增长率为 3%，则为 " },
                  calculatedFigureNode(whatIf, "ebitda-2027-3pct"),
                  { type: "text", text: "。" },
                ],
        },
      ]);

      const figures = editor.getByTestId("calculated-figure");
      await expect(figures).toHaveCount(2);
      await expect(figures.nth(0)).toContainText("254.7");
      await expect(figures.nth(1)).toContainText("240.4");

      const markers = editor.getByTestId("calculated-figure-marker");
      const card = window.locator(".calculated-figure-card");
      await pointAt(window, markers.nth(0));
      await expect(card).toBeVisible();
      await expect(card.locator(".calculated-figure-state")).toContainText(
        t("figures.workbook.workedOut"),
      );
      const chain = card.locator(".calculated-figure-formula");
      await expect(chain).toContainText("DCF!E5 = E4*Margin");
      await expect(chain).toContainText("DCF!E4 = D4*(1+Growth)");
      await expect(card.locator(".calculated-figure-input")).toHaveCount(3);
      await expect(card).toContainText("Assumptions!B4");
      await screenshot(window, `workbook-figure-chain-${language}`);
      await window.mouse.move(0, 0);
      await expect(card).toBeHidden();

      await pointAt(window, markers.nth(1));
      await expect(card).toBeVisible();
      await expect(card).toContainText(
        t("figures.workbook.change", {
          input: "Revenue growth (Growth)",
          cell: "Assumptions!B4",
          from: "5.0%",
          to: "3.0%",
        }),
      );
      await expect(card).toContainText(t("figures.workbook.inWorkbook", { value: "254.7" }));
      await expect(card).toContainText(t("figures.workbook.note"));
      await screenshot(window, `workbook-figure-what-if-${language}`);
      await window.mouse.move(0, 0);
      await expect(card).toBeHidden();

      // Tied out: runs the one Check via the User's own AI stand-in, then opens the schedule.
      await writeOwnAiCheckConfig(scenarioDir, {
        truth: [{ match: "254.7", verdict: "supported" }],
      });
      const schedule = window.getByTestId("figure-schedule");
      await runCommand(window, "mind.tieOut", t("figures.command"));
      await expect(figures.nth(0)).toHaveAttribute("data-state", "supported", { timeout: 60_000 });
      if (!(await schedule.isVisible())) {
        const figuresTab = window.locator('[role="tab"][data-kind="figures"]').first();
        await expect(figuresTab).toBeVisible({ timeout: 30_000 });
        await pointAndClick(window, figuresTab);
      }
      await expect(schedule).toBeVisible({ timeout: 30_000 });
      const rows = schedule.locator("tbody tr[data-figure-id]");
      await expect(rows).toHaveCount(3);
      const row = (figure: string) =>
        rows.filter({ has: window.locator(".figure-main-button", { hasText: figure }) });
      await expect(row("254.7").locator(".figure-source")).toHaveText(
        `${t("figures.calculated")} · DCF!E5 = E4*Margin`,
      );
      await expect(row("240.4").locator(".figure-source")).toContainText(
        t("figures.workbook.whatIfFormula", {
          cell: "DCF!E5",
          formula: "E4*Margin",
          changes: t("figures.workbook.whatIfChange", {
            input: "Revenue growth (Growth)",
            from: "5.0%",
            to: "3.0%",
          }),
        }),
      );
      await screenshot(window, `workbook-figure-schedule-${language}`);

      expect(
        createHash("sha256")
          .update(await readFile(file))
          .digest("hex"),
      ).toBe(before);
    } finally {
      await app.close();
    }
  });
}

for (const language of ["en", "zh-CN"] as const) {
  // protects=the figure schedule's own buttons start and stop its Check, sort, filter, unfold a figure to its inputs, open an input's place in its file and save the schedule; fails_when=a press does nothing, or Stop leaves the Check running.
  test(`the figure schedule's own buttons do what they say (${language})`, async () => {
    test.setTimeout(180_000);
    const t = (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) =>
      translate(language, key, params);
    const bytes = dcfWorkbook().xlsx();
    const file = join(sources, "DCF model.xlsx");
    await writeFile(file, bytes);
    const { app, window } = await launchApp(dataDir, {
      home,
      ownAi: await installOwnAiDriverShim(binDir),
      extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
    });
    try {
      await setWindowSize(app, window, 1024, 700);
      await dismissChatSetup(window);
      await connectOwnAiStandIn(window);
      await addDocuments(window, [file]);
      await setLanguage(window, language);
      await newMind(window);
      const [traced] = await traceWorkbookFigures(window, "DCF model", bytes, language, [
        { tool: "trace_formulas", cell: "DCF!E5", label: "2027 EBITDA" },
      ]);
      if (!traced) throw new Error("Expected a traced workbook figure.");
      await insertIntoEditor(window.getByTestId("mind-editor"), [
        {
          type: "paragraph",
          content: [
            { type: "text", text: language === "en" ? "2027 EBITDA is " : "2027 年 EBITDA 为 " },
            calculatedFigureNode(traced, "ebitda-2027"),
            { type: "text", text: language === "en" ? "." : "。" },
          ],
        },
      ]);

      await runCommand(window, "mind.figures", t("figures.title"));
      const schedule = window.getByTestId("figure-schedule");
      const button = (key: Parameters<typeof translate>[1]) =>
        schedule.getByRole("button", { name: t(key), exact: true });
      const rows = schedule.locator("tbody tr[data-figure-id]");
      await expect(rows).toHaveCount(1);

      // Nothing is supported yet: Show all brings the figure back.
      await pointAndClick(window, schedule.locator('[data-filter="supported"]'));
      await expect(rows).toHaveCount(0);
      await pointAndClick(window, button("figures.showAll"));
      await expect(rows).toHaveCount(1);
      await expect(schedule.locator('[data-filter="all"]')).toHaveAttribute("aria-pressed", "true");

      await writeOwnAiCheckConfig(scenarioDir, { mode: "wait" });
      await pointAndClick(window, button("figures.checkRemaining"));
      await expect(button("figures.stop")).toBeVisible({ timeout: 30_000 });
      await expect(schedule.getByTestId("figure-export")).toBeDisabled();
      await pointAndClick(window, button("figures.stop"));
      await expect(button("figures.stop")).toHaveCount(0);
      await expect(rows.first()).not.toHaveAttribute("data-state", "supported");
      await writeOwnAiCheckConfig(scenarioDir, {
        truth: [{ match: "254.7", verdict: "supported" }],
      });
      await pointAndClick(window, button("figures.checkRemaining"));
      await expect(rows.first()).toHaveAttribute("data-state", "supported", { timeout: 60_000 });
      await expect(button("figures.checkRemaining")).toHaveCount(0);

      // A row chosen: ⌘K keeps it as the User's view, then checks it again.
      await rows.first().click({ position: { x: 4, y: 4 } });
      await runCommand(window, "figures.keepChosen", t("claim.keepAsView"));
      await expect(rows.first()).toHaveAttribute("data-state", "kept");
      await runCommand(window, "figures.checkChosen", t("claim.checkAgain"));
      await expect(rows.first()).toHaveAttribute("data-state", "supported", { timeout: 60_000 });

      const sort = button("figures.sortStatus");
      await pointAndClick(window, sort);
      await expect(sort).toHaveAttribute("aria-pressed", "true");
      await pointAndClick(window, sort);
      await expect(sort).toHaveAttribute("aria-pressed", "false");

      await pointAndClick(window, button("figures.expand"));
      const inputs = schedule.locator('tr[data-kid="input"]');
      await expect(inputs).toHaveCount(3);
      await screenshot(window, `figure-schedule-inputs-${language}`);
      const source = inputs.first().locator("button.figure-link");
      await expect(source).toContainText("DCF model");
      await pointAndClick(window, source);
      const workbook = window.getByRole("tab", { name: /^DCF model/ });
      await expect(workbook).toBeVisible();
      if (!(await schedule.isVisible())) {
        await pointAndClick(window, window.locator('[role="tab"][data-kind="figures"]').first());
      }
      await pointAndClick(window, button("figures.collapse"));
      await expect(inputs).toHaveCount(0);

      await saveNewFilesIn(window, sources);
      await pointAndClick(window, schedule.getByTestId("figure-export"));
      await expect(window.getByTestId("export-result").getByTestId("export-done")).toBeVisible();
      expect((await readdir(sources)).filter((name) => name.endsWith(".xlsx"))).toHaveLength(2);
    } finally {
      await app.close();
    }
  });
}

for (const [language, width] of [
  ["en", 1440],
  ["zh-CN", 900],
] as const) {
  test(`a what-if's card lists each input it changed (${language}, ${width}px)`, async () => {
    test.setTimeout(180_000);
    const t = (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) =>
      translate(language, key, params);
    const bytes = dcfWorkbook().xlsx();
    const file = join(sources, "DCF model.xlsx");
    await writeFile(file, bytes);
    const { app, window } = await launchApp(dataDir, { home });
    try {
      await setWindowSize(app, window, width, 900);
      await dismissChatSetup(window);
      await addDocuments(window, [file]);
      await setLanguage(window, language);
      await newMind(window);

      const [whatIf, traced] = await traceWorkbookFigures(window, "DCF model", bytes, language, [
        {
          tool: "what_if",
          cell: "DCF!E5",
          label: "2027 EBITDA at 3% growth and 25% margin",
          changes: [
            { input: "Growth", value: "3%" },
            { input: "Margin", value: "25%" },
          ],
        },
        { tool: "trace_formulas", cell: "DCF!E5", label: "2027 EBITDA" },
      ]);
      if (!whatIf || !traced) throw new Error("Expected two-input what-if and traced figures.");

      const editor = window.getByTestId("mind-editor");
      await insertIntoEditor(editor, [
        {
          type: "paragraph",
          content:
            language === "en"
              ? [
                  { type: "text", text: "At 3% growth and 25% margin, 2027 EBITDA would be " },
                  calculatedFigureNode(whatIf, "ebitda-two-inputs"),
                  { type: "text", text: " versus " },
                  calculatedFigureNode(traced, "ebitda-base"),
                  { type: "text", text: " in the workbook." },
                ]
              : [
                  { type: "text", text: "若增长率为 3%、利润率为 25%，2027 年 EBITDA 为 " },
                  calculatedFigureNode(whatIf, "ebitda-two-inputs"),
                  { type: "text", text: "，高于工作簿中的 " },
                  calculatedFigureNode(traced, "ebitda-base"),
                  { type: "text", text: "。" },
                ],
        },
      ]);

      const figures = editor.getByTestId("calculated-figure");
      await expect(figures).toHaveCount(2);
      await expect(figures.nth(0)).toContainText("273.2");
      const card = window.locator(".calculated-figure-card");
      await pointAt(window, editor.getByTestId("calculated-figure-marker").nth(0));
      await expect(card).toBeVisible();
      await expect(card).toContainText(
        t("figures.workbook.change", {
          input: "Revenue growth (Growth)",
          cell: "Assumptions!B4",
          from: "5.0%",
          to: "3.0%",
        }),
      );
      await expect(card).toContainText(
        t("figures.workbook.change", {
          input: "EBITDA margin (Margin)",
          cell: "Assumptions!B5",
          from: "22.0%",
          to: "25.0%",
        }),
      );
      await expect(card).toContainText(t("figures.workbook.inWorkbook", { value: "254.7" }));
      await screenshot(window, `workbook-two-inputs-${language}`);
    } finally {
      await app.close();
    }
  });
}

test("a text figure's card shows the text its cell holds, traced to its inputs", async () => {
  test.setTimeout(180_000);
  const bytes = rentalCovenantWorkbook().xlsx();
  const file = join(sources, "Rental property.xlsx");
  await writeFile(file, bytes);
  const { app, window } = await launchApp(dataDir, { home });
  try {
    await setWindowSize(app, window, 1440, 900);
    await dismissChatSetup(window);
    await addDocuments(window, [file]);
    await newMind(window);

    const [covenant] = await traceWorkbookFigures(window, "Rental property", bytes, "en", [
      { tool: "trace_formulas", cell: "Operations!B18", label: "Year 1 covenant" },
    ]);
    if (!covenant) throw new Error("Expected traced covenant text figure.");

    const editor = window.getByTestId("mind-editor");
    await insertIntoEditor(editor, [
      {
        type: "paragraph",
        content: [
          { type: "text", text: "Year 1 covenant status is " },
          calculatedFigureNode(covenant, "covenant-y1"),
          { type: "text", text: "." },
        ],
      },
    ]);

    const figure = editor.getByTestId("calculated-figure");
    await expect(figure).toHaveCount(1);
    await expect(figure).toContainText("Breach");
    const card = window.locator(".calculated-figure-card");
    await pointAt(window, editor.getByTestId("calculated-figure-marker").nth(0));
    await expect(card).toBeVisible();
    await expect(card).toContainText('Operations!B18 = IF(B17>=MinDSCR,"OK","Breach")');
    await expect(card).toContainText("Assumptions!B15");
    await screenshot(window, "workbook-text-figure");
  } finally {
    await app.close();
  }
});
