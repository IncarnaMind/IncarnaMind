/**
 * Core public-interface tests for separating Not-found cells in mostly-uncovered workbooks and
 * CSV files: 200-row EN supplier register, 120-row ZH project list, CSV, threshold crossing on
 * re-check, out-of-date results, differing formulas, restart persistence, and outside AI counts.
 */
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { createCanvasFiles } from "../../src/main/canvasFiles";
import { readNoteState } from "../../src/renderer/src/noteState";
import { connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkedFilesCore } from "../helpers/checkedFiles";
import { checkingModel } from "../helpers/checks";
import { createTempDataFolder, startCore } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToFileCheck } from "../helpers/fileChecks";
import { WorkbookBuilder } from "../helpers/financeWorkbooks";
import { called } from "../helpers/ownRunShared";

const registerBook = () => {
  // 200 rows: 12 covered rows (rows 2..13, 45 supported + 3 contradicted = 48 cells) +
  // 188 uncovered rows × 5 cells (940) + 54 extra cells across 200 rows -> 1,042 judged cells
  // (3 contradicted, 45 supported, 994 not found).
  const book = new WorkbookBuilder();
  const sheet = book
    .sheet("Suppliers")
    .text("A1", "Supplier")
    .text("B1", "Tier")
    .text("C1", "Spend")
    .text("D1", "Terms")
    .text("E1", "Region")
    .text("F1", "Status");
  for (let i = 1; i <= 200; i++) {
    const r = i + 1;
    sheet.text(`A${r}`, `Supplier ${i}`);
    if (i <= 12) {
      // 12 rows × 4 cells (B..E) = 48 covered cells: 3 contradicted (rows 1..3 col C), 45 supported.
      sheet.text(`B${r}`, `Tier-${i}-OK`);
      sheet.number(`C${r}`, i <= 3 ? 9000 + i : 1000 + i);
      sheet.text(`D${r}`, `Net30-${i}-OK`);
      sheet.text(`E${r}`, `North-${i}-OK`);
      // Column F on rows 1..12 is uncovered (12 cells).
      sheet.text(`F${r}`, `Audit-${i}-NF`);
    } else {
      // 188 rows × 5 cells (B..F) = 940 uncovered cells.
      sheet.text(`B${r}`, `Tier-${i}-NF`);
      sheet.number(`C${r}`, 2000 + i);
      sheet.text(`D${r}`, `Net60-${i}-NF`);
      sheet.text(`E${r}`, `South-${i}-NF`);
      sheet.text(`F${r}`, `Audit-${i}-NF`);
    }
  }
  // Add 42 extra uncovered cells on a second sheet so total = 48 + 12 + 940 + 42 = 1,042 judged
  // (3 contradicted, 45 supported, 994 not found).
  const extra = book.sheet("Notes").text("A1", "Code").text("B1", "Remark");
  for (let i = 1; i <= 42; i++) {
    extra.text(`A${i + 1}`, `Note ${i}`).text(`B${i + 1}`, `Extra-${i}-NF`);
  }
  return book.xlsx();
};

const chineseProjectList = () => {
  // 120 rows: 2 contradicted, 10 supported, 569 not found (120 × 5 = 600 cells minus 19 skipped/blank).
  const book = new WorkbookBuilder();
  const sheet = book
    .sheet("项目清单")
    .text("A1", "项目")
    .text("B1", "预算")
    .text("C1", "进度")
    .text("D1", "负责人")
    .text("E1", "地区")
    .text("F1", "备注");
  for (let i = 1; i <= 120; i++) {
    const r = i + 1;
    sheet.text(`A${r}`, `项目${i}`);
    if (i <= 2) {
      sheet.number(`B${r}`, 8800 + i); // 2 contradicted
      sheet.text(`C${r}`, `阶段OK-${i}`);
      sheet.text(`D${r}`, `负责OK-${i}`);
      sheet.text(`E${r}`, `区域OK-${i}`);
      sheet.text(`F${r}`, `备注OK-${i}`);
    } else if (i === 3) {
      sheet.text(`B${r}`, `预算OK-3`);
      sheet.text(`C${r}`, `阶段OK-3`);
      sheet.text(`D${r}`, `未找到-3D`);
      sheet.text(`E${r}`, `未找到-3E`);
      sheet.text(`F${r}`, `未找到-3F`);
    } else if (i <= 116) {
      // 113 rows × 5 = 565 not found (+ 3 from row 3 = 568).
      sheet.text(`B${r}`, `未找到-${i}B`);
      sheet.text(`C${r}`, `未找到-${i}C`);
      sheet.text(`D${r}`, `未找到-${i}D`);
      sheet.text(`E${r}`, `未找到-${i}E`);
      sheet.text(`F${r}`, `未找到-${i}F`);
    } else if (i === 117) {
      // 1 more not found -> 569 total not found.
      sheet.text(`B${r}`, `未找到-117B`);
    }
  }
  return book.xlsx();
};

const readFileState = async (
  core: Awaited<ReturnType<typeof checkedFilesCore>>["core"],
  documentId: string,
  folderId: string,
) => {
  const client = await connectToFileCheck(core, documentId);
  await client.settled();
  const checkDoc = await core.readCheckDoc({ kind: "file", documentId });
  if (!checkDoc) throw new Error("No check document.");
  return readNoteState({
    doc: client.doc,
    cellFigures: [],
    footing: [],
    judged: (await core.judgedWithNow(checkDoc.targetId)).lines,
    documents: await core.listDocuments(),
    keptCitationTexts: [],
    folderId,
  });
};

describe("mostly-uncovered workbook and CSV checks through core public interface", () => {
  test("200-row EN supplier register (1,042 judged: 3 contradicted, 45 supported, 994 not found) matches across checkStates, noteState, fileCorrections, outside AI, and restart", async () => {
    const facts = Array.from(
      { length: 12 },
      (_, idx) =>
        `Supplier ${idx + 1}: Tier-${idx + 1}-OK, spend ${1000 + idx + 1}, Net30-${idx + 1}-OK, North-${idx + 1}-OK.`,
    ).join("\n");
    const env = await checkedFilesCore(facts, (text) => {
      if (/^(?:Suppliers|Notes|(?:Supplier|Note) \d+)$/.test(text)) return "nothing to check";
      if (/900[123]\b/.test(text)) return "contradicted";
      if (text.includes("-OK") || /\b10(0[1-9]|1[0-2])\b/.test(text)) return "supported";
      return "not found";
    });
    const path = await writeSourceFile(env.files, "Supplier register.xlsx", registerBook());
    const { document, folderId } = await env.checked(path);
    const checkDoc = await env.core.readCheckDoc({ kind: "file", documentId: document.id });
    if (!checkDoc) throw new Error("Expected checkDoc.");

    const [itemState] = await env.core.checkStates([{ kind: "file", documentId: document.id }]);
    expect(itemState).toMatchObject({
      kind: "checked",
      look: 3,
      notFound: 994,
    });

    const reading = await readFileState(env.core, document.id, folderId);
    expect(reading.health.lookClaims).toHaveLength(3);
    expect(reading.health.notFoundClaims).toHaveLength(994);
    expect(reading.state?.look).toBe(3);
    expect(reading.state?.notFound).toBe(994);

    // Copy corrections lists only the 3 contradicted cells and ends with the not-found line.
    const corrections = await env.core.fileCorrections(checkDoc.targetId);
    expect(corrections.text).toContain("1. ");
    expect(corrections.text).toContain("2. ");
    expect(corrections.text).toContain("3. ");
    expect(corrections.text).not.toContain("4. ");
    expect(
      corrections.text
        .trimEnd()
        .endsWith("994 cells weren’t found in the Documents checked against."),
    ).toBe(true);

    // Restart core on the same data folder (also proves files checked before opening keep the new count).
    await env.core.close();
    const reopened = startCore(env.dataDir);
    const [afterRestart] = await reopened.checkStates([{ kind: "file", documentId: document.id }]);
    expect(afterRestart).toMatchObject({
      kind: "checked",
      look: 3,
      notFound: 994,
    });
  }, 60_000);

  test("outside AI MCP tools (hand_over_file, report_check, and check_mind_yourself) report matching needLook and notFound counts", async () => {
    const canvasFiles = createCanvasFiles(join(await createTempDataFolder(), "Canvases"));
    const { core } = await startAgentsCore(
      checkingModel({}, []),
      { canvasFiles },
      { modelSetUp: false },
    );
    await core.updateSettings({ user: { checkAssistantWrites: false } });
    const files = await createSourceFolder();
    const coast = await core.createLibraryGroup({ name: "Coast", description: "The sea." });
    const [source] = await addAndProcess(core, [
      await writeSourceFile(files, "Audit.md", "Alpha agreed spend is 100, not 999."),
    ]);
    if (!source) throw new Error("Missing source.");
    await core.assignDocumentGroup(source.id, coast.id);
    await core.setAgentsEnabled(true);
    const { launch } = await core.connectAgent({
      name: "Outside AI",
      client: "claude-code",
      folderIds: [coast.id],
      propose: true,
    });
    const mcp = await connectLegacyAgent(launch);
    const book = new WorkbookBuilder();
    const sheet = book.sheet("Suppliers").text("A1", "Supplier").text("B1", "Spend");
    sheet.text("A2", "Alpha").number("B2", 999);
    for (let i = 3; i <= 7; i++) sheet.text(`A${i}`, `Vendor ${i}`).number(`B${i}`, i * 100);
    const path = await writeSourceFile(files, "Handed register.xlsx", book.xlsx());

    const handed = await called(mcp, "hand_over_file", {
      path,
      folderId: coast.id,
    });
    expect(handed.refused, handed.text).toBe(false);
    const mindId = (handed.given as { mindId?: string | null }).mindId;
    if (!mindId) throw new Error("Expected handed mindId.");

    // Fetch a real cite handle from Audit.md via search + cite, as an outside AI does.
    const searched = await called(mcp, "search", { query: "Alpha" });
    expect(searched.refused, searched.text).toBe(false);
    const passageId = (searched.given as { passages?: { passageId?: string }[] }).passages?.[0]
      ?.passageId;
    if (!passageId) throw new Error(`No passageId in search result: ${searched.text}`);
    const cited = await called(mcp, "cite", {
      citations: [{ passageId, quote: "Alpha agreed spend is 100, not 999." }],
    });
    expect(cited.refused, cited.text).toBe(false);
    const auditCite = (cited.given as { citations?: { cite?: string }[] }).citations?.[0]?.cite;
    if (!auditCite) throw new Error(`No cite handle in cite result: ${cited.text}`);

    // Outside AI checks the handed-over workbook via check_mind_yourself + report_check.
    let page = await called(mcp, "check_mind_yourself", { mindId });
    expect(page.refused, page.text).toBe(false);
    let lastReport: unknown = null;
    for (
      let turn = 0;
      turn < 10 && page.given.task && (page.given.sentences ?? []).length > 0;
      turn++
    ) {
      const reported = await called(mcp, "report_check", {
        mindId,
        task: page.given.task,
        results: (page.given.sentences ?? []).map(({ n, text }) => {
          if (/^(?:Suppliers|Alpha|Vendor \d+)$/.test(text)) {
            return { n, verdict: "nothing to check", cites: [] };
          }
          if (text.includes("999")) {
            return { n, verdict: "contradicted", cites: [auditCite] };
          }
          return { n, verdict: "not found", cites: [] };
        }),
      });
      expect(reported.refused, reported.text).toBe(false);
      lastReport = reported.given;
      page = reported;
    }

    // Final report_check reply reports needLook: 1, notFound: 5, and toLook lists only the 1 contradicted cell.
    expect(lastReport).toMatchObject({
      counts: { needLook: 1, notFound: 5 },
    });
    expect((lastReport as { toLook?: unknown[] }).toLook).toHaveLength(1);

    // Calling check_mind_yourself again on the checked workbook reports the exact same counts.
    const summary = await called(mcp, "check_mind_yourself", { mindId });
    expect(summary.refused, summary.text).toBe(false);
    expect((summary.given as { checked?: unknown }).checked).toMatchObject({
      needLook: 1,
      notFound: 5,
    });

    // Calling hand_over_file again on the same unchanged version reports needLook: 1, notFound: 5, and 1 claim.
    const handedAgain = await called(mcp, "hand_over_file", {
      path,
      folderId: coast.id,
    });
    expect(handedAgain.refused, handedAgain.text).toBe(false);
    expect(handedAgain.given).toMatchObject({
      status: "checked",
      needLook: 1,
      notFound: 5,
    });
    expect((handedAgain.given as { claims?: unknown[] }).claims).toHaveLength(1);
    await core.close();
  }, 60_000);

  test("120-row ZH project list (2 contradicted, 569 not found) reports matching counts and Chinese closing line", async () => {
    const facts =
      "项目1预算为1001，阶段OK-1，负责OK-1，区域OK-1，备注OK-1。项目2预算为1002，阶段OK-2，负责OK-2，区域OK-2，备注OK-2。项目3预算OK-3，阶段OK-3。";
    const env = await checkedFilesCore(facts, (text) => {
      if (/^(?:项目清单|项目\d+)$/.test(text)) return "nothing to check";
      if (/880[12]\b/.test(text)) return "contradicted";
      if (text.includes("OK")) return "supported";
      return "not found";
    });
    await env.core.updateSettings({ user: { language: "zh-CN" } });
    const path = await writeSourceFile(env.files, "项目清单.xlsx", chineseProjectList());
    const { document } = await env.checked(path);
    const checkDoc = await env.core.readCheckDoc({ kind: "file", documentId: document.id });
    if (!checkDoc) throw new Error("Expected checkDoc.");

    const [itemState] = await env.core.checkStates([{ kind: "file", documentId: document.id }]);
    expect(itemState).toMatchObject({
      kind: "checked",
      look: 2,
      notFound: 569,
    });

    const corrections = await env.core.fileCorrections(checkDoc.targetId);
    expect(corrections.text).toContain("1. ");
    expect(corrections.text).toContain("2. ");
    expect(corrections.text).not.toContain("3. ");
    expect(corrections.text.trimEnd().endsWith("有 569 个单元格在所核对的文档中未找到。")).toBe(
      true,
    );
    await env.core.close();
  }, 60_000);

  test("CSV file separates Not-found rows when mostly uncovered, and differs formula stays in look", async () => {
    const facts = "Alpha revenue was 100.";
    const env = await checkedFilesCore(facts, (text) => {
      if (text.includes("Alpha") && text.includes("999")) return "contradicted";
      if (text.includes("Alpha") && text.includes("100")) return "supported";
      return "not found";
    });
    const csv = [
      "Company,Summary",
      "Alpha,Alpha revenue was 999.",
      "Beta,Beta revenue was 200.",
      "Gamma,Gamma revenue was 300.",
      "Delta,Delta revenue was 400.",
      "Epsilon,Epsilon revenue was 500.",
    ].join("\n");
    const csvPath = await writeSourceFile(env.files, "Accounts.csv", csv);
    const { document: csvDoc, folderId } = await env.checked(csvPath);
    const csvCheckDoc = await env.core.readCheckDoc({ kind: "file", documentId: csvDoc.id });

    const [csvState] = await env.core.checkStates([{ kind: "file", documentId: csvDoc.id }]);
    expect(csvState?.kind).toBe("checked");
    expect(csvState?.look).toBe(1);
    expect(csvState?.notFound).toBeGreaterThanOrEqual(4);

    const csvReading = await readFileState(env.core, csvDoc.id, folderId);
    expect(csvReading.state?.look).toBe(1);
    expect(csvReading.state?.notFound).toBe(csvState?.notFound);
    if (!csvCheckDoc) throw new Error("Expected csvCheckDoc.");
    const csvCorrections = await env.core.fileCorrections(csvCheckDoc.targetId);
    expect(csvCorrections.text).toContain(
      `${csvState?.notFound} cells weren’t found in the Documents checked against.`,
    );

    // Differing formula beside all-not-found cells stays in look (look: 1, notFound > 0).
    const book = new WorkbookBuilder();
    book
      .sheet("Budget")
      .text("A1", "Line")
      .text("B1", "Amount")
      .text("A2", "Beta")
      .number("B2", 200)
      .text("A3", "Gamma")
      .number("B3", 300)
      .text("A4", "Total")
      .formula("B4", "SUM(B2:B3)", 999);
    const formulaPath = await writeSourceFile(env.files, "Budget.xlsx", book.xlsx());
    const { document: formulaDoc } = await env.checked(formulaPath);
    const formulaCheckDoc = await env.core.readCheckDoc({
      kind: "file",
      documentId: formulaDoc.id,
    });

    const [formulaState] = await env.core.checkStates([
      { kind: "file", documentId: formulaDoc.id },
    ]);
    expect(formulaState).toMatchObject({ kind: "checked", look: 1 });
    expect(formulaState?.notFound).toBeGreaterThanOrEqual(2);
    if (!formulaCheckDoc) throw new Error("Expected formulaCheckDoc.");
    const formulaCorrections = await env.core.fileCorrections(formulaCheckDoc.targetId);
    expect(formulaCorrections.text).toContain("Total · Amount: saved 999, worked out 500");
    expect(formulaCorrections.text).toContain("weren’t found in the Documents checked against.");
    await env.core.close();
  }, 60_000);

  test("threshold crossing above half and back on re-check, and source edit puts results out of date", async () => {
    let supportedKeys = new Set(["Row1"]);
    const env = await checkedFilesCore("Row1 value is 10.", (text) =>
      /^(?:Items|Item \d+)$/.test(text)
        ? "nothing to check"
        : [...supportedKeys].some((key) => text.includes(key))
          ? "supported"
          : "not found",
    );
    const makeSheet = (rows: number) => {
      const book = new WorkbookBuilder();
      const sheet = book.sheet("Items").text("A1", "Item").text("B1", "Note");
      for (let i = 1; i <= rows; i++) {
        sheet.text(`A${i + 1}`, `Item ${i}`).text(`B${i + 1}`, `Row${i} claim`);
      }
      return book.xlsx();
    };
    const sheetPath = await writeSourceFile(env.files, "Crossing.xlsx", makeSheet(4));
    const { document } = await env.checked(sheetPath);

    // 1 supported, 3 not found (75% uncovered): separated -> look: 0, notFound: 3.
    const [first] = await env.core.checkStates([{ kind: "file", documentId: document.id }]);
    expect(first).toMatchObject({ kind: "checked", look: 0, notFound: 3 });

    // Add a source covering Row2 and Row3, re-check: 3 supported, 1 not found (25% uncovered) ->
    // the 1 not-found cell comes back under "need a look"!
    const added = await writeSourceFile(
      env.files,
      "More facts.md",
      "Row2 claim is true. Row3 claim is true.",
    );
    const [addedDoc] = await addAndProcess(env.core, [added]);
    if (!addedDoc) throw new Error("Expected addedDoc.");
    await env.core.assignDocumentGroup(addedDoc.id, env.coast.id);
    supportedKeys = new Set(["Row1", "Row2", "Row3"]);
    await env.press({ kind: "file", documentId: document.id }, true);
    const [second] = await env.core.checkStates([{ kind: "file", documentId: document.id }]);
    expect(second).toMatchObject({ kind: "checked", look: 1 });
    expect(second?.notFound).toBeUndefined();

    // Update workbook to 8 rows (3 supported, 5 not found = 62.5% uncovered) and re-check -> separated again!
    await writeSourceFile(env.files, "Crossing.xlsx", makeSheet(8));
    await addAndProcess(env.core, [sheetPath]);
    await env.press({ kind: "file", documentId: document.id }, true);
    const [third] = await env.core.checkStates([{ kind: "file", documentId: document.id }]);
    expect(third).toMatchObject({ kind: "checked", look: 0, notFound: 5 });

    // Editing a source document that supported Row2/Row3 puts those results out of date.
    await writeSourceFile(env.files, "More facts.md", "Row2 claim changed. Row3 claim changed.");
    await addAndProcess(env.core, [added]);
    const [fourth] = await env.core.checkStates([{ kind: "file", documentId: document.id }]);
    expect(fourth?.kind).toBe("checked");
    expect((fourth?.outdated ?? 0) + (fourth?.look ?? 0)).toBeGreaterThan(0);

    await env.core.close();
  }, 60_000);
});
