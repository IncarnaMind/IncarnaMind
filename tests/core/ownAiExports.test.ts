/**
 * Exports on the User's own AI path (#4303): AI-use statement (answers, searches, text added,
 * pure and mixed checks), Check record (PDF and CSV), and Figure schedule (Excel), in en and zh-CN.
 * Also verifies legacy pre-#4303 records keep "Not recorded" with no backfill.
 */
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeAll, describe, expect, test } from "vitest";
import { ALL_SHARED_ID, type ClaimCheckAttributes, type Core, DATABASE_FILE } from "../../src/core";
import type { OwnAiRunner } from "../../src/core/adapters";
import { countOwnAiTurns } from "../../src/core/aiUseStatement/ownAiTurns";
import { recordOutsideCheckUse } from "../../src/core/answers/checks/outsideMark";
import { markSentence } from "../../src/core/answers/checks/sentences";
import { openDatabase } from "../../src/core/storage";
import { checkedWith, inheritJudgeIdentity } from "../../src/shared/claimCheckJudges";
import { checkWithParts } from "../../src/shared/claimParts";
import { translate } from "../../src/shared/i18n";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { createTempDataFolder, startCore } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { unzip } from "../helpers/docx";
import { connectToMind } from "../helpers/mindClient";
import { note, readMind, writeMind } from "../helpers/minds";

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

async function statementTables(core: Core, mindId: string): Promise<string[][][]> {
  const made = await core.createAiUseStatement(mindId);
  const client = await connectToMind(core, made.id);
  const tables: string[][][] = [];
  readMind(client).forEach((node) => {
    if (node.type.name !== "table") return;
    const rows: string[][] = [];
    node.forEach((row) => {
      const cells: string[] = [];
      row.forEach((cell) => void cells.push(cell.textContent));
      rows.push(cells);
    });
    tables.push(rows);
  });
  return tables;
}

function sheetInlineStrings(xlsxBytes: Buffer): string[] {
  const files = unzip(xlsxBytes);
  const xml = [files.get("xl/worksheets/sheet1.xml"), files.get("xl/sharedStrings.xml")]
    .filter((entry): entry is Buffer => entry !== undefined)
    .map((entry) => entry.toString("utf8"))
    .join("");
  return [...xml.matchAll(/<t[^>]*>([^<]*)<\/t>/g)].map((m) => m[1] ?? "");
}

beforeAll(() => buildAgentShim(), 60_000);

describe("Exports with the User's own AI (#4303)", () => {
  for (const language of ["en", "zh-CN"] as const) {
    test(`AI-use statement, Check record, and Figure schedule name the own AI program and model (${language})`, async () => {
      const exportsDir = await createTempDataFolder();
      let mode: "ask" | "ask-haiku" | "ask-nomodel" | "check" | "check-nomodel" = "ask";
      let lastPdfHtml = "";

      const makeRunner = (): OwnAiRunner => ({
        installed: async () => true,
        purge: async () => true,
        choosesModes: (c) => c === "claude-code",
        status: async () => ({ kind: "ready" }),
        async run(request: RunRequest): Promise<RunEnd> {
          request.started?.();
          if (mode === "ask" || mode === "check") {
            request.progress?.({ kind: "model", model: "claude-sonnet-5-5[1m]" });
          } else if (mode === "ask-haiku") {
            request.progress?.({ kind: "model", model: "claude-haiku-5-5" });
          }
          const agent = await connectLegacyAgent(request.server);
          try {
            if (mode === "ask" || mode === "ask-haiku" || mode === "ask-nomodel") {
              await agent.callTool({ name: "search", arguments: { query: "212,000" } });
              if (mode === "ask") {
                request.progress?.({
                  kind: "own",
                  id: "ws-done",
                  state: "going",
                  action: { kind: "search", value: "ferry 2025" },
                });
                request.progress?.({
                  kind: "own",
                  id: "ws-done",
                  state: "done",
                  action: { kind: "search", value: "ferry 2025" },
                });
                request.progress?.({
                  kind: "own",
                  id: "ws-failed",
                  state: "going",
                  action: { kind: "search", value: "failed query" },
                });
                request.progress?.({
                  kind: "own",
                  id: "ws-failed",
                  state: "failed",
                  action: { kind: "search", value: "failed query" },
                });
              }
              return {
                kind: "finished",
                reply: "The ferry carried 212,000 passengers in 2025.",
              };
            }
            const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
            const given = structured<{ task: string; sentences: { n: number; text: string }[] }>(
              await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
            );
            const { passages } = structured<{ passages: { passageId: string }[] }>(
              await agent.callTool({ name: "search", arguments: { query: "212,000" } }),
            );
            const { citations } = structured<{ citations: { cite: string | null }[] }>(
              await agent.callTool({
                name: "cite",
                arguments: {
                  citations: passages.map(({ passageId }) => ({
                    passageId,
                    quote: "the municipal ferry carried 212,000 passengers",
                  })),
                },
              }),
            );
            const cite = citations.find((c) => c.cite !== null)?.cite ?? "";
            structured(
              await agent.callTool({
                name: "report_check",
                arguments: {
                  mindId,
                  task: given.task,
                  results: given.sentences.map((s) => ({
                    n: s.n,
                    verdict: "supported",
                    cites: [cite],
                  })),
                },
              }),
            );
            return { kind: "finished", reply: "" };
          } finally {
            await agent.close();
          }
        },
      });

      const started = await startAgentsCore(
        checkingModel({}, []),
        {
          ownAi: makeRunner(),
          paths: { documents: exportsDir },
          printer: {
            print: async (doc) => {
              lastPdfHtml = doc.body;
              return new Uint8Array([0x25, 0x50, 0x44, 0x46]);
            },
          },
        },
        { modelSetUp: false },
      );
      const { core, dataDir } = started;
      let closed = false;
      try {
        await core.updateSettings({ user: { language } });
        const sources = await createSourceFolder();
        const [doc] = await addAndProcess(core, [
          await writeSourceFile(
            sources,
            "FerryReport.md",
            "# Ferry Report\n\nIn 2025, the municipal ferry carried 212,000 passengers across the bay.\n",
          ),
        ]);
        expect(doc).toBeTruthy();

        await core.setAgentsEnabled(true);
        const claude = await core.connectAgent({
          name: "Claude Code",
          client: "claude-code",
          folderIds: [ALL_SHARED_ID],
        });
        core.on("consent.requested", (req) => {
          void core.respondToConsent(req.requestId, true);
        });

        const mind = await core.createMind({ title: "Ferry Note" });
        const client = await connectToMind(core, mind.id);
        writeMind(client, [note("The ferry carried 212,000 passengers in 2025.")]);
        await client.settled();

        const waitTurn = () =>
          new Promise<void>((resolve) => {
            const off = core.on("agents.noteTurn", (ev) => {
              if (ev.mindId === mind.id && ev.state !== "working") {
                off();
                resolve();
              }
            });
          });

        // Turn 1: Sonnet 5.5 + MCP search + 1 completed web search + 1 failed web search
        mode = "ask";
        const t1 = waitTurn();
        const ask1 = await core.askInNote({
          mindId: mind.id,
          words: "How many passengers in 2025?",
          pairingId: claude.pairing.id,
        });
        expect(ask1.kind).toBe("started");
        await t1;

        // Turn 2 in the SAME conversation switches to Haiku 5.5: Turn 1's stored model must stay Sonnet!
        mode = "ask-haiku";
        const t2 = waitTurn();
        const ask2 = await core.askInNote({
          mindId: mind.id,
          words: "Summarize that.",
          pairingId: claude.pairing.id,
          conversationId: ask1.kind === "started" ? ask1.conversationId : null,
        });
        expect(ask2.kind).toBe("started");
        await t2;

        // Verify SQLite own_ai_turns.model persisted independently per turn (never rewritten).
        const db = openDatabase(join(dataDir, DATABASE_FILE));
        const storedModels = db
          .all<{ model: string | null }>(
            "SELECT model FROM own_ai_turns ORDER BY created_at, rowid",
          )
          .map((row) => row.model);
        db.close();
        expect(storedModels).toEqual(["claude-sonnet-5-5[1m]", "claude-haiku-5-5"]);

        // Row 2: Put reply in Note with agent + modelId
        await core.recordAiUse([
          {
            mindId: mind.id,
            kind: "answer-added",
            providerId: null,
            modelId: "claude-sonnet-5-5[1m]",
            agent: "Claude Code",
            characters: 45,
            blockIds: [],
          },
        ]);

        // Row 3, 4, 5: Own-AI check with reported model
        mode = "check";
        const checkDone = new Promise<void>((resolve) => {
          const off = core.on("agents.ownCheck", (ev) => {
            if (ev.mindId === mind.id) {
              off();
              resolve();
            }
          });
        });
        expect((await core.checkWithOwnAi(mind.id, claude.pairing.id)).kind).toBe("started");
        await checkDone;

        // Check AI-use statement (Rows 1, 2, 3)
        const [uses, , checkedRows] = await statementTables(core, mind.id);
        const sonnetLabel = "Claude Sonnet 5.5 (Claude Code)";
        const haikuLabel = "Claude Haiku 5.5 (Claude Code)";
        expect(uses).toContainEqual([
          translate(language, "aiStatement.use.answer"),
          sonnetLabel,
          "1",
        ]);
        expect(uses).toContainEqual([
          translate(language, "aiStatement.use.answer"),
          haikuLabel,
          "1",
        ]);
        expect(uses).toContainEqual([
          translate(language, "aiStatement.use.answer-added"),
          sonnetLabel,
          "1",
        ]);
        expect(uses).toContainEqual([
          translate(language, "aiStatement.use.search-documents"),
          sonnetLabel,
          "1",
        ]);
        expect(uses).toContainEqual([
          translate(language, "aiStatement.use.search-documents"),
          haikuLabel,
          "1",
        ]);
        // Only the completed web search is counted, not the failed one.
        expect(uses).toContainEqual([
          translate(language, "aiStatement.use.search-web"),
          sonnetLabel,
          "1",
        ]);
        expect(uses).toContainEqual([
          translate(language, "aiStatement.use.sentence-checked"),
          sonnetLabel,
          "1",
        ]);
        expect(checkedRows?.[1]?.[2]).toBe(sonnetLabel);

        // Row 3 mixed Note: add an older built-in sentence-checked entry; BOTH must appear in Uses!
        const builtIn = await core.saveChatProvider({
          kind: "anthropic",
          apiKey: "sk-ant-test",
          modelId: "claude-haiku-5-5",
        });
        await core.recordAiUse([
          {
            mindId: mind.id,
            kind: "sentence-checked",
            providerId: builtIn.id,
            modelId: "claude-haiku-5-5",
            characters: 0,
            blockIds: [],
          },
        ]);
        const [mixedUses] = await statementTables(core, mind.id);
        expect(mixedUses).toContainEqual([
          translate(language, "aiStatement.use.sentence-checked"),
          "Claude Haiku 5.5 (Anthropic)",
          "1",
        ]);
        expect(mixedUses).toContainEqual([
          translate(language, "aiStatement.use.sentence-checked"),
          sonnetLabel,
          "1",
        ]);

        // Row 4: Check record (PDF HTML + CSV)
        const savedRecord = await core.saveCheckRecord(mind.id);
        expect(savedRecord.status).toBe("saved");
        if (savedRecord.status !== "saved") return;
        const csvPath = savedRecord.file.path.replace(/\.pdf$/i, ".csv");
        const csv = await readFile(csvPath, "utf8");
        const expectedAt = translate(language, "checkRecord.modelAt", {
          name: "Claude Sonnet 5.5",
          place: "Claude Code",
        });
        expect(csv).toContain(expectedAt);
        expect(csv).toContain(",Claude Sonnet 5.5,Claude Code,");
        expect(csv).not.toContain(translate(language, "checkRecord.notRecorded"));
        expect(lastPdfHtml).toContain(expectedAt);
        expect(lastPdfHtml).not.toContain(translate(language, "checkRecord.notRecorded"));

        // Row 5: Figure schedule (read + Excel)
        const fig = await core.getFigureSchedule(mind.id);
        expect(fig.model).toEqual({
          providerId: null,
          modelId: "claude-sonnet-5-5[1m]",
          agent: "Claude Code",
        });
        const savedFig = await core.saveFigureScheduleExport(mind.id);
        expect(savedFig.status).toBe("saved");
        if (savedFig.status !== "saved") return;
        const figStrings = sheetInlineStrings(await readFile(savedFig.file.path));
        expect(figStrings).toContain(expectedAt);
        expect(figStrings).not.toContain(translate(language, "checkRecord.notRecorded"));

        // Unreported model: prints program name alone ("Claude Code"), never "Not recorded" or duplicated.
        const mindNoModel = await core.createMind({ title: "No Model Note" });
        const clientNoModel = await connectToMind(core, mindNoModel.id);
        writeMind(clientNoModel, [note("The ferry carried 212,000 passengers in 2025.")]);
        await clientNoModel.settled();

        mode = "ask-nomodel";
        const tNoModel = new Promise<void>((resolve) => {
          const off = core.on("agents.noteTurn", (ev) => {
            if (ev.mindId === mindNoModel.id && ev.state !== "working") {
              off();
              resolve();
            }
          });
        });
        expect(
          (
            await core.askInNote({
              mindId: mindNoModel.id,
              words: "Passengers?",
              pairingId: claude.pairing.id,
              conversationId: null,
            })
          ).kind,
        ).toBe("started");
        await tNoModel;

        mode = "check-nomodel";
        const checkNoModelDone = new Promise<void>((resolve) => {
          const off = core.on("agents.ownCheck", (ev) => {
            if (ev.mindId === mindNoModel.id) {
              off();
              resolve();
            }
          });
        });
        expect((await core.checkWithOwnAi(mindNoModel.id, claude.pairing.id)).kind).toBe("started");
        await checkNoModelDone;

        const [noModelUses] = await statementTables(core, mindNoModel.id);
        expect(noModelUses).toContainEqual([
          translate(language, "aiStatement.use.answer"),
          "Claude Code",
          "1",
        ]);
        expect(noModelUses).toContainEqual([
          translate(language, "aiStatement.use.sentence-checked"),
          "Claude Code",
          "1",
        ]);
        const savedNoModelRec = await core.saveCheckRecord(mindNoModel.id);
        expect(savedNoModelRec.status).toBe("saved");
        if (savedNoModelRec.status === "saved") {
          const noModelCsv = await readFile(
            savedNoModelRec.file.path.replace(/\.pdf$/i, ".csv"),
            "utf8",
          );
          expect(noModelCsv).toContain(",Claude Code,Claude Code,");
          expect(noModelCsv).not.toContain("Claude Code (Claude Code)");
          expect(noModelCsv).not.toContain("Claude Code（Claude Code）");
          expect(noModelCsv).not.toContain(translate(language, "checkRecord.notRecorded"));
        }
        const savedNoModelFig = await core.saveFigureScheduleExport(mindNoModel.id);
        expect(savedNoModelFig.status).toBe("saved");
        if (savedNoModelFig.status === "saved") {
          const strings = sheetInlineStrings(await readFile(savedNoModelFig.file.path));
          expect(strings).toContain("Claude Code");
          expect(strings).not.toContain(translate(language, "checkRecord.notRecorded"));
        }

        // Legacy pre-#4303 check mark (providerId: null, agent absent, modelId: "Claude Code"):
        // keeps "Not recorded" with no backfill (Ruling #2).
        const legacyMind = await core.createMind({ title: "Legacy Note" });
        const legacyClient = await connectToMind(core, legacyMind.id);
        writeMind(legacyClient, [note("The ferry carried 212,000 passengers in 2025.")]);
        await legacyClient.settled();
        const legacyMark: ClaimCheckAttributes = {
          id: randomUUID(),
          request: "legacy-req",
          action: "check-against-documents",
          state: "supported",
          reason: null,
          detail: null,
          providerId: null,
          modelId: "Claude Code",
          text: "The ferry carried 212,000 passengers in 2025.",
          evidence: null,
          says: null,
          unsupported: null,
          calculation: null,
          citedCaseUnchecked: false,
          citedCaseFound: false,
          scope: { folderId: null, widened: false },
          versions: [],
          excluded: [],
          checkedAt: "2026-10-14T09:00:00.000Z",
          outside: true,
        };
        legacyClient.doc.transact(() => {
          const firstBlock = legacyClient.blocks.get(0);
          if (firstBlock && "get" in firstBlock) {
            markSentence(
              firstBlock as Parameters<typeof markSentence>[0],
              0,
              legacyMark.text.length,
              legacyMark,
            );
          }
        });
        await legacyClient.settled();
        const savedLegacyRec = await core.saveCheckRecord(legacyMind.id);
        expect(savedLegacyRec.status).toBe("saved");
        if (savedLegacyRec.status === "saved") {
          const legacyCsv = await readFile(
            savedLegacyRec.file.path.replace(/\.pdf$/i, ".csv"),
            "utf8",
          );
          expect(legacyCsv).toContain(
            `,Claude Code,${translate(language, "checkRecord.notRecorded")},`,
          );
        }
        const savedLegacyFig = await core.saveFigureScheduleExport(legacyMind.id);
        expect(savedLegacyFig.status).toBe("saved");
        if (savedLegacyFig.status === "saved") {
          const strings = sheetInlineStrings(await readFile(savedLegacyFig.file.path));
          expect(strings).toContain(translate(language, "checkRecord.notRecorded"));
        }

        // After restarting the core, persisted own_ai_turns.model and steps still name the
        // program and each turn's model in the AI-use statement and on NoteTurn.
        closed = true;
        core.close();
        const reopened = startCore(dataDir, { paths: { documents: exportsDir } });
        try {
          const turnsAfter = await reopened.noteTurnsForMind(mind.id);
          expect(turnsAfter.map((each) => each.model)).toEqual([
            "claude-sonnet-5-5[1m]",
            "claude-haiku-5-5",
          ]);
          const [afterRestartUses] = await statementTables(reopened, mind.id);
          expect(afterRestartUses).toContainEqual([
            translate(language, "aiStatement.use.answer"),
            sonnetLabel,
            "1",
          ]);
          expect(afterRestartUses).toContainEqual([
            translate(language, "aiStatement.use.answer"),
            haikuLabel,
            "1",
          ]);
          expect(afterRestartUses).toContainEqual([
            translate(language, "aiStatement.use.search-web"),
            sonnetLabel,
            "1",
          ]);
        } finally {
          reopened.close();
        }
      } finally {
        if (!closed) core.close();
      }
    }, 60_000);
  }

  // protects=re-checking an own-AI part with a built-in model never inherits the earlier own-AI agent; fails_when=inheritJudgeIdentity copies fallback.agent onto a built-in part
  test("built-in part re-check does not inherit an earlier own-AI agent", () => {
    const ownAiFallback = { providerId: null, modelId: null, agent: "Claude Code" };
    expect(
      inheritJudgeIdentity(
        { providerId: "p-anthropic", modelId: "claude-haiku-5-5" },
        ownAiFallback,
      ),
    ).toEqual({
      providerId: "p-anthropic",
      modelId: "claude-haiku-5-5",
    });
    expect(inheritJudgeIdentity({}, ownAiFallback)).toEqual(ownAiFallback);
    const baseCheck: ClaimCheckAttributes = {
      id: "chk-1",
      request: "req-1",
      action: "check-against-documents",
      state: "supported",
      reason: null,
      detail: null,
      providerId: null,
      modelId: null,
      agent: "Claude Code",
      text: "The ferry ran twice.",
      evidence: null,
      says: null,
      unsupported: null,
      calculation: null,
      citedCaseUnchecked: false,
      citedCaseFound: false,
      scope: { folderId: null, widened: true },
      versions: [],
      excluded: [],
      checkedAt: "2026-04-01T10:00:00.000Z",
    };
    const merged = checkWithParts(baseCheck, [
      {
        span: { start: 0, end: 10 },
        kind: "fact",
        verdict: "unsupported",
        evidence: [],
        says: null,
        unsupported: null,
        calculation: null,
        citedCaseUnchecked: false,
        citedCaseFound: false,
        versions: [],
        excluded: [],
        reason: null,
        detail: null,
      },
      {
        span: { start: 11, end: 20 },
        kind: "fact",
        verdict: "unsupported",
        providerId: "p-anthropic",
        modelId: "claude-haiku-5-5",
        checkedAt: "2026-04-01T11:00:00.000Z",
        evidence: [],
        says: null,
        unsupported: null,
        calculation: null,
        citedCaseUnchecked: false,
        citedCaseFound: false,
        versions: [],
        excluded: [],
        reason: null,
        detail: null,
      },
    ]);
    expect(merged.parts?.[0]?.agent).toBe("Claude Code");
    expect(merged.parts?.[1]?.agent).toBeUndefined();
    expect(checkedWith(merged)?.models).toEqual([
      { providerId: null, modelId: null, agent: "Claude Code" },
      { providerId: "p-anthropic", modelId: "claude-haiku-5-5" },
    ]);
  });

  // protects=completed own-AI searches on a turn that later failed are still counted, and an overlong model id is clamped rather than throwing; fails_when=a failed turn drops completed searches or recordOutsideCheckUse emits >200-char modelId
  test("counts completed searches on a failed turn and clamps overlong reported model ids", () => {
    const seen: Array<[string, string | null]> = [];
    countOwnAiTurns(
      [
        {
          outcome: "failed",
          reply: "partial",
          steps: [
            { kind: "call", tool: "search", summary: "ferry", done: true },
            { kind: "own", action: { kind: "search", value: "ferry" } },
          ],
          agent: "Claude Code",
          model: "claude-sonnet-5-5",
        },
      ],
      (_p, m, a) => `${m} (${a})`,
      (what, model) => void seen.push([what, model]),
    );
    expect(seen).toEqual([
      ["search-documents", "claude-sonnet-5-5 (Claude Code)"],
      ["search-web", "claude-sonnet-5-5 (Claude Code)"],
    ]);

    const recorded: Array<{ modelId?: string | null }> = [];
    recordOutsideCheckUse(
      { ok: true, value: { verdicts: [{ id: "chk-1", verdict: "supported" }] } },
      "mind-1",
      "Claude Code",
      "x".repeat(250),
      (inputs) => void recorded.push(...inputs),
    );
    expect(recorded).toHaveLength(1);
    expect(recorded[0]?.modelId).toHaveLength(200);
  });
});
