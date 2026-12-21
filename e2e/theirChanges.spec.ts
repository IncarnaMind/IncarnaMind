import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { paragraph, run, wordFile } from "../tests/helpers/word";
import {
  createDataFolder,
  dismissChatSetup,
  documentIdOf,
  expectReadyDocuments,
  exportFromMenu,
  importWordFromMenu,
  interceptOpenDialog,
  motionSettled,
  openOptions,
  removeDataFolder,
  savedLine,
  savedPath,
  setLanguage,
  useOutputLocation as setOutputLocation,
  setWindowSize,
} from "./app";
import {
  askNoteOwnAi,
  connectOwnAiStandIn,
  launchWithOwnAi,
  seedCitedNoteFromOutside,
  writeOwnAiScenario,
} from "./ownAiStandIn";
import { pdfText } from "./pdfText";

/*
 * Someone else's changes in an imported Word file, shown as changes (#734):
 * the assistant reads them marked, with who made each, and a PDF shows them
 * as Word prints them, or as if accepted, as the export sheet says. Set
 * INCARNAMIND_SCREENSHOTS to a folder to also save screenshots there.
 */

const SCREENSHOTS = process.env.INCARNAMIND_SCREENSHOTS;

async function screenshot(window: Page, name: string): Promise<void> {
  if (SCREENSHOTS) await window.screenshot({ path: join(SCREENSHOTS, `${name}.png`) });
}

const PRIYA = 'w:author="Priya Nair" w:date="2026-10-02T09:00:00Z"';

/** A contract's termination clause, with the Customer's right to terminate deleted by Priya. */
const CONTRACT = wordFile({
  body: [
    paragraph("9. Termination", { style: "Heading1" }),
    paragraph(
      `${run("9.1 Either party may end this agreement on ")}<w:del w:id="1" ${PRIYA}><w:r><w:delText xml:space="preserve">30</w:delText></w:r></w:del><w:ins w:id="2" ${PRIYA}>${run("90")}</w:ins>${run(" days' notice.")}`,
    ),
    `<w:p><w:pPr><w:rPr><w:del w:id="3" ${PRIYA}/></w:rPr></w:pPr><w:del w:id="4" ${PRIYA}><w:r><w:delText xml:space="preserve">9.2 The Customer may terminate for convenience.</w:delText></w:r></w:del></w:p>`,
    paragraph("9.3 Fees paid are not refunded."),
  ].join(""),
});

let dataDir: string;
let home: string;
let files: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  home = await createDataFolder();
  files = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(home);
  await removeDataFolder(files);
});

test("the User's own AI reads someone's changes as changes and cites the contract, and a PDF shows them struck and underlined with who made each, or as if accepted", async () => {
  const path = join(files, "MSA redline.docx");
  await writeFile(path, CONTRACT);
  const scenarioDir = await createDataFolder();
  const { app, window } = await launchWithOwnAi(dataDir, {
    home,
    extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
  });
  try {
    await setWindowSize(app, window, 1440, 900);
    await dismissChatSetup(window);
    await connectOwnAiStandIn(window);
    const output = join(files, "Exports");
    await mkdir(output);
    await setOutputLocation(window, output);
    await interceptOpenDialog(app, path);
    const dialog = await importWordFromMenu(window);
    // The original goes into the Library too (#720), so a reply can cite the contract.
    await expect(dialog.getByTestId("word-import-add-original")).toBeChecked();
    await dialog.getByTestId("word-import-confirm").click();
    await expect(dialog).toBeHidden();
    await expect(window.getByTestId("their-changes-count")).toHaveText("2 changes from Priya Nair");
    await expectReadyDocuments(window, 1);

    // Asked in the Note's own-AI conversation, read_mind exposes Priya's deletion and insertion;
    // the original contract in the Library can also be cited into the Note from outside.
    await writeOwnAiScenario(scenarioDir, {
      mode: "cite-script",
      target: "reply",
      via: "files",
      entries: [],
      reply: "{{MIND}}\n\nThe contract clause was changed.",
    });
    await askNoteOwnAi(window, "What did they change in the termination clause?", {
      openReply: true,
    });
    const answer = window.getByTestId("note-column-reply").last();
    await expect(answer).toContainText(
      "{--9.2 The Customer may terminate for convenience.--}{>>Deleted by Priya Nair, 2 Oct 2026<<}",
    );
    await expect(answer).toContainText("{--30--}{++90++}{>>Replaced by Priya Nair, 2 Oct 2026<<}");
    const contractId = await documentIdOf(window, "MSA redline");
    const mindId = await window.evaluate(async () => {
      const minds = await (
        globalThis as unknown as { incarnamind: CoreBridge }
      ).incarnamind.listMinds();
      return minds[0]?.id ?? "";
    });
    await seedCitedNoteFromOutside(window, mindId, {
      mode: "cite-script",
      target: "note",
      entries: [
        {
          docId: contractId,
          quoteMatch: "Fees paid are not refunded.",
          text: "Fees paid are not refunded. {{H}}",
        },
      ],
    });
    await expect(
      window.getByTestId("mind-editor").getByTestId("citation-chip").first(),
    ).toHaveAttribute("aria-label", /^Citation 1: MSA redline, .*Quote found/);

    // The export sheet offers how to show them, for a PDF: with changes shown, by default.
    await openOptions(window, "Export options");
    const sheet = window.getByTestId("export-dialog");
    await sheet.getByTestId("export-format").selectOption("pdf");
    const shown = sheet.getByTestId("export-their-changes");
    await expect(shown).toHaveValue("shown");
    await expect(sheet).toContainText("2 changes from the Word file are still waiting.");
    await motionSettled(window);
    await screenshot(window, "export-their-changes");
    await setLanguage(window, "zh-CN");
    await expect(sheet).toContainText("Word 文件中还有 2 处修订待处理。");
    await expect(shown.locator("option")).toHaveText(["显示修订", "按全部接受"]);
    await motionSettled(window);
    await screenshot(window, "export-their-changes-zh");
    await setLanguage(window, "en");
    await sheet.getByTestId("export-save").click();
    await expect(sheet).toBeHidden();

    // The PDF has the deleted clause, with a note of who deleted it and when.
    const result = window.getByTestId("export-result");
    await exportFromMenu(window);
    await expect(result.getByTestId("export-done")).toContainText(
      savedLine("MSA redline.pdf", output),
    );
    const marked = (await pdfText(await readFile(await savedPath(window, "MSA redline.pdf")))).join(
      "\n",
    );
    expect(marked).toContain("9.2 The Customer may terminate for convenience.");
    expect(marked).toContain("Deleted by Priya Nair, 2 Oct 2026");
    expect(marked).toContain("Replaced by Priya Nair, 2 Oct 2026");

    // As if accepted: the clause is gone, the notice is 90 days, and no note is left.
    await openOptions(window, "Export options");
    await shown.selectOption("accepted");
    await sheet.getByTestId("export-save").click();
    await expect(sheet).toBeHidden();
    await exportFromMenu(window);
    await expect(result.getByTestId("export-done")).toContainText(
      savedLine("MSA redline 2.pdf", output),
    );
    const accepted = (
      await pdfText(await readFile(await savedPath(window, "MSA redline 2.pdf")))
    ).join("\n");
    expect(accepted).not.toContain("9.2");
    expect(accepted).toContain("90 days' notice.");
    expect(accepted).not.toContain("Priya Nair");
  } finally {
    await app.close();
    await removeDataFolder(scenarioDir);
  }
});
