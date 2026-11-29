/**
 * Regression suite for #3961:
 * 1. Multi-sheet workbook `run_analysis` produces valid `pageFrom <= pageTo` on sheets 1, 2 and 20
 *    and a check citing them ends landed.
 * 2. Checked sentences with inline code (start, middle, end, all-code) land without schema errors
 *    while preserving the `code` mark.
 * 3. `report_check` validates the whole report before writing any mark; an unretainable record is
 *    refused before any mark lands, with actionable words.
 * 4. A report refused twice for the same reason is not sent a third time: the run ends and the
 *    Checks card reports the unchecked sentences.
 */

import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import * as Y from "yjs";
import type { OwnAiRunner } from "../../src/core/adapters";
import { createFakeAnalysisRuntime } from "../../src/core/analysis/fake";
import { parseRange, readRange, sheetRows } from "../../src/core/analysis/ranges";
import { rangeInput } from "../../src/core/analysis/tool";
import { createJudgedOutside } from "../../src/core/answers/checks/judgedOutside";
import {
  type Citation,
  type ClaimCheckAttributes,
  GENERATED_MARK,
  type OwnAiCheckEnd,
} from "../../src/core/api";
import { extractXlsx } from "../../src/core/documents/formats/xlsx";
import { cardStageOf, rowShownAt } from "../../src/renderer/src/editor/checkCardStage";
import { claimSpans, claimsOf } from "../../src/renderer/src/editor/claimChecks";
import { noteHealth } from "../../src/renderer/src/editor/healthCounts";
import { noteStateOf } from "../../src/renderer/src/noteState";
import { INLINE_CODE_MARK } from "../../src/shared/aiText";
import { claimCheckShown } from "../../src/shared/claimChecks";
import { translate } from "../../src/shared/i18n";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { note, readMind, writeMind } from "../helpers/minds";
import { xlsxOf } from "../helpers/office";

type Agent = Awaited<ReturnType<typeof connectLegacyAgent>>;
type RunRequest = Parameters<OwnAiRunner["run"]>[0];
type RunEnd = Awaited<ReturnType<OwnAiRunner["run"]>>;

const structured = <T>(result: unknown): T => {
  const { isError, structuredContent, content } = result as {
    isError?: boolean;
    structuredContent?: unknown;
    content?: { text?: string }[];
  };
  expect(isError ?? false, content?.[0]?.text).toBe(false);
  return structuredContent as T;
};

const refusal = (result: unknown): string => {
  const { isError, content } = result as { isError?: boolean; content?: { text?: string }[] };
  expect(isError).toBe(true);
  return content?.[0]?.text ?? "";
};

function makeTwentySheetWorkbook() {
  const sheets = Array.from({ length: 20 }, (_, i) => {
    const n = String(i + 1).padStart(2, "0");
    const rows: (string | number)[][] = [["Item", "Region", "Amount"]];
    for (let r = 1; r <= 120; r++) {
      rows.push([`ITEM-${n}-${String(r).padStart(3, "0")}`, `Sheet_${n}`, (i + 1) * 10]);
    }
    return { name: `Sheet_${n}`, rows };
  });
  return xlsxOf(sheets);
}

function makeRunner(act: (agent: Agent, request: RunRequest) => Promise<RunEnd>): OwnAiRunner {
  return {
    installed: async () => true,
    purge: async () => true,
    choosesModes: (client: string) => client === "claude-code",
    status: async () => ({ kind: "ready" }),
    async run(request) {
      request.started?.();
      return act(await connectLegacyAgent(request.server), request);
    },
  };
}

describe("Check integrity after marks (#3961)", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  // protects=#3961 box 1: rangeInput sets valid pageFrom <= pageTo on sheets 1, 2 and 20 of a 20-sheet workbook, and a check citing run_analysis on all three ends landed; fails_when=pageFrom > pageTo or retention fails on sheet 2+
  it("gives valid page ranges on sheets 1, 2 and 20 of a 20-sheet workbook and lands checks citing them", async () => {
    const xlsxBytes = makeTwentySheetWorkbook();
    const extracted = await extractXlsx(xlsxBytes);
    const units = extracted.units;
    const firstUnit = units[0];
    expect(firstUnit).toBeDefined();
    if (!firstUnit) throw new Error("No units extracted.");

    const source = {
      passageId: "p-first",
      documentId: "doc-20",
      documentName: "twenty_sheets",
      documentKind: "xlsx" as const,
      contentHash: "hash-20",
      pageFrom: firstUnit.page,
      pageTo: firstUnit.page,
      text: firstUnit.text,
      documentDeleted: false,
      notCited: false,
      citedBy: null,
      yourNoteAt: null,
    };

    const parsed = parseRange(undefined);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) throw new Error("parseRange failed.");

    for (const sheetName of ["Sheet_01", "Sheet_02", "Sheet_20"]) {
      const read = readRange(sheetRows(units, sheetName), parsed.bounds);
      expect(read).not.toBeNull();
      if (!read) throw new Error(`No rows on ${sheetName}`);
      const { record } = rangeInput("data", source, units, sheetName, read);
      expect(record.citation.pageFrom).not.toBeNull();
      expect(record.citation.pageTo).not.toBeNull();
      expect(record.citation.pageFrom as number).toBeGreaterThanOrEqual(1);
      expect(record.citation.pageFrom as number).toBeLessThanOrEqual(
        record.citation.pageTo as number,
      );
      if (sheetName !== "Sheet_01") {
        expect(record.citation.pageFrom as number).toBeGreaterThan(1);
      }
    }

    const analysisRuntime = createFakeAnalysisRuntime({
      answer: (job) => {
        const table = job.inputs.find((i) => i.kind === "table");
        const total =
          table && table.kind === "table"
            ? table.rows.reduce((sum, row) => sum + Number(row[2] ?? 0), 0)
            : 0;
        return {
          output: {
            results: [{ kind: "figure", name: "total", label: "Total", value: total, unit: null }],
            charts: [],
            printed: `total=${total}\n`,
            steps: [],
          },
        };
      },
    });

    const S1 = "Sheet_01 totals 1,200.";
    const S2 = "Sheet_02 totals 2,400.";
    const S20 = "Sheet_20 totals 24,000.";

    const runner = makeRunner(async (agent, request) => {
      const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
      const given = structured<{ task: string; sentences: { n: number; text: string }[] }>(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
      );
      const { passages } = structured<{ passages: { passageId: string; documentId: string }[] }>(
        await agent.callTool({ name: "search", arguments: { query: "ITEM-01-001" } }),
      );
      const docId = passages[0]?.documentId ?? "";
      expect(docId).not.toBe("");

      const runOn = async (sheet: string) => {
        const res = structured<{ id: string | null; report: string }>(
          await agent.callTool({
            name: "run_analysis",
            arguments: {
              title: `Sum ${sheet}`,
              inputs: [{ name: "data", documentId: docId, sheet }],
              code: 'result("total", float(inputs["data"]["Amount"].sum()))',
            },
          }),
        );
        expect(res.id, res.report).not.toBeNull();
        return res.id as string;
      };

      const r1 = await runOn("Sheet_01");
      const r2 = await runOn("Sheet_02");
      const r20 = await runOn("Sheet_20");
      const nOf = (text: string) => given.sentences.find((s) => s.text === text)?.n;

      structured(
        await agent.callTool({
          name: "report_check",
          arguments: {
            mindId,
            task: given.task,
            results: [
              { n: nOf(S1), verdict: "supported", run: r1, explanation: "Sheet_01 sums to 1,200." },
              { n: nOf(S2), verdict: "supported", run: r2, explanation: "Sheet_02 sums to 2,400." },
              {
                n: nOf(S20),
                verdict: "supported",
                run: r20,
                explanation: "Sheet_20 sums to 24,000.",
              },
            ],
          },
        }),
      );
      return { kind: "finished", reply: "Checked." };
    });

    const { core } = await startAgentsCore(
      checkingModel({}, []),
      { ownAi: runner, analysisRuntime },
      { modelSetUp: false },
    );
    const sources = await createSourceFolder();
    const wbPath = join(sources, "twenty_sheets.xlsx");
    await writeFile(wbPath, xlsxBytes);
    const [wbDoc] = await addAndProcess(core, [wbPath]);
    if (!wbDoc) throw new Error("Workbook wasn't added.");

    const folder = await core.createLibraryGroup({ name: "Sheets", description: "" });
    await core.assignDocumentGroup(wbDoc.id, folder.id);
    await core.setAgentsEnabled(true);
    const claude = await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [folder.id],
      propose: false,
    });
    const mind = await core.createMind({ title: "Sheet summary", folderId: folder.id });
    const client = await connectToMind(core, mind.id);
    writeMind(client, [note(S1), note(S2), note(S20)]);
    await client.settled();

    const ends: OwnAiCheckEnd[] = [];
    core.on("agents.ownCheck", (end) => ends.push(end));

    const started = await core.checkWithOwnAi(mind.id);
    expect(started.kind).toBe("started");
    await expect.poll(() => ends.length).toBeGreaterThan(0);
    expect(ends[0]).toEqual({
      mindId: mind.id,
      pairingId: claude.pairing.id,
      outcome: "landed",
      problem: null,
    });

    await client.settled();
    const doc = readMind(client);
    const versions = new Map((await core.listDocuments()).map((d) => [d.id, d.contentHash]));
    const states = claimSpans(doc).map((span) => [
      span.sentence.text,
      claimCheckShown(span.check, {
        footing: "not-yet-known",
        text: span.sentence.text,
        versions,
        folderId: folder.id,
        scope: null,
      }).state,
    ]);
    expect(states).toEqual([
      [S1, "supported"],
      [S2, "supported"],
      [S20, "supported"],
    ]);
  });

  // protects=#3961 box 2: checking a Note with AI-generated inline code at start, middle, end and all-code lands cleanly and preserves the code mark; fails_when=doc.check throws or code loses its mark
  it("checks sentences containing inline code at start, middle, end, and all-code without schema errors", async () => {
    const SOURCE =
      "KPI-03 is $10,044,861 in column Q3_REV for period FY2026_Q3. KPI-03 = $10,044,861 is the Q3 revenue figure.";
    const runner = makeRunner(async (agent, request) => {
      const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
      const given = structured<{ task: string; sentences: { n: number; text: string }[] }>(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
      );
      const { passages } = structured<{ passages: { passageId: string }[] }>(
        await agent.callTool({ name: "search", arguments: { query: "KPI-03 Q3_REV FY2026_Q3" } }),
      );
      const { citations } = structured<{ citations: { cite: string | null }[] }>(
        await agent.callTool({
          name: "cite",
          arguments: {
            citations: [{ passageId: passages[0]?.passageId ?? "", quote: SOURCE }],
          },
        }),
      );
      const token = citations[0]?.cite ?? "";
      structured(
        await agent.callTool({
          name: "report_check",
          arguments: {
            mindId,
            task: given.task,
            results: given.sentences.map((s) => ({
              n: s.n,
              verdict: "supported",
              cites: [token],
              explanation: "Confirmed in source.",
            })),
          },
        }),
      );
      return { kind: "finished", reply: "Checked." };
    });

    const { core } = await startAgentsCore(
      checkingModel({}, []),
      { ownAi: runner },
      { modelSetUp: false },
    );
    const sources = await createSourceFolder();
    const [srcDoc] = await addAndProcess(core, [await writeSourceFile(sources, "kpi.md", SOURCE)]);
    if (!srcDoc) throw new Error("Source wasn't added.");
    const folder = await core.createLibraryGroup({ name: "Metrics", description: "" });
    await core.assignDocumentGroup(srcDoc.id, folder.id);
    await core.setAgentsEnabled(true);
    await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [folder.id],
      propose: false,
    });

    const mind = await core.createMind({ title: "Code note", folderId: folder.id });
    const client = await connectToMind(core, mind.id);
    writeMind(client, [
      {
        type: "paragraph",
        attrs: { id: "code-start" },
        content: [
          {
            type: "text",
            text: "KPI-03",
            marks: [{ type: GENERATED_MARK }, { type: INLINE_CODE_MARK }],
          },
          { type: "text", text: " is $10,044,861.", marks: [{ type: GENERATED_MARK }] },
        ],
      },
      {
        type: "paragraph",
        attrs: { id: "code-middle" },
        content: [
          { type: "text", text: "Column ", marks: [{ type: GENERATED_MARK }] },
          {
            type: "text",
            text: "Q3_REV",
            marks: [{ type: GENERATED_MARK }, { type: INLINE_CODE_MARK }],
          },
          { type: "text", text: " holds $10,044,861.", marks: [{ type: GENERATED_MARK }] },
        ],
      },
      {
        type: "paragraph",
        attrs: { id: "code-end" },
        content: [
          { type: "text", text: "Q3 revenue covers period ", marks: [{ type: GENERATED_MARK }] },
          {
            type: "text",
            text: "FY2026_Q3",
            marks: [{ type: GENERATED_MARK }, { type: INLINE_CODE_MARK }],
          },
        ],
      },
      {
        type: "paragraph",
        attrs: { id: "code-all" },
        content: [
          {
            type: "text",
            text: "KPI-03 = $10,044,861",
            marks: [{ type: GENERATED_MARK }, { type: INLINE_CODE_MARK }],
          },
        ],
      },
    ]);
    await client.settled();

    const ends: OwnAiCheckEnd[] = [];
    core.on("agents.ownCheck", (end) => ends.push(end));
    await core.checkWithOwnAi(mind.id);
    await expect.poll(() => ends.length).toBeGreaterThan(0);
    expect(ends[0]?.outcome).toBe("landed");

    await client.settled();
    const doc = readMind(client);
    expect(() => doc.check()).not.toThrow();
    expect(claimSpans(doc)).toHaveLength(4);

    const codeRuns: string[] = [];
    doc.descendants((node) => {
      if (node.isText && node.marks.some((m) => m.type.name === INLINE_CODE_MARK)) {
        codeRuns.push(node.text ?? "");
        expect(node.marks.some((m) => m.type.name === "claimCheck")).toBe(true);
      }
      return true;
    });
    expect(codeRuns).toEqual(["KPI-03", "Q3_REV", "FY2026_Q3", "KPI-03 = $10,044,861"]);
  });

  // protects=#3961 box 3: land() validates the whole report before writing any mark so an unretainable evidence range refuses cleanly with zero marks written; fails_when=sentence 1 gets marked before sentence 2 fails retention
  it("refuses a report with an unretainable evidence range before writing any mark", () => {
    const ydoc = new Y.Doc();
    const fragment = ydoc.getXmlFragment("content");
    const settings = ydoc.getMap("settings");
    const addPara = (id: string, text: string) => {
      const p = new Y.XmlElement("paragraph");
      p.setAttribute("id", id);
      const t = new Y.XmlText();
      t.insert(0, text);
      p.insert(0, [t]);
      fragment.insert(fragment.length, [p]);
    };
    addPara("b1", "First sentence states a fact.");
    addPara("b2", "Second sentence states another fact.");

    let retainCalls = 0;
    const judged = createJudgedOutside({
      content: {
        read: (_id, fn) => fn(fragment),
        edit: (_id, fn) => fn(fragment),
        readSettings: (_id, fn) => fn(settings),
        editSettings: (_id, fn) => fn(settings),
      },
      scopeOf: () => ({
        searchable: 1,
        reading: 0,
        folderId: null,
        empty: null,
        check: {
          scope: { documentIds: ["doc-1"], excluded: new Map() },
          marked: { folderId: null, widened: false },
          wanted: null,
        },
      }),
      documentVersions: () => new Map([["doc-1", "hash-1"]]),
      searched: () => ["doc-1"],
      citedOutside: () => false,
      requireMind: () => undefined,
      withResult: (check: ClaimCheckAttributes, result, at) => ({
        ...check,
        state: result.verdict,
        evidence: result.verdict === "supported" ? result.evidence : null,
        checkedAt: at,
      }),
      retainEvidence: () => {
        retainCalls++;
      },
      now: () => new Date("2026-11-29T00:00:00.000Z"),
    });

    const taskRes = judged.task("mind-1", new Set(["doc-1"]));
    expect(taskRes.ok).toBe(true);
    if (!taskRes.ok) throw new Error("task failed");

    const goodCite: Citation = {
      passageId: "p1",
      documentId: "doc-1",
      documentName: "Doc",
      contentHash: "hash-1",
      pageFrom: 1,
      pageTo: 1,
      location: { kind: "page", from: 1, to: 1 },
      quote: "First fact",
      check: "found",
      checkReason: null,
    };
    const badCite: Citation = {
      ...goodCite,
      pageFrom: 5,
      pageTo: 1,
    };

    const refused = judged.land("mind-1", new Set(["doc-1"]), "Claude Code", taskRes.value.task, [
      { n: 1, verdict: "supported", evidence: [goodCite], explanation: "Supported." },
      { n: 2, verdict: "supported", evidence: [badCite], explanation: "Supported." },
    ]);

    expect(refused.ok).toBe(false);
    if (refused.ok) throw new Error("Expected refusal.");
    expect(refused.reason).toBe("invalid");
    expect(refused.detail).toContain("sentence 2");
    expect(retainCalls).toBe(0);
    // Zero marks written to Yjs — not even for valid sentence 1.
    expect(fragment.toString()).not.toContain("claimCheck");

    // Once fixed, both sentences land cleanly.
    const fixed = judged.land("mind-1", new Set(["doc-1"]), "Claude Code", taskRes.value.task, [
      { n: 1, verdict: "supported", evidence: [goodCite], explanation: "Supported." },
      { n: 2, verdict: "supported", evidence: [goodCite], explanation: "Supported." },
    ]);
    expect(fixed.ok).toBe(true);
    expect(retainCalls).toBe(1);
  });

  // protects=#3961 box 4: a report refused twice for the same reason ends the run immediately without a third send, leaving unchecked sentences visible in the Checks card; fails_when=a third send runs, the run hangs, or the card hides unchecked sentences
  it("stops after a report is refused twice for the same reason without a third send", async () => {
    const SOURCE = "Alpha revenue was $100. Beta revenue was $200.";
    const S1 = "Alpha revenue was $100.";
    const S2 = "Beta revenue was $200.";
    let reportAttempts = 0;
    const errors: string[] = [];

    const runner = makeRunner(async (agent, request) => {
      const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
      await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } });
      for (let i = 0; i < 5 && !request.signal.aborted; i++) {
        reportAttempts++;
        const res = await agent.callTool({
          name: "report_check",
          arguments: {
            mindId,
            task: "stale-task-hash",
            results: [{ n: 1, verdict: "supported", cites: [] }],
          },
        });
        errors.push(refusal(res));
      }
      return { kind: "finished", reply: "" };
    });

    const { core } = await startAgentsCore(
      checkingModel({}, []),
      { ownAi: runner },
      { modelSetUp: false },
    );
    const sources = await createSourceFolder();
    const [doc] = await addAndProcess(core, [await writeSourceFile(sources, "src.md", SOURCE)]);
    if (!doc) throw new Error("Source missing.");
    const folder = await core.createLibraryGroup({ name: "Reports", description: "" });
    await core.assignDocumentGroup(doc.id, folder.id);
    await core.setAgentsEnabled(true);
    const claude = await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [folder.id],
      propose: false,
    });
    const mind = await core.createMind({ title: "Two claims", folderId: folder.id });
    const client = await connectToMind(core, mind.id);
    writeMind(client, [note(S1), note(S2)]);
    await client.settled();

    const ends: OwnAiCheckEnd[] = [];
    core.on("agents.ownCheck", (end) => ends.push(end));
    await core.checkWithOwnAi(mind.id);
    await expect.poll(() => ends.length).toBeGreaterThan(0);

    // Refused twice -> run aborted immediately, never sent a 3rd time.
    expect(reportAttempts).toBe(2);
    expect(errors[1]).toContain(translate("en", "agents.problem.repeated"));
    expect(ends[0]).toEqual({
      mindId: mind.id,
      pairingId: claude.pairing.id,
      outcome: "failed",
      problem: "refused",
    });

    // Zero marks landed and Checks card shows both unchecked sentences.
    await client.settled();
    const pmDoc = readMind(client);
    expect(claimSpans(pmDoc)).toHaveLength(0);
    const claimState = claimsOf(pmDoc, {
      footing: "not-yet-known",
      versions: new Map([[doc.id, doc.contentHash]]),
      folderId: folder.id,
      scope: null,
    });
    const health = noteHealth(pmDoc, {
      claims: claimState.claims,
      citationCheck: () => "found",
      skipped: new Set(),
      unexamined: new Set(),
      unchecked: new Set(),
      uncheckedBlocks: new Set(),
      omitted: [],
      kept: claimState.kept,
      tableShown: () => null,
      tableKept: () => false,
    });
    const state = noteStateOf(health, 0);
    const stage = cardStageOf({
      progress: null,
      state,
      wholeCheck: false,
      health,
      problem: true,
    });
    expect(stage).toEqual({ kind: "not-checked", sentences: 2, inRow: false });
    expect(translate("en", "agents.ownCheck.problem.refused", { agent: "Claude Code" })).toContain(
      "weren’t checked",
    );
  });

  // protects=#3961 box 4 (partial marks): when batch 1 lands marks and batch 2 is refused twice for the same reason, batch 1's marks stay, no third send occurs, run ends failed(refused), and the card shows the remaining unchecked sentence row; fails_when=a third send occurs or unchecked sentence disappears from card
  it("preserves earlier marks and shows remaining unchecked sentences when a later report is refused twice", async () => {
    const SOURCE = "Alpha revenue was $100. Beta revenue was $200.";
    const S1 = "Alpha revenue was $100.";
    const S2 = "Beta revenue was $200.";
    let secondBatchAttempts = 0;

    const runner = makeRunner(async (agent, request) => {
      const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
      const given = structured<{ task: string; sentences: { n: number; text: string }[] }>(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
      );
      const { passages } = structured<{ passages: { passageId: string }[] }>(
        await agent.callTool({ name: "search", arguments: { query: "Alpha revenue" } }),
      );
      const { citations } = structured<{ citations: { cite: string | null }[] }>(
        await agent.callTool({
          name: "cite",
          arguments: {
            citations: [
              { passageId: passages[0]?.passageId ?? "", quote: "Alpha revenue was $100." },
            ],
          },
        }),
      );
      // Batch 1 lands sentence 1 cleanly.
      structured(
        await agent.callTool({
          name: "report_check",
          arguments: {
            mindId,
            task: given.task,
            results: [
              {
                n: given.sentences.find((s) => s.text === S1)?.n,
                verdict: "supported",
                cites: [citations[0]?.cite ?? ""],
              },
            ],
          },
        }),
      );
      // Batch 2 fails with the same stale task repeatedly.
      for (let i = 0; i < 5 && !request.signal.aborted; i++) {
        secondBatchAttempts++;
        refusal(
          await agent.callTool({
            name: "report_check",
            arguments: {
              mindId,
              task: "stale-task-2",
              results: [{ n: 1, verdict: "supported", cites: [] }],
            },
          }),
        );
      }
      return { kind: "finished", reply: "" };
    });

    const { core } = await startAgentsCore(
      checkingModel({}, []),
      { ownAi: runner },
      { modelSetUp: false },
    );
    const sources = await createSourceFolder();
    const [doc] = await addAndProcess(core, [await writeSourceFile(sources, "src.md", SOURCE)]);
    if (!doc) throw new Error("Source missing.");
    const folder = await core.createLibraryGroup({ name: "Partial", description: "" });
    await core.assignDocumentGroup(doc.id, folder.id);
    await core.setAgentsEnabled(true);
    const claude = await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [folder.id],
      propose: false,
    });
    const mind = await core.createMind({ title: "Partial note", folderId: folder.id });
    const client = await connectToMind(core, mind.id);
    writeMind(client, [note(S1), note(S2)]);
    await client.settled();

    const ends: OwnAiCheckEnd[] = [];
    core.on("agents.ownCheck", (end) => ends.push(end));
    await core.checkWithOwnAi(mind.id);
    await expect.poll(() => ends.length).toBeGreaterThan(0);

    expect(secondBatchAttempts).toBe(2);
    expect(ends[0]).toEqual({
      mindId: mind.id,
      pairingId: claude.pairing.id,
      outcome: "failed",
      problem: "refused",
    });

    await client.settled();
    const pmDoc = readMind(client);
    expect(claimSpans(pmDoc)).toHaveLength(1);
    const claimState = claimsOf(pmDoc, {
      footing: "not-yet-known",
      versions: new Map([[doc.id, doc.contentHash]]),
      folderId: folder.id,
      scope: null,
    });
    const health = noteHealth(pmDoc, {
      claims: claimState.claims,
      citationCheck: () => "found",
      skipped: new Set(),
      unexamined: new Set(),
      unchecked: new Set(),
      uncheckedBlocks: new Set(),
      omitted: [],
      kept: claimState.kept,
      tableShown: () => null,
      tableKept: () => false,
    });
    const state = noteStateOf(health, 0);
    const stage = cardStageOf({
      progress: null,
      state,
      wholeCheck: false,
      health,
      problem: true,
    });
    expect(stage).toEqual({ kind: "not-checked", sentences: 1, inRow: true });
    expect(rowShownAt(stage, "toCheck")).toBe(true);
  });

  // protects=#3961 box 4: two refusals for different reasons do not stop a run early, so a third fixed report lands; fails_when=distinct refusal reasons are merged into the same counter
  it("allows a third attempt to land when the first two refusals had different reasons", async () => {
    const SOURCE = "Alpha revenue was $100.";
    const S1 = "Alpha revenue was $100.";
    let reportAttempts = 0;

    const runner = makeRunner(async (agent, request) => {
      const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
      const given = structured<{ task: string; sentences: { n: number; text: string }[] }>(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
      );
      // Refusal 1: stale task.
      reportAttempts++;
      refusal(
        await agent.callTool({
          name: "report_check",
          arguments: {
            mindId,
            task: "stale-task-a",
            results: [{ n: 1, verdict: "supported", cites: [] }],
          },
        }),
      );
      // Refusal 2: different reason (missing explanation for not_found).
      reportAttempts++;
      refusal(
        await agent.callTool({
          name: "report_check",
          arguments: {
            mindId,
            task: given.task,
            results: [{ n: 1, verdict: "not_found" }],
          },
        }),
      );
      expect(request.signal.aborted).toBe(false);
      // Attempt 3: valid report lands cleanly.
      const { passages } = structured<{ passages: { passageId: string }[] }>(
        await agent.callTool({ name: "search", arguments: { query: "Alpha revenue" } }),
      );
      const { citations } = structured<{ citations: { cite: string | null }[] }>(
        await agent.callTool({
          name: "cite",
          arguments: {
            citations: [{ passageId: passages[0]?.passageId ?? "", quote: SOURCE }],
          },
        }),
      );
      reportAttempts++;
      structured(
        await agent.callTool({
          name: "report_check",
          arguments: {
            mindId,
            task: given.task,
            results: [
              {
                n: given.sentences.find((s) => s.text === S1)?.n,
                verdict: "supported",
                cites: [citations[0]?.cite ?? ""],
              },
            ],
          },
        }),
      );
      return { kind: "finished", reply: "" };
    });

    const { core } = await startAgentsCore(
      checkingModel({}, []),
      { ownAi: runner },
      { modelSetUp: false },
    );
    const sources = await createSourceFolder();
    const [doc] = await addAndProcess(core, [await writeSourceFile(sources, "src.md", SOURCE)]);
    if (!doc) throw new Error("Source missing.");
    const folder = await core.createLibraryGroup({ name: "Different reasons", description: "" });
    await core.assignDocumentGroup(doc.id, folder.id);
    await core.setAgentsEnabled(true);
    const claude = await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [folder.id],
      propose: false,
    });
    const mind = await core.createMind({ title: "Recovered", folderId: folder.id });
    const client = await connectToMind(core, mind.id);
    writeMind(client, [note(S1)]);
    await client.settled();

    const ends: OwnAiCheckEnd[] = [];
    core.on("agents.ownCheck", (end) => ends.push(end));
    await core.checkWithOwnAi(mind.id);
    await expect.poll(() => ends.length).toBeGreaterThan(0);

    expect(reportAttempts).toBe(3);
    expect(ends[0]).toEqual({
      mindId: mind.id,
      pairingId: claude.pairing.id,
      outcome: "landed",
      problem: null,
    });
    await client.settled();
    expect(claimSpans(readMind(client))).toHaveLength(1);
  });
});
