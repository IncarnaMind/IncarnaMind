/**
 * Workbook Checks on sheets without row labels (#4232, first open box):
 * verifies through the core's public Check interface that cells without row labels never lose the
 * Passage holding their figure across plain grids, header-only sheets, duplicate figures across
 * rows, multi-number Passages, differently formatted figures (1,200 vs 1200, 12% vs 0.12),
 * lower-ranked Documents/Passages, contradictions, and byte-bound-tight wide rows.
 */
import { beforeAll, describe, expect, it } from "vitest";
import type { AgentCheckSentence, AgentPassage } from "../../src/core/agents/access";
import { workbookFigureOf } from "../../src/core/agents/workbookFigureForms";
import { type FigureRowRest, fitFigurePage } from "../../src/core/agents/workbookFigurePages";
import type { WorkbookSentencePassages } from "../../src/core/agents/workbookRowPassages";
import type { OwnAiCheckEnd } from "../../src/core/api";
import { buildAgentShim, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { WorkbookBuilder } from "../helpers/financeWorkbooks";
import { called, citeOf, mindIdOf, runner } from "../helpers/ownRunShared";
import { buildZip } from "../helpers/zip";

beforeAll(async () => {
  await buildAgentShim();
}, 120_000);

/**
 * Builds a single-sheet .xlsx with exact Excel number formats (general, `#,##0` -> "1,200",
 * `0%` -> "12%", `0.0%` -> "12.0%", `#,##0.0` -> "1,200.0") so every numeric cell is genuinely
 * typed (`isTyped === true`) and never mistaken for a text row label.
 */
function buildFormattedSheetXlsx(
  sheetName: string,
  rows: readonly {
    r: number;
    cells: readonly {
      ref: string;
      text?: string;
      num?: number;
      fmt?: "general" | "commaInt" | "pctInt" | "pctDec" | "commaDec";
    }[];
  }[],
): Uint8Array {
  const ns = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"';
  const styleIdx = { general: 0, commaInt: 1, pctInt: 2, pctDec: 3, commaDec: 4 } as const;
  const esc = (s: string) =>
    s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  const sheetRows = rows
    .map(
      ({ r, cells }) =>
        `<row r="${r}">${cells
          .map((c) => {
            if (c.text !== undefined) {
              return `<c r="${c.ref}" t="inlineStr"><is><t>${esc(c.text)}</t></is></c>`;
            }
            const s = styleIdx[c.fmt ?? "general"];
            return `<c r="${c.ref}"${s ? ` s="${s}"` : ""}><v>${c.num}</v></c>`;
          })
          .join("")}</row>`,
    )
    .join("");
  const sheetXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet ${ns}><sheetData>${sheetRows}</sheetData></worksheet>`;
  const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet ${ns}><numFmts count="4"><numFmt numFmtId="164" formatCode="#,##0"/><numFmt numFmtId="165" formatCode="0%"/><numFmt numFmtId="166" formatCode="0.0%"/><numFmt numFmtId="167" formatCode="#,##0.0"/></numFmts><fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="5"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="166" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="167" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs></styleSheet>`;
  const relNs = "http://schemas.openxmlformats.org/package/2006/relationships";
  const workbook = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook ${ns} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="${esc(sheetName)}" sheetId="1" r:id="rId1"/></sheets></workbook>`;
  return buildZip([
    {
      name: "[Content_Types].xml",
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`,
    },
    {
      name: "_rels/.rels",
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="${relNs}"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    },
    { name: "xl/workbook.xml", data: workbook },
    {
      name: "xl/_rels/workbook.xml.rels",
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="${relNs}"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rIdS" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`,
    },
    { name: "xl/styles.xml", data: styles },
    { name: "xl/worksheets/sheet1.xml", data: sheetXml },
  ]);
}

interface DrawnCell {
  cell: string;
  row?: string;
  column?: string;
  text: string;
  passageTexts: string[];
  passageDocs: string[];
}

interface ShapeInput {
  name: string;
  xlsx: Uint8Array;
  docs: { name: string; content: string }[];
  expected: Record<string, string[]>;
}

async function runShape(shape: ShapeInput): Promise<{
  cells: number;
  expectedPairs: number;
  lostPairs: number;
  pages: number;
  lostDetails: string[];
  documentsOf: Map<string, string[]>;
}> {
  const drawn: DrawnCell[] = [];
  let pages = 0;

  const { adapter: ownAi } = runner(async (agent, request) => {
    const mindId = mindIdOf(request);
    let draw = (await called(agent, "check_mind_yourself", { mindId })).given as {
      task?: string;
      sentences?: {
        n: number;
        text: string;
        cell?: string;
        row?: string;
        column?: string;
        passages?: string[];
      }[];
      passages?: { ref: string; document?: string; text: string }[];
    };
    let guard = 0;
    while (draw.task && draw.sentences && draw.sentences.length > 0 && guard < 40) {
      guard += 1;
      pages += 1;
      const byRef = new Map((draw.passages ?? []).map((p) => [p.ref, p]));
      for (const s of draw.sentences) {
        if (!s.cell) continue;
        const refs = s.passages ?? [];
        const matched = refs
          .map((ref) => byRef.get(ref))
          .filter((p): p is { ref: string; document?: string; text: string } => p !== undefined);
        drawn.push({
          cell: s.cell,
          row: s.row,
          column: s.column,
          text: s.text,
          passageTexts: matched.map((p) => p.text),
          passageDocs: matched.map((p) => p.document ?? ""),
        });
      }
      const allText = (draw.passages ?? []).map((p) => p.text).join("\n");
      const results = draw.sentences.map((s) => {
        if (!s.cell) return { n: s.n, verdict: "nothing to check" };
        const cite = citeOf(allText, s.text);
        return cite
          ? { n: s.n, verdict: "supported", cites: [cite] }
          : { n: s.n, verdict: "not found", cites: [] };
      });
      draw = (await called(agent, "report_check", { mindId, task: draw.task, results }))
        .given as typeof draw;
    }
    return { kind: "finished", reply: "" };
  });

  const { core } = await startAgentsCore(checkingModel({}, []), { ownAi }, { modelSetUp: false });
  const sources = await createSourceFolder();
  const docPaths = await Promise.all(
    shape.docs.map((doc) => writeSourceFile(sources, doc.name, doc.content)),
  );
  const wbPath = await writeSourceFile(sources, "Workbook.xlsx", shape.xlsx);
  const added = await addAndProcess(core, [...docPaths, wbPath]);
  const wbDoc = added.at(-1);
  if (!wbDoc) throw new Error("Workbook document missing");
  const folder = await core.createLibraryGroup({ name: "CheckFolder", description: "" });
  for (const doc of added) {
    await core.assignDocumentGroup(doc.id, folder.id);
  }
  await core.setAgentsEnabled(true);
  await core.connectAgent({
    name: "Claude Code",
    client: "claude-code",
    folderIds: [folder.id],
    propose: true,
  });

  const ends: OwnAiCheckEnd[] = [];
  core.on("agents.ownCheck", (end) => ends.push(end));
  const started = await core.checkItem({ item: { kind: "file", documentId: wbDoc.id } });
  expect(started.kind).toBe("own-ai");
  await expect.poll(() => ends.length, { timeout: 30_000 }).toBe(1);
  expect(ends[0]?.outcome).toBe("landed");

  let expectedPairs = 0;
  let lostPairs = 0;
  const lostDetails: string[] = [];
  const byCell = new Map(drawn.map((c) => [c.cell, c]));
  for (const [cellRef, needles] of Object.entries(shape.expected)) {
    const cell = byCell.get(cellRef);
    for (const needle of needles) {
      expectedPairs += 1;
      if (!cell) {
        lostPairs += 1;
        lostDetails.push(`${cellRef} (not drawn; wanted "${needle}")`);
        continue;
      }
      if (!cell.passageTexts.some((text) => text.includes(needle))) {
        lostPairs += 1;
        lostDetails.push(
          `${cellRef} [text="${cell.text}" row=${JSON.stringify(cell.row)}] missed "${needle}"; got ${JSON.stringify(cell.passageDocs)}`,
        );
      }
    }
  }
  const documentsOf = new Map(drawn.map((each) => [each.cell, each.passageDocs]));
  return { cells: drawn.length, expectedPairs, lostPairs, pages, lostDetails, documentsOf };
}

const fillerBlock = (tag: string, count = 25) =>
  Array.from(
    { length: count },
    (_, i) =>
      `${tag} background paragraph ${i + 1}: general operational commentary on harbour logistics, vessel berthing windows, and coastal weather forecasts across regional terminals.`,
  ).join("\n\n");

function buildNoRowLabelShapes(): ShapeInput[] {
  const shapes: ShapeInput[] = [];

  // 1. Plain numbers grid (no header row, no row labels)
  {
    const wb = new WorkbookBuilder();
    const s = wb.sheet("Grid");
    const grid = [
      [417, 829, 1342, 605],
      [518, 934, 1456, 712],
      [623, 1048, 1579, 839],
    ];
    const expected: Record<string, string[]> = {};
    const sections: string[] = ["# Operational Measurements"];
    grid.forEach((row, rIdx) => {
      const rowNum = rIdx + 1;
      row.forEach((val, cIdx) => {
        const col = ["A", "B", "C", "D"][cIdx] as string;
        s.number(`${col}${rowNum}`, val);
        expected[`Grid!${col}${rowNum}`] = [String(val)];
      });
      sections.push(
        `## Batch ${rowNum}\n\nRecorded metrics ${row[0]}, ${row[1]}, ${row[2]}, and ${row[3]} across the stations.`,
      );
      sections.push(fillerBlock(`Batch${rowNum}`, 18));
    });
    shapes.push({
      name: "Plain numbers grid",
      xlsx: wb.xlsx(),
      docs: [{ name: "Measurements.md", content: `${sections.join("\n\n")}\n` }],
      expected,
    });
  }

  // 2. Sheet with only a header row (no row labels)
  {
    const wb = new WorkbookBuilder();
    const s = wb
      .sheet("Summary")
      .text("A1", "Revenue")
      .text("B1", "Cargo")
      .text("C1", "Margin")
      .text("D1", "Headcount");
    const rows = [
      [2140, 4830, 18.5, 312],
      [2580, 5190, 21.4, 345],
      [2910, 5670, 23.8, 378],
    ];
    const expected: Record<string, string[]> = {};
    const sections = ["# Quarterly Operations Report"];
    rows.forEach((row, idx) => {
      const r = idx + 2;
      s.number(`A${r}`, row[0] as number)
        .number(`B${r}`, row[1] as number)
        .number(`C${r}`, row[2] as number)
        .number(`D${r}`, row[3] as number);
      expected[`Summary!A${r}`] = [String(row[0])];
      expected[`Summary!B${r}`] = [String(row[1])];
      expected[`Summary!C${r}`] = [String(row[2])];
      expected[`Summary!D${r}`] = [String(row[3])];
      sections.push(
        `Period ${idx + 1}: Revenue was ${row[0]}, Cargo reached ${row[1]}, Margin stood at ${row[2]}, and Headcount was ${row[3]}.`,
      );
      sections.push(fillerBlock(`Period${idx + 1}`, 18));
    });
    shapes.push({
      name: "Header row only",
      xlsx: wb.xlsx(),
      docs: [{ name: "OpsReport.md", content: `${sections.join("\n\n")}\n` }],
      expected,
    });
  }

  // 3. Same figure in two rows (no row labels)
  {
    const wb = new WorkbookBuilder();
    const s = wb.sheet("Dup").text("A1", "Revenue").text("B1", "Cargo").text("C1", "Crew");
    s.number("A2", 425).number("B2", 812).number("C2", 31);
    s.number("A3", 425).number("B3", 914).number("C3", 47);
    shapes.push({
      name: "Same figure in two rows",
      xlsx: wb.xlsx(),
      docs: [
        {
          name: "FirstPeriod.md",
          content: `# First Period\n\nRevenue was 425 while Cargo reached 812 and Crew was 31.\n\n${fillerBlock("P1")}\n`,
        },
        {
          name: "SecondPeriod.md",
          content: `# Second Period\n\nRevenue was 425 while Cargo reached 914 and Crew was 47.\n\n${fillerBlock("P2")}\n`,
        },
      ],
      expected: {
        "Dup!A2": ["425", "812"],
        "Dup!B2": ["812"],
        "Dup!C2": ["31"],
        "Dup!A3": ["425", "914"],
        "Dup!B3": ["914"],
        "Dup!C3": ["47"],
      },
    });
  }

  // 4. Figure in a Document Passage that also holds many other numbers
  {
    const wb = new WorkbookBuilder();
    const s = wb.sheet("Dense").text("A1", "Output").text("B1", "Cost").text("C1", "Yield");
    s.number("A2", 7391).number("B2", 4826).number("C2", 64.3);
    s.number("A3", 8154).number("B3", 5297).number("C3", 68.7);
    const denseDoc = [
      "# Consolidated Numeric Appendix",
      "Line 101: 112, 234, 345, 456, 567, 678, 789, 890, 901, 1023, 1145, 1267.",
      "Line 102: Output 7391, prior 6912, target 7500, variance 479, Cost 4826, budget 4900, Yield 64.3, floor 60.0.",
      fillerBlock("DenseMid", 20),
      "Line 103: 1389, 1492, 1583, 1674, 1765, 1856, 1947, 2038, 2129, 2210, 2301.",
      "Line 104: Output 8154, prior 7700, target 8200, variance 454, Cost 5297, budget 5350, Yield 68.7, floor 62.5.",
    ].join("\n\n");
    shapes.push({
      name: "Figure in Passage with many other numbers",
      xlsx: wb.xlsx(),
      docs: [{ name: "Appendix.md", content: `${denseDoc}\n` }],
      expected: {
        "Dense!A2": ["7391"],
        "Dense!B2": ["4826"],
        "Dense!C2": ["64.3"],
        "Dense!A3": ["8154"],
        "Dense!B3": ["5297"],
        "Dense!C3": ["68.7"],
      },
    });
  }

  // 5a. Different formats on plain numbers grid (1,200 vs 1200, 12% vs 0.12)
  {
    const xlsx = buildFormattedSheetXlsx("FmtGrid", [
      {
        r: 1,
        cells: [
          { ref: "A1", num: 1200, fmt: "commaInt" },
          { ref: "B1", num: 2400, fmt: "general" },
          { ref: "C1", num: 0.12, fmt: "pctInt" },
          { ref: "D1", num: 0.18, fmt: "general" },
        ],
      },
      {
        r: 2,
        cells: [
          { ref: "A2", num: 1200, fmt: "commaDec" },
          { ref: "B2", num: 0.12, fmt: "pctDec" },
          { ref: "C2", num: 0.25, fmt: "general" },
          { ref: "D2", num: 3600, fmt: "commaInt" },
        ],
      },
    ]);
    shapes.push({
      name: "Different formats (typed plain grid)",
      xlsx,
      docs: [
        { name: "Doc1200.md", content: "# Ledger A\n\nConfirmed settlement figure was 1200.\n" },
        { name: "Doc2400.md", content: "# Ledger B\n\nConfirmed volume figure was 2,400.\n" },
        { name: "Doc012.md", content: "# Ledger C\n\nEffective ratio was 0.12 for the period.\n" },
        { name: "Doc18pct.md", content: "# Ledger D\n\nEffective rebate stood at 18%.\n" },
        { name: "Doc25pct.md", content: "# Ledger E\n\nEffective reserve ratio stood at 25%.\n" },
        { name: "Doc3600.md", content: "# Ledger F\n\nConfirmed tonnage totaled 3600.\n" },
      ],
      expected: {
        "FmtGrid!A1": ["1200"],
        "FmtGrid!B1": ["2,400"],
        "FmtGrid!C1": ["0.12"],
        "FmtGrid!D1": ["18%"],
        "FmtGrid!A2": ["1200"],
        "FmtGrid!B2": ["0.12"],
        "FmtGrid!C2": ["25%"],
        "FmtGrid!D2": ["3600"],
      },
    });
  }

  // 5b. Different formats with header row + header-only distractor Docs (and contradiction kept)
  {
    const xlsx = buildFormattedSheetXlsx("FmtHead", [
      {
        r: 1,
        cells: [
          { ref: "A1", text: "Revenue" },
          { ref: "B1", text: "Volume" },
          { ref: "C1", text: "TaxRate" },
          { ref: "D1", text: "Discount" },
        ],
      },
      {
        r: 2,
        cells: [
          { ref: "A2", num: 1200, fmt: "commaInt" },
          { ref: "B2", num: 2400, fmt: "general" },
          { ref: "C2", num: 0.12, fmt: "pctInt" },
          { ref: "D2", num: 0.18, fmt: "general" },
        ],
      },
    ]);
    shapes.push({
      name: "Different formats (header-only + distractor Docs + contradiction)",
      xlsx,
      docs: [
        {
          name: "HeaderNoise1.md",
          content:
            "# Revenue Volume TaxRate Discount Policy\n\nRevenue was previously estimated at 1500; Volume, TaxRate, and Discount rules: Revenue and Volume are reported quarterly; TaxRate and Discount are audited annually.\n",
        },
        {
          name: "HeaderNoise2.md",
          content:
            "# Revenue Volume TaxRate Discount Governance\n\nRevenue, Volume, TaxRate, and Discount definitions: Revenue, Volume, TaxRate, and Discount follow board policy.\n",
        },
        {
          name: "ActualNumbers.md",
          content: [
            "# Actual Schedule",
            "Settled amount was 1200 in base currency.",
            fillerBlock("Gap1", 20),
            "Total shipments reached 2,400 containers.",
            fillerBlock("Gap2", 20),
            "Applied statutory ratio was 0.12.",
            fillerBlock("Gap3", 20),
            "Approved customer rebate was 18%.",
          ].join("\n\n"),
        },
      ],
      expected: {
        // Keeps BOTH the supporting "1200" AND the contradicting "1500" on column Revenue.
        "FmtHead!A2": ["1200", "1500"],
        "FmtHead!B2": ["2,400"],
        "FmtHead!C2": ["0.12"],
        "FmtHead!D2": ["18%"],
      },
    });
  }

  // 6a. Lower-ranked Passage in Doc B holds the figure while Doc A & Doc B Passage 1 match headers
  {
    const wb = new WorkbookBuilder();
    const s = wb
      .sheet("TwoDocsLower")
      .text("A1", "Maritime Freight Surcharge Schedule")
      .text("B1", "Port Congestion Demurrage Allowance")
      .text("C1", "Coastal Pilotage Dispatch Tariff");
    s.number("A2", 14).number("B2", 17).number("C2", 22);
    const commonNums = "See clauses 14, 17, and 22 of the standard maritime handbook.";
    const docA = [
      "# Maritime Freight Surcharge Schedule and Port Congestion Demurrage Allowance",
      "Maritime Freight Surcharge Schedule, Port Congestion Demurrage Allowance, and Coastal Pilotage Dispatch Tariff policy overview. Maritime Freight Surcharge Schedule and Port Congestion Demurrage Allowance and Coastal Pilotage Dispatch Tariff guidelines.",
      fillerBlock("DocA1", 22),
      "Maritime Freight Surcharge Schedule, Port Congestion Demurrage Allowance, and Coastal Pilotage Dispatch Tariff review committee charter. Maritime Freight Surcharge Schedule and Coastal Pilotage Dispatch Tariff review.",
    ].join("\n\n");
    const docB = [
      "# Maritime Freight Surcharge Schedule and Port Congestion Demurrage Allowance Draft",
      "Maritime Freight Surcharge Schedule, Port Congestion Demurrage Allowance, and Coastal Pilotage Dispatch Tariff background notes. Maritime Freight Surcharge Schedule and Port Congestion Demurrage Allowance and Coastal Pilotage Dispatch Tariff compliance.",
      fillerBlock("DocB1", 22),
      "Confirmed schedule figures for the period: 14, 17, and 22 (verified).",
    ].join("\n\n");
    const idfPad = (n: number) => `# Reference ${n}\n\n${commonNums}\n`;
    shapes.push({
      name: "Two Docs: lower-ranked Passage in Doc B holds figure",
      xlsx: wb.xlsx(),
      docs: [
        { name: "DocA_Policy.md", content: `${docA}\n` },
        { name: "DocB_Schedule.md", content: `${docB}\n` },
        { name: "Ref1.md", content: idfPad(1) },
        { name: "Ref2.md", content: idfPad(2) },
        { name: "Ref3.md", content: idfPad(3) },
      ],
      expected: {
        "TwoDocsLower!A2": ["14, 17, and 22 (verified)"],
        "TwoDocsLower!B2": ["14, 17, and 22 (verified)"],
        "TwoDocsLower!C2": ["14, 17, and 22 (verified)"],
      },
    });
  }

  // 6b. Exact two Docs: Doc A ranks #1 on header words, Doc B Passage 2 holds figure
  {
    const wb = new WorkbookBuilder();
    const s = wb
      .sheet("ExactTwoDocs")
      .text("A1", "Maritime Freight Surcharge Schedule Rate")
      .text("B1", "Port Congestion Demurrage Allowance Limit")
      .text("C1", "Coastal Pilotage Dispatch Tariff Charge");
    s.number("A2", 4871).number("B2", 5932).number("C2", 6743);
    const docA = [
      "# Maritime Freight Surcharge Schedule Rate",
      "Maritime Freight Surcharge Schedule Rate, Port Congestion Demurrage Allowance Limit, and Coastal Pilotage Dispatch Tariff Charge definitions. Maritime Freight Surcharge Schedule Rate, Port Congestion Demurrage Allowance Limit, Coastal Pilotage Dispatch Tariff Charge.",
      fillerBlock("ExactA", 24),
      "Maritime Freight Surcharge Schedule Rate, Port Congestion Demurrage Allowance Limit, Coastal Pilotage Dispatch Tariff Charge annual audit commentary.",
    ].join("\n\n");
    const docB = [
      "# Maritime Freight Surcharge Schedule Rate Commentary",
      "Maritime Freight Surcharge Schedule Rate, Port Congestion Demurrage Allowance Limit, and Coastal Pilotage Dispatch Tariff Charge background narrative without figures. Maritime Freight Surcharge Schedule Rate, Port Congestion Demurrage Allowance Limit, Coastal Pilotage Dispatch Tariff Charge.",
      fillerBlock("ExactB", 24),
      "Confirmed schedule figures: 4871, 5932, and 6743.",
    ].join("\n\n");
    shapes.push({
      name: "Exact two Docs: lower-ranked Doc holds figure",
      xlsx: wb.xlsx(),
      docs: [
        { name: "DocA_Header.md", content: `${docA}\n` },
        { name: "DocB_Values.md", content: `${docB}\n` },
      ],
      expected: {
        "ExactTwoDocs!A2": ["4871"],
        "ExactTwoDocs!B2": ["5932"],
        "ExactTwoDocs!C2": ["6743"],
      },
    });
  }

  // 7. Wide row without row labels exceeding 32 KB byte bound
  {
    const wb = new WorkbookBuilder();
    const s = wb.sheet("WideNoLabel");
    const cols = ["A", "B", "C", "D", "E", "F", "G", "H", "I", "J"];
    const expected: Record<string, string[]> = {};
    const docs: { name: string; content: string }[] = [];
    cols.forEach((col, i) => {
      const val = 7100 + i * 137;
      s.text(`${col}1`, `Metric_${i + 1}`);
      s.number(`${col}2`, val);
      expected[`WideNoLabel!${col}2`] = [String(val)];
      const longBody = Array.from(
        { length: 16 },
        (_, k) =>
          `Metric_${i + 1} detailed audit schedule line ${k + 1} discussing regional reporting standards and compliance checks.`,
      ).join(" ");
      docs.push({
        name: `Metric_${i + 1}_Noise.md`,
        content: `# Metric_${i + 1} Commentary\n\nMetric_${i + 1} overview: ${longBody}\n`,
      });
      docs.push({
        name: `Metric_${i + 1}_Value.md`,
        content: `# Metric_${i + 1} Final Value\n\nMetric_${i + 1} confirmed value was ${val}. ${longBody}\n`,
      });
    });
    shapes.push({
      name: "Wide row (10 cols, no row labels) exceeding 32 KB bound",
      xlsx: wb.xlsx(),
      docs,
      expected,
    });
  }

  return shapes;
}

/** Rates whose percent form is a whole number many notices hold, and a Document that says otherwise. */
const CROWDED = [
  { name: "Discount", rate: 0.18, item: "18", otherwise: "0.21" },
  { name: "Rebate", rate: 0.05, item: "5", otherwise: "0.07" },
  { name: "Margin", rate: 0.1, item: "10", otherwise: "0.15" },
];

function crowdedShape(labelled: boolean, notices: number): ShapeInput {
  const filler =
    "for the harbour board and its committee to read before the annual review of the draft, with its annexes, the minutes of the spring session and the list of members who sent their regrets";
  const rows = labelled
    ? [
        {
          r: 1,
          cells: [
            { ref: "A1", text: "Item" },
            { ref: "B1", text: "Value" },
          ],
        },
        ...CROWDED.map(({ name, rate }, i) => ({
          r: i + 2,
          cells: [
            { ref: `A${i + 2}`, text: name },
            { ref: `B${i + 2}`, num: rate },
          ],
        })),
      ]
    : [
        { r: 1, cells: CROWDED.map(({ name }, i) => ({ ref: `${"ABC"[i]}1`, text: name })) },
        { r: 2, cells: CROWDED.map(({ rate }, i) => ({ ref: `${"ABC"[i]}2`, num: rate })) },
      ];
  return {
    name: `${labelled ? "row labels" : "no row labels"}, ${notices} notices`,
    xlsx: buildFormattedSheetXlsx("Rates", rows),
    docs: CROWDED.flatMap(({ name, item, otherwise }) => [
      { name: `Final_${name}.md`, content: `# Final\n\nThe ${name} is ${otherwise}.\n` },
      ...Array.from({ length: notices }, (_, k) => ({
        name: `Notice${k + 1}_${name}.md`,
        content: `# Notice\n\n${["Minutes", "Agenda", "Circular", "Memo"][k]} on the ${name}, item ${item}, ${filler}.\n`,
      })),
    ]),
    expected: Object.fromEntries(
      CROWDED.map(({ name, otherwise }, i) => [
        labelled ? `Rates!B${i + 2}` : `Rates!${"ABC"[i]}2`,
        [`${name} is ${otherwise}`],
      ]),
    ),
  };
}

/** Ten figures in one row, each with a Document that agrees, one about its column and one that corrects it. */
function correctedWideRow(): ShapeInput {
  const wb = new WorkbookBuilder();
  const sheet = wb.sheet("Wide");
  const docs: ShapeInput["docs"] = [];
  const expected: ShapeInput["expected"] = {};
  for (const [i, column] of [..."ABCDEFGHIJ"].entries()) {
    const metric = `Metric_${i + 1}`;
    const value = 7100 + i * 137;
    const lines = (word: string, named: number) =>
      Array.from(
        { length: 16 },
        (_, k) =>
          `${k < named ? metric : "The office"} ${word} line ${k + 1} discussing regional reporting standards and compliance checks.`,
      ).join(" ");
    sheet.text(`${column}1`, metric).number(`${column}2`, value);
    expected[`Wide!${column}2`] = [`confirmed value was ${value}`];
    docs.push(
      {
        name: `Agrees_${i + 1}.md`,
        content: `# ${metric} Value\n\n${metric} confirmed value was ${value}. ${lines("audit", 16)}\n`,
      },
      {
        name: `Corrects_${i + 1}.md`,
        content: `# Correction\n\n${metric} corrected value was ${value + 40}. ${lines("correction", 1)}\n`,
      },
      {
        name: `About_${i + 1}.md`,
        content: `# ${metric} Commentary\n\n${metric} overview: ${lines("schedule", 16)}\n`,
      },
    );
  }
  return { name: "Wide row with corrections", xlsx: wb.xlsx(), docs, expected };
}

describe("workbook Check without row labels (#4232)", () => {
  it.each([
    ["1,200", ["1200"]],
    ["1,200.0", ["1200", "1,200"]],
    ["GBP 500,000", ["500000"]],
    ["2400", ["2,400"]],
    ["417", []],
    ["12%", ["0.12"]],
    ["12.0%", ["12%", "0.12"]],
    ["12％", ["0.12"]],
    ["120%", ["1.2"]],
    ["1.2", ["120%"]],
    ["0.18", ["18%"]],
    ["0.07", ["7%"]],
    ["0.125", ["12.5%"]],
  ])("searches for %s as %j too", (cell, forms) => {
    expect(workbookFigureOf(cell)?.otherForms).toEqual(forms);
  });

  it.each(["0", "1", "100", "0%", "100%", "1.00", "2025", "2,025", "Route 66"])(
    "looks for no other form of %s",
    (cell) => {
      expect(workbookFigureOf(cell)).toBeNull();
    },
  );

  it.each([
    ["1,200", "Revenue was 1200.", "1200"],
    ["1200", "Revenue was 1,200.00 in all.", "1,200.00"],
    ["1200", "Revenue was 11,200.", null],
    ["1200", "Revenue was 1,200,000.", null],
    ["1200", "Revenue was 1200.5.", null],
    ["12%", "A ratio of 0.12 was used.", "0.12"],
    ["12%", "It stood at 12 percent.", "12 percent"],
    ["12%", "See Section 12 above.", null],
    ["12%", "It stood at 12.5%.", null],
    ["0.18", "The rebate was 18 %.", "18 %"],
    ["0.18", "See item 18 above.", null],
    ["0.18", "It stood at 0.18%.", null],
  ])("finds %s in “%s” as %s", (cell, text, written) => {
    const at = workbookFigureOf(cell)?.find(text);
    expect(at ? text.slice(at.start, at.end) : null).toBe(written);
  });

  it.each([
    [false, 3],
    [false, 4],
    [true, 3],
    [true, 4],
  ])(
    "gives the Document that says otherwise (row labels %s, %i notices)",
    async (labelled, notices) => {
      const { lostDetails, expectedPairs } = await runShape(crowdedShape(labelled, notices));
      expect(lostDetails).toEqual([]);
      expect(expectedPairs).toBe(3);
    },
    60_000,
  );

  it("gives a cell no Document that holds only the digits of its percent form", async () => {
    const { documentsOf } = await runShape({
      name: "bare digits",
      xlsx: buildFormattedSheetXlsx("Rates", [{ r: 1, cells: [{ ref: "A1", num: 0.18 }] }]),
      docs: [
        { name: "Percent.md", content: "# Terms\n\nThe rebate stood at 18% all year.\n" },
        { name: "Item.md", content: "# Agenda\n\nThe board read item 18 of the list.\n" },
      ],
      expected: {},
    });
    expect(documentsOf.get("Rates!A1")).toEqual(["Percent"]);
  }, 60_000);

  it("shows the figure of a long Chinese Passage, which has no spaces to be cut at", async () => {
    const filler = "港口委员会在春季会议上讨论了泊位安排与潮汐预报并要求各部门提交书面意见".repeat(
      12,
    );
    const { lostDetails } = await runShape({
      name: "Chinese Passage",
      xlsx: buildFormattedSheetXlsx("Rates", [{ r: 1, cells: [{ ref: "A1", num: 0.18 }] }]),
      docs: [{ name: "决议.md", content: `# 决议\n\n${filler}，返利率为18%，${filler}。\n` }],
      expected: { "Rates!A1": ["返利率为18%"] },
    });
    expect(lostDetails).toEqual([]);
  }, 60_000);

  describe("a row over more than one page", () => {
    const passage = (passageId: string): AgentPassage => ({
      passageId,
      documentId: passageId,
      document: passageId,
      location: null,
      text: passageId,
    });
    const entry = (n: number, cell: string, picked: string[], holding?: string[]) =>
      ({
        sentence: { n, text: String(n), cell },
        passages: picked.map(passage),
        cites: [],
        ...(holding && { figure: { holding: holding.map(passage), ifRoom: [] } }),
      }) satisfies WorkbookSentencePassages;
    /** Gives each cell its Passages, whole cells only, until `cells` or `most` Passages are placed. */
    const pageOf = (cells: number, most: number) => (entries: WorkbookSentencePassages[]) => {
      const passages: (AgentPassage & { ref: string })[] = [];
      const sentences: AgentCheckSentence[] = [];
      for (const each of entries.slice(0, cells)) {
        if (passages.length + each.passages.length > most) break;
        const added = each.passages.map((one, at) => ({
          ...one,
          ref: `P${passages.length + at + 1}`,
        }));
        passages.push(...added);
        sentences.push({ ...each.sentence, passages: added.map((one) => one.ref) });
      }
      const consumed = sentences.length;
      return { sentences, passages, tooLong: [], consumed, tookSheetsRoom: false };
    };
    const given = (page: ReturnType<typeof fitFigurePage>) =>
      page.sentences.map((each) =>
        (each.passages ?? []).map((ref) => page.passages.find((one) => one.ref === ref)?.passageId),
      );

    it("gives a cell no page has reached yet every Passage its search picked", () => {
      const rest: FigureRowRest = new Map();
      const row = [
        entry(1, "S!A2", ["a"], ["fa"]),
        entry(2, "S!B2", ["b"]),
        entry(3, "S!C2", ["c"], ["fc"]),
      ];
      expect(given(fitFigurePage(row, rest, pageOf(2, 2)))).toEqual([["a", "fa"]]);
      expect(given(fitFigurePage(row.slice(1), rest, pageOf(2, 3)))).toEqual([["b"], ["c", "fc"]]);
    });

    it("gives a cell the Passages of a Document that changed between its pages", () => {
      const rest: FigureRowRest = new Map();
      const row = [entry(1, "S!A2", ["a"], ["fa"]), entry(2, "S!B2", ["b"], ["fb"])];
      expect(given(fitFigurePage(row, rest, pageOf(2, 2)))).toEqual([["a", "fa"]]);
      const again = [entry(2, "S!B2", ["b2"], ["fb"])];
      expect(given(fitFigurePage(again, rest, pageOf(2, 2)))).toEqual([["b2", "fb"]]);
    });

    it("cuts a row with labels as before when a row without them follows it", () => {
      const cuts: (boolean | undefined)[] = [];
      const follow = pageOf(9, 9);
      const spy = (entries: WorkbookSentencePassages[], way: { cutRowBesideSheets?: boolean }) => {
        cuts.push(way.cutRowBesideSheets);
        return follow(entries);
      };
      const labelled = entry(1, "S!B2", ["a"]);
      const unlabelled = entry(2, "S!B3", ["b"], ["fb"]);
      fitFigurePage([labelled, unlabelled], new Map(), spy);
      expect(cuts).not.toContain(true);
      fitFigurePage([unlabelled], new Map(), spy);
      expect(cuts).toContain(true);
    });
  });

  it("keeps the Documents that correct a wide row's figures beside those that agree", async () => {
    const { lostDetails, documentsOf } = await runShape(correctedWideRow());
    expect(lostDetails).toEqual([]);
    const corrected = [..."ABCDEFGHIJ"].filter((column, i) =>
      documentsOf.get(`Wide!${column}2`)?.includes(`Corrects_${i + 1}`),
    );
    expect(corrected.slice(0, 2)).toEqual(["A", "B"]);
    expect(corrected.length).toBeGreaterThanOrEqual(7);
  }, 60_000);

  it("loses 0 (cell, Passage) pairs across all no-row-label workbook shapes through core.checkItem", async () => {
    const shapes = buildNoRowLabelShapes();
    for (const shape of shapes) {
      const res = await runShape(shape);
      expect(
        res.lostPairs,
        `${shape.name} lost ${res.lostPairs}/${res.expectedPairs}:\n${res.lostDetails.join("\n")}`,
      ).toBe(0);
      expect(res.expectedPairs).toBeGreaterThan(0);
    }
  }, 180_000);
});
