/**
 * A workbook's Check run by the User's own AI, cell by cell (#3920, #4170): one press asks Claude
 * Code, which checks it through the real MCP path (`check_mind_yourself` + `report_check`, no
 * in-app chat model), and the workbook's card lists each wrong cell by its row and column: a
 * 2nd-column figure (`B2`), two on one row beside a right cell (`B3` & `D3`, `C3` right), a
 * later-column figure whose value repeats on its row (`E5`), and a horizontal merged cell
 * (`B6:D6`).
 */
import { realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { expect, test } from "@playwright/test";
import type { AgentLaunch, CoreBridge } from "../src/core/api";
import { SHOW_AGENT_CONNECTION } from "../src/shared/agentConnection";
import { translate } from "../src/shared/i18n";
import { xlsxPackage } from "../tests/helpers/office";
import {
  acceptPlainTextKeys,
  addDocuments,
  createDataFolder,
  dismissChatSetup,
  launchApp,
  motionSettled,
  openDocumentAt,
  pointAndClick,
  removeDataFolder,
  setWindowSize,
  urlsOpened,
} from "./app";

test.skip(!SHOW_AGENT_CONNECTION, "Your AI is hidden while SHOW_AGENT_CONNECTION is false.");

const SOURCE = [
  "# Harbour Audit",
  "",
  "Rent is 15000 in Q1, and 14000 in Q2, Q3, and Q4.",
  "",
  "Revenue is 110 in Q1, 150 in Q2, 220 in Q3, and 250 in Q4.",
  "",
  "Power is 50 in Q1.",
  "",
  "Margin is 18% in Q1, 12% in Q2, 14% in Q3, and 15% in Q4.",
  "",
  "The group tax rate is 21%.",
  "",
].join("\n");

const inlineCell = (ref: string, words: string) =>
  `<c r="${ref}" t="inlineStr"><is><t>${words}</t></is></c>`;

function scheduleWorkbook(): Buffer {
  return xlsxPackage({
    sheets: [
      {
        name: "Schedule",
        xml: [
          "<sheetData>",
          `<row r="1">${inlineCell("A1", "Metric")}${inlineCell("B1", "Q1")}${inlineCell("C1", "Q2")}${inlineCell("D1", "Q3")}${inlineCell("E1", "Q4")}</row>`,
          `<row r="2">${inlineCell("A2", "Rent")}<c r="B2"><v>14000</v></c><c r="C2"><v>14000</v></c><c r="D2"><v>14000</v></c><c r="E2"><v>14000</v></c></row>`,
          `<row r="3">${inlineCell("A3", "Revenue")}<c r="B3"><v>100</v></c><c r="C3"><v>150</v></c><c r="D3"><v>200</v></c><c r="E3"><v>250</v></c></row>`,
          `<row r="4">${inlineCell("A4", "Power")}<c r="B4"><v>50</v></c></row>`,
          `<row r="5">${inlineCell("A5", "Margin")}${inlineCell("B5", "18%")}${inlineCell("C5", "12%")}${inlineCell("D5", "14%")}${inlineCell("E5", "18%")}</row>`,
          `<row r="6">${inlineCell("A6", "Tax rate")}${inlineCell("B6", "25%")}</row>`,
          "</sheetData>",
          '<mergeCells count="1"><mergeCell ref="B6:D6"/></mergeCells>',
        ].join(""),
      },
    ],
  });
}

let dataDir: string;
let sources: string;
let home: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await realpath(await createDataFolder());
  home = await realpath(await createDataFolder());
});
test.afterEach(async () => {
  try {
    await removeDataFolder(dataDir);
  } finally {
    try {
      await removeDataFolder(sources);
    } finally {
      await removeDataFolder(home);
    }
  }
});

async function connectAgent(launch: AgentLaunch): Promise<Client> {
  const agent = new Client({ name: "workbook-cell-change-test", version: "1.0.0" });
  await agent.connect(new StdioClientTransport({ ...launch, stderr: "pipe" }));
  return agent;
}

// protects=own-AI workbook check reports each value cell on its own, with zero not-once, and the workbook's card lists each wrong cell by its row and column, the merged one by its anchor's (#3920, #4170); fails_when=a change is dropped with not-once, a cell's result lands on a sibling, or the card misses a wrong cell
test("a workbook checked cell by cell by the User's own AI: B2, same-row B3 & D3, repeated-value E5, and merged B6:D6 are listed by cell", async () => {
  test.setTimeout(180_000);
  const sourcePath = join(sources, "Harbour Audit.md");
  const workbookPath = join(sources, "Schedule.xlsx");
  await writeFile(sourcePath, SOURCE);
  await writeFile(workbookPath, scheduleWorkbook());

  const { app, window } = await launchApp(dataDir, { home });
  await acceptPlainTextKeys(window);
  try {
    await dismissChatSetup(window);
    await setWindowSize(app, window, 1440, 900);
    await addDocuments(window, [sourcePath, workbookPath]);

    const { launch, workbookId } = await window.evaluate(async () => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const folder = await bridge.createLibraryGroup({ name: "Audit", description: "" });
      const docs = await bridge.listDocuments();
      await bridge.moveToFolder({
        mindIds: [],
        documentIds: docs.map((each) => each.id),
        folderId: folder.id,
      });
      await bridge.setAgentsEnabled(true);
      const { launch } = await bridge.connectAgent({
        name: "Claude Code",
        client: "claude-code",
        folderIds: [folder.id],
        propose: true,
      });
      return { launch, workbookId: docs.find((each) => each.name === "Schedule")?.id ?? "" };
    });

    // One press asks Claude Code; the check it is asked for is kept with the workbook.
    await openDocumentAt(window, { documentId: workbookId });
    const button = window.getByTestId("file-check").getByTestId("note-check");
    await pointAndClick(window, button);
    await expect.poll(() => urlsOpened(app)).toHaveLength(1);
    const mindId = await window.evaluate(async (documentId) => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const [state] = await bridge.checkStates([{ kind: "file", documentId }]);
      return state?.targetId ?? "";
    }, workbookId);
    expect(mindId).not.toBe("");

    const agent = await connectAgent(launch);
    try {
      const citeQuote = async (query: string, quote: string): Promise<string> => {
        const found = (await agent.callTool({ name: "search", arguments: { query } }))
          .structuredContent as { passages: { passageId: string; document: string }[] };
        const fromSource = found.passages.filter((each) => each.document === "Harbour Audit");
        const { citations } = (
          await agent.callTool({
            name: "cite",
            arguments: {
              citations: fromSource.map(({ passageId }) => ({ passageId, quote })),
            },
          })
        ).structuredContent as { citations: { cite: string | null }[] };
        const token = citations.find((each) => each.cite !== null)?.cite;
        if (!token) throw new Error(`No Passage holds “${quote}”.`);
        return token;
      };

      const taskResult = await agent.callTool({
        name: "check_mind_yourself",
        arguments: { mindId },
      });
      expect(taskResult.isError ?? false).toBe(false);
      const given = taskResult.structuredContent as {
        task: string;
        sentences: { n: number; text: string; cell?: string; row?: string; column?: string }[];
      };
      const unit = (row: string, column: string) => {
        const match = given.sentences.find((each) => each.row === row && each.column === column);
        if (!match) throw new Error(`Missing unit for ${row} / ${column}`);
        return match;
      };
      // A row's label goes in its figures' rows, not as a cell of its own (#3506); covered cells
      // C6 and D6 of B6:D6 do not emit.
      expect(given.sentences.find((each) => each.cell === "Schedule!A2")).toBeUndefined();
      expect(unit("Rent", "Q1")).toMatchObject({ cell: "Schedule!B2" });
      expect(given.sentences.filter((each) => each.row === "Tax rate")).toMatchObject([
        { n: expect.any(Number), text: "25%", cell: "Schedule!B6", row: "Tax rate", column: "Q1" },
      ]);

      const rentCite = await citeQuote(
        "Rent 15000",
        "Rent is 15000 in Q1, and 14000 in Q2, Q3, and Q4.",
      );
      const revCite = await citeQuote(
        "Revenue 110 220",
        "Revenue is 110 in Q1, 150 in Q2, 220 in Q3, and 250 in Q4.",
      );
      const powerCite = await citeQuote("Power 50", "Power is 50 in Q1.");
      const marginCite = await citeQuote(
        "Margin 18% 15%",
        "Margin is 18% in Q1, 12% in Q2, 14% in Q3, and 15% in Q4.",
      );
      const taxCite = await citeQuote("group tax rate 21%", "The group tax rate is 21%.");

      const b2 = unit("Rent", "Q1");
      const b3 = unit("Revenue", "Q1");
      const d3 = unit("Revenue", "Q3");
      const e5 = unit("Margin", "Q4");
      const b6 = unit("Tax rate", "Q1");
      const contradicted = new Map<
        number,
        { cites: string[]; explanation: string; change: { replace: string; with: string } }
      >([
        [
          b2.n,
          {
            cites: [rentCite],
            explanation: "Q1 rent is 15000.",
            change: { replace: "14000", with: "15000" },
          },
        ],
        [
          b3.n,
          {
            cites: [revCite],
            explanation: "Q1 revenue is 110.",
            change: { replace: "100", with: "110" },
          },
        ],
        [
          d3.n,
          {
            cites: [revCite],
            explanation: "Q3 revenue is 220.",
            change: { replace: "200", with: "220" },
          },
        ],
        [
          e5.n,
          {
            cites: [marginCite],
            explanation: "Q4 margin is 15%.",
            change: { replace: "18%", with: "15%" },
          },
        ],
        [
          b6.n,
          {
            cites: [taxCite],
            explanation: "Group tax rate is 21%.",
            change: { replace: "25%", with: "21%" },
          },
        ],
      ]);
      const citeByRow: Record<string, string> = {
        Rent: rentCite,
        Revenue: revCite,
        Power: powerCite,
        Margin: marginCite,
        "Tax rate": taxCite,
      };
      const results = given.sentences.map((each) => {
        if (!each.row) return { n: each.n, verdict: "nothing to check" };
        const wrong = contradicted.get(each.n);
        if (wrong) {
          return {
            n: each.n,
            verdict: "contradicted",
            cites: wrong.cites,
            otherwise: wrong.cites,
            explanation: wrong.explanation,
            change: wrong.change,
          };
        }
        return {
          n: each.n,
          verdict: "supported",
          cites: [citeByRow[each.row] ?? rentCite],
        };
      });

      const report = (some: typeof results) =>
        agent.callTool({
          name: "report_check",
          arguments: { mindId, task: given.task, results: some },
        });
      // A quote that also gives the cell's own number, for another quarter, is asked about once.
      const first = await report(results);
      const asked = [b2.n, e5.n];
      expect(first.structuredContent).toMatchObject({ marked: 12, unreported: asked });
      const reported = await report(results.filter(({ n }) => asked.includes(n)));
      expect(reported.isError ?? false).toBe(false);
      // Zero changesNotKept (no not-once) and zero unreported/unconfirmed cells. The report ends the
      // check, so it says so and counts the Note as its page does: the nine right cells hold no
      // Citation, so they read as can be cited (#3948).
      expect(reported.structuredContent).toMatchObject({
        marked: 2,
        unconfirmed: [],
        unreported: [],
        next: expect.stringContaining(translate("en", "agents.check.counted")),
        counts: { needLook: 5, canBeCited: 9 },
      });
    } finally {
      await agent.close();
    }

    await expect(button).toHaveAttribute("data-state", "look");
    await pointAndClick(window, button);
    const card = window.getByTestId("file-check-card");
    const wrong = card
      .getByTestId("file-check-item")
      .and(window.locator('[data-state="contradicted"]'));
    await expect(wrong).toHaveCount(5);
    const places = await wrong.locator(".file-check-place").allInnerTexts();
    expect(places.sort()).toEqual(
      ["Rent · Q1", "Revenue · Q1", "Revenue · Q3", "Margin · Q4", "Tax rate · Q1"].sort(),
    );
    await motionSettled(window);
  } finally {
    await app.close();
  }
});
