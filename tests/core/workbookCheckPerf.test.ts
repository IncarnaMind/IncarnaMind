/**
 * Read-count and O(1)-pass regression tests for per-cell workbook checks (#3920):
 * - Item #2: `everySentence` reads `verificationOf(doc)` ONCE per pass (never once per cell!).
 * - Item #3: in-app `mindCheck` builds `liveSheetText` and `resolveWorkbookBasisFromBlocks` O(1)
 *   times per pass regardless of claim count (never once per claim!).
 */
import { beforeEach, describe, expect, test, vi } from "vitest";
import * as Y from "yjs";

vi.mock("../../src/shared/verification", { spy: true });
vi.mock("../../src/core/answers/checks/standing", { spy: true });

import { BLOCK_ID_ATTRIBUTE, MIND_CONTENT_FIELD, MIND_SETTINGS_FIELD } from "../../src/core";
import { everySentence } from "../../src/core/answers/checks/sentences";
import * as standing from "../../src/core/answers/checks/standing";
import * as verification from "../../src/shared/verification";
import { checkGenerate, checkReply, listedSentences, type Plan } from "../helpers/checks";
import { createTempDataFolder, startCore } from "../helpers/core";
import { addAndProcess, writeSourceFile } from "../helpers/documents";
import { WorkbookBuilder } from "../helpers/financeWorkbooks";
import { type ModelCall, scriptedModel, scriptedModels } from "../helpers/models";

function makeWorkbookDoc(rows: number, cols: number, extraParagraphs = 0): Y.Doc {
  const doc = new Y.Doc();
  const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
  const table = new Y.XmlElement("table");
  table.setAttribute(BLOCK_ID_ATTRIBUTE, "tbl-1");
  const pages: Record<string, number> = { "tbl-1": 1 };
  const typedBlocks: string[] = [];
  const cells: Record<string, string> = {};

  const tableRows: Y.XmlElement[] = [];
  for (let r = 0; r < rows; r++) {
    const tr = new Y.XmlElement("tableRow");
    const trCells: Y.XmlElement[] = [];
    for (let c = 0; c < cols; c++) {
      const cell = new Y.XmlElement(r === 0 ? "tableHeader" : "tableCell");
      const para = new Y.XmlElement("paragraph");
      const id = `cell-${r}-${c}`;
      para.setAttribute(BLOCK_ID_ATTRIBUTE, id);
      const text = r === 0 ? `Col ${c}` : c === 0 ? `Row ${r}` : String(r * 10 + c);
      para.insert(0, [new Y.XmlText(text)]);
      cell.insert(0, [para]);
      trCells.push(cell);
      pages[id] = 1;
      const colLetter = String.fromCharCode(65 + c);
      cells[id] = `Sheet1!${colLetter}${r + 1}`;
      if (r > 0 && c > 0) typedBlocks.push(id);
    }
    tr.insert(0, trCells);
    tableRows.push(tr);
  }
  table.insert(0, tableRows);

  const topLevel: Y.XmlElement[] = [table];
  for (let p = 0; p < extraParagraphs; p++) {
    const para = new Y.XmlElement("paragraph");
    para.setAttribute(BLOCK_ID_ATTRIBUTE, `p-${p}`);
    para.insert(0, [new Y.XmlText(`Paragraph ${p}.`)]);
    topLevel.push(para);
  }
  blocks.insert(0, topLevel);

  verification.writeVerification(doc.getMap(MIND_SETTINGS_FIELD), {
    documentId: "doc-1",
    documentName: "Bench.xlsx",
    pages,
    claims: null,
    comments: false,
    workbook: {
      sheet: "Sheet1",
      range: null,
      formulaBlocks: [],
      typedBlocks,
      cells,
      checked: 0,
      unchecked: 0,
      differs: [],
    },
  });
  return doc;
}

describe("workbook check read/build counts (#3920)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  test("Item #2: everySentence reads verificationOf(doc) exactly once on a 1,000x3 workbook and a 200x5 table + 31,000-block Note", () => {
    const verificationSpy = vi.mocked(verification.verificationOf);

    const wbDoc = makeWorkbookDoc(1_000, 3);
    verificationSpy.mockClear();
    const wbSentences = everySentence(wbDoc.getXmlFragment(MIND_CONTENT_FIELD));
    expect(wbSentences.length).toBe(999 * 3);
    expect(verificationSpy).toHaveBeenCalledTimes(1);

    const mixedDoc = makeWorkbookDoc(200, 5, 31_000);
    verificationSpy.mockClear();
    const mixedSentences = everySentence(mixedDoc.getXmlFragment(MIND_CONTENT_FIELD));
    expect(mixedSentences.length).toBe(199 * 5 + 31_000);
    expect(verificationSpy).toHaveBeenCalledTimes(1);

    // A prose-only Note with no table cells does not read verificationOf at all.
    const proseDoc = new Y.Doc();
    const proseBlocks = proseDoc.getXmlFragment(MIND_CONTENT_FIELD);
    const para = new Y.XmlElement("paragraph");
    para.setAttribute(BLOCK_ID_ATTRIBUTE, "p-only");
    para.insert(0, [new Y.XmlText("Revenue rose to 120.")]);
    proseBlocks.insert(0, [para]);
    verificationSpy.mockClear();
    expect(everySentence(proseBlocks)).toHaveLength(1);
    expect(verificationSpy).toHaveBeenCalledTimes(0);
  });

  test("Item #3: in-app checkMind builds liveSheetText and resolveWorkbookBasisFromBlocks O(1) times per pass regardless of claim count", async () => {
    const liveSpy = vi.mocked(standing.liveSheetText);
    const basisSpy = vi.mocked(standing.resolveWorkbookBasisFromBlocks);

    const runCheckMindForRows = async (dataRows: number) => {
      const plans: Record<string, Plan> = {};
      const lines: string[] = [];
      for (let r = 1; r <= dataRows; r++) {
        const val = 1000 + r;
        plans[`Item ${r} — Amount: ${val}`] = {
          verdict: "supported",
          quote: `Item ${r} is ${val}.`,
        };
        lines.push(`Item ${r} is ${val}.`);
      }
      const answer = checkGenerate(plans);
      const model = scriptedModel((call: ModelCall) => checkReply(call, plans), {
        generate: (call) => {
          if (call.question === "find-claims") {
            return {
              text: JSON.stringify(
                Object.fromEntries(
                  listedSentences(call.prompt).map(({ number, text }) => [
                    number,
                    /\b10\d{2}\b/.test(text) ? "claim" : "no",
                  ]),
                ),
              ),
            };
          }
          return answer(call);
        },
      });
      const dataDir = await createTempDataFolder();
      const sources = await createTempDataFolder();
      const core = startCore(dataDir, {
        createChatModel: scriptedModels(model).createChatModel,
      });
      await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });
      await addAndProcess(core, [
        await writeSourceFile(sources, "Facts.md", `# Facts\n\n${lines.join(" ")}\n`),
      ]);

      const book = new WorkbookBuilder();
      const sheet = book.sheet("Data");
      sheet.text("A1", "Item").text("B1", "Amount");
      for (let r = 1; r <= dataRows; r++) {
        sheet.text(`A${r + 1}`, `Item ${r}`).number(`B${r + 1}`, 1000 + r);
      }
      const path = await writeSourceFile(sources, `Data-${dataRows}.xlsx`, book.xlsx());
      const ver = await core.verifyDocument({ path, sheet: "Data" });
      if (!ver.ok) throw new Error(`Not verified: ${ver.reason}`);

      liveSpy.mockClear();
      basisSpy.mockClear();
      const checked = await core.checkMind({
        requestId: `check-${dataRows}`,
        mindId: ver.mind.id,
        mode: "all",
      });
      expect(checked).toMatchObject({ kind: "checked", sentences: dataRows });
      const counts = { live: liveSpy.mock.calls.length, basis: basisSpy.mock.calls.length };
      await core.close();
      return counts;
    };

    const small = await runCheckMindForRows(4);
    const large = await runCheckMindForRows(25);
    expect(small.live).toBe(1);
    expect(large.live).toBe(1);
    expect(small.basis).toBe(1);
    expect(large.basis).toBe(1);
  });
});
