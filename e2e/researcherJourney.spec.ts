/**
 * Whole-task journey 2 (#332) — Researcher (English):
 * Papers in (PDFs + BibTeX reference import), a comparison table in a Note, the draft checked,
 * mid-journey app restart, two sentences fixed from the check card, Citations added and formatted
 * as an APA 7 reference list, exported to Word, and verified on disk.
 *
 * Uses the built app, the User's own AI stand-in over MCP (no built-in model/key/sign-in), real
 * mouse and keyboard interactions, and records each step's wall-clock seconds in the log.
 */
import { readdir, readFile, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { part, unzip } from "../tests/helpers/docx";
import { buildPdf } from "../tests/helpers/pdf";
import { expectDocumentStatus, openFromAll } from "./all";
import {
  createDataFolder,
  dismissChatSetup,
  exportFromMenu,
  frontMind,
  interceptOpenDialog,
  launchApp,
  nameMind,
  pointAndClick,
  removeDataFolder,
  runCommand,
  runCommandNamed,
  setWindowSize,
} from "./app";
import {
  addFilesToOpenFolderInUi,
  connectClaudeCodeInUi,
  createFolderInUi,
  createStepTimer,
  prepareClaudeCodeShim,
  setOutputFolderInUi,
} from "./journeyHelpers";
import { assertNoBuiltInChatModel } from "./ownAiStandIn";

const BOWLER_PDF = buildPdf(
  [
    {
      lines: [
        "Urban Cooling from Green Spaces",
        "Diana E. Bowler and Lisette Buyung-Ali",
        "https://doi.org/10.5555/urban-cooling-2010",
        "Across 24 field sites, urban parks lowered night temperatures by 1.4 degrees Celsius in summer.",
        "Tree canopy cover above 35 percent accounted for most of the cooling effect.",
      ],
    },
  ],
  { info: { Title: "Urban Cooling from Green Spaces", Author: "Diana E. Bowler" } },
);

const PATEL_PDF = buildPdf(
  [
    {
      lines: [
        "Street Trees and Pedestrian Heat",
        "Meera Patel",
        "https://doi.org/10.5555/street-trees-2022",
        "Across 18 corridors, street trees reduced afternoon surface temperatures by 2.6 degrees Celsius.",
        "Irrigated corridors maintained cooling through dry August heatwaves.",
      ],
    },
  ],
  { info: { Title: "Street Trees and Pedestrian Heat", Author: "Meera Patel" } },
);

const CHEN_PDF = buildPdf(
  [
    {
      lines: [
        "Reflective Roofs in Coastal Cities",
        "Wei Chen",
        "https://doi.org/10.5555/cool-roofs-2024",
        "Reflective roofs cut peak building cooling load by 19 percent across 12 coastal districts.",
        "High albedo coatings lost 4 percent reflectance after three winters without washing.",
      ],
    },
  ],
  { info: { Title: "Reflective Roofs in Coastal Cities", Author: "Wei Chen" } },
);

const PAPERS_BIB = `@article{bowler2010,
  author = {Bowler, Diana E. and Buyung-Ali, Lisette},
  title = {Urban Cooling from Green Spaces},
  journal = {Landscape and Urban Planning},
  year = {2010},
  volume = {97},
  pages = {147--155},
  doi = {10.5555/urban-cooling-2010}
}

@article{patel2022,
  author = {Patel, Meera},
  title = {Street Trees and Pedestrian Heat},
  journal = {Urban Climate},
  year = {2022},
  volume = {42},
  pages = {101--118},
  doi = {10.5555/street-trees-2022}
}

@article{chen2024,
  author = {Chen, Wei},
  title = {Reflective Roofs in Coastal Cities},
  journal = {Energy and Buildings},
  year = {2024},
  volume = {308},
  pages = {44--58},
  doi = {10.5555/cool-roofs-2024}
}
`;

const SUPPORTED_LINE =
  "Across 24 field sites, urban parks lowered night temperatures by 1.4 degrees Celsius in summer.";
const CONTRADICTED_TREES =
  "Across 18 corridors, street trees reduced afternoon surface temperatures by 6.5 degrees Celsius.";
const CONTRADICTED_ROOFS =
  "Reflective roofs cut peak building cooling load by 42 percent across 12 coastal districts.";

let dataDir: string;
let sources: string;
let out: string;
let home: string;
let bin: string;
let scenarioDir: string;

test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await realpath(await createDataFolder());
  out = await realpath(await createDataFolder());
  home = await realpath(await createDataFolder());
  bin = await realpath(await createDataFolder());
  scenarioDir = await realpath(await createDataFolder());
});

test.afterEach(async () => {
  for (const dir of [dataDir, sources, out, home, bin, scenarioDir]) {
    await removeDataFolder(dir);
  }
});

test("Journey 2 — Researcher (English): papers in, comparison table, draft checked, restart, two sentences fixed from check card, APA list, Word export", async () => {
  test.setTimeout(300_000);
  const timer = createStepTimer("researcher");

  const bowlerPath = join(sources, "Bowler 2010 - Urban Cooling.pdf");
  const patelPath = join(sources, "Patel 2022 - Street Trees.pdf");
  const chenPath = join(sources, "Chen 2024 - Cool Roofs.pdf");
  const bibPath = join(sources, "papers.bib");
  await writeFile(bowlerPath, BOWLER_PDF);
  await writeFile(patelPath, PATEL_PDF);
  await writeFile(chenPath, CHEN_PDF);
  await writeFile(bibPath, PAPERS_BIB);
  const claude = await prepareClaudeCodeShim(home, bin);

  const launchOpts = {
    home,
    ownAi: claude,
    agentApps: [bin],
    extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
  };

  let running = await timer.step("launch app", async () => {
    const started = await launchApp(dataDir, launchOpts);
    await setWindowSize(started.app, started.window, 1440, 900);
    await dismissChatSetup(started.window);
    await assertNoBuiltInChatModel(started.window);
    return started;
  });

  try {
    await timer.step("connect Claude Code and set output folder in Settings", async () => {
      await connectClaudeCodeInUi(running.window);
      await setOutputFolderInUi(running.app, running.window, out);
    });

    await timer.step("add three papers and import BibTeX references", async () => {
      await createFolderInUi(running.window, "Urban Heat Review");
      await addFilesToOpenFolderInUi(running.app, running.window, [
        bowlerPath,
        patelPath,
        chenPath,
      ]);
      for (const name of [
        "Bowler 2010 - Urban Cooling",
        "Patel 2022 - Street Trees",
        "Chen 2024 - Cool Roofs",
      ]) {
        await expectDocumentStatus(running.window, name, "ready", { timeout: 30_000 });
      }
      await interceptOpenDialog(running.app, bibPath);
      await pointAndClick(running.window, running.window.getByTestId("plus-menu"));
      await pointAndClick(running.window, running.window.getByTestId("plus-more"));
      await pointAndClick(running.window, running.window.getByTestId("plus-import-references"));
      await expect(running.window.getByTestId("import-summary")).toHaveText(
        "Imported from “papers.bib”",
        { timeout: 20_000 },
      );
      await expect(running.window.getByTestId("import-matched").locator("summary")).toHaveText(
        "Matched to Documents: 3",
      );
      await pointAndClick(running.window, running.window.getByTestId("import-dismiss"));
    });

    await timer.step("write comparison table and three draft sentences, then check", async () => {
      const folderLine = running.window.getByTestId("all-folder-line");
      await pointAndClick(
        running.window,
        folderLine.getByRole("button", { name: "New note", exact: true }),
      );
      await nameMind(running.window, "Urban Heat Synthesis");
      const note = frontMind(running.window);
      const editor = note.getByTestId("mind-editor");
      await pointAndClick(running.window, editor);

      // Insert a 4-row × 3-column comparison table via "/" menu and grid picker.
      await running.window.keyboard.type("/table");
      await expect(running.window.getByTestId("slash-item-table")).toHaveAttribute(
        "aria-selected",
        "true",
      );
      await running.window.keyboard.press("Enter");
      await expect(running.window.getByTestId("table-grid-picker")).toBeVisible();
      await running.window.keyboard.press("ArrowDown");
      await running.window.keyboard.press("Enter");
      const table = editor.locator("table").first();
      await expect(table).toBeVisible();
      const cells = [
        "Paper",
        "Intervention",
        "Measured effect",
        "Bowler (2010)",
        "Urban parks",
        "1.4 C night cooling",
        "Patel (2022)",
        "Street trees",
        "2.6 C afternoon cooling",
        "Chen (2024)",
        "Reflective roofs",
        "19% cooling load cut",
      ];
      for (let i = 0; i < cells.length; i += 1) {
        if (i > 0) await running.window.keyboard.press("Tab");
        await running.window.keyboard.insertText(cells[i] ?? "");
      }
      await expect(table).toContainText("Bowler (2010)");
      await expect(table).toContainText("Chen (2024)");

      // Move below the table and type the three draft sentences.
      const afterTable = editor.locator(":scope > p").last();
      await pointAndClick(running.window, afterTable);
      for (const sentence of [SUPPORTED_LINE, CONTRADICTED_TREES, CONTRADICTED_ROOFS]) {
        await running.window.keyboard.insertText(sentence);
        await running.window.keyboard.press("Enter");
      }

      // Run Check on the draft.
      const checkBtn = note.getByTestId("note-check");
      await expect(checkBtn).toHaveAttribute("data-state", "check");
      await pointAndClick(running.window, checkBtn);
      await expect(checkBtn).toHaveAttribute("data-state", "look", { timeout: 90_000 });
      const contradicted = note.locator('[data-testid="claim-mark"][data-check="contradicted"]');
      await expect(contradicted).toHaveCount(2, { timeout: 20_000 });
    });

    await timer.step(
      "restart app in the middle and verify table and check marks persist",
      async () => {
        await running.app.close();
        running = await launchApp(dataDir, launchOpts);
        await setWindowSize(running.app, running.window, 1440, 900);
        await dismissChatSetup(running.window);
        await assertNoBuiltInChatModel(running.window);
        const note = frontMind(running.window);
        if ((await note.count()) === 0) {
          await openFromAll(running.window, "Urban Heat Synthesis");
        }
        const editor = frontMind(running.window).getByTestId("mind-editor");
        await expect(editor.locator("table").first()).toContainText("Patel (2022)", {
          timeout: 30_000,
        });
        await expect(
          frontMind(running.window).locator(
            '[data-testid="claim-mark"][data-check="contradicted"]',
          ),
        ).toHaveCount(2, { timeout: 30_000 });
      },
    );

    await timer.step("fix two sentences from the check card and re-check", async () => {
      const note = frontMind(running.window);
      const editor = note.getByTestId("mind-editor");
      for (let fixed = 0; fixed < 2; fixed += 1) {
        const mark = note.locator('[data-testid="claim-mark"][data-check="contradicted"]').first();
        await expect(mark).toBeVisible();
        await pointAndClick(running.window, mark);
        const card = running.window.getByTestId("claim-card");
        await expect(card).toBeVisible();
        const accept = card.getByTestId("claim-accept-change");
        await expect(accept).toBeVisible();
        await pointAndClick(running.window, accept);
        await expect(card).toBeHidden();
      }
      await expect(editor).toContainText("2.6 degrees Celsius");
      await expect(editor).toContainText("19 percent");
      await expect(editor).not.toContainText("6.5 degrees Celsius");
      await expect(editor).not.toContainText("42 percent");

      // Re-check so all three draft sentences settle as Supported.
      const checkBtn = note.getByTestId("note-check");
      await pointAndClick(running.window, checkBtn);
      const card = running.window.getByTestId("check-card");
      if (await card.isVisible()) {
        const checkAgain = card.getByRole("button", { name: /^Check/ });
        if ((await checkAgain.count()) > 0) await pointAndClick(running.window, checkAgain.first());
      }
      await expect(checkBtn).toHaveAttribute("data-state", "supported", { timeout: 90_000 });
    });

    await timer.step(
      "add Citations from check cards and switch to APA 7 reference list",
      async () => {
        const note = frontMind(running.window);
        await runCommand(running.window, "mind.everyCheckResult", "Show every check result");
        const supportedMarks = note.locator('[data-testid="claim-mark"][data-check="supported"]');
        const count = await supportedMarks.count();
        expect(count).toBeGreaterThanOrEqual(3);
        for (let i = 0; i < count; i += 1) {
          await pointAndClick(running.window, supportedMarks.nth(i));
          const card = running.window.getByTestId("claim-card");
          await expect(card).toBeVisible();
          const addCite = card.getByTestId("claim-add-citation");
          if ((await addCite.count()) > 0 && (await addCite.first().isVisible())) {
            await pointAndClick(running.window, addCite.first());
          }
          await running.window.keyboard.press("Escape");
          await expect(card).toBeHidden();
        }
        await expect(note.getByTestId("citation")).toHaveCount(3, { timeout: 15_000 });

        // Choose APA 7 via Command Palette.
        await runCommandNamed(running.window, "mind.citationStyle", "citationStyle.command");
        const picker = running.window.getByTestId("citation-style-picker");
        await expect(picker.getByTestId("citation-style-search")).toBeFocused();
        await running.window.keyboard.type("APA");
        await expect(picker.getByTestId("citation-style-option-label").first()).toHaveText("APA 7");
        await running.window.keyboard.press("Enter");
        await expect(picker).toBeHidden();

        const references = running.window.getByTestId("references");
        await expect(references).toHaveAttribute("data-style", "apa");
        const entries = references.getByTestId("reference-entry");
        await expect(entries).toHaveCount(3);
        await expect(references).toContainText("Bowler, D. E., & Buyung-Ali, L. (2010).");
        await expect(references).toContainText("Patel, M. (2022).");
        await expect(references).toContainText("Chen, W. (2024).");
      },
    );

    await timer.step(
      "export Note to Word and verify table, fixes, and APA references on disk",
      async () => {
        await exportFromMenu(running.window);
        await expect(running.window.getByTestId("export-result")).toHaveAttribute(
          "data-state",
          "saved",
          { timeout: 30_000 },
        );
        const files = (await readdir(out)).sort();
        const docxName = files.find((name) => name.endsWith(".docx"));
        expect(docxName, `Expected Word file in ${files.join(", ")}`).toBeTruthy();

        const docx = unzip(await readFile(join(out, docxName as string)));
        const docXml = part(docx, "word/document.xml");
        expect(docXml).toContain("<w:tbl>");
        expect(docXml).toContain("Bowler (2010)");
        expect(docXml).toContain("Patel (2022)");
        expect(docXml).toContain("Chen (2024)");
        expect(docXml).toContain("2.6 degrees Celsius");
        expect(docXml).toContain("19 percent");
        expect(docXml).not.toContain("6.5 degrees Celsius");
        expect(docXml).not.toContain("42 percent");
        expect(docXml).toContain("Bowler, D. E.");
        expect(docXml).toContain("Patel, M.");
        expect(docXml).toContain("Chen, W.");
      },
    );

    timer.summary();
  } finally {
    await running.app.close();
  }
});
