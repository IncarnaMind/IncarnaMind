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

import { utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { DATABASE_FILE, MIND_SETTINGS_FIELD } from "../../src/core";
import type { OwnAiRunner } from "../../src/core/adapters";
import { createFakeAnalysisRuntime } from "../../src/core/analysis/fake";
import { parseRange, readRange, sheetRows } from "../../src/core/analysis/ranges";
import { rangeInput } from "../../src/core/analysis/tool";
import { createJudgedOutside } from "../../src/core/answers/checks/judgedOutside";
import { markedSentences, markSentence } from "../../src/core/answers/checks/sentences";
import type { CitedUnits } from "../../src/core/answers/citedVersions";
import {
  ALL_SHARED_ID,
  ASKED_CHECK_MS,
  type AskedCheckEnd,
  type ClaimCheckAttributes,
  GENERATED_MARK,
  MAX_CITED_PAGES,
  type OwnAiCheckEnd,
} from "../../src/core/api";
import { extractXlsx } from "../../src/core/documents/formats/xlsx";
import { createVersionRetention, retainedVersionProblem } from "../../src/core/documents/retention";
import { openDatabase } from "../../src/core/storage";
import { createCanvasFiles } from "../../src/main/canvasFiles";
import {
  cardHeadWords,
  cardStageOf,
  rowShownAt,
} from "../../src/renderer/src/editor/checkCardStage";
import { claimSpans, claimsOf } from "../../src/renderer/src/editor/claimChecks";
import { noteHealth } from "../../src/renderer/src/editor/healthCounts";
import { noteStateOf } from "../../src/renderer/src/noteState";
import { INLINE_CODE_MARK } from "../../src/shared/aiText";
import { claimCheckShown, readClaimCheck } from "../../src/shared/claimChecks";
import { translate } from "../../src/shared/i18n";
import {
  agentsAdapter,
  buildAgentShim,
  connectLegacyAgent,
  startAgentsCore,
} from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { createTempDataFolder, startCore } from "../helpers/core";
import {
  addAndProcess,
  createSourceFolder,
  waitForDocuments,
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

// An own check's AI connects and reads the Tool list before it runs (#3970): on a loaded runner
// its end comes after expect.poll's default second.
const UNTIL_CHECK_ENDS = { timeout: 15_000 };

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

/** Extracts the raw token from a `[cite:...]` tag and updates its stored Unit bounds in SQLite. */
function corruptCitationRange(
  dataDir: string,
  citeTag: string,
  pageFrom: number | null,
  pageTo: number | null,
): void {
  const token = /^\[cite:([a-z0-9]+)\]$/.exec(citeTag)?.[1] ?? citeTag;
  const db = openDatabase(join(dataDir, DATABASE_FILE));
  try {
    db.run("UPDATE agent_citations SET page_from = ?, page_to = ? WHERE token = ?", [
      pageFrom,
      pageTo,
      token,
    ]);
  } finally {
    db.close();
  }
}

/**
 * A one-sentence Note checked straight through the outside check, as a run reports on it: `report`
 * cites its Document with the Units given, and `judgeBetween` lands another verdict on it (#3961).
 */
async function oneSentenceCheck(
  core: Awaited<ReturnType<typeof startAgentsCore>>["core"],
  name: string,
  keepEvidence?: Parameters<typeof createJudgedOutside>[0]["keepEvidence"],
) {
  const TEXT = "Sentence 1 states fact 1.";
  const sources = await createSourceFolder();
  const [doc] = await addAndProcess(core, [
    await writeSourceFile(sources, "costs.md", "Costs were $40."),
  ]);
  if (!doc?.contentHash) throw new Error("Document missing.");
  const folder = await core.createLibraryGroup({ name, description: "" });
  await core.assignDocumentGroup(doc.id, folder.id);
  const mind = await core.createMind({ title: name, folderId: folder.id });
  const client = await connectToMind(core, mind.id);
  writeMind(client, [note(TEXT)]);
  await client.settled();

  const blocks = client.doc.getXmlFragment("blocks");
  const settings = client.doc.getMap<unknown>(MIND_SETTINGS_FIELD);
  const inDoc = <T>(fn: () => T): T => {
    const box: { value: T }[] = [];
    client.doc.transact(() => {
      box.push({ value: fn() });
    });
    const [first] = box;
    if (!first) throw new Error("Transaction did not run.");
    return first.value;
  };
  const judgedOutside = createJudgedOutside({
    leftOutOf: () => new Map(),
    content: {
      read: (_id, fn) => fn(blocks),
      edit: (_id, fn) => inDoc(() => fn(blocks)),
      readSettings: (_id, fn) => fn(settings),
      editSettings: (_id, fn) => inDoc(() => fn(settings)),
    },
    scopeOf: () => ({
      searchable: 1,
      reading: 0,
      empty: null,
      folderId: folder.id,
      check: {
        scope: { documentIds: [doc.id], excluded: new Map() },
        wanted: { folderIds: [folder.id], tagIds: [], documentIds: [] },
        marked: { kind: "folder", folderId: folder.id, widened: false },
      },
    }),
    documentVersions: () => new Map([[doc.id, doc.contentHash]]),
    searched: () => [doc.id],
    citedOutside: () => false,
    requireMind: () => undefined,
    withResult: (check, result) => ({
      ...check,
      state: result.verdict === "supported" ? "supported" : "not-checked",
      reason: result.verdict === "not-checked" ? result.reason : null,
      evidence: "evidence" in result ? (result.evidence ?? null) : null,
    }),
    ...(keepEvidence && { keepEvidence }),
    retainEvidence: () => undefined,
    now: () => new Date("2026-11-30T00:00:00Z"),
  });
  const reach = new Set([doc.id]);
  const drawn = judgedOutside.task(mind.id, reach);
  if (!drawn.ok) throw new Error(drawn.reason);
  const { task } = drawn.value;
  const n = drawn.value.sentences[0]?.n ?? 0;
  const report = (runKey: string, pageFrom: number | null, pageTo: number | null) =>
    judgedOutside.land(
      mind.id,
      reach,
      "Claude Code",
      task,
      [
        {
          n,
          verdict: "supported",
          explanation: "Supported.",
          evidence: [
            {
              passageId: "p-costs",
              documentId: doc.id,
              documentName: doc.name,
              contentHash: doc.contentHash ?? "",
              pageFrom,
              pageTo,
              location: null,
              quote: "Costs were $40.",
              check: "found",
              checkReason: null,
            },
          ],
        },
      ],
      null,
      undefined,
      runKey,
    );
  const judgeBetween = (id: string, read: "now" | "earlier" = "now") =>
    inDoc(() => {
      const block = blocks.get(0);
      if (!(block instanceof Y.XmlElement)) throw new Error("Block missing.");
      markSentence(block, 0, TEXT.length, {
        id,
        request: "req-between",
        action: "check-against-documents",
        state: "supported",
        reason: null,
        detail: null,
        providerId: null,
        modelId: "Built-in",
        text: TEXT,
        evidence: null,
        says: "Supported.",
        unsupported: null,
        calculation: null,
        citedCaseUnchecked: false,
        citedCaseFound: false,
        scope: { folderId: folder.id, widened: false },
        versions:
          read === "earlier" ? [{ documentId: doc.id, contentHash: "an-earlier-version" }] : [],
        excluded: [],
        checkedAt: "2026-11-30T00:01:00.000Z",
      });
    });
  const refused = { ok: true, value: { unconfirmed: [n] } };
  return { judgedOutside, mind, blocks, report, judgeBetween, refused, n };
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

      const bySentence = new Map([
        [S1, { run: await runOn("Sheet_01"), explanation: "Sheet_01 sums to 1,200." }],
        [S2, { run: await runOn("Sheet_02"), explanation: "Sheet_02 sums to 2,400." }],
        [S20, { run: await runOn("Sheet_20"), explanation: "Sheet_20 sums to 24,000." }],
      ]);

      // A draw holds what fits the result bound; report_check hands the rest out (#3972).
      let part: { task?: string; sentences?: { n: number; text: string }[] } = given;
      while (part.task && part.sentences && part.sentences.length > 0) {
        part = structured<{ task?: string; sentences?: { n: number; text: string }[] }>(
          await agent.callTool({
            name: "report_check",
            arguments: {
              mindId,
              task: part.task,
              results: part.sentences.map(({ n, text }) => ({
                n,
                verdict: "supported",
                ...bySentence.get(text),
              })),
            },
          }),
        );
      }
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
    await expect.poll(() => ends.length, UNTIL_CHECK_ENDS).toBeGreaterThan(0);
    expect(ends[0]).toEqual({
      mindId: mind.id,
      pairingId: claude.pairing.id,
      outcome: "landed",
      problem: null,
    });

    await client.settled();
    const doc = readMind(client);
    const versions = new Map((await core.listDocuments()).map((d) => [d.id, d.contentHash]));
    const states = claimSpans(doc, null).map((span) => [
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
      expect(rechecked.pageFrom).toBe(record.citation.pageFrom);
      expect(rechecked.pageTo).toBe(record.citation.pageTo);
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
    await expect.poll(() => ends.length, UNTIL_CHECK_ENDS).toBeGreaterThan(0);
    expect(ends[0]?.outcome).toBe("landed");

    await client.settled();
    const doc = readMind(client);
    expect(() => doc.check()).not.toThrow();
    expect(claimSpans(doc, null)).toHaveLength(4);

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

  // protects=#3961 Probe 1: 100 sentences with 99 valid and #57 holding an unretainable range lands the 99 in the same call, gives #57 no mark, names it back, and marks ONLY #57 not-checked (evidence-unkept) when repeated or left unrepaired on the public check path; fails_when=1 bad result blocks the other 99 or leaves broken evidence written
  it("Probe 1: lands 99 valid sentences while rejecting only #57, and marks #57 not-checked on repeat or finalize", async () => {
    const GOOD_TEXT = "Revenue reached $100 across all units.";
    const BAD_TEXT = "Costs reached $40 across all units.";
    const sentences100 = Array.from(
      { length: 100 },
      (_, i) => `Sentence ${i + 1} states fact ${i + 1}.`,
    );

    // 1. Repeat path & repair path through core.askAgent + MCP check_mind_yourself / report_check.
    const { core, dataDir } = await startAgentsCore(
      checkingModel({}, []),
      {},
      { modelSetUp: false },
    );
    try {
      const sources = await createSourceFolder();
      const [goodDoc, badDoc] = await addAndProcess(core, [
        await writeSourceFile(sources, "good.md", GOOD_TEXT),
        await writeSourceFile(sources, "bad.md", BAD_TEXT),
      ]);
      if (!goodDoc || !badDoc) throw new Error("Documents missing.");
      const folder = await core.createLibraryGroup({ name: "Probe1", description: "" });
      await core.assignDocumentGroup(goodDoc.id, folder.id);
      await core.assignDocumentGroup(badDoc.id, folder.id);
      await core.setAgentsEnabled(true);
      const { pairing, launch } = await core.connectAgent({
        name: "Claude Desktop",
        client: "claude-desktop",
        folderIds: [folder.id],
      });

      const mindRepeat = await core.createMind({ title: "Probe 1 repeat", folderId: folder.id });
      const clientRepeat = await connectToMind(core, mindRepeat.id);
      writeMind(
        clientRepeat,
        sentences100.map((s) => note(s)),
      );
      await clientRepeat.settled();

      const mindRepair = await core.createMind({ title: "Probe 1 repair", folderId: folder.id });
      const clientRepair = await connectToMind(core, mindRepair.id);
      writeMind(
        clientRepair,
        sentences100.map((s) => note(s)),
      );
      await clientRepair.settled();

      await core.askAgent({ pairingId: pairing.id, mindId: mindRepeat.id, ask: { kind: "check" } });
      await core.askAgent({ pairingId: pairing.id, mindId: mindRepair.id, ask: { kind: "check" } });
      const endedAsks: AskedCheckEnd[] = [];
      core.on("agents.askedCheckEnded", (end) => endedAsks.push(end));

      const agent = await connectLegacyAgent(launch);
      try {
        const goodPassages = structured<{ passages: { passageId: string }[] }>(
          await agent.callTool({ name: "search", arguments: { query: "Revenue reached $100" } }),
        ).passages;
        const badPassages = structured<{ passages: { passageId: string }[] }>(
          await agent.callTool({ name: "search", arguments: { query: "Costs reached $40" } }),
        ).passages;
        const minted = structured<{ citations: { cite: string | null }[] }>(
          await agent.callTool({
            name: "cite",
            arguments: {
              citations: [
                { passageId: goodPassages[0]?.passageId ?? "", quote: GOOD_TEXT },
                { passageId: badPassages[0]?.passageId ?? "", quote: BAD_TEXT },
              ],
            },
          }),
        );
        const goodToken = minted.citations[0]?.cite ?? "";
        const badToken = minted.citations[1]?.cite ?? "";
        expect(goodToken).not.toBe("");
        expect(badToken).not.toBe("");
        corruptCitationRange(dataDir, badToken, 3, null);

        // Call 1 (repeat Note): 99 valid sentences land Supported; #57 gets NO mark and is named back.
        const givenRepeat = structured<{ task: string; sentences: { n: number }[] }>(
          await agent.callTool({
            name: "check_mind_yourself",
            arguments: { mindId: mindRepeat.id },
          }),
        );
        expect(givenRepeat.sentences).toHaveLength(100);
        const all100 = givenRepeat.sentences.map(({ n }) => ({
          n,
          verdict: "supported",
          cites: [n === 57 ? badToken : goodToken],
          explanation: "Supported.",
        }));
        const first = structured<{ marked: number; unconfirmed: number[]; next: string | null }>(
          await agent.callTool({
            name: "report_check",
            arguments: { mindId: mindRepeat.id, task: givenRepeat.task, results: all100 },
          }),
        );
        expect(first.marked).toBe(99);
        expect(first.unconfirmed).toEqual([57]);
        expect(first.next).toContain("57");

        await clientRepeat.settled();
        const afterFirst = markedSentences(clientRepeat.blocks);
        expect(afterFirst).toHaveLength(99);
        expect(afterFirst.some((m) => m.check.text.startsWith("Sentence 57 "))).toBe(false);

        // Call 2: repeating #57 with the same unretainable citation ends ONLY #57 as not-checked (evidence-unkept).
        const second = structured<{ marked: number; unconfirmed: number[]; next: string | null }>(
          await agent.callTool({
            name: "report_check",
            arguments: {
              mindId: mindRepeat.id,
              task: givenRepeat.task,
              results: [
                { n: 57, verdict: "supported", cites: [badToken], explanation: "Supported." },
              ],
            },
          }),
        );
        expect(second.marked).toBe(1);
        expect(second.unconfirmed).toEqual([]);
        expect(second.next).toContain("marked not checked");
        expect(endedAsks).toContainEqual({
          pairingId: pairing.id,
          mindId: mindRepeat.id,
          unkept: 1,
        });

        await clientRepeat.settled();
        const afterSecond = markedSentences(clientRepeat.blocks);
        expect(afterSecond).toHaveLength(100);
        const mark57 = afterSecond.find((m) => m.check.text.startsWith("Sentence 57 "));
        expect(mark57?.check.state).toBe("not-checked");
        expect(mark57?.check.reason).toBe("evidence-unkept");
        expect(mark57?.check.evidence).toBeNull();
        expect(afterSecond.filter((m) => m.check.state === "supported")).toHaveLength(99);

        // Repair path: fixing #57 on Call 2 lands all 100 as Supported.
        const givenRepair = structured<{ task: string; sentences: { n: number }[] }>(
          await agent.callTool({
            name: "check_mind_yourself",
            arguments: { mindId: mindRepair.id },
          }),
        );
        structured(
          await agent.callTool({
            name: "report_check",
            arguments: {
              mindId: mindRepair.id,
              task: givenRepair.task,
              results: givenRepair.sentences.map(({ n }) => ({
                n,
                verdict: "supported",
                cites: [n === 57 ? badToken : goodToken],
                explanation: "Supported.",
              })),
            },
          }),
        );
        const repaired = structured<{ marked: number; unconfirmed: number[]; next: string | null }>(
          await agent.callTool({
            name: "report_check",
            arguments: {
              mindId: mindRepair.id,
              task: givenRepair.task,
              results: [
                { n: 57, verdict: "supported", cites: [goodToken], explanation: "Supported." },
              ],
            },
          }),
        );
        expect(repaired.marked).toBe(1);
        expect(repaired.unconfirmed).toEqual([]);
        await clientRepair.settled();
        expect(
          markedSentences(clientRepair.blocks).filter((m) => m.check.state === "supported"),
        ).toHaveLength(100);
      } finally {
        await agent.close();
      }
    } finally {
      await core.close();
    }

    // 2. Abandoned path through public core.checkWithOwnAi: if the runner ends without repairing
    //    #57, ownRun finalizes it as not-checked (evidence-unkept) and reports unkept: 1.
    let abandonedDataDir = "";
    let abandonedRun = 0;
    const abandonedRunner = makeRunner(async (agent, request) => {
      abandonedRun++;
      if (abandonedRun > 1) {
        await agent.close();
        return { kind: "finished", reply: "Abandoned." };
      }
      const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
      const goodPassages = structured<{ passages: { passageId: string }[] }>(
        await agent.callTool({ name: "search", arguments: { query: "Revenue reached $100" } }),
      ).passages;
      const badPassages = structured<{ passages: { passageId: string }[] }>(
        await agent.callTool({ name: "search", arguments: { query: "Costs reached $40" } }),
      ).passages;
      const minted = structured<{ citations: { cite: string | null }[] }>(
        await agent.callTool({
          name: "cite",
          arguments: {
            citations: [
              { passageId: goodPassages[0]?.passageId ?? "", quote: GOOD_TEXT },
              { passageId: badPassages[0]?.passageId ?? "", quote: BAD_TEXT },
            ],
          },
        }),
      );
      const goodToken = minted.citations[0]?.cite ?? "";
      const badToken = minted.citations[1]?.cite ?? "";
      corruptCitationRange(abandonedDataDir, badToken, 3, null);

      const given = structured<{ task: string; sentences: { n: number; text: string }[] }>(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
      );
      // Report sentence 1 with goodToken and sentence 2 with badToken, then exit without repairing #2.
      structured(
        await agent.callTool({
          name: "report_check",
          arguments: {
            mindId,
            task: given.task,
            results: given.sentences.map(({ n, text }) => ({
              n,
              verdict: "supported",
              cites: [text.includes("Sentence 2") ? badToken : goodToken],
              explanation: "Supported.",
            })),
          },
        }),
      );
      await agent.close();
      return { kind: "finished", reply: "Done." };
    });

    const abandoned = await startAgentsCore(
      checkingModel({}, []),
      { ownAi: abandonedRunner },
      { modelSetUp: false },
    );
    abandonedDataDir = abandoned.dataDir;
    try {
      const sources = await createSourceFolder();
      const [goodDoc, badDoc] = await addAndProcess(abandoned.core, [
        await writeSourceFile(sources, "good.md", GOOD_TEXT),
        await writeSourceFile(sources, "bad.md", BAD_TEXT),
      ]);
      if (!goodDoc || !badDoc) throw new Error("Documents missing.");
      const folder = await abandoned.core.createLibraryGroup({ name: "Abandon", description: "" });
      await abandoned.core.assignDocumentGroup(goodDoc.id, folder.id);
      await abandoned.core.assignDocumentGroup(badDoc.id, folder.id);
      await abandoned.core.setAgentsEnabled(true);
      const { pairing } = await abandoned.core.connectAgent({
        name: "Claude Code",
        client: "claude-code",
        folderIds: [folder.id],
        propose: false,
      });
      const mind = await abandoned.core.createMind({ title: "Abandoned", folderId: folder.id });
      const client = await connectToMind(abandoned.core, mind.id);
      writeMind(client, [note("Sentence 1 states fact 1."), note("Sentence 2 states fact 2.")]);
      await client.settled();

      const ends: OwnAiCheckEnd[] = [];
      abandoned.core.on("agents.ownCheck", (end) => ends.push(end));
      await abandoned.core.checkWithOwnAi(mind.id);
      await expect.poll(() => ends.length, UNTIL_CHECK_ENDS).toBeGreaterThan(0);

      expect(ends[0]).toEqual({
        mindId: mind.id,
        pairingId: pairing.id,
        outcome: "landed",
        problem: null,
        unkept: 1,
      });
      await client.settled();
      const marks = markedSentences(client.blocks);
      const finalized2 = marks.find((m) => m.check.text === "Sentence 2 states fact 2.");
      expect(finalized2?.check.state).toBe("not-checked");
      expect(finalized2?.check.reason).toBe("evidence-unkept");
      expect(finalized2?.check.evidence).toBeNull();
    } finally {
      await abandoned.core.close();
    }
  });

  it("holds a workbook report for its unread sheet parts without counting it, then ends the asked check once with its unkept sentence", async () => {
    const QUOTE = "Revenue was £45,000,000 in FY24.";
    const sources = await createSourceFolder();
    const { core, dataDir } = await startAgentsCore(
      checkingModel({}, []),
      { canvasFiles: createCanvasFiles(join(sources, "canvases")) },
      { modelSetUp: false },
    );
    try {
      const [doc] = await addAndProcess(core, [
        await writeSourceFile(sources, "Rev.md", `# Ref\n\n${QUOTE}\n`),
      ]);
      if (!doc) throw new Error("Document missing.");
      const folder = await core.createLibraryGroup({ name: "Workbook", description: "" });
      await core.assignDocumentGroup(doc.id, folder.id);
      await core.setAgentsEnabled(true);
      const { pairing, launch } = await core.connectAgent({
        name: "Claude Code",
        folderIds: [folder.id],
        propose: true,
      });
      const path = join(sources, "parts.xlsx");
      await writeFile(
        path,
        xlsxOf([
          {
            name: "PL",
            rows: [
              ["Line item", "Amount"],
              ["Revenue", 45000],
              ...Array.from({ length: 300 }, (_, r) => [
                `Commentary row ${r + 1}: ${"c".repeat(80)}`,
                "",
              ]),
              ["Units", "£ thousands"],
            ],
          },
        ]),
      );
      const endedAsks: AskedCheckEnd[] = [];
      core.on("agents.askedCheckEnded", (end) => endedAsks.push(end));
      const agent = await connectLegacyAgent(launch);
      try {
        const { mindId } = structured<{ mindId: string }>(
          await agent.callTool({ name: "hand_over_file", arguments: { path } }),
        );
        const passageId =
          structured<{ passages: { passageId: string }[] }>(
            await agent.callTool({ name: "search", arguments: { query: "Revenue FY24" } }),
          ).passages[0]?.passageId ?? "";
        const badCite =
          structured<{ citations: { cite: string | null }[] }>(
            await agent.callTool({
              name: "cite",
              arguments: { citations: [{ passageId, quote: QUOTE }] },
            }),
          ).citations[0]?.cite ?? "";
        expect(badCite).not.toBe("");
        corruptCitationRange(dataDir, badCite, 3, null);
        await core.askAgent({ pairingId: pairing.id, mindId, ask: { kind: "check" } });

        interface Drawn {
          task: string;
          sentences: { n: number; cell?: string }[];
          sheetsNext?: number;
        }
        const draw = async () =>
          structured<Drawn>(
            await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
          );
        const readSheets = async (from: number | undefined) => {
          for (let cursor = from; cursor !== undefined; ) {
            cursor = structured<Drawn>(
              await agent.callTool({
                name: "check_mind_yourself",
                arguments: { mindId, sheetsFrom: cursor },
              }),
            ).sheetsNext;
          }
        };
        const report = async (part: Drawn) =>
          structured<{ marked: number; unconfirmed: number[]; next: string | null }>(
            await agent.callTool({
              name: "report_check",
              arguments: {
                mindId,
                task: part.task,
                results: part.sentences.map(({ n, cell }) =>
                  cell === "PL!B2"
                    ? { n, verdict: "supported", cites: [badCite] }
                    : { n, verdict: "nothing to check" },
                ),
              },
            }),
          );

        const first = await draw();
        expect(first.sheetsNext).toBeDefined();
        const revenue = first.sentences.find((each) => each.cell === "PL!B2");
        if (!revenue) throw new Error("Missing PL!B2.");
        for (const held of [await report(first), await report(first)]) {
          expect(held.marked).toBe(0);
          expect(held.next).toContain(`sheetsFrom: ${first.sheetsNext}`);
        }
        expect(endedAsks).toEqual([]);
        await readSheets(first.sheetsNext);
        expect((await report(first)).unconfirmed).toEqual([revenue.n]);
        const unkept = await report(first);
        expect(unkept.unconfirmed).toEqual([]);
        expect(unkept.next).toContain("marked not checked");

        let parts = 1;
        while (endedAsks.length === 0) {
          const part = await draw();
          expect(part.sentences.length).toBeGreaterThan(0);
          expect(part.sentences.some(({ cell }) => cell === "PL!B2")).toBe(false);
          await readSheets(part.sheetsNext);
          expect((await report(part)).unconfirmed).toEqual([]);
          parts += 1;
        }
        expect(parts).toBeGreaterThan(2);
        expect(endedAsks).toEqual([{ pairingId: pairing.id, mindId, unkept: 1 }]);
      } finally {
        await agent.close();
      }
    } finally {
      await core.close();
    }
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
    await expect.poll(() => ends.length, UNTIL_CHECK_ENDS).toBe(1);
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
    await expect.poll(() => ends.length, UNTIL_CHECK_ENDS).toBe(2);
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
    await expect.poll(() => ends.length, UNTIL_CHECK_ENDS).toBe(3);
    expect(ends[2]?.outcome).toBe("landed");
    await client.settled();
    const healed12 = markedSentences(client.blocks).find((m) => m.check.text === "Fact 12 is 111.");
    expect(healed12?.check.evidence?.pageFrom).toBe(1);
    expect(healed12?.check.evidence?.pageTo).toBe(1);
  });

  // protects=#3961 items 3 & 6 (per-sentence resets): success on that sentence, a different reason on that sentence, or a new run resets its count, while a report on another sentence leaves it untouched, all via the public check path; fails_when=an intervening report on another sentence wipes a sentence's history, or success/different reason/new run fails to reset it
  it("resets per-sentence repeated-refusal counts on success, different reason, or new run while keeping other sentences untouched", async () => {
    const GOOD_TEXT = "Alpha revenue was $100.";
    const INCOMPLETE_TEXT = "Beta costs were $40.";
    const ZERO_TEXT = "Gamma margin was $60.";

    const { core, dataDir } = await startAgentsCore(
      checkingModel({}, []),
      {},
      { modelSetUp: false },
    );
    try {
      const sources = await createSourceFolder();
      const [goodDoc, incompleteDoc, zeroDoc] = await addAndProcess(core, [
        await writeSourceFile(sources, "good.md", GOOD_TEXT),
        await writeSourceFile(sources, "incomplete.md", INCOMPLETE_TEXT),
        await writeSourceFile(sources, "zero.md", ZERO_TEXT),
      ]);
      if (!goodDoc || !incompleteDoc || !zeroDoc) throw new Error("Documents missing.");
      const folder = await core.createLibraryGroup({ name: "ResetChecks", description: "" });
      await core.assignDocumentGroup(goodDoc.id, folder.id);
      await core.assignDocumentGroup(incompleteDoc.id, folder.id);
      await core.assignDocumentGroup(zeroDoc.id, folder.id);
      await core.setAgentsEnabled(true);
      const { pairing, launch } = await core.connectAgent({
        name: "Claude Desktop",
        client: "claude-desktop",
        folderIds: [folder.id],
      });

      const mind = await core.createMind({ title: "Reset note", folderId: folder.id });
      const client = await connectToMind(core, mind.id);
      writeMind(client, [
        note("Sentence 1 states fact 1."),
        note("Sentence 2 states fact 2."),
        note("Sentence 3 states fact 3."),
      ]);
      await client.settled();

      await core.askAgent({ pairingId: pairing.id, mindId: mind.id, ask: { kind: "check" } });
      const agent = await connectLegacyAgent(launch);
      try {
        const pGood = structured<{ passages: { passageId: string }[] }>(
          await agent.callTool({ name: "search", arguments: { query: "Alpha revenue" } }),
        ).passages[0]?.passageId;
        const pInc = structured<{ passages: { passageId: string }[] }>(
          await agent.callTool({ name: "search", arguments: { query: "Beta costs" } }),
        ).passages[0]?.passageId;
        const pZero = structured<{ passages: { passageId: string }[] }>(
          await agent.callTool({ name: "search", arguments: { query: "Gamma margin" } }),
        ).passages[0]?.passageId;
        const minted = structured<{ citations: { cite: string | null }[] }>(
          await agent.callTool({
            name: "cite",
            arguments: {
              citations: [
                { passageId: pGood ?? "", quote: GOOD_TEXT },
                { passageId: pInc ?? "", quote: INCOMPLETE_TEXT },
                { passageId: pZero ?? "", quote: ZERO_TEXT },
              ],
            },
          }),
        );
        const goodToken = minted.citations[0]?.cite ?? "";
        const incompleteToken = minted.citations[1]?.cite ?? "";
        const zeroToken = minted.citations[2]?.cite ?? "";
        corruptCitationRange(dataDir, incompleteToken, 3, null);
        // Set zeroDoc's page and citation to 0..0 so rawEvidenceProblem sees a distinct reason ("invalid-units").
        const db = openDatabase(join(dataDir, DATABASE_FILE));
        try {
          db.run("UPDATE document_pages SET page = 0 WHERE document_id = ?", [zeroDoc.id]);
        } finally {
          db.close();
        }
        corruptCitationRange(dataDir, zeroToken, 0, 0);

        const given1 = structured<{ task: string }>(
          await agent.callTool({ name: "check_mind_yourself", arguments: { mindId: mind.id } }),
        );
        const report = async (task: string, n: number, token: string) =>
          structured<{ marked: number; unconfirmed: number[]; next: string | null }>(
            await agent.callTool({
              name: "report_check",
              arguments: {
                mindId: mind.id,
                task,
                results: [{ n, verdict: "supported", cites: [token], explanation: "Supported." }],
              },
            }),
          );

        // 1. Success on the SAME sentence resets: #1 incomplete -> #1 good -> #1 incomplete stays unconfirmed.
        const a1 = await report(given1.task, 1, incompleteToken);
        expect(a1.unconfirmed).toEqual([1]);
        const a2 = await report(given1.task, 1, goodToken);
        expect(a2.marked).toBe(1);
        const a3 = await report(given1.task, 1, incompleteToken);
        expect(a3.unconfirmed).toEqual([1]);

        // 2. Different sentence in between does NOT reset #1: #1 incomplete (a3) -> #3 incomplete -> #1 incomplete ends #1.
        const b1 = await report(given1.task, 3, incompleteToken);
        expect(b1.unconfirmed).toEqual([3]);
        const b2 = await report(given1.task, 1, incompleteToken);
        expect(b2.unconfirmed).toEqual([]);
        expect(b2.next).toContain("marked not checked");

        // 3. Different reason on the same sentence resets: #2 zero (invalid-units) -> #2 incomplete (incomplete-units) -> #2 incomplete ends #2.
        const c0 = await report(given1.task, 2, zeroToken);
        expect(c0.unconfirmed).toEqual([2]);
        const c1 = await report(given1.task, 2, incompleteToken);
        expect(c1.unconfirmed).toEqual([2]);
        const c2 = await report(given1.task, 2, incompleteToken);
        expect(c2.unconfirmed).toEqual([]);
        expect(c2.next).toContain("marked not checked");

        // 4. Starting a fresh check run resets #3's earlier incomplete refusal.
        await core.askAgent({ pairingId: pairing.id, mindId: mind.id, ask: { kind: "check" } });
        const given2 = structured<{ task: string }>(
          await agent.callTool({
            name: "check_mind_yourself",
            arguments: { mindId: mind.id, again: true },
          }),
        );
        const d1 = await report(given2.task, 3, incompleteToken);
        expect(d1.unconfirmed).toEqual([3]);
      } finally {
        await agent.close();
      }
    } finally {
      await core.close();
    }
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
    await expect.poll(() => ends.length, UNTIL_CHECK_ENDS).toBeGreaterThan(0);

    expect(reportAttempts).toBe(2);
    expect(errors[1]).toContain(translate("en", "agents.problem.repeated"));
    expect(ends[0]).toEqual({
      mindId: mind.id,
      pairingId: claude.pairing.id,
      outcome: "failed",
      problem: "failed",
    });

    await client.settled();
    const pmDoc = readMind(client);
    expect(claimSpans(pmDoc, null)).toHaveLength(0);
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
    await expect.poll(() => ends.length, UNTIL_CHECK_ENDS).toBeGreaterThan(0);

    expect(secondBatchAttempts).toBe(2);
    expect(ends[0]).toEqual({
      mindId: mind.id,
      pairingId: claude.pairing.id,
      outcome: "failed",
      problem: "partly-checked",
      unkept: 1,
    });

    await client.settled();
    const pmDoc = readMind(client);
    expect(claimSpans(pmDoc, null)).toHaveLength(1);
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
    expect(stage).toEqual({
      kind: "partly-checked",
      at: health.checkedAt,
      edited: 0,
      sentences: 1,
    });
    if (stage === null) throw new Error("No stage.");
    expect(cardHeadWords(stage, (key) => translate("en", key), "en").words).toBe("Partly checked");
    expect(cardHeadWords(stage, (key) => translate("zh-CN", key), "zh-CN").words).toBe(
      "部分已核对",
    );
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
          results: given2.sentences.map((s) =>
            s.text === "Persistent"
              ? { n: s.n, verdict: "nothing to check" }
              : { n: s.n, verdict: "supported", cites: [citations[0]?.cite ?? ""] },
          ),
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
    const { promise: runner1Done, resolve: releaseRunner2 } = Promise.withResolvers<void>();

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
    await expect.poll(() => ends.length, UNTIL_CHECK_ENDS).toBeGreaterThan(0);

    expect(runnerIndex).toBeGreaterThanOrEqual(2);
    expect(runner1Attempts).toBe(2);
    expect(runner2Aborted).toBe(false);
    expect(runner2Marked).toBeGreaterThan(0);
    // Runner 1 hit a repeated refusal on its 3-sentence batch while Runner 2 landed the other 17:
    // ends partly checked with the exact unchecked count (3).
    expect(ends[0]).toEqual({
      mindId: mind.id,
      pairingId: ends[0]?.pairingId,
      outcome: "failed",
      problem: "partly-checked",
      unkept: 3,
    });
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

      const one = translate(lang, "agents.ownCheck.problem.evidence-unkept.one");
      const many = translate(lang, "agents.ownCheck.problem.evidence-unkept.many", { count: "3" });
      const refused = translate(lang, "agents.ownCheck.problem.refused");
      const changed = translate(lang, "agents.ownCheck.problem.changed", { agent: "Claude" });
      const reason = translate(lang, "claim.reason.evidence-unkept");
      const tryAgain = translate(lang, "agents.asked.tryAgain");
      expect(one).toContain("IncarnaMind");
      expect(many).toContain("3");
      expect(one).not.toContain("{agent}");
      expect(many).not.toContain("{agent}");
      expect(refused).not.toContain(lang === "en" ? "evidence" : "依据");
      expect(changed).not.toContain(lang === "en" ? "evidence" : "依据");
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
        cause: "changed",
      });
    } finally {
      await agent.close();
    }
  });

  // protects=#3961 blocker (a) & item 4: stored legacy marks with non-positive ranges (0..0) — both top-level and inside malformed `parts` — and a stored part whose Unit is an object skip only the invalid entries in retainEvidenceOn, log checks.retainEvidence.skipped with markId and range, and still retain evidence for a later Supported mark citing a new version; fails_when=0..0 or an object Unit throws for the whole list, skips logging markId/range, or leaves the new version unretained
  it("retains evidence for a new Supported mark even when the Note holds legacy 0..0 marks or a mark whose Unit is an object", async () => {
    const dataDir = await createTempDataFolder();
    const skippedLogs: Record<string, unknown>[] = [];
    const log = {
      info: () => undefined,
      warn: (event: string, data?: Record<string, unknown>) => {
        if (event === "checks.retainEvidence.skipped") skippedLogs.push(data ?? {});
      },
      error: () => undefined,
    };
    const core = startCore(dataDir, { log, agents: await agentsAdapter(dataDir) });
    try {
      const sources = await createSourceFolder();
      const docPath = await writeSourceFile(sources, "report.md", "Revenue was $100.");
      const [doc] = await addAndProcess(core, [docPath]);
      if (!doc?.contentHash) throw new Error("Document missing.");
      const oldHash = doc.contentHash;

      const folder = await core.createLibraryGroup({ name: "LegacyZero", description: "" });
      await core.assignDocumentGroup(doc.id, folder.id);
      await core.setAgentsEnabled(true);
      const { pairing, launch } = await core.connectAgent({
        name: "Claude Desktop",
        client: "claude-desktop",
        folderIds: [folder.id],
      });

      const mind = await core.createMind({ title: "Legacy zero mark", folderId: folder.id });
      const client = await connectToMind(core, mind.id);
      writeMind(client, [
        note("Old claim on zero range."),
        note("Old parts claim on zero range."),
        note("Old parts claim on an object Unit."),
        note("Revenue was $200."),
      ]);
      await client.settled();

      // Inject a top-level legacy 0..0 mark (paragraph 1), a `parts`-based 0..0 mark (paragraph 2)
      // and a `parts`-based mark whose first Unit can't even be turned into text (paragraph 3).
      client.doc.transact(() => {
        const firstBlock = client.blocks.get(0);
        const secondBlock = client.blocks.get(1);
        const thirdBlock = client.blocks.get(2);
        if (
          !(firstBlock instanceof Y.XmlElement) ||
          !(secondBlock instanceof Y.XmlElement) ||
          !(thirdBlock instanceof Y.XmlElement)
        ) {
          throw new Error("Expected blocks missing.");
        }
        const legacyMark: ClaimCheckAttributes = {
          id: "legacy-zero-mark",
          request: "req-legacy",
          action: "check-against-documents",
          state: "supported",
          reason: null,
          detail: null,
          providerId: null,
          modelId: "Legacy",
          text: "Old claim on zero range.",
          evidence: {
            passageId: "p-legacy",
            documentId: doc.id,
            documentName: doc.name,
            contentHash: oldHash,
            pageFrom: 0,
            pageTo: 0,
            location: null,
            quote: "Revenue was $100.",
            check: "found",
            checkReason: null,
          },
          says: null,
          unsupported: null,
          calculation: null,
          citedCaseUnchecked: false,
          citedCaseFound: false,
          scope: { folderId: folder.id, widened: false },
          versions: [{ documentId: doc.id, contentHash: oldHash }],
          excluded: [],
          checkedAt: "2026-01-01T00:00:00.000Z",
        };
        markSentence(firstBlock, 0, "Old claim on zero range.".length, legacyMark);

        const partsZeroMark: ClaimCheckAttributes = {
          ...legacyMark,
          id: "legacy-parts-zero-mark",
          text: "Old parts claim on zero range.",
          evidence: null,
          parts: [
            {
              kind: "fact",
              span: { start: 0, end: "Old parts claim on zero range.".length },
              verdict: "supported",
              evidence: [
                {
                  passageId: "p-legacy-parts",
                  documentId: doc.id,
                  documentName: doc.name,
                  contentHash: oldHash,
                  pageFrom: 0,
                  pageTo: 0,
                  location: null,
                  quote: "Revenue was $100.",
                  check: "found",
                  checkReason: null,
                },
              ],
              says: null,
              unsupported: null,
              calculation: null,
              reason: null,
              detail: null,
              citedCaseUnchecked: false,
              citedCaseFound: false,
              versions: [{ documentId: doc.id, contentHash: oldHash }],
              excluded: [],
            },
          ],
        };
        markSentence(secondBlock, 0, "Old parts claim on zero range.".length, partsZeroMark);

        const unitWithoutText: unknown = { toString: null };
        const [zeroPart] = partsZeroMark.parts ?? [];
        const [zeroEvidence] = zeroPart?.evidence ?? [];
        if (!zeroPart || !zeroEvidence) throw new Error("Legacy part missing.");
        markSentence(thirdBlock, 0, "Old parts claim on an object Unit.".length, {
          ...partsZeroMark,
          id: "legacy-object-unit-mark",
          text: "Old parts claim on an object Unit.",
          parts: [
            {
              ...zeroPart,
              span: { start: 0, end: "Old parts claim on an object Unit.".length },
              evidence: [{ ...zeroEvidence, pageFrom: unitWithoutText as number }],
            },
          ],
        });
      });
      await client.settled();

      // Update the document to a NEW version and advance mtime so same-size rewrite is reconciled.
      await writeFile(docPath, "Revenue was $200.");
      const bumped = new Date(Date.now() + 5_000);
      await utimes(docPath, bumped, bumped);
      await core.reconcileDocuments();
      await waitForDocuments(core, (docs) => {
        const now = docs.find((d) => d.id === doc.id);
        expect(now?.status).toBe("ready");
        expect(now?.contentHash).not.toBe(oldHash);
      });
      const updated = (await core.listDocuments()).find((d) => d.id === doc.id);
      const newHash = updated?.contentHash ?? "";
      expect(newHash).not.toBe("");
      expect(newHash).not.toBe(oldHash);

      await core.askAgent({ pairingId: pairing.id, mindId: mind.id, ask: { kind: "check" } });
      const agent = await connectLegacyAgent(launch);
      try {
        const given = structured<{ task: string; sentences: { n: number; text: string }[] }>(
          await agent.callTool({ name: "check_mind_yourself", arguments: { mindId: mind.id } }),
        );
        const s3 = given.sentences.find((s) => s.text === "Revenue was $200.");
        expect(s3).toBeDefined();
        const { passages } = structured<{ passages: { passageId: string }[] }>(
          await agent.callTool({ name: "search", arguments: { query: "Revenue $200" } }),
        );
        const { citations } = structured<{ citations: { cite: string | null }[] }>(
          await agent.callTool({
            name: "cite",
            arguments: {
              citations: [{ passageId: passages[0]?.passageId ?? "", quote: "Revenue was $200." }],
            },
          }),
        );
        const rep = structured<{ marked: number }>(
          await agent.callTool({
            name: "report_check",
            arguments: {
              mindId: mind.id,
              task: given.task,
              results: [{ n: s3?.n, verdict: "supported", cites: [citations[0]?.cite ?? ""] }],
            },
          }),
        );
        expect(rep.marked).toBe(1);
      } finally {
        await agent.close();
      }

      const db = openDatabase(join(dataDir, DATABASE_FILE));
      try {
        const keptHashes = db
          .all<{ content_hash: string }>(
            "SELECT content_hash FROM retained_versions WHERE kind = 'check-result' AND owner_id = ? AND deleted_at IS NULL",
            [mind.id],
          )
          .map((row) => row.content_hash);
        expect(keptHashes).toContain(newHash);
      } finally {
        db.close();
      }
      expect(skippedLogs).toContainEqual(
        expect.objectContaining({
          mindId: mind.id,
          markId: "legacy-zero-mark",
          documentId: doc.id,
          pageFrom: 0,
          pageTo: 0,
          reason: expect.any(String),
        }),
      );
      expect(skippedLogs).toContainEqual(
        expect.objectContaining({
          mindId: mind.id,
          markId: "legacy-parts-zero-mark",
          documentId: doc.id,
          pageFrom: 0,
          pageTo: 0,
          reason: expect.any(String),
        }),
      );
      expect(skippedLogs).toContainEqual(
        expect.objectContaining({
          mindId: mind.id,
          markId: "legacy-object-unit-mark",
          documentId: doc.id,
          pageFrom: "[object]",
          pageTo: 0,
          reason: expect.any(String),
        }),
      );
    } finally {
      await core.close();
    }
  });

  // protects=#3961: Units past the safe integer range, 2**53+2 or 1e308, read as malformed and cost only their own sentence: they are never retained, a stored mark citing them never stops a later verdict on its Note from landing Supported, and a part citing 1e308 reads as a malformed part; fails_when=the unsafe Unit is retained, a later verdict on the Note is refused, or the 1e308 part reads as a whole Supported part
  it.each([
    { unit: 2 ** 53 + 2, inPart: false },
    { unit: 1e308, inPart: true },
  ])("keeps a stored Unit of $unit to its own sentence", async ({ unit, inPart }) => {
    const GOOD = "Revenue was $100.";
    const DAMAGED = "Old claim past the safe range.";
    const dataDir = await createTempDataFolder();
    const skippedLogs: Record<string, unknown>[] = [];
    const log = {
      info: () => undefined,
      warn: (event: string, data?: Record<string, unknown>) => {
        if (event === "checks.retainEvidence.skipped") skippedLogs.push(data ?? {});
      },
      error: () => undefined,
    };
    const core = startCore(dataDir, { log, agents: await agentsAdapter(dataDir) });
    try {
      const sources = await createSourceFolder();
      const [good] = await addAndProcess(core, [await writeSourceFile(sources, "good.md", GOOD)]);
      if (!good?.contentHash) throw new Error("Document missing.");
      const folder = await core.createLibraryGroup({ name: "UnsafeUnits", description: "" });
      await core.assignDocumentGroup(good.id, folder.id);
      await core.setAgentsEnabled(true);
      const { pairing, launch } = await core.connectAgent({
        name: "Claude Desktop",
        client: "claude-desktop",
        folderIds: [folder.id],
      });
      const mind = await core.createMind({ title: "Unsafe Unit", folderId: folder.id });
      const client = await connectToMind(core, mind.id);
      writeMind(client, [note("Opening line of the Note."), note(DAMAGED), note(GOOD)]);
      await client.settled();

      const evidence = {
        passageId: "p-unsafe",
        documentId: good.id,
        documentName: good.name,
        contentHash: good.contentHash,
        pageFrom: unit,
        pageTo: unit,
        location: null,
        quote: GOOD,
        check: "found" as const,
        checkReason: null,
      };
      client.doc.transact(() => {
        const block = client.blocks.get(1);
        if (!(block instanceof Y.XmlElement)) throw new Error("Block missing.");
        markSentence(block, 0, DAMAGED.length, {
          id: "unsafe-unit-mark",
          request: "req-unsafe",
          action: "check-against-documents",
          state: "supported",
          reason: null,
          detail: null,
          providerId: null,
          modelId: "Legacy",
          text: DAMAGED,
          evidence: inPart ? null : evidence,
          says: null,
          unsupported: null,
          calculation: null,
          citedCaseUnchecked: false,
          citedCaseFound: false,
          scope: { folderId: folder.id, widened: false },
          versions: [{ documentId: good.id, contentHash: good.contentHash ?? "" }],
          excluded: [],
          checkedAt: "2026-01-01T00:00:00.000Z",
          ...(inPart && {
            parts: [
              {
                kind: "fact" as const,
                span: { start: 0, end: DAMAGED.length },
                verdict: "supported" as const,
                evidence: [evidence],
                says: null,
                unsupported: null,
                calculation: null,
                reason: null,
                detail: null,
                citedCaseUnchecked: false,
                citedCaseFound: false,
                versions: [{ documentId: good.id, contentHash: good.contentHash ?? "" }],
                excluded: [],
              },
            ],
          }),
        });
      });
      await client.settled();

      await core.askAgent({ pairingId: pairing.id, mindId: mind.id, ask: { kind: "check" } });
      const agent = await connectLegacyAgent(launch);
      try {
        const { passages } = structured<{ passages: { passageId: string }[] }>(
          await agent.callTool({ name: "search", arguments: { query: "Revenue $100" } }),
        );
        const goodCite =
          structured<{ citations: { cite: string | null }[] }>(
            await agent.callTool({
              name: "cite",
              arguments: { citations: [{ passageId: passages[0]?.passageId ?? "", quote: GOOD }] },
            }),
          ).citations[0]?.cite ?? "";
        const given = structured<{ task: string; sentences: { n: number; text: string }[] }>(
          await agent.callTool({ name: "check_mind_yourself", arguments: { mindId: mind.id } }),
        );
        const landed = structured<{ unconfirmed: number[] }>(
          await agent.callTool({
            name: "report_check",
            arguments: {
              mindId: mind.id,
              task: given.task,
              results: [
                {
                  n: given.sentences.find(({ text }) => text === GOOD)?.n,
                  verdict: "supported",
                  cites: [goodCite],
                },
              ],
            },
          }),
        );
        expect(landed.unconfirmed).toEqual([]);
      } finally {
        await agent.close();
      }
      await client.settled();
      const marks = markedSentences(client.blocks);
      expect(marks.find(({ check }) => check.text === GOOD)?.check.state).toBe("supported");
      if (inPart) {
        expect(marks.find(({ check }) => check.text === DAMAGED)?.partsComplete).toBe(false);
      }
      expect(skippedLogs).toContainEqual(
        expect.objectContaining({ mindId: mind.id, markId: "unsafe-unit-mark" }),
      );
      const db = openDatabase(join(dataDir, DATABASE_FILE));
      try {
        const rows = (where: string) =>
          db.all<{ id: string }>(
            `SELECT id FROM retained_versions WHERE owner_id = ? AND deleted_at IS NULL AND ${where}`,
            [mind.id, Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER],
          );
        expect(rows("(page_from > ? OR page_to > ?)")).toEqual([]);
        expect(rows("(page_from <= ? AND page_to <= ? OR page_from IS NULL)")).not.toEqual([]);
      } finally {
        db.close();
      }
    } finally {
      await core.close();
    }
  });

  // protects=#3961 blocker (b) & item 5: through the real public core + retention path, if retaining evidence fails for sentence #5 in a batch of 10, the other 9 land Supported with kept evidence, #5 lands not-checked (evidence-unkept) without throwing, AI sees marked: 10 with next naming #5 not checked, and User activity counts 9 checked results (not 10); fails_when=#5 lands Supported without kept evidence, report throws, or User activity says 10 were checked
  it("keeps evidence before writing marks so a single failing retain in a batch of 10 lands only that sentence not-checked without throwing", async () => {
    const { core, dataDir } = await startAgentsCore(
      checkingModel({}, []),
      {},
      { modelSetUp: false },
    );
    try {
      const sources = await createSourceFolder();
      const docPaths = await Promise.all(
        Array.from({ length: 10 }, (_, i) =>
          writeSourceFile(
            sources,
            `fact-${i + 1}.md`,
            `UniqueFact${i + 1} equals ${(i + 1) * 100}.`,
          ),
        ),
      );
      const docs = await addAndProcess(core, docPaths);
      expect(docs).toHaveLength(10);
      const doc5 = docs[4];
      if (!doc5) throw new Error("Doc 5 missing.");

      const folder = await core.createLibraryGroup({ name: "KeepBeforeWrite", description: "" });
      for (const doc of docs) await core.assignDocumentGroup(doc.id, folder.id);
      await core.setAgentsEnabled(true);
      const { pairing, launch } = await core.connectAgent({
        name: "Claude Desktop",
        client: "claude-desktop",
        folderIds: [folder.id],
      });

      const mind = await core.createMind({ title: "Ten facts", folderId: folder.id });
      const client = await connectToMind(core, mind.id);
      writeMind(
        client,
        Array.from({ length: 10 }, (_, i) => note(`UniqueFact${i + 1} equals ${(i + 1) * 100}.`)),
      );
      await client.settled();

      await core.askAgent({ pairingId: pairing.id, mindId: mind.id, ask: { kind: "check" } });
      const endedAsks: AskedCheckEnd[] = [];
      core.on("agents.askedCheckEnded", (end) => endedAsks.push(end));

      // Install a real SQLite trigger on retained_versions that rejects ONLY doc5.
      const triggerDb = openDatabase(join(dataDir, DATABASE_FILE));
      try {
        triggerDb.run(
          `CREATE TRIGGER fail_retain_doc5 BEFORE INSERT ON retained_versions
           WHEN NEW.document_id = '${doc5.id}'
           BEGIN
             SELECT RAISE(ABORT, 'Simulated retain failure on doc 5');
           END`,
        );
      } finally {
        triggerDb.close();
      }

      const agent = await connectLegacyAgent(launch);
      try {
        const given = structured<{ task: string; sentences: { n: number; text: string }[] }>(
          await agent.callTool({ name: "check_mind_yourself", arguments: { mindId: mind.id } }),
        );
        expect(given.sentences).toHaveLength(10);

        const citeTokens: string[] = [];
        for (let i = 1; i <= 10; i++) {
          const text = `UniqueFact${i} equals ${i * 100}.`;
          const { passages } = structured<{ passages: { passageId: string }[] }>(
            await agent.callTool({ name: "search", arguments: { query: `UniqueFact${i}` } }),
          );
          const { citations } = structured<{ citations: { cite: string | null }[] }>(
            await agent.callTool({
              name: "cite",
              arguments: {
                citations: [{ passageId: passages[0]?.passageId ?? "", quote: text }],
              },
            }),
          );
          citeTokens.push(citations[0]?.cite ?? "");
        }

        const rep = structured<{
          marked: number;
          unconfirmed: number[];
          next: string | null;
        }>(
          await agent.callTool({
            name: "report_check",
            arguments: {
              mindId: mind.id,
              task: given.task,
              results: given.sentences.map(({ n }, idx) => ({
                n,
                verdict: "supported",
                cites: [citeTokens[idx] ?? ""],
                explanation: `Fact ${idx + 1} matches source.`,
              })),
            },
          }),
        );
        // Item 5: AI's numeric `marked` stays 10, while `next` plainly states sentence 5 was marked not checked.
        expect(rep.marked).toBe(10);
        expect(rep.unconfirmed).toEqual([]);
        expect(rep.next).toContain("Sentence 5 was marked not checked");
        expect(rep.next).not.toContain("10 checked");
      } finally {
        await agent.close();
      }

      // User-facing activity counts only the 9 checked marks (never saying 10 when 1 wasn't checked).
      const reportActivity = (await core.listAgentActivity(pairing.id)).find(
        (each) => each.tool === "report_check",
      );
      expect(reportActivity?.count).toBe(9);
      expect(endedAsks).toContainEqual({
        pairingId: pairing.id,
        mindId: mind.id,
        unkept: 1,
      });

      await client.settled();
      const marks = markedSentences(client.blocks);
      expect(marks).toHaveLength(10);
      for (let i = 1; i <= 10; i++) {
        const mark = marks.find(({ check }) => check.text === `UniqueFact${i} equals ${i * 100}.`);
        expect(mark).toBeDefined();
        if (i === 5) {
          expect(mark?.check.state).toBe("not-checked");
          expect(mark?.check.reason).toBe("evidence-unkept");
          expect(mark?.check.evidence).toBeNull();
        } else {
          expect(mark?.check.state).toBe("supported");
        }
      }

      // Real SQLite retained_versions holds all 9 kept docs and NOT doc5.
      const verifyDb = openDatabase(join(dataDir, DATABASE_FILE));
      try {
        const retainedDocIds = new Set(
          verifyDb
            .all<{ document_id: string }>(
              "SELECT document_id FROM retained_versions WHERE kind = 'check-result' AND owner_id = ? AND deleted_at IS NULL",
              [mind.id],
            )
            .map((row) => row.document_id),
        );
        expect(retainedDocIds.has(doc5.id)).toBe(false);
        for (const doc of docs) {
          if (doc.id !== doc5.id) expect(retainedDocIds.has(doc.id)).toBe(true);
        }
      } finally {
        verifyDb.close();
      }
    } finally {
      await core.close();
    }
  });

  // protects=#3961 item 1: recheckCitation on moved spreadsheet rows below (1 Unit), at (2 Units), and above (>2 Units, rows 1000..1600) MAX_CITED_PAGES never answers found with stale rows; returns the present row (1050) when still in cited Units or not-found when shifted past pageTo; fails_when=above-limit rows return found with stale 1000..1600
  it("returns present rows or not-found when rows shift below, at, and above MAX_CITED_PAGES", async () => {
    const makeSheetRows = (prefixCount: number): (string | number)[][] => {
      const rows: (string | number)[][] = [["Item", "Code", "Amount"]];
      for (let i = 1; i <= prefixCount; i++) {
        rows.push([`Inserted-${i}`, `INS-${i}`, i]);
      }
      for (let r = 2; r <= 2000; r++) {
        rows.push([`RowItem-${r}`, `CODE-${String(r).padStart(4, "0")}`, r * 10]);
      }
      return rows;
    };

    const core = startCore(await createTempDataFolder());
    try {
      const sources = await createSourceFolder();
      const wbPath = join(sources, "shifted.xlsx");
      const originalBytes = xlsxOf([{ name: "Data", rows: makeSheetRows(0) }]);
      await writeFile(wbPath, originalBytes);
      const [wbDoc] = await addAndProcess(core, [wbPath]);
      if (!wbDoc?.contentHash) throw new Error("Workbook missing.");
      const oldHash = wbDoc.contentHash;
      const oldUnits = (await extractXlsx(originalBytes)).units;

      const unitHoldingRow = (row: number) =>
        oldUnits.find(
          (u) =>
            u.kind === "rows" &&
            u.label?.sheet === "Data" &&
            (u.label.from ?? 0) <= row &&
            (u.label.to ?? 0) >= row,
        );
      const u1000 = unitHoldingRow(1000);
      const u1600 = unitHoldingRow(1600);
      expect(u1000?.page).toBeDefined();
      expect(u1600?.page).toBeDefined();
      const page1000 = u1000?.page ?? 1;
      const page1600 = u1600?.page ?? page1000 + 5;
      expect(page1600 - page1000 + 1).toBeGreaterThan(MAX_CITED_PAGES);

      const quote = "RowItem-1000\tCODE-1000\t10000";

      // Insert 50 rows above row 1000 so RowItem-1000 moves from row 1000 to row 1050.
      await writeFile(wbPath, xlsxOf([{ name: "Data", rows: makeSheetRows(50) }]));
      await core.reconcileDocuments();
      await waitForDocuments(core, (docs) => {
        const now = docs.find((d) => d.id === wbDoc.id);
        expect(now?.status).toBe("ready");
        expect(now?.contentHash).not.toBe(oldHash);
      });

      const spans: Array<{
        label: string;
        pageFrom: number;
        pageTo: number;
        storedTo: number;
      }> = [
        {
          label: "below MAX_CITED_PAGES (1 Unit)",
          pageFrom: page1000,
          pageTo: page1000,
          storedTo: 1000,
        },
        {
          label: "at MAX_CITED_PAGES (2 Units)",
          pageFrom: page1000,
          pageTo: page1000 + MAX_CITED_PAGES - 1,
          storedTo: 1050,
        },
        {
          label: "above MAX_CITED_PAGES (rows 1000..1600)",
          pageFrom: page1000,
          pageTo: page1600,
          storedTo: 1600,
        },
      ];

      for (const span of spans) {
        const rechecked = await core.recheckCitation({
          mindId: null,
          documentId: wbDoc.id,
          contentHash: oldHash,
          quote,
          pageFrom: span.pageFrom,
          pageTo: span.pageTo,
          location: { kind: "rows", sheet: "Data", from: 1000, to: span.storedTo },
        });
        if ("keptInside" in rechecked) throw new Error("Expected CitationRecheck.");
        if (rechecked.check === "found") {
          expect(rechecked.location, span.label).toEqual({
            kind: "rows",
            sheet: "Data",
            from: 1050,
            to: 1050,
            columns: { from: 0, to: 2 },
          });
        } else {
          expect(rechecked.check, span.label).toBe("not-found");
        }
      }

      // Specifically verify the above-limit span returns present row 1050 (never stale 1000..1600).
      const aboveRecheck = await core.recheckCitation({
        mindId: null,
        documentId: wbDoc.id,
        contentHash: oldHash,
        quote,
        pageFrom: page1000,
        pageTo: page1600,
        location: { kind: "rows", sheet: "Data", from: 1000, to: 1600 },
      });
      if ("keptInside" in aboveRecheck) throw new Error("Expected CitationRecheck.");
      expect(aboveRecheck.check).toBe("found");
      expect(aboveRecheck.location).toEqual({
        kind: "rows",
        sheet: "Data",
        from: 1050,
        to: 1050,
        columns: { from: 0, to: 2 },
      });
    } finally {
      await core.close();
    }
  });

  // protects=#3961 item 4: when worker 1 hits a repeated refusal on its sentence and worker 2 exits early leaving unrelated sentences unchecked, orphan recovery still runs to judge worker 2's leftovers without retrying worker 1's refused sentence; fails_when=!anyRefused blocks orphan recovery for all runs
  it("recovers another runner's leftover sentences even after one runner hit a repeated refusal", async () => {
    const SOURCE = Array.from({ length: 20 }, (_, i) => `Metric ${i + 1} equals ${i + 100}.`).join(
      " ",
    );
    let runCount = 0;
    let recoverySawSentences = 0;
    const { promise: r1Refused, resolve: markR1Refused } = Promise.withResolvers<void>();

    const runner = makeRunner(async (agent, request) => {
      const id = ++runCount;
      const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
      const given = structured<{ task: string; sentences: { n: number; text: string }[] }>(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
      );
      if (id === 1) {
        // Worker 1 hits repeated refusal on its first sentence and gets aborted.
        const firstN = given.sentences[0]?.n ?? 1;
        for (let i = 0; i < 3 && !request.signal.aborted; i++) {
          const msg = refusal(
            await agent.callTool({
              name: "report_check",
              arguments: {
                mindId,
                task: "stale-worker-1",
                results: [{ n: firstN, verdict: "supported", cites: [] }],
              },
            }),
          );
          if (msg.includes(translate("en", "agents.problem.repeated"))) break;
        }
        markR1Refused();
        return { kind: "finished", reply: "" };
      }
      if (id === 2) {
        // Worker 2 draws its batch, waits for Worker 1's refusal, and exits early without reporting its batch!
        await r1Refused;
        return { kind: "finished", reply: "" };
      }

      // Recovery run (id >= 3) judges every remaining sentence cleanly.
      const { passages } = structured<{ passages: { passageId: string }[] }>(
        await agent.callTool({ name: "search", arguments: { query: "Metric 1 Metric 20" } }),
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
        recoverySawSentences += batch.sentences.length;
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
        if (rep.task && rep.sentences && rep.sentences.length > 0) {
          batch = { task: rep.task, sentences: rep.sentences };
        } else {
          break;
        }
      }
      return { kind: "finished", reply: "Recovered." };
    });

    const { core } = await startAgentsCore(
      checkingModel({}, []),
      { ownAi: runner },
      { modelSetUp: false },
    );
    const sources = await createSourceFolder();
    const [doc] = await addAndProcess(core, [await writeSourceFile(sources, "metrics.md", SOURCE)]);
    if (!doc) throw new Error("Doc missing.");
    const folder = await core.createLibraryGroup({ name: "OrphanRecovery", description: "" });
    await core.assignDocumentGroup(doc.id, folder.id);
    await core.setAgentsEnabled(true);
    await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [folder.id],
      propose: false,
    });
    const mind = await core.createMind({ title: "Twenty metrics", folderId: folder.id });
    const client = await connectToMind(core, mind.id);
    writeMind(
      client,
      Array.from({ length: 20 }, (_, i) => note(`Metric ${i + 1} equals ${i + 100}.`)),
    );
    await client.settled();

    const ends: OwnAiCheckEnd[] = [];
    core.on("agents.ownCheck", (end) => ends.push(end));
    await core.checkWithOwnAi(mind.id);
    await expect.poll(() => ends.length, UNTIL_CHECK_ENDS).toBeGreaterThan(0);

    // Recovery run started after the initial 2 runs and judged all 17 non-refused sentences
    // (Worker 2's 3 leftovers + 14 undrawn), leaving only Worker 1's refused 3-sentence batch.
    expect(runCount).toBeGreaterThanOrEqual(3);
    expect(recoverySawSentences).toBe(17);
    expect(ends[0]).toEqual({
      mindId: mind.id,
      pairingId: ends[0]?.pairingId,
      outcome: "failed",
      problem: "partly-checked",
      unkept: 3,
    });
  });

  // protects=#3961 item 5: a late repeated refusal belonging to Run 1 aborts ONLY Run 1's signal and never aborts Run 2 even when Run 2 is the only other active run; fails_when=onRepeated aborts a sibling run's signal
  it("aborts only the reporting run on a late repeated refusal when two runs are active", async () => {
    const SOURCE = Array.from({ length: 20 }, (_, i) => `Item ${i + 1} is ${i + 50}.`).join(" ");
    let runCount = 0;
    let run1Aborted = false;
    let run2Aborted = false;
    const { promise: run2Started, resolve: markRun2Started } = Promise.withResolvers<void>();
    const { promise: run1Repeated, resolve: markRun1Repeated } = Promise.withResolvers<void>();

    const runner = makeRunner(async (agent, request) => {
      const id = ++runCount;
      const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
      const given = structured<{ task: string; sentences: { n: number; text: string }[] }>(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
      );
      if (id === 1) {
        // Wait until Run 2 is running, then trigger a late repeated refusal on Run 1.
        await run2Started;
        for (let i = 0; i < 3 && !request.signal.aborted; i++) {
          const msg = refusal(
            await agent.callTool({
              name: "report_check",
              arguments: {
                mindId,
                task: "late-bad-task",
                results: [{ n: given.sentences[0]?.n ?? 1, verdict: "supported", cites: [] }],
              },
            }),
          );
          if (msg.includes(translate("en", "agents.problem.repeated"))) break;
        }
        run1Aborted = request.signal.aborted;
        markRun1Repeated();
        return { kind: "finished", reply: "" };
      }
      if (id === 2) {
        markRun2Started();
        await run1Repeated;
        // Run 2 must NOT be aborted by Run 1's repeated refusal.
        run2Aborted = request.signal.aborted;
      }
      const { passages } = structured<{ passages: { passageId: string }[] }>(
        await agent.callTool({ name: "search", arguments: { query: "Item 1 Item 20" } }),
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
    const [doc] = await addAndProcess(core, [await writeSourceFile(sources, "items.md", SOURCE)]);
    if (!doc) throw new Error("Doc missing.");
    const folder = await core.createLibraryGroup({ name: "LateRepeat", description: "" });
    await core.assignDocumentGroup(doc.id, folder.id);
    await core.setAgentsEnabled(true);
    await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [folder.id],
      propose: false,
    });
    const mind = await core.createMind({ title: "Twenty items", folderId: folder.id });
    const client = await connectToMind(core, mind.id);
    writeMind(
      client,
      Array.from({ length: 20 }, (_, i) => note(`Item ${i + 1} is ${i + 50}.`)),
    );
    await client.settled();

    const ends: OwnAiCheckEnd[] = [];
    core.on("agents.ownCheck", (end) => ends.push(end));
    await core.checkWithOwnAi(mind.id);
    await expect.poll(() => ends.length, UNTIL_CHECK_ENDS).toBeGreaterThan(0);

    expect(run1Aborted).toBe(true);
    expect(run2Aborted).toBe(false);
  });

  // protects=#3961 item 6: reporting another sentence (#58) between two identical bad-evidence reports of sentence #57 keeps #57's refusal history intact so its second bad report settles not-checked (evidence-unkept) on the public path; fails_when=an intervening report on another sentence wipes #57's history
  it("keeps per-sentence refusal history across intervening reports on other sentences", async () => {
    const GOOD_TEXT = "Revenue was $100.";
    const BAD_TEXT = "Costs were $40.";
    const { core, dataDir } = await startAgentsCore(
      checkingModel({}, []),
      {},
      { modelSetUp: false },
    );
    try {
      const sources = await createSourceFolder();
      const [goodDoc, badDoc] = await addAndProcess(core, [
        await writeSourceFile(sources, "good.md", GOOD_TEXT),
        await writeSourceFile(sources, "bad.md", BAD_TEXT),
      ]);
      if (!goodDoc || !badDoc) throw new Error("Documents missing.");
      const folder = await core.createLibraryGroup({ name: "Intervene", description: "" });
      await core.assignDocumentGroup(goodDoc.id, folder.id);
      await core.assignDocumentGroup(badDoc.id, folder.id);
      await core.setAgentsEnabled(true);
      const { pairing, launch } = await core.connectAgent({
        name: "Claude Desktop",
        client: "claude-desktop",
        folderIds: [folder.id],
      });

      const mind = await core.createMind({ title: "Sixty sentences", folderId: folder.id });
      const client = await connectToMind(core, mind.id);
      writeMind(
        client,
        Array.from({ length: 60 }, (_, i) => note(`Sentence ${i + 1} states fact ${i + 1}.`)),
      );
      await client.settled();

      await core.askAgent({ pairingId: pairing.id, mindId: mind.id, ask: { kind: "check" } });
      const agent = await connectLegacyAgent(launch);
      try {
        const pGood = structured<{ passages: { passageId: string }[] }>(
          await agent.callTool({ name: "search", arguments: { query: "Revenue $100" } }),
        ).passages[0]?.passageId;
        const pBad = structured<{ passages: { passageId: string }[] }>(
          await agent.callTool({ name: "search", arguments: { query: "Costs $40" } }),
        ).passages[0]?.passageId;
        const minted = structured<{ citations: { cite: string | null }[] }>(
          await agent.callTool({
            name: "cite",
            arguments: {
              citations: [
                { passageId: pGood ?? "", quote: GOOD_TEXT },
                { passageId: pBad ?? "", quote: BAD_TEXT },
              ],
            },
          }),
        );
        const goodToken = minted.citations[0]?.cite ?? "";
        const badToken = minted.citations[1]?.cite ?? "";
        corruptCitationRange(dataDir, badToken, 3, null);

        const given = structured<{ task: string }>(
          await agent.callTool({ name: "check_mind_yourself", arguments: { mindId: mind.id } }),
        );
        const first57 = structured<{ unconfirmed: number[] }>(
          await agent.callTool({
            name: "report_check",
            arguments: {
              mindId: mind.id,
              task: given.task,
              results: [
                { n: 57, verdict: "supported", cites: [badToken], explanation: "Bad cite." },
              ],
            },
          }),
        );
        expect(first57.unconfirmed).toEqual([57]);

        // Intervening report on sentence #58 must NOT reset sentence #57's refusal count.
        const report58 = structured<{ marked: number }>(
          await agent.callTool({
            name: "report_check",
            arguments: {
              mindId: mind.id,
              task: given.task,
              results: [
                { n: 58, verdict: "supported", cites: [goodToken], explanation: "Good cite." },
              ],
            },
          }),
        );
        expect(report58.marked).toBe(1);

        const second57 = structured<{ unconfirmed: number[]; next: string | null }>(
          await agent.callTool({
            name: "report_check",
            arguments: {
              mindId: mind.id,
              task: given.task,
              results: [
                { n: 57, verdict: "supported", cites: [badToken], explanation: "Same bad cite." },
              ],
            },
          }),
        );
        expect(second57.unconfirmed).toEqual([]);
        expect(second57.next).toContain("marked not checked");

        await client.settled();
        const mark57 = markedSentences(client.blocks).find(
          ({ check }) => check.text === "Sentence 57 states fact 57.",
        );
        expect(mark57?.check.state).toBe("not-checked");
        expect(mark57?.check.reason).toBe("evidence-unkept");
      } finally {
        await agent.close();
      }
    } finally {
      await core.close();
    }
  });

  // protects=#3961 item 8: an unknown sentence number (999) in report_check is named in the answer rather than silently dropped; fails_when=n: 999 is ignored with no feedback
  it("names an unknown sentence number in report_check instead of ignoring it silently", async () => {
    const { core } = await startAgentsCore(checkingModel({}, []), {}, { modelSetUp: false });
    try {
      const sources = await createSourceFolder();
      const [doc] = await addAndProcess(core, [
        await writeSourceFile(sources, "fact.md", "Revenue was $100."),
      ]);
      if (!doc) throw new Error("Doc missing.");
      await core.setAgentsEnabled(true);
      const { pairing, launch } = await core.connectAgent({
        name: "Claude Desktop",
        client: "claude-desktop",
        folderIds: [ALL_SHARED_ID],
      });
      const mind = await core.createMind({ title: "Unknown n", folderId: null });
      const client = await connectToMind(core, mind.id);
      writeMind(client, [note("Revenue was $100.")]);
      await client.settled();

      await core.askAgent({ pairingId: pairing.id, mindId: mind.id, ask: { kind: "check" } });
      const agent = await connectLegacyAgent(launch);
      try {
        const given = structured<{ task: string; sentences: { n: number }[] }>(
          await agent.callTool({ name: "check_mind_yourself", arguments: { mindId: mind.id } }),
        );
        const { passages } = structured<{ passages: { passageId: string }[] }>(
          await agent.callTool({ name: "search", arguments: { query: "Revenue $100" } }),
        );
        const { citations } = structured<{ citations: { cite: string | null }[] }>(
          await agent.callTool({
            name: "cite",
            arguments: {
              citations: [{ passageId: passages[0]?.passageId ?? "", quote: "Revenue was $100." }],
            },
          }),
        );
        const rep = structured<{ marked: number; next: string | null }>(
          await agent.callTool({
            name: "report_check",
            arguments: {
              mindId: mind.id,
              task: given.task,
              results: [
                { n: given.sentences[0]?.n, verdict: "supported", cites: [citations[0]?.cite] },
                { n: 999, verdict: "supported", cites: [citations[0]?.cite] },
              ],
            },
          }),
        );
        expect(rep.marked).toBe(1);
        expect(rep.next).toContain("999");
        expect(rep.next).toContain(
          translate("en", "agents.check.unknownSentence.one", { sentences: "999" }),
        );
      } finally {
        await agent.close();
      }
    } finally {
      await core.close();
    }
  });

  // protects=#3961 & PR review 4735690089: neither a repeated bad-evidence report nor finalizeUnkept overwrites a verdict that settled after the first bad-evidence refusal, whether in a newer mark or in place, in the mark a running check had already put on the sentence; fails_when=either path replaces that Supported mark with not-checked
  it.each([
    { settled: "in a newer mark", inPlace: false },
    { settled: "in place, in the mark a running check had put there", inPlace: true },
  ])(
    "does not overwrite a verdict that settled $settled on repeated bad-evidence report or finalization",
    async ({ inPlace }) => {
      const GOOD_TEXT = "Revenue was $100.";
      const BAD_TEXT = "Costs were $40.";
      let clockMs = Date.parse("2026-11-30T00:00:00.000Z");
      const { core, dataDir } = await startAgentsCore(
        checkingModel({}, []),
        { now: () => new Date(clockMs) },
        { modelSetUp: false },
      );
      try {
        const sources = await createSourceFolder();
        const [goodDoc, badDoc] = await addAndProcess(core, [
          await writeSourceFile(sources, "good.md", GOOD_TEXT),
          await writeSourceFile(sources, "bad.md", BAD_TEXT),
        ]);
        if (!goodDoc || !badDoc) throw new Error("Documents missing.");
        const folder = await core.createLibraryGroup({ name: "NewerGuard", description: "" });
        await core.assignDocumentGroup(goodDoc.id, folder.id);
        await core.assignDocumentGroup(badDoc.id, folder.id);
        await core.setAgentsEnabled(true);
        const { pairing, launch } = await core.connectAgent({
          name: "Claude Desktop",
          client: "claude-desktop",
          folderIds: [folder.id],
        });

        const mindRepeat = await core.createMind({ title: "Newer repeat", folderId: folder.id });
        const clientRepeat = await connectToMind(core, mindRepeat.id);
        writeMind(clientRepeat, [
          note("Sentence 1 states fact 1."),
          note("Sentence 2 states fact 2."),
        ]);
        await clientRepeat.settled();

        const mindTimeout = await core.createMind({ title: "Newer timeout", folderId: folder.id });
        const clientTimeout = await connectToMind(core, mindTimeout.id);
        writeMind(clientTimeout, [
          note("Sentence 1 states fact 1."),
          note("Sentence 2 states fact 2."),
        ]);
        await clientTimeout.settled();

        await core.askAgent({
          pairingId: pairing.id,
          mindId: mindRepeat.id,
          ask: { kind: "check" },
        });
        await core.askAgent({
          pairingId: pairing.id,
          mindId: mindTimeout.id,
          ask: { kind: "check" },
        });
        const agent = await connectLegacyAgent(launch);
        try {
          const pBad = structured<{ passages: { passageId: string }[] }>(
            await agent.callTool({ name: "search", arguments: { query: "Costs $40" } }),
          ).passages[0]?.passageId;
          const badToken =
            structured<{ citations: { cite: string | null }[] }>(
              await agent.callTool({
                name: "cite",
                arguments: { citations: [{ passageId: pBad ?? "", quote: BAD_TEXT }] },
              }),
            ).citations[0]?.cite ?? "";
          corruptCitationRange(dataDir, badToken, 3, null);

          const writeNewerSupported = (
            client: Awaited<ReturnType<typeof connectToMind>>,
            markId: string,
            state: ClaimCheckAttributes["state"] = "supported",
          ) => {
            client.doc.transact(() => {
              const block = client.blocks.get(0);
              if (!(block instanceof Y.XmlElement)) throw new Error("Block missing.");
              markSentence(block, 0, "Sentence 1 states fact 1.".length, {
                id: markId,
                request: "req-newer",
                action: "check-against-documents",
                state,
                reason: null,
                detail: null,
                providerId: null,
                modelId: "Built-in",
                text: "Sentence 1 states fact 1.",
                evidence: {
                  passageId: "p-good",
                  documentId: goodDoc.id,
                  documentName: goodDoc.name,
                  contentHash: goodDoc.contentHash ?? "hash",
                  pageFrom: 1,
                  pageTo: 1,
                  location: { kind: "page", from: 1, to: 1 },
                  quote: GOOD_TEXT,
                  check: "found",
                  checkReason: null,
                },
                says: "Supported.",
                unsupported: null,
                calculation: null,
                citedCaseUnchecked: false,
                citedCaseFound: false,
                scope: { folderId: folder.id, widened: false },
                versions: [{ documentId: goodDoc.id, contentHash: goodDoc.contentHash ?? "hash" }],
                excluded: [],
                checkedAt: "2026-11-30T00:01:00.000Z",
              });
            });
          };
          const repeatMarkId = inPlace ? "running-repeat-mark" : "newer-repeat-mark";
          const timeoutMarkId = inPlace ? "running-timeout-mark" : "newer-timeout-mark";

          // Case A (4735690089): first bad report on sentence 1 -> newer Supported mark written ->
          // repeating the same bad report skips overwriting the newer Supported verdict.
          const givenRepeat = structured<{ task: string }>(
            await agent.callTool({
              name: "check_mind_yourself",
              arguments: { mindId: mindRepeat.id },
            }),
          );
          if (inPlace) {
            writeNewerSupported(clientRepeat, repeatMarkId, "checking");
            await clientRepeat.settled();
          }
          const firstRepeat = structured<{ unconfirmed: number[] }>(
            await agent.callTool({
              name: "report_check",
              arguments: {
                mindId: mindRepeat.id,
                task: givenRepeat.task,
                results: [
                  { n: 1, verdict: "supported", cites: [badToken], explanation: "Bad cite." },
                ],
              },
            }),
          );
          expect(firstRepeat.unconfirmed).toEqual([1]);

          writeNewerSupported(clientRepeat, repeatMarkId);
          await clientRepeat.settled();

          // Repeat the same bad report on sentence 1: newer-verdict guard must keep Supported intact.
          structured(
            await agent.callTool({
              name: "report_check",
              arguments: {
                mindId: mindRepeat.id,
                task: givenRepeat.task,
                results: [
                  {
                    n: 1,
                    verdict: "supported",
                    cites: [badToken],
                    explanation: "Repeated bad cite.",
                  },
                ],
              },
            }),
          );
          await clientRepeat.settled();
          const markRepeat = markedSentences(clientRepeat.blocks).find(
            ({ check }) => check.text === "Sentence 1 states fact 1.",
          );
          expect(markRepeat?.check.state).toBe("supported");
          expect(markRepeat?.check.id).toBe(repeatMarkId);

          // Case B: first bad report on mindTimeout -> newer Supported mark written -> ask expires
          // (triggering finalizeUnkept) -> newer Supported verdict stays intact and unkept is 0.
          const givenTimeout = structured<{ task: string }>(
            await agent.callTool({
              name: "check_mind_yourself",
              arguments: { mindId: mindTimeout.id },
            }),
          );
          if (inPlace) {
            writeNewerSupported(clientTimeout, timeoutMarkId, "checking");
            await clientTimeout.settled();
          }
          const firstTimeout = structured<{ unconfirmed: number[] }>(
            await agent.callTool({
              name: "report_check",
              arguments: {
                mindId: mindTimeout.id,
                task: givenTimeout.task,
                results: [
                  { n: 1, verdict: "supported", cites: [badToken], explanation: "Bad cite." },
                ],
              },
            }),
          );
          expect(firstTimeout.unconfirmed).toEqual([1]);

          writeNewerSupported(clientTimeout, timeoutMarkId);
          await clientTimeout.settled();

          const endedAsks: AskedCheckEnd[] = [];
          core.on("agents.askedCheckEnded", (end) => endedAsks.push(end));
          clockMs += ASKED_CHECK_MS + 1_000;
          // Touch the expired ask through check_mind_yourself to trigger expiry and finalization.
          refusal(
            await agent.callTool({
              name: "check_mind_yourself",
              arguments: { mindId: mindTimeout.id },
            }),
          );
          expect(endedAsks).toContainEqual({
            pairingId: pairing.id,
            mindId: mindTimeout.id,
            reason: "timeout",
          });
          await clientTimeout.settled();
          const markTimeout = markedSentences(clientTimeout.blocks).find(
            ({ check }) => check.text === "Sentence 1 states fact 1.",
          );
          expect(markTimeout?.check.state).toBe("supported");
          expect(markTimeout?.check.id).toBe(timeoutMarkId);
        } finally {
          await agent.close();
        }
      } finally {
        await core.close();
      }
    },
  );

  // protects=#3961: an agent that draws again after a report it must repeat, as the report's words tell it to, stays in the same run while the asked check is held, so the sentence's second identical refusal ends it Not checked and the asked check ends; fails_when=the draw starts a new run, the refusal count resets and the asked check only ends at its time limit
  it("keeps one run when the agent draws again after a report it must repeat, and ends the asked check", async () => {
    const BAD = "Costs were $40.";
    const { core, dataDir } = await startAgentsCore(
      checkingModel({}, []),
      {},
      { modelSetUp: false },
    );
    try {
      const sources = await createSourceFolder();
      const [doc] = await addAndProcess(core, [await writeSourceFile(sources, "bad.md", BAD)]);
      if (!doc) throw new Error("Document missing.");
      const folder = await core.createLibraryGroup({ name: "DrawAgain", description: "" });
      await core.assignDocumentGroup(doc.id, folder.id);
      await core.setAgentsEnabled(true);
      const { pairing, launch } = await core.connectAgent({
        name: "Claude Desktop",
        client: "claude-desktop",
        folderIds: [folder.id],
      });
      const mind = await core.createMind({ title: "Draw again", folderId: folder.id });
      const client = await connectToMind(core, mind.id);
      writeMind(client, [note(BAD)]);
      await client.settled();
      const ends: AskedCheckEnd[] = [];
      core.on("agents.askedCheckEnded", (end) => ends.push(end));
      await core.askAgent({ pairingId: pairing.id, mindId: mind.id, ask: { kind: "check" } });
      const agent = await connectLegacyAgent(launch);
      try {
        const passageId =
          structured<{ passages: { passageId: string }[] }>(
            await agent.callTool({ name: "search", arguments: { query: BAD } }),
          ).passages[0]?.passageId ?? "";
        const bad =
          structured<{ citations: { cite: string | null }[] }>(
            await agent.callTool({
              name: "cite",
              arguments: { citations: [{ passageId, quote: BAD }] },
            }),
          ).citations[0]?.cite ?? "";
        corruptCitationRange(dataDir, bad, 3, null);
        for (let round = 0; round < 2; round++) {
          const given = structured<{ task: string }>(
            await agent.callTool({ name: "check_mind_yourself", arguments: { mindId: mind.id } }),
          );
          await agent.callTool({
            name: "report_check",
            arguments: {
              mindId: mind.id,
              task: given.task,
              results: [{ n: 1, verdict: "supported", cites: [bad] }],
            },
          });
        }
        expect(ends).toContainEqual({ pairingId: pairing.id, mindId: mind.id, unkept: 1 });
        await client.settled();
        expect(markedSentences(client.blocks)[0]?.check.reason).toBe("evidence-unkept");
      } finally {
        await agent.close();
      }
    } finally {
      await core.close();
    }
  });

  // protects=#3961 & PR review 4742548765: a sentence refused for one reason, then judged by another check, then refused twice for a different reason keeps that check's verdict, on the repeat and at finalization: its first refusal's marks stay the ones a newer verdict is measured against; fails_when=the second reason's repeat or finalization replaces the newer Supported mark. A report reaches only one refusal reason today, so this drives the check's landing with raw evidence.
  it("keeps a verdict that landed between refusals for different reasons", async () => {
    const { core } = await startAgentsCore(checkingModel({}, []), {}, { modelSetUp: false });
    try {
      const { judgedOutside, mind, blocks, report, judgeBetween, refused } = await oneSentenceCheck(
        core,
        "Reason change",
      );

      expect(report("repeat", 5, 1)).toMatchObject(refused);
      judgeBetween("between-repeat");
      expect(report("repeat", 3, null)).toMatchObject(refused);
      report("repeat", 3, null);
      expect(markedSentences(blocks)[0]?.check).toMatchObject({
        id: "between-repeat",
        state: "supported",
      });

      expect(report("finalized", 5, 1)).toMatchObject(refused);
      judgeBetween("between-finalized");
      expect(report("finalized", 3, null)).toMatchObject(refused);
      expect(judgedOutside.finalizeUnkept(mind.id, undefined, "finalized")).toBe(0);
      expect(markedSentences(blocks)[0]?.check).toMatchObject({
        id: "between-finalized",
        state: "supported",
      });
    } finally {
      await core.close();
    }
  });

  // protects=#3961 & PR review 4743855676: a report repaired after a bad-evidence refusal, whose evidence can't then be kept, never writes Not checked over a verdict that landed since the refusal; fails_when=the retention fallback replaces that Supported with evidence-unkept
  it("keeps a verdict that landed since a refusal when the repaired report's evidence can't be kept", async () => {
    const { core } = await startAgentsCore(checkingModel({}, []), {}, { modelSetUp: false });
    try {
      const { blocks, report, judgeBetween, refused } = await oneSentenceCheck(
        core,
        "Unkept after a verdict",
        () => ({ ok: false, reason: "Simulated retain failure." }),
      );

      expect(report("run", 5, 1)).toMatchObject(refused);
      judgeBetween("between");
      expect(report("run", 1, 1)).toMatchObject({
        ok: true,
        value: { marked: 0, unconfirmed: [], evidenceUnkept: [] },
      });
      expect(markedSentences(blocks)[0]?.check).toMatchObject({
        id: "between",
        state: "supported",
      });
    } finally {
      await core.close();
    }
  });

  // protects=#3961 & PR review 4744913277: a verdict that landed since a refusal ends the refusal only while it stands for the agent's Documents; one read at an earlier Document version stays on the Note and the sentence is asked for again; fails_when=the stale verdict counts as landed and the sentence is never reported again
  it("counts a verdict that landed since a refusal only while it stands for the agent's Documents", async () => {
    const { core } = await startAgentsCore(checkingModel({}, []), {}, { modelSetUp: false });
    try {
      const repeated = await oneSentenceCheck(core, "Stale verdict, repeated refusal");
      expect(repeated.report("run", 5, 1)).toMatchObject(repeated.refused);
      repeated.judgeBetween("stale-repeat", "earlier");
      expect(repeated.report("run", 5, 1)).toMatchObject({
        ok: true,
        value: {
          marked: 0,
          unconfirmed: [repeated.n],
          evidenceUnkept: [{ n: repeated.n, ended: false }],
        },
      });
      expect(markedSentences(repeated.blocks)[0]?.check).toMatchObject({
        id: "stale-repeat",
        state: "supported",
      });
      expect(repeated.report("run", 5, 1)).toMatchObject({
        ok: true,
        value: { unconfirmed: [], evidenceUnkept: [{ n: repeated.n, ended: true }] },
      });

      const unkept = await oneSentenceCheck(core, "Stale verdict, unkept", () => ({
        ok: false,
        reason: "Simulated retain failure.",
      }));
      expect(unkept.report("run", 5, 1)).toMatchObject(unkept.refused);
      unkept.judgeBetween("stale-unkept", "earlier");
      expect(unkept.report("run", 1, 1)).toMatchObject({
        ok: true,
        value: {
          marked: 0,
          unconfirmed: [unkept.n],
          evidenceUnkept: [{ n: unkept.n, ended: false }],
        },
      });
      expect(markedSentences(unkept.blocks)[0]?.check).toMatchObject({
        id: "stale-unkept",
        state: "supported",
      });
    } finally {
      await core.close();
    }
  });

  // protects=#3961 & PR review 4737081433: when another run lands a verdict on a sentence after this run's first bad-evidence refusal, this run's identical report counts as a first refusal again and never replaces that verdict with not-checked; fails_when=the repeat ends the sentence not-checked over the other run's Supported
  it("never replaces another run's verdict when this run repeats a bad-evidence report the other run repaired", async () => {
    const GOOD_TEXT = "Revenue was $100.";
    const BAD_TEXT = "Costs were $40.";
    const { core, dataDir } = await startAgentsCore(
      checkingModel({}, []),
      {},
      { modelSetUp: false },
    );
    try {
      const sources = await createSourceFolder();
      const docs = await addAndProcess(core, [
        await writeSourceFile(sources, "good.md", GOOD_TEXT),
        await writeSourceFile(sources, "bad.md", BAD_TEXT),
      ]);
      const folder = await core.createLibraryGroup({ name: "Repaired", description: "" });
      for (const doc of docs) await core.assignDocumentGroup(doc.id, folder.id);
      await core.setAgentsEnabled(true);
      const repairing = await core.connectAgent({
        name: "Claude Code",
        client: "claude-code",
        folderIds: [folder.id],
        propose: true,
      });
      const asked = await core.connectAgent({
        name: "Claude Desktop",
        client: "claude-desktop",
        folderIds: [folder.id],
      });
      const runB = await connectLegacyAgent(repairing.launch);
      const runA = await connectLegacyAgent(asked.launch);
      try {
        const { mindId } = structured<{ mindId: string }>(
          await runB.callTool({
            name: "create_mind",
            arguments: { title: "Repaired", folderId: folder.id, markdown: GOOD_TEXT },
          }),
        );
        await core.askAgent({ pairingId: asked.pairing.id, mindId, ask: { kind: "check" } });
        const citeWith = async (agent: Agent, query: string, quote: string) => {
          const { passages } = structured<{ passages: { passageId: string }[] }>(
            await agent.callTool({ name: "search", arguments: { query } }),
          );
          const { citations } = structured<{ citations: { cite: string | null }[] }>(
            await agent.callTool({
              name: "cite",
              arguments: { citations: [{ passageId: passages[0]?.passageId ?? "", quote }] },
            }),
          );
          return citations[0]?.cite ?? "";
        };
        const badToken = await citeWith(runA, "Costs $40", BAD_TEXT);
        corruptCitationRange(dataDir, badToken, 3, null);
        const reportBad = async (task: string) =>
          structured<{ unconfirmed: number[] }>(
            await runA.callTool({
              name: "report_check",
              arguments: {
                mindId,
                task,
                results: [{ n: 2, verdict: "supported", cites: [badToken] }],
              },
            }),
          );

        const givenA = structured<{ task: string }>(
          await runA.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
        );
        expect((await reportBad(givenA.task)).unconfirmed).toEqual([2]);

        const givenB = structured<{ task: string; sentences: { n: number; text: string }[] }>(
          await runB.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
        );
        expect(givenB.sentences.map(({ text }) => text)).toEqual(["Repaired", GOOD_TEXT]);
        const goodToken = await citeWith(runB, "Revenue $100", GOOD_TEXT);
        const landedB = structured<{ marked: number }>(
          await runB.callTool({
            name: "report_check",
            arguments: {
              mindId,
              task: givenB.task,
              results: [
                { n: 1, verdict: "nothing to check" },
                { n: 2, verdict: "supported", cites: [goodToken] },
              ],
            },
          }),
        );
        expect(landedB.marked).toBe(1);
        const client = await connectToMind(core, mindId);
        await client.settled();
        const repaired = markedSentences(client.blocks)[0]?.check;
        expect(repaired?.state).toBe("supported");

        expect((await reportBad(givenA.task)).unconfirmed).toEqual([2]);
        await client.settled();
        const kept = markedSentences(client.blocks)[0]?.check;
        expect(kept?.state).toBe("supported");
        expect(kept?.id).toBe(repaired?.id);
      } finally {
        await runA.close();
        await runB.close();
      }
    } finally {
      await core.close();
    }
  });

  // protects=#3961 & PR review 4737081440: a check the User's AI runs in the background (a shared run) never ends a sentence not-checked over a verdict another check wrote after its bad-evidence refusal, while a sentence with no newer verdict still ends not-checked; fails_when=the shared run's end replaces the newer Supported mark with not-checked
  it("keeps a newer Supported mark when a shared run ends with that sentence's evidence refused", async () => {
    const GOOD_TEXT = "Revenue was $100.";
    const BAD_TEXT = "Costs were $40.";
    const NEWER = "Sentence 1 states fact 1.";
    const LEFT = "Sentence 2 states fact 2.";
    let dataDir = "";
    let client: Awaited<ReturnType<typeof connectToMind>> | null = null;
    let folderId = "";
    const runner = makeRunner(async (agent, request) => {
      const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
      const given = structured<{ task: string; sentences: { n: number; text: string }[] }>(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
      );
      const { passages } = structured<{ passages: { passageId: string }[] }>(
        await agent.callTool({ name: "search", arguments: { query: "Costs $40" } }),
      );
      const { citations } = structured<{ citations: { cite: string | null }[] }>(
        await agent.callTool({
          name: "cite",
          arguments: { citations: [{ passageId: passages[0]?.passageId ?? "", quote: BAD_TEXT }] },
        }),
      );
      const badToken = citations[0]?.cite ?? "";
      corruptCitationRange(dataDir, badToken, 3, null);
      const refused = structured<{ unconfirmed: number[] }>(
        await agent.callTool({
          name: "report_check",
          arguments: {
            mindId,
            task: given.task,
            results: given.sentences.map(({ n }) => ({
              n,
              verdict: "supported",
              cites: [badToken],
            })),
          },
        }),
      );
      expect(refused.unconfirmed).toHaveLength(2);
      const newer = client;
      if (!newer) throw new Error("Note missing.");
      newer.doc.transact(() => {
        const block = newer.blocks.get(0);
        if (!(block instanceof Y.XmlElement)) throw new Error("Block missing.");
        markSentence(block, 0, NEWER.length, {
          id: "built-in-mark",
          request: "req-built-in",
          action: "check-against-documents",
          state: "supported",
          reason: null,
          detail: null,
          providerId: null,
          modelId: "Built-in",
          text: NEWER,
          evidence: null,
          says: "Supported.",
          unsupported: null,
          calculation: null,
          citedCaseUnchecked: false,
          citedCaseFound: false,
          scope: { folderId, widened: false },
          versions: [],
          excluded: [],
          checkedAt: "2026-11-30T00:01:00.000Z",
        });
      });
      await newer.settled();
      await agent.close();
      return { kind: "finished", reply: "Stopped." };
    });
    const started = await startAgentsCore(
      checkingModel({}, []),
      { ownAi: runner },
      { modelSetUp: false },
    );
    const { core } = started;
    dataDir = started.dataDir;
    try {
      const sources = await createSourceFolder();
      const docs = await addAndProcess(core, [
        await writeSourceFile(sources, "good.md", GOOD_TEXT),
        await writeSourceFile(sources, "bad.md", BAD_TEXT),
      ]);
      const folder = await core.createLibraryGroup({ name: "SharedNewer", description: "" });
      folderId = folder.id;
      for (const doc of docs) await core.assignDocumentGroup(doc.id, folder.id);
      await core.setAgentsEnabled(true);
      await core.connectAgent({
        name: "Claude Code",
        client: "claude-code",
        folderIds: [folder.id],
        propose: false,
      });
      const mind = await core.createMind({ title: "Shared newer", folderId: folder.id });
      client = await connectToMind(core, mind.id);
      writeMind(client, [note(NEWER), note(LEFT)]);
      await client.settled();

      const ends: OwnAiCheckEnd[] = [];
      core.on("agents.ownCheck", (end) => ends.push(end));
      await core.checkWithOwnAi(mind.id);
      await expect.poll(() => ends.length, UNTIL_CHECK_ENDS).toBeGreaterThan(0);
      await client.settled();

      const marks = markedSentences(client.blocks);
      const newer = marks.find(({ check }) => check.text === NEWER)?.check;
      expect(newer?.id).toBe("built-in-mark");
      expect(newer?.state).toBe("supported");
      const left = marks.find(({ check }) => check.text === LEFT)?.check;
      expect(left?.state).toBe("not-checked");
      expect(left?.reason).toBe("evidence-unkept");
    } finally {
      await core.close();
    }
  });

  // protects=#3961 & PR review 4743855706: a check the User pressed finalizes only its own runs' refused evidence when it ends, never that of another agent still checking the same Note; fails_when=the pressed check's end marks the other agent's refused sentence Not checked
  it("leaves another agent's refused sentence to that agent when a pressed check ends", async () => {
    const TEXT = "Costs were $40.";
    const runner = makeRunner(async (agent) => {
      await agent.close();
      return { kind: "finished", reply: "Nothing to report." };
    });
    const { core, dataDir } = await startAgentsCore(
      checkingModel({}, []),
      { ownAi: runner },
      { modelSetUp: false },
    );
    try {
      const sources = await createSourceFolder();
      const docs = await addAndProcess(core, [await writeSourceFile(sources, "costs.md", TEXT)]);
      const folder = await core.createLibraryGroup({ name: "OwnRunsOnly", description: "" });
      for (const doc of docs) await core.assignDocumentGroup(doc.id, folder.id);
      await core.setAgentsEnabled(true);
      const { launch } = await core.connectAgent({
        name: "Claude Desktop",
        client: "claude-desktop",
        folderIds: [folder.id],
        propose: true,
      });
      await core.connectAgent({
        name: "Claude Code",
        client: "claude-code",
        folderIds: [folder.id],
        propose: false,
      });
      const agent = await connectLegacyAgent(launch);
      try {
        const { mindId } = structured<{ mindId: string }>(
          await agent.callTool({
            name: "create_mind",
            arguments: { title: "Own runs only", markdown: TEXT, folderId: folder.id },
          }),
        );
        const client = await connectToMind(core, mindId);
        await client.settled();
        const given = structured<{ task: string; sentences: { n: number; text: string }[] }>(
          await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
        );
        const n = given.sentences[0]?.n ?? 0;
        const { passages } = structured<{ passages: { passageId: string }[] }>(
          await agent.callTool({ name: "search", arguments: { query: "Costs $40" } }),
        );
        const cite = async () => {
          const { citations } = structured<{ citations: { cite: string | null }[] }>(
            await agent.callTool({
              name: "cite",
              arguments: { citations: [{ passageId: passages[0]?.passageId ?? "", quote: TEXT }] },
            }),
          );
          return citations[0]?.cite ?? "";
        };
        const report = async (token: string) =>
          structured<{ marked: number; unconfirmed: number[] }>(
            await agent.callTool({
              name: "report_check",
              arguments: {
                mindId,
                task: given.task,
                results: [{ n, verdict: "supported", cites: [token] }],
              },
            }),
          );
        const badToken = await cite();
        corruptCitationRange(dataDir, badToken, 3, null);
        expect(await report(badToken)).toMatchObject({ marked: 0, unconfirmed: [n] });

        const ends: OwnAiCheckEnd[] = [];
        core.on("agents.ownCheck", (end) => ends.push(end));
        await core.checkWithOwnAi(mindId);
        await expect.poll(() => ends.length, UNTIL_CHECK_ENDS).toBeGreaterThan(0);
        await client.settled();
        expect(markedSentences(client.blocks)).toEqual([]);

        expect(await report(await cite())).toMatchObject({ marked: 1, unconfirmed: [] });
        await client.settled();
        expect(markedSentences(client.blocks)[0]?.check.state).toBe("supported");
      } finally {
        await agent.close();
      }
    } finally {
      await core.close();
    }
  });

  // protects=#3961 blocker G (item 1): each parallel check run ends its own grant as soon as it settles, so Run A's token is refused and writes nothing while Run B is still working; fails_when=Run A's token stays valid until finish()
  it("ends Run A's grant as soon as Run A settles while Run B keeps working", async () => {
    const SOURCE = Array.from({ length: 15 }, (_, i) => `Metric ${i + 1} equals ${i + 100}.`).join(
      " ",
    );
    let runCount = 0;
    let runAServer: RunRequest["server"] | null = null;
    const { promise: runADone, resolve: runADoneResolve } = Promise.withResolvers<void>();
    const { promise: runBProceed, resolve: releaseRunB } = Promise.withResolvers<void>();
    let runBMarked = 0;

    const runner = makeRunner(async (agent, request) => {
      const idx = ++runCount;
      const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
      const given = structured<{ task: string; sentences: { n: number }[] }>(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
      );
      const { passages } = structured<{ passages: { passageId: string }[] }>(
        await agent.callTool({ name: "search", arguments: { query: "Metric 1 Metric 15" } }),
      );
      const { citations } = structured<{ citations: { cite: string | null }[] }>(
        await agent.callTool({
          name: "cite",
          arguments: { citations: [{ passageId: passages[0]?.passageId ?? "", quote: SOURCE }] },
        }),
      );
      const token = citations[0]?.cite ?? "";

      if (idx === 1) {
        runAServer = request.server;
        structured(
          await agent.callTool({
            name: "report_check",
            arguments: {
              mindId,
              task: given.task,
              results: given.sentences.map(({ n }) => ({
                n,
                verdict: "supported",
                cites: [token],
              })),
            },
          }),
        );
        await agent.close();
        runADoneResolve();
        return { kind: "finished", reply: "Run A done." };
      }

      // Run B waits while the test verifies Run A's token is rejected after Run A settles.
      await runBProceed;
      let batch = given;
      while (batch.sentences.length > 0 && !request.signal.aborted) {
        const rep = structured<{
          marked: number;
          task?: string;
          sentences?: { n: number }[];
        }>(
          await agent.callTool({
            name: "report_check",
            arguments: {
              mindId,
              task: batch.task,
              results: batch.sentences.map(({ n }) => ({
                n,
                verdict: "supported",
                cites: [token],
              })),
            },
          }),
        );
        runBMarked += rep.marked;
        if (rep.task && rep.sentences && rep.sentences.length > 0) {
          batch = { task: rep.task, sentences: rep.sentences };
        } else {
          break;
        }
      }
      await agent.close();
      return { kind: "finished", reply: "Run B done." };
    });

    const { core } = await startAgentsCore(
      checkingModel({}, []),
      { ownAi: runner },
      { modelSetUp: false },
    );
    try {
      const sources = await createSourceFolder();
      const [doc] = await addAndProcess(core, [
        await writeSourceFile(sources, "metrics.md", SOURCE),
      ]);
      if (!doc) throw new Error("Document missing.");
      const folder = await core.createLibraryGroup({ name: "Grants", description: "" });
      await core.assignDocumentGroup(doc.id, folder.id);
      await core.setAgentsEnabled(true);
      await core.connectAgent({
        name: "Claude Code",
        client: "claude-code",
        folderIds: [folder.id],
        propose: false,
      });
      const mind = await core.createMind({ title: "Fifteen metrics", folderId: folder.id });
      const client = await connectToMind(core, mind.id);
      writeMind(
        client,
        Array.from({ length: 15 }, (_, i) => note(`Metric ${i + 1} equals ${i + 100}.`)),
      );
      await client.settled();

      const ends: OwnAiCheckEnd[] = [];
      core.on("agents.ownCheck", (end) => ends.push(end));
      await core.checkWithOwnAi(mind.id);

      await runADone;
      // Wait for Run A's completion handler to revoke its grant while Run B is still blocked.
      expect(runAServer).not.toBeNull();
      let lateRefused = false;
      await expect
        .poll(async () => {
          if (!runAServer) return false;
          try {
            const late = await connectLegacyAgent(runAServer);
            try {
              const res = (await late.callTool({
                name: "check_mind_yourself",
                arguments: { mindId: mind.id },
              })) as { isError?: boolean };
              if (res.isError) lateRefused = true;
            } finally {
              await late.close();
            }
          } catch {
            lateRefused = true;
          }
          return lateRefused;
        })
        .toBe(true);
      expect(ends).toHaveLength(0);

      // Verify Run A's late call wrote no marks beyond Run A's own batch (3 sentences).
      await client.settled();
      expect(markedSentences(client.blocks)).toHaveLength(3);

      // Now let Run B proceed: its own token must still work and finish the remaining sentences.
      releaseRunB();
      await expect.poll(() => ends.length, UNTIL_CHECK_ENDS).toBeGreaterThan(0);
      expect(runBMarked).toBe(12);
      expect(ends[0]).toEqual(
        expect.objectContaining({ mindId: mind.id, outcome: "landed", problem: null }),
      );
    } finally {
      await core.close();
    }
  });

  // protects=#3961 item 3: report_check captures one run key at the start of the report and uses it for both refusal tracking and landing even if the ask expires mid-report on a Note the pairing owns; fails_when=the second key lookup sees "own:" and loses the ask's refusal history
  it("uses one captured run key for refusal tracking and landing when an ask expires mid-report", async () => {
    const BAD_TEXT = "Costs were $40.";
    const clockMs = Date.parse("2026-11-30T00:00:00.000Z");
    let expireOnSecondRead = false;
    let readsAfterArm = 0;

    const { core, dataDir } = await startAgentsCore(
      checkingModel({}, []),
      {
        now: () => {
          if (expireOnSecondRead) {
            readsAfterArm++;
            if (readsAfterArm >= 3) {
              return new Date(clockMs + ASKED_CHECK_MS + 1_000);
            }
          }
          return new Date(clockMs);
        },
      },
      { modelSetUp: false },
    );
    try {
      const sources = await createSourceFolder();
      const [badDoc] = await addAndProcess(core, [
        await writeSourceFile(sources, "bad.md", BAD_TEXT),
      ]);
      if (!badDoc) throw new Error("Document missing.");
      const folder = await core.createLibraryGroup({ name: "OneKey", description: "" });
      await core.assignDocumentGroup(badDoc.id, folder.id);
      await core.setAgentsEnabled(true);
      const { pairing, launch } = await core.connectAgent({
        name: "Claude Desktop",
        client: "claude-desktop",
        folderIds: [folder.id],
        propose: true,
      });

      const agent = await connectLegacyAgent(launch);
      try {
        // Pairing creates the Note so it owns it even after the ask expires.
        const created = structured<{ mindId: string }>(
          await agent.callTool({
            name: "create_mind",
            arguments: {
              title: "Owned ask",
              folderId: folder.id,
              markdown: "Costs were $40.",
            },
          }),
        );
        const mindId = created.mindId;
        await core.askAgent({ pairingId: pairing.id, mindId, ask: { kind: "check" } });

        const pBad = structured<{ passages: { passageId: string }[] }>(
          await agent.callTool({ name: "search", arguments: { query: "Costs $40" } }),
        ).passages[0]?.passageId;
        const badToken =
          structured<{ citations: { cite: string | null }[] }>(
            await agent.callTool({
              name: "cite",
              arguments: { citations: [{ passageId: pBad ?? "", quote: BAD_TEXT }] },
            }),
          ).citations[0]?.cite ?? "";
        corruptCitationRange(dataDir, badToken, 3, null);

        const given = structured<{ task: string }>(
          await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
        );
        // Report 1 records the bad-evidence refusal under the active ask's run key.
        const first = structured<{ unconfirmed: number[] }>(
          await agent.callTool({
            name: "report_check",
            arguments: {
              mindId,
              task: given.task,
              results: [{ n: 1, verdict: "supported", cites: [badToken], explanation: "Bad." }],
            },
          }),
        );
        expect(first.unconfirmed).toEqual([1]);

        // Arm mid-report expiry: the first clock read (withReportRefusal) sees the active ask;
        // any second lookup inside reportCheck would see an expired ask ("own:").
        expireOnSecondRead = true;
        readsAfterArm = 0;
        const second = structured<{ unconfirmed: number[]; next: string | null }>(
          await agent.callTool({
            name: "report_check",
            arguments: {
              mindId,
              task: given.task,
              results: [
                { n: 1, verdict: "supported", cites: [badToken], explanation: "Bad again." },
              ],
            },
          }),
        );
        expect(second.unconfirmed).toEqual([]);
        expect(second.next).toContain("marked not checked");
      } finally {
        await agent.close();
      }
    } finally {
      await core.close();
    }
  });

  // protects=#3961 PR review 4735690073: when an asked-in-chat check times out with a sentence still waiting for repaired evidence, expiry finalizes it as not-checked (evidence-unkept) and reports unkept on the timeout event; fails_when=the sentence stays unmarked or timeout drops unkept
  it("finalizes pending unkept evidence when an asked-in-chat check times out", async () => {
    const BAD_TEXT = "Costs were $40.";
    let clockMs = Date.parse("2026-11-30T00:00:00.000Z");
    const { core, dataDir } = await startAgentsCore(
      checkingModel({}, []),
      { now: () => new Date(clockMs) },
      { modelSetUp: false },
    );
    try {
      const sources = await createSourceFolder();
      const [badDoc] = await addAndProcess(core, [
        await writeSourceFile(sources, "bad.md", BAD_TEXT),
      ]);
      if (!badDoc) throw new Error("Document missing.");
      const folder = await core.createLibraryGroup({ name: "TimeoutUnkept", description: "" });
      await core.assignDocumentGroup(badDoc.id, folder.id);
      await core.setAgentsEnabled(true);
      const { pairing, launch } = await core.connectAgent({
        name: "Claude Desktop",
        client: "claude-desktop",
        folderIds: [folder.id],
      });

      const mind = await core.createMind({ title: "Timeout unkept", folderId: folder.id });
      const client = await connectToMind(core, mind.id);
      writeMind(client, [note("Costs were $40."), note("Other claim.")]);
      await client.settled();

      await core.askAgent({ pairingId: pairing.id, mindId: mind.id, ask: { kind: "check" } });
      const endedAsks: AskedCheckEnd[] = [];
      core.on("agents.askedCheckEnded", (end) => endedAsks.push(end));

      const agent = await connectLegacyAgent(launch);
      try {
        const pBad = structured<{ passages: { passageId: string }[] }>(
          await agent.callTool({ name: "search", arguments: { query: "Costs $40" } }),
        ).passages[0]?.passageId;
        const badToken =
          structured<{ citations: { cite: string | null }[] }>(
            await agent.callTool({
              name: "cite",
              arguments: { citations: [{ passageId: pBad ?? "", quote: BAD_TEXT }] },
            }),
          ).citations[0]?.cite ?? "";
        corruptCitationRange(dataDir, badToken, 3, null);

        const given = structured<{ task: string }>(
          await agent.callTool({ name: "check_mind_yourself", arguments: { mindId: mind.id } }),
        );
        const first = structured<{ unconfirmed: number[] }>(
          await agent.callTool({
            name: "report_check",
            arguments: {
              mindId: mind.id,
              task: given.task,
              results: [
                { n: 1, verdict: "supported", cites: [badToken], explanation: "Bad cite." },
              ],
            },
          }),
        );
        expect(first.unconfirmed).toEqual([1]);

        // Advance past the 30-minute ask limit and trigger expiry.
        clockMs += ASKED_CHECK_MS + 1_000;
        refusal(
          await agent.callTool({ name: "check_mind_yourself", arguments: { mindId: mind.id } }),
        );
        expect(endedAsks).toContainEqual({
          pairingId: pairing.id,
          mindId: mind.id,
          reason: "timeout",
          unkept: 1,
        });

        await client.settled();
        const mark1 = markedSentences(client.blocks).find(
          ({ check }) => check.text === "Costs were $40.",
        );
        expect(mark1?.check.state).toBe("not-checked");
        expect(mark1?.check.reason).toBe("evidence-unkept");
      } finally {
        await agent.close();
      }
    } finally {
      await core.close();
    }
  });

  // protects=#3961 PR review 4735690079: when batch 1 lands and a later run hits a repeated refusal leaving unchecked sentences after bounded recovery, ownRun reports outcome: "failed", problem: "partly-checked" with the remaining count rather than "landed"; fails_when=finish() falls through to outcome: "landed"
  it("reports partly-checked with remaining count when sentences stay unchecked after a repeated refusal", async () => {
    const SOURCE = Array.from({ length: 10 }, (_, i) => `Item ${i + 1} equals ${i + 10}.`).join(
      " ",
    );
    let call = 0;

    const runner = makeRunner(async (agent, request) => {
      const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
      call += 1;
      if (call === 1) {
        const given = structured<{ task: string; sentences: { n: number }[] }>(
          await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
        );
        const { passages } = structured<{ passages: { passageId: string }[] }>(
          await agent.callTool({ name: "search", arguments: { query: "Item 1 Item 10" } }),
        );
        const { citations } = structured<{ citations: { cite: string | null }[] }>(
          await agent.callTool({
            name: "cite",
            arguments: { citations: [{ passageId: passages[0]?.passageId ?? "", quote: SOURCE }] },
          }),
        );
        const token = citations[0]?.cite ?? "";
        structured(
          await agent.callTool({
            name: "report_check",
            arguments: {
              mindId,
              task: given.task,
              results: given.sentences.map(({ n }) => ({
                n,
                verdict: "supported",
                cites: [token],
              })),
            },
          }),
        );
        for (let i = 0; i < 3 && !request.signal.aborted; i++) {
          refusal(
            await agent.callTool({
              name: "report_check",
              arguments: {
                mindId,
                task: "stale-task-2",
                results: [{ n: 4, verdict: "supported", cites: [] }],
              },
            }),
          );
        }
      }
      await agent.close();
      return { kind: "finished", reply: "Stopped." };
    });

    const { core } = await startAgentsCore(
      checkingModel({}, []),
      { ownAi: runner },
      { modelSetUp: false },
    );
    try {
      const sources = await createSourceFolder();
      const [doc] = await addAndProcess(core, [await writeSourceFile(sources, "items.md", SOURCE)]);
      if (!doc) throw new Error("Document missing.");
      const folder = await core.createLibraryGroup({ name: "Incomplete", description: "" });
      await core.assignDocumentGroup(doc.id, folder.id);
      await core.setAgentsEnabled(true);
      const { pairing } = await core.connectAgent({
        name: "Claude Code",
        client: "claude-code",
        folderIds: [folder.id],
        propose: false,
      });
      const mind = await core.createMind({ title: "Ten items", folderId: folder.id });
      const client = await connectToMind(core, mind.id);
      writeMind(
        client,
        Array.from({ length: 10 }, (_, i) => note(`Item ${i + 1} equals ${i + 10}.`)),
      );
      await client.settled();

      const ends: OwnAiCheckEnd[] = [];
      core.on("agents.ownCheck", (end) => ends.push(end));
      await core.checkWithOwnAi(mind.id);
      await expect.poll(() => ends.length, UNTIL_CHECK_ENDS).toBeGreaterThan(0);

      expect(ends[0]).toEqual({
        mindId: mind.id,
        pairingId: pairing.id,
        outcome: "failed",
        problem: "partly-checked",
        unkept: 7,
      });
    } finally {
      await core.close();
    }
  });
});
