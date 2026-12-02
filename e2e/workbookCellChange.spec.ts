/**
 * Per-cell marks and single-cell Accept change on an editable verified workbook (#3920): checked
 * through the real MCP own-AI path (`check_mind_yourself` + `report_check`, no in-app chat model)
 * across a 2nd-column wrong figure (`B2`), two wrong figures on one row beside a right cell
 * (`B3` & `D3`, `C3` right), a later-column wrong figure whose value repeats on its row (`E5`),
 * and a horizontal merged cell (`B6:D6`).
 */
import { realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { expect, type Locator, type Page, test } from "@playwright/test";
import type { AgentLaunch, CoreBridge } from "../src/core/api";
import { SHOW_AGENT_CONNECTION } from "../src/shared/agentConnection";
import { translate } from "../src/shared/i18n";
import { xlsxPackage } from "../tests/helpers/office";
import {
  acceptPlainTextKeys,
  addDocuments,
  createDataFolder,
  dismissChatSetup,
  frontMind,
  frontMindName,
  interceptOpenDialog,
  launchApp,
  motionSettled,
  pointAndClick,
  removeDataFolder,
  setWindowSize,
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

async function tableRows(window: Page): Promise<string[][]> {
  return frontMind(window)
    .locator("table tr")
    .evaluateAll((rows) =>
      rows.map((row) =>
        [...row.querySelectorAll("th, td")].map((cell) => (cell.textContent ?? "").trim()),
      ),
    );
}

/** Opens the contradicted card whose explanation matches `reason`, returning the card and its mark id. */
async function openCardByReason(
  window: Page,
  reason: string,
): Promise<{ card: Locator; claimId: string }> {
  const card = window.getByTestId("claim-card").filter({ visible: true });
  const marks = frontMind(window).locator('[data-testid="claim-mark"][data-check="contradicted"]');
  await expect(marks.first()).toBeVisible();
  for (let i = 0; i < (await marks.count()); i++) {
    const mark = marks.nth(i);
    if (!(await mark.isVisible())) continue;
    const claimId = (await mark.getAttribute("data-claim")) ?? "";
    await pointAndClick(window, mark);
    await expect(card).toBeVisible();
    const why = (await card.textContent()) ?? "";
    if (why.includes(reason)) return { card, claimId };
    await window.keyboard.press("Escape");
    await expect(card).toBeHidden();
  }
  throw new Error(`No contradicted card with reason “${reason}”.`);
}

// protects=own-AI workbook check marks each value cell independently on an editable verified workbook so changes land with zero not-once, CheckChangeView renders old -> new cell values, accepting B3 leaves sibling D3 standing and still offering Accept change, and repeated-value E5 and merged anchor B6 accept cleanly without touching neighbour cells (#3920); fails_when=a change is dropped with not-once, accepting one cell invalidates or edits a sibling cell on the same row, or merged/later-column accepts fail
test("verified workbook per-cell own-AI check: B2, same-row B3 & D3, repeated-value E5, and merged B6:D6 accept cleanly", async () => {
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
    await addDocuments(window, [sourcePath]);
    await interceptOpenDialog(app, workbookPath);

    await pointAndClick(window, window.getByTestId("plus-menu"));
    await pointAndClick(window, window.getByTestId("plus-more"));
    await pointAndClick(window, window.getByTestId("plus-verify-document"));
    const dialog = window.getByTestId("workbook-sheet-dialog");
    await expect(dialog).toBeVisible();
    await pointAndClick(window, dialog.getByTestId("workbook-check"));
    await expect(dialog).toBeHidden();
    await expect(frontMindName(window)).toHaveText("Checking: Schedule");
    const mindId = (await frontMind(window).getAttribute("data-mind-id")) ?? "";
    expect(mindId).not.toBe("");

    const launch = await window.evaluate(async (targetMindId) => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const folder = await bridge.createLibraryGroup({ name: "Audit", description: "" });
      const docs = await bridge.listDocuments();
      await bridge.moveToFolder({
        mindIds: [targetMindId],
        documentIds: docs.map((each) => each.id),
        folderId: folder.id,
      });
      await bridge.setAgentsEnabled(true);
      const { pairing, launch } = await bridge.connectAgent({
        name: "Claude Code",
        client: "claude-code",
        folderIds: [folder.id],
        propose: true,
      });
      await bridge.askAgent({
        pairingId: pairing.id,
        mindId: targetMindId,
        ask: { kind: "check" },
      });
      return launch;
    }, mindId);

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

      const reported = await agent.callTool({
        name: "report_check",
        arguments: { mindId, task: given.task, results },
      });
      expect(reported.isError ?? false).toBe(false);
      // Zero changesNotKept (no not-once) and zero unreported/unconfirmed cells. The report ends the
      // check, so it says so and counts the Note as its page does: the nine right cells hold no
      // Citation, so they read as can be cited (#3948).
      expect(reported.structuredContent).toMatchObject({
        marked: 14,
        unconfirmed: [],
        unreported: [],
        next: translate("en", "agents.check.counted"),
        counts: { supported: 0, needLook: 5, notChecked: 0, canBeCited: 9, ownViews: 0 },
      });
    } finally {
      await agent.close();
    }

    await motionSettled(window);

    // 1. B2 (2nd col): CheckChangeView shows 14000 -> 15000; Accept edits ONLY B2.
    const b2Card = await openCardByReason(window, "Q1 rent is 15000.");
    await expect(b2Card.card.getByTestId("claim-change")).toBeVisible();
    await expect(b2Card.card.getByTestId("claim-change-was")).toContainText("14000");
    await expect(b2Card.card.getByTestId("claim-change").locator("ins")).toHaveText("15000");
    await pointAndClick(window, b2Card.card.getByTestId("claim-accept-change"));
    await expect(b2Card.card).toBeHidden();
    expect((await tableRows(window))[1]).toEqual(["Rent", "15000", "14000", "14000", "14000"]);

    // 2. Same row B3 & D3 (with C3 right): record D3's mark id, accept B3, verify D3 stays
    // contradicted (NOT needs-recheck) and still offers Accept change, then accept D3.
    const d3Peek = await openCardByReason(window, "Q3 revenue is 220.");
    const d3ClaimId = d3Peek.claimId;
    await window.keyboard.press("Escape");
    await expect(d3Peek.card).toBeHidden();

    const b3Card = await openCardByReason(window, "Q1 revenue is 110.");
    await expect(b3Card.card.getByTestId("claim-change-was")).toContainText("100");
    await expect(b3Card.card.getByTestId("claim-change").locator("ins")).toHaveText("110");
    await pointAndClick(window, b3Card.card.getByTestId("claim-accept-change"));
    await expect(b3Card.card).toBeHidden();
    expect((await tableRows(window))[2]).toEqual(["Revenue", "110", "150", "200", "250"]);

    const b3Mark = frontMind(window).locator(
      `[data-testid="claim-mark"][data-claim="${b3Card.claimId}"]`,
    );
    const d3Mark = frontMind(window).locator(
      `[data-testid="claim-mark"][data-claim="${d3ClaimId}"]`,
    );
    await expect(b3Mark).toHaveAttribute("data-check", "needs-recheck");
    await expect(d3Mark).toHaveAttribute("data-check", "contradicted");

    // Undo after Accept on B3: reverts B3 back to "100", restores its contradicted mark & Accept
    // card, and leaves sibling D3 intact (#3920).
    await window.keyboard.press("ControlOrMeta+z");
    await expect
      .poll(async () => (await tableRows(window))[2])
      .toEqual(["Revenue", "100", "150", "200", "250"]);
    await expect(b3Mark).toHaveAttribute("data-check", "contradicted");
    await expect(d3Mark).toHaveAttribute("data-check", "contradicted");

    await pointAndClick(window, b3Mark);
    const b3Restored = window.getByTestId("claim-card").filter({ visible: true });
    await expect(b3Restored).toHaveAttribute("data-check", "contradicted");
    await expect(b3Restored.getByTestId("claim-change-was")).toContainText("100");
    await expect(b3Restored.getByTestId("claim-change").locator("ins")).toHaveText("110");
    await expect(b3Restored.getByTestId("claim-accept-change")).toBeVisible();
    await pointAndClick(window, b3Restored.getByTestId("claim-accept-change"));
    await expect(b3Restored).toBeHidden();
    expect((await tableRows(window))[2]).toEqual(["Revenue", "110", "150", "200", "250"]);
    await expect(b3Mark).toHaveAttribute("data-check", "needs-recheck");
    await expect(d3Mark).toHaveAttribute("data-check", "contradicted");

    await pointAndClick(window, d3Mark);
    const d3Card = window.getByTestId("claim-card").filter({ visible: true });
    await expect(d3Card).toHaveAttribute("data-check", "contradicted");
    await expect(d3Card.getByTestId("claim-change-was")).toContainText("200");
    await expect(d3Card.getByTestId("claim-change").locator("ins")).toHaveText("220");
    await expect(d3Card.getByTestId("claim-accept-change")).toBeVisible();
    await pointAndClick(window, d3Card.getByTestId("claim-accept-change"));
    await expect(d3Card).toBeHidden();
    expect((await tableRows(window))[2]).toEqual(["Revenue", "110", "150", "220", "250"]);

    // 3. E5 (later col with repeated "18%" in B5): Accept edits ONLY E5, leaving B5 untouched.
    const e5Card = await openCardByReason(window, "Q4 margin is 15%.");
    await expect(e5Card.card.getByTestId("claim-change-was")).toContainText("18%");
    await expect(e5Card.card.getByTestId("claim-change").locator("ins")).toHaveText("15%");
    await pointAndClick(window, e5Card.card.getByTestId("claim-accept-change"));
    await expect(e5Card.card).toBeHidden();
    expect((await tableRows(window))[4]).toEqual(["Margin", "18%", "12%", "14%", "15%"]);

    // 4. B6:D6 horizontal merged cell: Accept edits ONLY anchor B6, leaving covered C6/D6 empty.
    const b6Card = await openCardByReason(window, "Group tax rate is 21%.");
    await expect(b6Card.card.getByTestId("claim-change-was")).toContainText("25%");
    await expect(b6Card.card.getByTestId("claim-change").locator("ins")).toHaveText("21%");
    await pointAndClick(window, b6Card.card.getByTestId("claim-accept-change"));
    await expect(b6Card.card).toBeHidden();
    expect((await tableRows(window))[5]).toEqual(["Tax rate", "21%", "", "", ""]);
  } finally {
    await app.close();
  }
});
