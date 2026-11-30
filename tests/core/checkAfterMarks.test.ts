/**
 * Regression suite for #3961:
 * 1. Multi-sheet workbook `run_analysis` produces exact sheet-owned `pageFrom <= pageTo` ranges
 *    across large, empty and hidden sheets, and `recheckCitation` keeps multi-Unit row ranges found.
 * 2. Checked sentences with inline code (start, middle, end, all-code) land without schema errors
 *    while preserving the `code` mark.
 * 3. Per-result validation: each result is validated before ITS mark is written; one bad cite
 *    never blocks the other 99, is named back to the AI, and ends `not-checked` (`evidence-unkept`)
 *    if never repaired.
 * 4. Notes already damaged by reversed Unit ranges open, check, retain normalized evidence and
 *    heal on the next check (including pre-existing SQLite `retained_versions` rows, no migration).
 * 5. "Refused twice" is scoped to one check run, same sentence, same reason back-to-back; success,
 *    different reason, different sentence, "still being read", abandoned checks and parallel runs
 *    all behave cleanly.
 */

import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { DATABASE_FILE } from "../../src/core";
import type { OwnAiRunner } from "../../src/core/adapters";
import { createFakeAnalysisRuntime } from "../../src/core/analysis/fake";
import { parseRange, readRange, sheetRows } from "../../src/core/analysis/ranges";
import { rangeInput } from "../../src/core/analysis/tool";
import { createJudgedOutside } from "../../src/core/answers/checks/judgedOutside";
import { markedSentences, markSentence } from "../../src/core/answers/checks/sentences";
import type { CitedUnits } from "../../src/core/answers/citedVersions";
import {
  ALL_SHARED_ID,
  type Citation,
  type ClaimCheckAttributes,
  GENERATED_MARK,
  type OwnAiCheckEnd,
} from "../../src/core/api";
import { extractXlsx } from "../../src/core/documents/formats/xlsx";
import { createVersionRetention, retainedVersionProblem } from "../../src/core/documents/retention";
import { openDatabase } from "../../src/core/storage";
import { cardStageOf, rowShownAt } from "../../src/renderer/src/editor/checkCardStage";
import { claimSpans, claimsOf } from "../../src/renderer/src/editor/claimChecks";
import { noteHealth } from "../../src/renderer/src/editor/healthCounts";
import { noteStateOf } from "../../src/renderer/src/noteState";
import { INLINE_CODE_MARK } from "../../src/shared/aiText";
import { claimCheckShown, readClaimCheck } from "../../src/shared/claimChecks";
import { translate } from "../../src/shared/i18n";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { createTempDataFolder, startCore } from "../helpers/core";
import {
  addAndProcess,
  createSourceFolder,
  waitForProcessing,
  writeSourceFile,
} from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { note, readMind, writeMind } from "../helpers/minds";
import { xlsxOf } from "../helpers/office";
import { buildPdf } from "../helpers/pdf";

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

function makeProbeWorkbook() {
  const rowsOf = (prefix: string, count: number): (string | number)[][] => {
    const rows: (string | number)[][] = [["Item", "Amount"]];
    for (let r = 1; r <= count; r++) {
      rows.push([`${prefix}-${r}`, r]);
    }
    return rows;
  };
  return xlsxOf([
    { name: "A", rows: rowsOf("A", 2000) },
    { name: "B", rows: [] },
    { name: "C", rows: rowsOf("C", 200), state: "hidden" },
    { name: "D", rows: rowsOf("D", 300) },
    { name: "E", rows: rowsOf("E", 2000) },
  ]);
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

function makeDirectJudged(sentenceCount: number) {
  const ydoc = new Y.Doc();
  const fragment = ydoc.getXmlFragment("content");
  const settings = ydoc.getMap("settings");
  for (let i = 1; i <= sentenceCount; i++) {
    const p = new Y.XmlElement("paragraph");
    p.setAttribute("id", `b${i}`);
    const t = new Y.XmlText();
    t.insert(0, `Sentence ${i} states fact ${i}.`);
    p.insert(0, [t]);
    fragment.insert(fragment.length, [p]);
  }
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
      reason: result.verdict === "not-checked" ? result.reason : null,
      detail: result.verdict === "not-checked" ? result.detail : null,
      evidence: result.verdict === "supported" ? result.evidence : null,
      checkedAt: at,
    }),
    retainEvidence: () => {
      retainCalls++;
    },
    now: () => new Date("2026-11-29T00:00:00.000Z"),
  });
  const goodCite: Citation = {
    passageId: "p1",
    documentId: "doc-1",
    documentName: "Doc",
    contentHash: "hash-1",
    pageFrom: 1,
    pageTo: 1,
    location: { kind: "page", from: 1, to: 1 },
    quote: "Fact quote",
    check: "found",
    checkReason: null,
  };
  return { fragment, judged, goodCite, retainCalls: () => retainCalls };
}

describe("Check integrity after marks (#3961)", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  // protects=#3961 box 1: rangeInput sets valid sheet-owned pageFrom <= pageTo on sheets 1, 2 and 20 of a 20-sheet workbook, and a check citing run_analysis on all three ends landed; fails_when=pageFrom > pageTo, pages cross into another sheet, or retention fails on sheet 2+
  it("gives valid sheet-owned page ranges on sheets 1, 2 and 20 of a 20-sheet workbook and lands checks citing them", async () => {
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
      const from = record.citation.pageFrom as number;
      const to = record.citation.pageTo as number;
      expect(from).toBeGreaterThanOrEqual(1);
      expect(from).toBeLessThanOrEqual(to);
      if (sheetName !== "Sheet_01") expect(from).toBeGreaterThan(1);
      const covered = units.filter((u) => u.page !== null && u.page >= from && u.page <= to);
      expect(covered.length).toBeGreaterThan(0);
      for (const unit of covered) {
        expect(unit.label?.sheet).toBe(sheetName);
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

  // protects=#3961 item 6: sheets A (2,000 rows), B (empty), C (hidden), D (300 rows), E (2,000 rows) yield exact sheet-owned Unit ranges A 1..21, D 22..25, E 26..46, and recheckCitation keeps those multi-Unit rows Citations found while still rejecting 3-page PDF Citations; fails_when=ranges cross sheets or multi-Unit rows recheck returns not-found
  it("assigns exact sheet-owned Unit ranges across empty and hidden sheets and rechecks multi-Unit row ranges as found", async () => {
    const wbBytes = makeProbeWorkbook();
    const extracted = await extractXlsx(wbBytes);
    const units = extracted.units;
    const firstUnit = units[0];
    expect(firstUnit).toBeDefined();
    if (!firstUnit) throw new Error("No units extracted.");

    const parsed = parseRange(undefined);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) throw new Error("parseRange failed.");

    const core = startCore(await createTempDataFolder());
    const sources = await createSourceFolder();
    const wbPath = join(sources, "probe.xlsx");
    await writeFile(wbPath, wbBytes);
    const pdfPath = join(sources, "three.pdf");
    await writeFile(
      pdfPath,
      buildPdf([
        { lines: ["Page one alpha beta."] },
        { lines: ["Page two gamma delta."] },
        { lines: ["Page three epsilon zeta."] },
      ]),
    );
    const [wbDoc, pdfDoc] = await addAndProcess(core, [wbPath, pdfPath]);
    if (!wbDoc || !pdfDoc) throw new Error("Fixture docs missing.");

    const source = {
      passageId: "p-first",
      documentId: wbDoc.id,
      documentName: wbDoc.name,
      documentKind: "xlsx" as const,
      contentHash: wbDoc.contentHash ?? "hash",
      pageFrom: firstUnit.page,
      pageTo: firstUnit.page,
      text: firstUnit.text,
      documentDeleted: false,
      notCited: false,
      citedBy: null,
      yourNoteAt: null,
    };

    const expected: Array<[string, number, number]> = [
      ["A", 1, 21],
      ["D", 22, 25],
      ["E", 26, 46],
    ];
    for (const [sheetName, wantFrom, wantTo] of expected) {
      const read = readRange(sheetRows(units, sheetName), parsed.bounds);
      expect(read).not.toBeNull();
      if (!read) throw new Error(`No rows for ${sheetName}`);
      const { record } = rangeInput("data", source, units, sheetName, read);
      expect([record.citation.pageFrom, record.citation.pageTo]).toEqual([wantFrom, wantTo]);
      const covered = units.filter(
        (u) => u.page !== null && u.page >= wantFrom && u.page <= wantTo,
      );
      expect(covered).toHaveLength(wantTo - wantFrom + 1);
      for (const unit of covered) {
        expect(unit.kind).toBe("rows");
        expect(unit.label?.sheet).toBe(sheetName);
      }

      const rechecked = await core.recheckCitation({
        mindId: null,
        documentId: wbDoc.id,
        contentHash: wbDoc.contentHash,
        quote: record.citation.quote,
        pageFrom: record.citation.pageFrom,
        pageTo: record.citation.pageTo,
        location: record.citation.location,
      });
      if ("keptInside" in rechecked) throw new Error("Expected CitationRecheck.");
      expect(rechecked.check).toBe("found");
      expect(rechecked.location).toEqual(record.citation.location);
    }

    // Normal PDF Citations spanning >2 pages still fail recheck.
    const pdfRecheck = await core.recheckCitation({
      mindId: null,
      documentId: pdfDoc.id,
      contentHash: pdfDoc.contentHash,
      quote: "Page one alpha beta.",
      pageFrom: 1,
      pageTo: 3,
      location: { kind: "page", from: 1, to: 3 },
    });
    if ("keptInside" in pdfRecheck) throw new Error("Expected CitationRecheck.");
    expect(pdfRecheck.check).toBe("not-found");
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

  // protects=#3961 Probe 1: 100 sentences with 99 valid and #57 reversed (pageFrom 5, pageTo 1) lands the 99 in the same call, gives #57 no mark, names it back, and marks ONLY #57 not-checked (evidence-unkept) when repeated or left unrepaired; fails_when=1 bad result blocks the other 99 or leaves broken evidence written
  it("Probe 1: lands 99 valid sentences while rejecting only #57, and marks #57 not-checked on repeat or finalize", () => {
    const { fragment, judged, goodCite, retainCalls } = makeDirectJudged(100);
    const badCite: Citation = { ...goodCite, pageFrom: 5, pageTo: 1 };
    const taskRes = judged.task("mind-1", new Set(["doc-1"]));
    expect(taskRes.ok).toBe(true);
    if (!taskRes.ok) throw new Error("task failed");

    const all100 = Array.from({ length: 100 }, (_, i) => ({
      n: i + 1,
      verdict: "supported" as const,
      evidence: [i + 1 === 57 ? badCite : goodCite],
      explanation: "Supported.",
    }));

    // Call 1: 99 valid sentences land in the same call; #57 gets NO mark and is named back.
    const first = judged.land(
      "mind-1",
      new Set(["doc-1"]),
      "Claude Code",
      taskRes.value.task,
      all100,
      null,
      undefined,
      "run-probe-1",
    );
    expect(first.ok).toBe(true);
    if (!first.ok) throw new Error("Expected partial land.");
    expect(first.value.marked).toBe(99);
    expect(first.value.unconfirmed).toEqual([57]);
    expect(first.value.evidenceUnkept).toEqual([
      {
        n: 57,
        cite: { document: "Doc", pageFrom: 5, pageTo: 1 },
        reason: expect.any(String),
        ended: false,
      },
    ]);
    expect(retainCalls()).toBe(1);
    const afterFirst = markedSentences(fragment);
    expect(afterFirst).toHaveLength(99);
    expect(afterFirst.some((m) => m.check.text.startsWith("Sentence 57 "))).toBe(false);

    // Call 2: repeating #57 with the same bad range ends ONLY #57 as not-checked (evidence-unkept) with no broken evidence.
    const second = judged.land(
      "mind-1",
      new Set(["doc-1"]),
      "Claude Code",
      taskRes.value.task,
      [{ n: 57, verdict: "supported", evidence: [badCite], explanation: "Supported." }],
      null,
      undefined,
      "run-probe-1",
    );
    expect(second.ok).toBe(true);
    if (!second.ok) throw new Error("Expected single-sentence termination.");
    expect(second.value.marked).toBe(1);
    expect(second.value.unconfirmed).toEqual([]);
    expect(second.value.evidenceUnkept).toEqual([
      {
        n: 57,
        cite: { document: "Doc", pageFrom: 5, pageTo: 1 },
        reason: expect.any(String),
        ended: true,
      },
    ]);
    const afterSecond = markedSentences(fragment);
    expect(afterSecond).toHaveLength(100);
    const mark57 = afterSecond.find((m) => m.check.text.startsWith("Sentence 57 "));
    expect(mark57?.check.state).toBe("not-checked");
    expect(mark57?.check.reason).toBe("evidence-unkept");
    expect(mark57?.check.evidence).toBeNull();
    expect(afterSecond.filter((m) => m.check.state === "supported")).toHaveLength(99);

    // Repair path: if the AI fixes #57 on Call 2, all 100 end supported.
    const repairCase = makeDirectJudged(100);
    const repairTask = repairCase.judged.task("mind-2", new Set(["doc-1"]));
    if (!repairTask.ok) throw new Error("task failed");
    repairCase.judged.land(
      "mind-2",
      new Set(["doc-1"]),
      "Claude Code",
      repairTask.value.task,
      all100,
      null,
      undefined,
      "run-repair",
    );
    const repaired = repairCase.judged.land(
      "mind-2",
      new Set(["doc-1"]),
      "Claude Code",
      repairTask.value.task,
      [{ n: 57, verdict: "supported", evidence: [goodCite], explanation: "Supported." }],
      null,
      undefined,
      "run-repair",
    );
    expect(repaired.ok).toBe(true);
    if (!repaired.ok) throw new Error("Expected repair.");
    expect(repaired.value.evidenceUnkept).toEqual([]);
    expect(
      markedSentences(repairCase.fragment).filter((m) => m.check.state === "supported"),
    ).toHaveLength(100);

    // Unrepaired path: if the AI never sends #57 again, finalizeUnkept marks it not-checked (evidence-unkept).
    const abandonedCase = makeDirectJudged(100);
    const abandonedTask = abandonedCase.judged.task("mind-3", new Set(["doc-1"]));
    if (!abandonedTask.ok) throw new Error("task failed");
    abandonedCase.judged.land(
      "mind-3",
      new Set(["doc-1"]),
      "Claude Code",
      abandonedTask.value.task,
      all100,
      null,
      undefined,
      "run-unrepaired",
    );
    expect(abandonedCase.judged.finalizeUnkept("mind-3", undefined, "run-unrepaired")).toBe(1);
    const finalized57 = markedSentences(abandonedCase.fragment).find((m) =>
      m.check.text.startsWith("Sentence 57 "),
    );
    expect(finalized57?.check.state).toBe("not-checked");
    expect(finalized57?.check.reason).toBe("evidence-unkept");
    expect(finalized57?.check.evidence).toBeNull();
  });

  // protects=#3961 Probe 2 + item 2: a Note already damaged by main's reversed Unit range (sentence 12 with pageFrom 5, pageTo 1) opens, checks a new 13th sentence on the first try without refusal, retains normalized evidence, and heals on recheck; pre-existing SQLite retained_versions rows normalize without migration; fails_when=existingProblems refuses sentence 13 or retention throws on damaged rows
  it("Probe 2: checks and heals a Note damaged by main's reversed Unit range, and normalizes damaged SQLite rows", async () => {
    const SOURCE = Array.from({ length: 13 }, (_, i) => `Fact ${i + 1} is ${i + 100}.`).join(" ");
    let checkAgainMode = false;
    let refusalsSeen = 0;

    const runner = makeRunner(async (agent, request) => {
      const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
      const { passages } = structured<{ passages: { passageId: string }[] }>(
        await agent.callTool({ name: "search", arguments: { query: "Fact 1 Fact 12 Fact 13" } }),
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

      let given = structured<{
        task: string;
        sentences: { n: number; text: string }[];
      }>(
        await agent.callTool({
          name: "check_mind_yourself",
          arguments: checkAgainMode ? { mindId, again: true } : { mindId },
        }),
      );
      while (given.sentences.length > 0 && !request.signal.aborted) {
        const res = await agent.callTool({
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
        });
        const payload = res as {
          isError?: boolean;
          structuredContent?: { task?: string; sentences?: { n: number; text: string }[] };
        };
        if (payload.isError) {
          refusalsSeen++;
          break;
        }
        const nextTask = payload.structuredContent?.task;
        const nextSentences = payload.structuredContent?.sentences ?? [];
        if (nextTask && nextSentences.length > 0) {
          given = { task: nextTask, sentences: nextSentences };
        } else {
          break;
        }
      }
      return { kind: "finished", reply: "Checked." };
    });

    const { core, dataDir } = await startAgentsCore(
      checkingModel({}, []),
      { ownAi: runner },
      { modelSetUp: false },
    );
    const sources = await createSourceFolder();
    const [srcDoc] = await addAndProcess(core, [
      await writeSourceFile(sources, "facts.md", SOURCE),
    ]);
    if (!srcDoc) throw new Error("Source missing.");
    const folder = await core.createLibraryGroup({ name: "Damaged Note", description: "" });
    await core.assignDocumentGroup(srcDoc.id, folder.id);
    await core.setAgentsEnabled(true);
    await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [folder.id],
      propose: false,
    });

    const mind = await core.createMind({ title: "Twelve facts", folderId: folder.id });
    const client = await connectToMind(core, mind.id);
    const twelve = Array.from({ length: 12 }, (_, i) => note(`Fact ${i + 1} is ${i + 100}.`));
    writeMind(client, twelve);
    await client.settled();

    const ends: OwnAiCheckEnd[] = [];
    core.on("agents.ownCheck", (end) => ends.push(end));

    // Initial check of 12 sentences lands cleanly.
    await core.checkWithOwnAi(mind.id);
    await expect.poll(() => ends.length).toBe(1);
    expect(ends[0]?.outcome).toBe("landed");
    await client.settled();

    // Corrupt sentence 12's mark to pageFrom: 5, pageTo: 1 (exact state main's bug left).
    const marks = markedSentences(client.blocks);
    const twelfth = marks.find((m) => m.check.text === "Fact 12 is 111.");
    expect(twelfth).toBeDefined();
    if (!twelfth?.check.evidence) throw new Error("Missing mark on sentence 12.");
    const damaged: ClaimCheckAttributes = {
      ...twelfth.check,
      id: "damaged-sentence-12",
      evidence: { ...twelfth.check.evidence, pageFrom: 5, pageTo: 1 },
      ...(twelfth.check.parts && {
        parts: twelfth.check.parts.map((part) => ({
          ...part,
          evidence: part.evidence.map((ev) => ({ ...ev, pageFrom: 5, pageTo: 1 })),
        })),
      }),
    };
    expect(readClaimCheck(damaged)).not.toBeNull();
    client.doc.transact(() => {
      markSentence(twelfth.element, twelfth.from, twelfth.to, damaged);
      const p13 = new Y.XmlElement("paragraph");
      p13.setAttribute("id", "fact-13");
      const t13 = new Y.XmlText();
      t13.insert(0, "Fact 13 is 112.");
      p13.insert(0, [t13]);
      client.blocks.insert(client.blocks.length, [p13]);
    });
    await client.settled();
    const afterCorrupt = markedSentences(client.blocks).find(
      (m) => m.check.text === "Fact 12 is 111.",
    );
    expect(afterCorrupt?.check.evidence?.pageFrom).toBe(5);
    expect(afterCorrupt?.check.evidence?.pageTo).toBe(1);

    // Check sentence 13: must land on the first try with ZERO refusals, while sentence 12's evidence stays retained (normalized 1..5).
    await core.checkWithOwnAi(mind.id);
    await expect.poll(() => ends.length).toBe(2);
    expect(refusalsSeen).toBe(0);
    expect(ends[1]?.outcome).toBe("landed");
    expect(ends[1]?.problem).toBeNull();

    // Verify retained_versions in SQLite stored normalized 1..5 (not 5..1 and did not drop sentence 12's evidence).
    const db = openDatabase(join(dataDir, DATABASE_FILE));
    try {
      const retention = createVersionRetention(db, () => "2026-11-29T00:00:00.000Z");
      const kept = retention.retainedBy("check-result", mind.id);
      expect(
        kept.some((v) => v.pageFrom === 1 && v.pageTo === 5),
        JSON.stringify(kept),
      ).toBe(true);

      // Direct SQLite row test: a pre-existing damaged DB row (5..1 and half-missing 3..NULL) normalizes on read with no migration.
      db.run(
        `INSERT INTO retained_versions
         (id, kind, owner_id, document_id, content_hash, page_from, page_to, location, created_at, updated_at, deleted_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, NULL)`,
        [
          "legacy-rev",
          "check-result",
          "legacy-mind",
          srcDoc.id,
          srcDoc.contentHash,
          5,
          1,
          "2026-11-29T00:00:00.000Z",
          "2026-11-29T00:00:00.000Z",
        ],
      );
      db.run(
        `INSERT INTO retained_versions
         (id, kind, owner_id, document_id, content_hash, page_from, page_to, location, created_at, updated_at, deleted_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, NULL)`,
        [
          "legacy-half",
          "check-result",
          "legacy-mind",
          srcDoc.id,
          srcDoc.contentHash,
          3,
          null,
          "2026-11-29T00:00:00.000Z",
          "2026-11-29T00:00:00.000Z",
        ],
      );
      const legacy = retention.retainedBy("check-result", "legacy-mind");
      expect(legacy).toEqual([
        {
          documentId: srcDoc.id,
          contentHash: srcDoc.contentHash ?? "",
          pageFrom: 1,
          pageTo: 5,
          location: null,
        },
        {
          documentId: srcDoc.id,
          contentHash: srcDoc.contentHash ?? "",
          pageFrom: null,
          pageTo: null,
          location: null,
        },
      ]);
      const citedUnits: CitedUnits[] = [];
      retention.addRetainedUnits(new Set([srcDoc.id]), citedUnits);
      expect(
        citedUnits.some(
          (entry) =>
            entry.documentId === srcDoc.id &&
            entry.contentHash === srcDoc.contentHash &&
            entry.pageFrom === 1 &&
            entry.pageTo === 5,
        ),
      ).toBe(true);
      expect(
        citedUnits.some(
          (entry) =>
            entry.documentId === srcDoc.id &&
            entry.contentHash === srcDoc.contentHash &&
            entry.pageFrom === null &&
            entry.pageTo === null,
        ),
      ).toBe(true);
      // Raw validation for NEW reports still rejects 5..1.
      expect(
        retainedVersionProblem({
          documentId: srcDoc.id,
          contentHash: srcDoc.contentHash ?? "",
          pageFrom: 5,
          pageTo: 1,
        }),
      ).not.toBeNull();
    } finally {
      db.close();
    }

    // Re-checking with again: true heals sentence 12 to valid pageFrom <= pageTo.
    checkAgainMode = true;
    await core.checkWithOwnAi(mind.id);
    await expect.poll(() => ends.length).toBe(3);
    expect(ends[2]?.outcome).toBe("landed");
    await client.settled();
    const healed12 = markedSentences(client.blocks).find((m) => m.check.text === "Fact 12 is 111.");
    expect(healed12?.check.evidence?.pageFrom).toBe(1);
    expect(healed12?.check.evidence?.pageTo).toBe(1);
  });

  // protects=#3961 item 3 (per-sentence resets): success, different reason, different sentence, or an abandoned run each resets the per-sentence "refused twice" counter; fails_when=non-consecutive or cross-run failures prematurely end a sentence
  it("resets per-sentence repeated-refusal counts on success, different reason, different sentence, or new run", () => {
    const { judged, goodCite } = makeDirectJudged(3);
    const reversed: Citation = { ...goodCite, pageFrom: 5, pageTo: 1 };
    const halfMissing: Citation = { ...goodCite, pageFrom: 3, pageTo: null };
    const taskRes = judged.task("mind-r", new Set(["doc-1"]));
    if (!taskRes.ok) throw new Error("task failed");
    const task = taskRes.value.task;

    // 1. Success in between resets: #1 reversed -> #2 good -> #1 reversed is still ended: false.
    const a1 = judged.land(
      "mind-r",
      new Set(["doc-1"]),
      "Claude Code",
      task,
      [{ n: 1, verdict: "supported", evidence: [reversed], explanation: "Supported." }],
      null,
      undefined,
      "run-success",
    );
    expect(a1.ok && a1.value.evidenceUnkept[0]?.ended).toBe(false);
    const a2 = judged.land(
      "mind-r",
      new Set(["doc-1"]),
      "Claude Code",
      task,
      [{ n: 2, verdict: "supported", evidence: [goodCite], explanation: "Supported." }],
      null,
      undefined,
      "run-success",
    );
    expect(a2.ok && a2.value.marked).toBe(1);
    const a3 = judged.land(
      "mind-r",
      new Set(["doc-1"]),
      "Claude Code",
      task,
      [{ n: 1, verdict: "supported", evidence: [reversed], explanation: "Supported." }],
      null,
      undefined,
      "run-success",
    );
    expect(a3.ok && a3.value.evidenceUnkept[0]?.ended).toBe(false);

    // 2. Different sentence in between resets: #1 reversed -> #3 reversed -> #1 reversed stays ended: false.
    const b1 = judged.land(
      "mind-r",
      new Set(["doc-1"]),
      "Claude Code",
      task,
      [{ n: 3, verdict: "supported", evidence: [reversed], explanation: "Supported." }],
      null,
      undefined,
      "run-success",
    );
    expect(b1.ok && b1.value.evidenceUnkept[0]?.ended).toBe(false);
    const b2 = judged.land(
      "mind-r",
      new Set(["doc-1"]),
      "Claude Code",
      task,
      [{ n: 1, verdict: "supported", evidence: [reversed], explanation: "Supported." }],
      null,
      undefined,
      "run-success",
    );
    expect(b2.ok && b2.value.evidenceUnkept[0]?.ended).toBe(false);

    // 3. Different reason in between resets: #1 reversed -> #1 half-missing stays ended: false, then #1 half-missing again -> ended: true.
    const c1 = judged.land(
      "mind-r",
      new Set(["doc-1"]),
      "Claude Code",
      task,
      [{ n: 1, verdict: "supported", evidence: [halfMissing], explanation: "Supported." }],
      null,
      undefined,
      "run-success",
    );
    expect(c1.ok && c1.value.evidenceUnkept[0]?.ended).toBe(false);
    const c2 = judged.land(
      "mind-r",
      new Set(["doc-1"]),
      "Claude Code",
      task,
      [{ n: 1, verdict: "supported", evidence: [halfMissing], explanation: "Supported." }],
      null,
      undefined,
      "run-success",
    );
    expect(c2.ok && c2.value.evidenceUnkept[0]?.ended).toBe(true);

    // 4. Abandoned run never counts against a later run.
    const d1 = judged.land(
      "mind-r",
      new Set(["doc-1"]),
      "Claude Code",
      task,
      [{ n: 3, verdict: "supported", evidence: [reversed], explanation: "Supported." }],
      null,
      undefined,
      "abandoned-run",
    );
    expect(d1.ok && d1.value.evidenceUnkept[0]?.ended).toBe(false);
    const d2 = judged.land(
      "mind-r",
      new Set(["doc-1"]),
      "Claude Code",
      task,
      [{ n: 3, verdict: "supported", evidence: [reversed], explanation: "Supported." }],
      null,
      undefined,
      "later-run",
    );
    expect(d2.ok && d2.value.evidenceUnkept[0]?.ended).toBe(false);
  });

  // protects=#3961 box 4: a report refused twice for the same reason ends that run without a third send, leaving unchecked sentences visible in the Checks card; fails_when=a third send runs, the run hangs, or the card hides unchecked sentences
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

    expect(reportAttempts).toBe(2);
    expect(errors[1]).toContain(translate("en", "agents.problem.repeated"));
    expect(ends[0]).toEqual({
      mindId: mind.id,
      pairingId: claude.pairing.id,
      outcome: "failed",
      problem: "refused",
    });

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
  });

  // protects=#3961 box 4 (partial marks): when batch 1 lands marks and batch 2 is refused twice, batch 1's marks stand, no third send occurs, check ends landed for what landed, and the card shows the remaining unchecked sentence; fails_when=a third send occurs or unchecked sentence disappears from card
  it("preserves earlier marks and ends landed for what landed when a later report is refused twice", async () => {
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
      for (let i = 0; i < 5 && !request.signal.aborted; i++) {
        secondBatchAttempts++;
        refusal(
          await agent.callTool({
            name: "report_check",
            arguments: {
              mindId,
              task: "stale-task-2",
              results: [{ n: 2, verdict: "supported", cites: [] }],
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
      outcome: "landed",
      problem: null,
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
      problem: false,
    });
    expect(stage).toEqual({ kind: "not-checked", sentences: 1, inRow: true });
    expect(rowShownAt(stage, "toCheck")).toBe(true);
  });

  // protects=#3961 item 3: different reasons, different sentences, "still being read", and abandoned checks on the same persistent connection never count toward "refused twice"; fails_when=any of these trips repeated refusal
  it("does not trip repeated refusal across different reasons, different sentences, still-being-read, or abandoned checks", async () => {
    const SOURCE = "Alpha revenue was $100. Beta revenue was $200.";
    const S1 = "Alpha revenue was $100.";
    const S2 = "Beta revenue was $200.";

    const { promise: readingHeldUntil, resolve: releaseReading } = Promise.withResolvers<void>();
    const { core } = await startAgentsCore(
      checkingModel({}, []),
      { readingHeldUntil },
      { modelSetUp: false },
    );
    const sources = await createSourceFolder();
    const pendingPath = await writeSourceFile(sources, "pending.md", SOURCE);
    const folder = await core.createLibraryGroup({ name: "Resets", description: "" });
    const { documents: addedPending } = await core.addDocuments([pendingPath], {
      groupId: folder.id,
    });
    const doc = addedPending[0];
    if (!doc) throw new Error("Document wasn't added.");
    await core.setAgentsEnabled(true);
    const claude = await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [folder.id],
      propose: true,
    });
    const agent = await connectLegacyAgent(claude.launch);

    // Create a Note through the agent so it may check it on its persistent connection.
    const created = structured<{ mindId: string }>(
      await agent.callTool({
        name: "create_mind",
        arguments: { title: "Persistent", folderId: folder.id, markdown: `${S1}\n\n${S2}` },
      }),
    );
    const mindId = created.mindId;

    // 1. "Still being read" NEVER counts toward "refused twice" — even 3 times in a row.
    for (let i = 0; i < 3; i++) {
      const msg = refusal(
        await agent.callTool({
          name: "report_check",
          arguments: {
            mindId,
            task: "any-task",
            results: [{ n: 1, verdict: "supported", cites: [] }],
          },
        }),
      );
      expect(msg).toBe(translate("en", "agents.check.reading"));
      expect(msg).not.toContain(translate("en", "agents.problem.repeated"));
    }

    // Finish reading the document so normal checking proceeds.
    releaseReading();
    await waitForProcessing(core, [doc.id]);
    const given1 = structured<{ task: string; sentences: { n: number; text: string }[] }>(
      await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
    );

    // 2. Different sentences on stale task reset each other: n:1 -> n:2 -> n:1 never trips repeated.
    for (const n of [1, 2, 1]) {
      const msg = refusal(
        await agent.callTool({
          name: "report_check",
          arguments: {
            mindId,
            task: "stale-task",
            results: [{ n, verdict: "supported", cites: [] }],
          },
        }),
      );
      expect(msg).not.toContain(translate("en", "agents.problem.repeated"));
    }

    // 3. Different reason (invalid empty task vs stale task) resets: stale -> empty task -> stale never trips repeated.
    const rDiff = refusal(
      await agent.callTool({
        name: "report_check",
        arguments: {
          mindId,
          task: "",
          results: [{ n: 1, verdict: "supported", cites: [] }],
        },
      }),
    );
    expect(rDiff).not.toContain(translate("en", "agents.problem.repeated"));
    const rStaleAgain = refusal(
      await agent.callTool({
        name: "report_check",
        arguments: {
          mindId,
          task: "stale-task",
          results: [{ n: 1, verdict: "supported", cites: [] }],
        },
      }),
    );
    expect(rStaleAgain).not.toContain(translate("en", "agents.problem.repeated"));
    // Keep given1 referenced to ensure initial check_mind_yourself succeeded.
    expect(given1.task.length).toBeGreaterThan(0);

    // 4. Abandoned check on the SAME persistent MCP connection: calling check_mind_yourself starts a fresh check run so the previous refusal never counts!
    const given2 = structured<{ task: string; sentences: { n: number; text: string }[] }>(
      await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
    );
    const rAfterNewCheck = refusal(
      await agent.callTool({
        name: "report_check",
        arguments: {
          mindId,
          task: "stale-task",
          results: [{ n: 1, verdict: "supported", cites: [] }],
        },
      }),
    );
    expect(rAfterNewCheck).not.toContain(translate("en", "agents.problem.repeated"));

    // Valid report still lands cleanly.
    const { passages } = structured<{ passages: { passageId: string }[] }>(
      await agent.callTool({ name: "search", arguments: { query: "Alpha Beta revenue" } }),
    );
    const { citations } = structured<{ citations: { cite: string | null }[] }>(
      await agent.callTool({
        name: "cite",
        arguments: {
          citations: [{ passageId: passages[0]?.passageId ?? "", quote: SOURCE }],
        },
      }),
    );
    const landed = structured<{ marked: number }>(
      await agent.callTool({
        name: "report_check",
        arguments: {
          mindId,
          task: given2.task,
          results: given2.sentences.map((s) => ({
            n: s.n,
            verdict: "supported",
            cites: [citations[0]?.cite ?? ""],
          })),
        },
      }),
    );
    expect(landed.marked).toBe(2);
  });

  // protects=#3961 item 3 (parallel runs): one repeated refusal in Runner 1 of a parallel check stops only Runner 1 and never aborts Runner 2; Runner 2 lands all its sentences and the check ends landed; fails_when=stop.abort() kills Runner 2 or the check ends failed
  it("parallel runs: a repeated refusal in one runner never stops the other runner", async () => {
    const SOURCE = Array.from({ length: 20 }, (_, i) => `Claim ${i + 1} equals ${i + 10}.`).join(
      " ",
    );
    let runnerIndex = 0;
    let runner1Attempts = 0;
    let runner2Aborted = false;
    let runner2Marked = 0;

    // Coordinate so Runner 1 hits its repeated refusal while Runner 2 is mid-work.
    let releaseRunner2!: () => void;
    const runner1Done = new Promise<void>((resolve) => {
      releaseRunner2 = resolve;
    });

    const runner = makeRunner(async (agent, request) => {
      const myIndex = ++runnerIndex;
      const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
      const given = structured<{ task: string; sentences: { n: number; text: string }[] }>(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
      );
      if (myIndex === 1) {
        // Runner 1 hits repeated whole-call refusal on its batch and stops when told not to resend.
        for (let i = 0; i < 4 && !request.signal.aborted; i++) {
          runner1Attempts++;
          const msg = refusal(
            await agent.callTool({
              name: "report_check",
              arguments: {
                mindId,
                task: "bad-task-runner-1",
                results: [{ n: 1, verdict: "supported", cites: [] }],
              },
            }),
          );
          if (msg.includes(translate("en", "agents.problem.repeated"))) break;
        }
        releaseRunner2();
        return { kind: "finished", reply: "" };
      }

      // Runner 2 waits until Runner 1 has been stopped, proving Runner 2's signal stays un-aborted.
      await runner1Done;
      runner2Aborted = request.signal.aborted;
      const { passages } = structured<{ passages: { passageId: string }[] }>(
        await agent.callTool({ name: "search", arguments: { query: "Claim 1 Claim 20" } }),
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
      let batch = given;
      while (batch.sentences.length > 0 && !request.signal.aborted) {
        const rep = structured<{
          marked: number;
          task?: string;
          sentences?: { n: number; text: string }[];
        }>(
          await agent.callTool({
            name: "report_check",
            arguments: {
              mindId,
              task: batch.task,
              results: batch.sentences.map((s) => ({
                n: s.n,
                verdict: "supported",
                cites: [token],
              })),
            },
          }),
        );
        runner2Marked += rep.marked;
        if (rep.task && rep.sentences && rep.sentences.length > 0) {
          batch = { task: rep.task, sentences: rep.sentences };
        } else {
          break;
        }
      }
      return { kind: "finished", reply: "Done." };
    });

    const { core } = await startAgentsCore(
      checkingModel({}, []),
      { ownAi: runner },
      { modelSetUp: false },
    );
    const sources = await createSourceFolder();
    const [doc] = await addAndProcess(core, [await writeSourceFile(sources, "twenty.md", SOURCE)]);
    if (!doc) throw new Error("Source missing.");
    const folder = await core.createLibraryGroup({ name: "Parallel", description: "" });
    await core.assignDocumentGroup(doc.id, folder.id);
    await core.setAgentsEnabled(true);
    await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [folder.id],
      propose: false,
    });
    const mind = await core.createMind({ title: "Twenty claims", folderId: folder.id });
    const client = await connectToMind(core, mind.id);
    writeMind(
      client,
      Array.from({ length: 20 }, (_, i) => note(`Claim ${i + 1} equals ${i + 10}.`)),
    );
    await client.settled();

    const ends: OwnAiCheckEnd[] = [];
    core.on("agents.ownCheck", (end) => ends.push(end));
    await core.checkWithOwnAi(mind.id);
    await expect.poll(() => ends.length, { timeout: 15_000 }).toBeGreaterThan(0);

    expect(runnerIndex).toBeGreaterThanOrEqual(2);
    expect(runner1Attempts).toBe(2);
    expect(runner2Aborted).toBe(false);
    expect(runner2Marked).toBeGreaterThan(0);
    expect(ends[0]?.outcome).toBe("landed");
    expect(ends[0]?.problem).toBeNull();
  });

  // protects=#3961 item 4: AI feedback uses one period, names sentence, cite and next action; User strings do not blame the AI and explain other marks stand (EN & ZH); fails_when=punctuation, blame wording, or translations drift
  it("formats actionable single-period AI messages and non-blaming User messages in EN and ZH", () => {
    for (const lang of ["en", "zh-CN"] as const) {
      const cite = translate(lang, "agents.check.evidenceCite.units", {
        document: "Sales",
        from: "5",
        to: "1",
      });
      const retry = translate(lang, "agents.check.evidenceUnkept", { n: "57", cite });
      const ended = translate(lang, "agents.check.evidenceUnkept.ended", { n: "57", cite });
      const period = lang === "en" ? "." : "。";
      expect(retry.split(period).length - 1).toBe(1);
      expect(ended.split(period).length - 1).toBe(1);
      expect(retry).toContain("57");
      expect(retry).toContain("Sales");
      expect(ended).toContain("57");

      const one = translate(lang, "agents.ownCheck.problem.refused.one");
      const many = translate(lang, "agents.ownCheck.problem.refused.many", { count: "3" });
      const reason = translate(lang, "claim.reason.evidence-unkept");
      const tryAgain = translate(lang, "agents.asked.tryAgain");
      expect(one).toContain("IncarnaMind");
      expect(many).toContain("3");
      expect(one).not.toContain("{agent}");
      expect(many).not.toContain("{agent}");
      expect(reason).toContain("IncarnaMind");
      expect(tryAgain.length).toBeGreaterThan(0);
    }
  });

  // protects=#3961: drawing Note B on the same persistent MCP connection keeps Note A's check run scope so a second identical refusal on Note A still stops the loop; fails_when=drawing Note B rotates a connection-wide run id and resets Note A's refusal count
  it("keeps per-Note check run scope when another Note is drawn on the same connection", async () => {
    const { core } = await startAgentsCore(checkingModel({}, []), {}, { modelSetUp: false });
    const sources = await createSourceFolder();
    const [doc] = await addAndProcess(core, [
      await writeSourceFile(sources, "fact.md", "Revenue was $100."),
    ]);
    if (!doc) throw new Error("Document missing.");
    await core.setAgentsEnabled(true);
    const { pairing, launch } = await core.connectAgent({
      name: "Claude Desktop",
      client: "claude-desktop",
      folderIds: [ALL_SHARED_ID],
    });
    const noteA = await core.createMind({ title: "Note A", folderId: null });
    const noteB = await core.createMind({ title: "Note B", folderId: null });
    const clientA = await connectToMind(core, noteA.id);
    writeMind(clientA, [note("Revenue was $100.")]);
    await clientA.settled();
    const clientB = await connectToMind(core, noteB.id);
    writeMind(clientB, [note("Revenue was $100.")]);
    await clientB.settled();

    await core.askAgent({ pairingId: pairing.id, mindId: noteA.id, ask: { kind: "check" } });
    await core.askAgent({ pairingId: pairing.id, mindId: noteB.id, ask: { kind: "check" } });
    const ended: { pairingId: string; mindId: string; reason?: string }[] = [];
    core.on("agents.askedCheckEnded", (end) => ended.push(end));

    const agent = await connectLegacyAgent(launch);
    try {
      await agent.callTool({ name: "check_mind_yourself", arguments: { mindId: noteA.id } });
      const first = (await agent.callTool({
        name: "report_check",
        arguments: {
          mindId: noteA.id,
          task: "stale-task",
          results: [{ n: 1, verdict: "supported", cites: [] }],
        },
      })) as { isError?: boolean; content?: { text?: string }[] };
      const repeated = translate("en", "agents.problem.repeated");
      expect(first.isError).toBe(true);
      expect(first.content?.[0]?.text).not.toContain(repeated);

      // Drawing Note B on the same connection must not reset Note A's refusal count.
      await agent.callTool({ name: "check_mind_yourself", arguments: { mindId: noteB.id } });

      const second = (await agent.callTool({
        name: "report_check",
        arguments: {
          mindId: noteA.id,
          task: "stale-task",
          results: [{ n: 1, verdict: "supported", cites: [] }],
        },
      })) as { isError?: boolean; content?: { text?: string }[] };
      expect(second.isError).toBe(true);
      expect(second.content?.[0]?.text).toContain(repeated);
      expect(ended).toContainEqual({
        pairingId: pairing.id,
        mindId: noteA.id,
        reason: "refused",
      });
    } finally {
      await agent.close();
    }
  });
});
